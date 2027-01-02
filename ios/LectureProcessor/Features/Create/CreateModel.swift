import Foundation
import Observation

/// Which study tools to make, in the terms of the API.
nonisolated struct CreateStudyTools: Codable, Hashable, Sendable {
    var flashcards = true
    var questions = true
    var flashcardAmount = "20"
    var questionAmount = "10"

    static let flashcardAmounts = ["10", "20", "30", "auto"]
    static let questionAmounts = ["5", "10", "15", "auto"]

    var features: String { flashcards ? (questions ? "both" : "flashcards") : (questions ? "test" : "none") }

    init(features: String = "both") {
        flashcards = ["both", "flashcards"].contains(features)
        questions = ["both", "test"].contains(features)
    }
}

/// A language chosen in the form. Without a choice the account's preference counts.
nonisolated struct CreateLanguage: Codable, Hashable, Sendable {
    var key: String
    var custom = ""
    var isComplete: Bool { key != "other" || !custom.trimmed.isEmpty }
}

/// Is on disk. A new property has to be optional, or a draft of before an update cannot be read.
nonisolated struct CreateDraft: Codable, Hashable, Sendable {
    var title = ""
    var slides: CreateFile?
    var audio: CreateAudio?
    var address = ""
    var tools = CreateStudyTools()
    var extras: [String] = []
    var language: CreateLanguage?
    /// Set while the form is being sent, to notice an upload that the app did not see end.
    var sentAt: Date?
    /// Of a form that was sent: what it makes, and whether its failure was seen.
    var mode: String?
    var isHidden: Bool?

    /// The title as the server has it.
    var sentTitle: String { String(title.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(120)).trimmed }
    /// Drafts of before `mode` tell it by their files.
    var kind: CreateMode? { mode.flatMap(CreateMode.init) ?? (slides != nil ? (audio != nil || !address.isEmpty ? .lectureNotes : .slidesOnly) : audio != nil ? .interview : nil) }
    var isEmpty: Bool { title.trimmed.isEmpty && slides == nil && audio == nil && address.isEmpty }
}

/// An upload in progress. It continues when the user leaves the screen.
struct CreateUpload: Equatable {
    var title: String
    var bytes: Int64 = 0
    var progress = 0.0 { didSet { if progress >= 0.999 { wasSent = true } } }
    /// All of it went out once. The system begins again at 0 when the connection breaks, but the server can have it by then.
    private(set) var wasSent = false
    var activity: String?

    var isSent: Bool { progress >= 0.999 }
    var status: String {
        if let activity { return activity }
        if isSent { return loc("Checking the files…") }
        // Without a connection iOS waits, and sends when there is one.
        if !VoiceNoteStore.shared.isOnline { return loc("Waiting for a connection. The upload goes on by itself.") }
        return progress > 0 ? loc("Uploading \(Int(progress * 100))% of \(Format.bytes(bytes))") : loc("Preparing the upload…")
    }
}

/// The form for one lecture, slide set or interview. Survives leaving the screen and closing the app.
@Observable
final class CreateModel {
    let mode: CreateMode
    /// Strong, because an upload can outlive the account that started it.
    @ObservationIgnored let center: CreateCenter
    var title = "" { didSet { if title != oldValue { changed() } } }
    private(set) var slides: CreateFile?
    private(set) var addingSlides = false
    var slidesProblem: String?
    let audio: CreateAudioSlot
    var tools = CreateStudyTools() { didSet { if tools != oldValue, !applying { changed(); center.rememberTools(tools.features) } } }
    var extras: Set<CreateInterviewExtra> = [] { didSet { if extras != oldValue { changed() } } }
    var language: CreateLanguage? { didSet { if language != oldValue { changed() } } }

