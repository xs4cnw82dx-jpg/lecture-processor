import Foundation
import Observation
import UIKit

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

    var isEmpty: Bool { title.trimmed.isEmpty && slides == nil && audio == nil && address.isEmpty }
}

/// An upload in progress. It continues when the user leaves the screen.
struct CreateUpload: Equatable {
    var title: String
    var bytes: Int64 = 0
    var progress = 0.0
    var activity: String?

    var isSent: Bool { progress >= 0.999 }
    var status: String {
        if let activity { return activity }
        if isSent { return loc("Checking the files…") }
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
    /// When an upload began that the app did not see end, and whether the server confirmed that it never arrived.
    private(set) var interruptedSince: Date?
    private(set) var didNotArrive = false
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
    var cleanTitle: String { String(title.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(120)).trimmed }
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
        interruptedSince = nil
        upload = CreateUpload(title: cleanTitle, bytes: totalBytes)
        task = Task { await send() }
    }

    func cancelUpload() { task?.cancel() }

    private func send() async {
        let began = Date.now
        let background = UIApplication.shared.beginBackgroundTask(withName: "Create upload")
        defer {
            upload = nil
            task = nil
            UIApplication.shared.endBackgroundTask(background)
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
            let known = await Self.activeJobs().map { Set($0.map(\.job_id.string)) }
            let job: String
            do {
                job = try await center.upload("/upload", fields: fields(title: title), files: files()) { [weak self] in self?.upload?.progress = $0 }.job_id.string
            } catch {
                // The answer can get lost after the server accepted the files. Sending again would cost credits twice.
                guard upload?.isSent == true, CreateCenter.isUncertain(error), let known, let found = await acceptedJob(title: title, known: known) else { throw error }
                job = found
            }
            guard AuthStore.shared.account?.uid == center.uid else { return }
            guard !job.isEmpty else { throw APIError(message: loc("The server did not start a job. Please try again.")) }
            accept(job, draft: draft, title: title)
        } catch {
            save()
            guard !APIError.isCancellation(error) else { return }
            let error = APIError.from(error)
            if error.message.lowercased().contains("imported audio") { audio.forgetImport() }
            center.noteFailure(error)
            problem = error
        }
    }

    /// Keeps the sent form until the job is done, so a failed job can be tried again.
    private func accept(_ job: String, draft: CreateDraft, title: String) {
        center.storage.write(draft, key: CreateCenter.sentKey(job))
        JobCenter.shared.track(id: job, mode: mode.rawValue, title: title)
        clear()
        startedJob = job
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
            return jobs.first { !known.contains($0.job_id.string) && $0.mode.string == mode.rawValue && $0.study_pack_title.string == title }?.job_id.string
        }
        return nil
    }

    /// After the app was closed during an upload: finds the job or the finished pack, if the files did arrive.
    func resolveInterruption() async -> Route? {
        guard let since = interruptedSince, upload == nil else { return nil }
        didNotArrive = false
        let title = cleanTitle
        let started = since.timeIntervalSince1970 - 120
        guard let active = await Self.activeJobs() else { return nil }
        if let job = active.first(where: { $0.mode.string == mode.rawValue && $0.study_pack_title.string == title && $0.started_at.double >= started })?.job_id.string {
            accept(job, draft: draft, title: title)
            startedJob = nil
            return .job(job)
        }
        if let pack = await PackFinder.find(title: title, mode: mode.rawValue, after: started, notes: nil) {
            clear()
            return .pack(pack.id)
        }
        didNotArrive = true
        return nil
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