    private(set) var upload: CreateUpload?
    var problem: APIError?
    /// The job that the last upload started. The screen moves on to it.
    private(set) var startedJob: String?
    /// The pack that an earlier upload turned out to have made.
    private(set) var arrivedPack: String?
    /// When an upload began that the app did not see end, and whether the server confirmed that it never arrived.
    private(set) var interruptedSince: Date?
    private(set) var didNotArrive = false
    /// iOS goes on with an upload when the app is closed.
    private(set) var isStillSending = false
    /// When an upload broke off that can have arrived.
    @ObservationIgnored private var endedAt: Date?
    @ObservationIgnored private var isResolving = false
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var saving: Task<Void, Never>?
    @ObservationIgnored private var applying = false

    init(mode: CreateMode, center: CreateCenter) {
        self.mode = mode
        self.center = center
        audio = CreateAudioSlot(id: "create-\(mode.rawValue)", storage: center.storage)
        audio.onChange = { [weak self] in self?.changed() }
        apply(center.storage.read(key) ?? CreateDraft(tools: center.rememberedTools))
    }

    private var key: String { "draft-\(mode.rawValue)" }
    var isEmpty: Bool { draft.isEmpty }
    var cleanTitle: String { draft.sentTitle }
    var totalBytes: Int64 { (mode.needsSlides ? slides?.size ?? 0 : 0) + (mode.needsAudio ? audio.audio?.size ?? 0 : 0) }

    /// The priced actions of this run.
    var actions: [String] {
        [mode.creditAction] + (mode == .interview ? Array(repeating: "interview_extra", count: extras.count) : [])
    }

    var draft: CreateDraft {
        CreateDraft(title: title, slides: slides, audio: audio.audio, address: audio.address, tools: tools,
                    extras: extras.map(\.rawValue).sorted(), language: language)
    }

    // MARK: Editing

    func apply(_ draft: CreateDraft) {
        applying = true
        defer { applying = false }
        let recordings = AudioRecorder.folder
        func exists(_ file: CreateFile) -> Bool { FileManager.default.fileExists(atPath: center.storage.url(file, recordings: recordings).path) }
        title = draft.title
        slides = draft.slides.flatMap { exists($0) ? $0 : nil }
        audio.restore(draft.audio.flatMap { $0.file.map(exists) ?? true ? $0 : nil }, address: draft.address)
        tools = draft.tools
        extras = Set(draft.extras.compactMap(CreateInterviewExtra.init))
        language = draft.language
        interruptedSince = draft.sentAt
    }

    func chooseSlides(_ url: URL) {
        addingSlides = true
        slidesProblem = nil
        Task {
            do {
                slides = try await center.storage.add(url, as: .slides)
                if title.trimmed.isEmpty { title = url.deletingPathExtension().lastPathComponent }
                changed()
            } catch { slidesProblem = APIError.from(error).message }
            addingSlides = false
        }
    }

    func removeSlides() { slides = nil; slidesProblem = nil; changed() }

    func reset() {
        audio.remove()
        apply(CreateDraft(tools: center.rememberedTools))
        problem = nil
        slidesProblem = nil
        save()
    }

    private func changed() {
        guard !applying else { return }
        interruptedSince = nil
        saving?.cancel()
        saving = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(400))
            if !Task.isCancelled { self?.save() }
        }
    }

    func saveNow() { save() }

    private func save(sentAt: Date? = nil) {
        saving?.cancel()
        var draft = draft
        draft.sentAt = sentAt
        if draft.isEmpty, sentAt == nil { center.storage.delete(key) } else { center.storage.write(draft, key: key) }
    }

    // MARK: Starting

    /// Why the form cannot be sent yet, apart from credits.
    var missing: String? {
        let slidesMissing = mode.needsSlides && slides == nil, audioMissing = mode.needsAudio && audio.audio == nil
        if addingSlides { return loc("The slides are still being added.") }
        if mode.needsAudio, let activity = audio.activity { return activity }
        if slidesMissing, audioMissing { return loc("Add the slides and the recording.") }
        if slidesMissing { return loc("Add the slides.") }
        if audioMissing { return loc("Add the recording.") }
        if cleanTitle.isEmpty { return mode.missingTitle }
        if let language, !language.isComplete { return loc("Type the output language.") }
        if totalBytes > CreateStorage.maxRequestBytes { return loc("Together the files are larger than \(Format.bytes(CreateStorage.maxRequestBytes)).") }
        return nil
    }

    func start() {
        guard upload == nil, missing == nil else { return }
        problem = nil
        startedJob = nil
        arrivedPack = nil
        upload = CreateUpload(title: cleanTitle, bytes: totalBytes)
        task = Task {
            // The last upload had no answer, but it can have arrived. Sending it again would make everything twice.
            if let since = interruptedSince, !didNotArrive {
                upload?.activity = loc("Looking for the last upload…")
                let earlier = await earlier(since: since)
                upload?.activity = nil
                switch earlier {
                case .job(let job): accept(job, draft: draft, title: cleanTitle)
                case .made(let pack): clear(); arrivedPack = pack
                case .sending: isStillSending = true
                case .tooSoon: problem = APIError(message: loc("The website can still be busy with your last upload. Try again in two minutes, so nothing is made twice."))
                case .refused, .cutOff, .gone: interruptedSince = nil; await send(); return
                // The files can still be there, and then everything would be made and paid for twice.
                case .unknown: if !Task.isCancelled { problem = APIError(message: loc("The app could not check whether your last upload arrived. Try again when you have a connection, so nothing is made twice.")) }
                }
                (upload, task) = (nil, nil)
                return
            }
            interruptedSince = nil
            await send()
        }
    }

    func cancelUpload() { task?.cancel() }

    private func send() async {
        let began = Date.now, time = BackgroundTime("Create upload")
        // Whether the server may have the files although it did not answer.
        var mayHaveArrived = false
        defer {
            upload = nil
            task = nil
            time.end()
        }
        do {
            if mode.needsAudio, audio.audio?.link?.isExpired == true {
                upload?.activity = loc("Importing audio from the link…")
                try await audio.prepare()
                upload?.activity = nil
            }
            try Task.checkCancellation()
            let draft = draft, title = cleanTitle
            save(sentAt: began)
            endedAt = nil
            let known = await Self.activeJobs().map { Set($0.map(\.job_id.string)) }
            let job: String
            do {
                job = try await UploadSession.$name.withValue(uploadName) {
                    try await center.upload("/upload", fields: fields(title: title), files: files()) { [weak self] in self?.upload?.progress = $0 }.job_id.string
                }
            } catch {
                // The answer can get lost after the server accepted the files. Sending again would cost credits twice.
                guard UploadFate.isUncertain(.from(error), wasSent: upload?.wasSent == true) else { throw error }
                (mayHaveArrived, endedAt) = (true, .now)
                guard let known, let found = await acceptedJob(title: title, known: known) else { throw error }
                job = found
            }
            guard AuthStore.shared.account?.uid == center.uid else { return }
            guard !job.isEmpty else { throw APIError(message: loc("The server did not start a job. Please try again.")) }
            accept(job, draft: draft, title: title)
        } catch {
            save(sentAt: mayHaveArrived ? began : nil)
            guard !APIError.isCancellation(error) else { return }
            if mayHaveArrived { (interruptedSince, didNotArrive, isStillSending) = (began, false, false) }
            let error = APIError.from(error)
            // In the words of the server, because the message can be Dutch.
            if error.payload.error.string.lowercased().contains("imported audio") { audio.forgetImport() }
            center.noteFailure(error)
            problem = error
        }
    }

    /// Keeps the sent form until the job is done, so a failed job can be tried again.
    private func accept(_ job: String, draft: CreateDraft, title: String) {
        var sent = draft
        (sent.mode, sent.sentAt) = (mode.rawValue, sent.sentAt ?? .now)
        center.storage.write(sent, key: CreateCenter.sentKey(job))
        UploadSession.forgetAnswer(to: uploadName)
        JobCenter.shared.track(id: job, mode: mode.rawValue, title: title)
        clear()
        startedJob = job
        Task { await AppSession.shared.refresh() }
    }

    private func clear() {
        audio.handOver()
        apply(CreateDraft(tools: tools, extras: extras.map(\.rawValue)))
        save()
    }

    /// The same fields as the website's form.
    private func fields(title: String) -> [(String, String)] {
        var fields = [("mode", mode.rawValue), ("study_pack_title", title)]
        if mode.needsAudio, let link = audio.audio?.link { fields.append(("audio_import_token", link.token)) }
        fields += center.languageFields(language)
        if mode.hasStudyTools {
            fields += [("flashcard_amount", tools.flashcardAmount), ("question_amount", tools.questionAmount), ("study_features", tools.features)]
        } else {
            fields.append(("interview_features", extras.count == 2 ? "both" : extras.first?.rawValue ?? "none"))
        }
        return fields
    }

    private func files() -> [UploadFile] {
        var files: [UploadFile] = []
        if mode.needsSlides, let slides { files.append(center.uploadFile("pdf", slides)) }
        if mode.needsAudio, let file = audio.audio?.file { files.append(center.uploadFile("audio", file)) }
        return files
    }

    // MARK: Uploads without an answer

    private static func activeJobs() async -> [JSONValue]? {
        try? await APIClient.shared.json("GET", "/api/runtime-jobs/active", timeout: 20).jobs.array
    }

    private func acceptedJob(title: String, known: Set<String>) async -> String? {
        for delay in [1.0, 4, 8] {
            try? await Task.sleep(for: .seconds(delay))
            guard let jobs = await Self.activeJobs() else { continue }
            if let found = jobs.first(where: { !known.contains($0.job_id.string) && $0.mode.string == mode.rawValue && $0.study_pack_title.string == title }) { return found.job_id.string }
        }
        return nil
    }

    private var uploadName: String { "create-\(center.uid)-\(mode.rawValue)" }

    /// What became of an upload that never got an answer.
    private func earlier(since: Date) async -> UploadFate {
        let title = cleanTitle, started = since.timeIntervalSince1970 - 120
        // Asked first: an upload that ends after this question is in the answers to the next ones.
        let isSending = await UploadSession.shared.isStillSending(to: "/upload")
        var job: String?, made: String?, asked = false
        if !isSending, let active = await Self.activeJobs() {
            job = active.first { $0.mode.string == mode.rawValue && $0.study_pack_title.string == title && $0.started_at.double >= started }?.job_id.string
            do {
                if job == nil { made = try await PackFinder.search(title: title, mode: mode.rawValue, after: started, notes: nil)?.id }
                asked = true
            } catch {}
        }
        return UploadFate.of(isSending: isSending, answer: UploadSession.answer(to: uploadName), job: job, made: made, asked: asked, ended: max(since, endedAt ?? since))
    }

    /// After the app was closed during an upload: finds the job or the finished pack, if the files did arrive.
    /// Goes on asking while it is on its way.
    func resolveInterruption() async {
        guard !isResolving else { return }
        isResolving = true
        defer { isResolving = false }
        while let since = interruptedSince, upload == nil, !Task.isCancelled {
            let fate = await earlier(since: since)
            // In the meantime the form was changed, sent or settled from another screen.
            guard interruptedSince == since, upload == nil, !Task.isCancelled else { return }
            (didNotArrive, isStillSending) = (false, false)
            switch fate {
            case .job(let job): return accept(job, draft: draft, title: cleanTitle)
            case .made(let pack):
                clear()
                arrivedPack = pack
                return
            case .sending: isStillSending = true
            case .tooSoon: break
            case .refused, .cutOff, .gone: didNotArrive = true; return
            case .unknown: return
            }
            try? await Task.sleep(for: .seconds(15))
        }
    }
}

extension CreateAudioSlot {
    /// Fills the slot from a saved draft, without counting as a change.
    func restore(_ audio: CreateAudio?, address: String) {
        let report = onChange
        onChange = {}
        handOver()
        self.address = address
        if let audio {
            if let link = audio.link, link.isExpired { self.address = link.source } else { adopt(audio) }
        }
        onChange = report
    }
}
