import AVFoundation
import Network
import SwiftUI

/// Voice notes of the signed-in account: the list from the server, cached for offline use,
/// and the recordings on this device. A recording is on disk before anything else happens
/// and leaves the queue only when the server has its transcript.
@Observable
final class VoiceNoteStore {
    static let shared = VoiceNoteStore()

    private(set) var notes: [VoiceNote] = []
    private(set) var recordings: [VoiceRecording] = []
    private(set) var loaded = false
    /// When the website answered last.
    @ObservationIgnored private(set) var refreshedAt = Date.distantPast
    private(set) var loadError: APIError?
    private(set) var isOnline = true
    /// 0...1 for the recording that is being sent.
    private(set) var uploadProgress = 0.0
    /// All of it was sent at least once. The system begins again at 0 when the connection breaks.
    @ObservationIgnored private var wasSent = false
    /// Latest step of the running transcription.
    private(set) var step = ""
    /// Jobs that make flashcards and questions, by note.
    private(set) var toolJobs: [String: String] = [:]
    var settings = VoiceSettings() { didSet { if settings != oldValue { save(settings, "voice-settings") } } }

    static let recordingName = "Voice note"

    private var uid = ""
    /// Goes up with every change of a note. An answer that was asked for before it would bring the old state of that note back.
    @ObservationIgnored private var revision = 0
    @ObservationIgnored private var changedAt: [String: Int] = [:]
    @ObservationIgnored private var changing: [String: Int] = [:]
    private var worker: Task<Void, Never>?
    private var wakeUp: Task<Void, Never>?
    private let monitor = NWPathMonitor()

    private init() {
        monitor.pathUpdateHandler = { path in
            let online = path.status == .satisfied
            Task { @MainActor in
                let store = VoiceNoteStore.shared
                guard store.isOnline != online else { return }
                store.isOnline = online
                if online { store.work() }
            }
        }
        monitor.start(queue: .main)
        NotificationCenter.default.addObserver(forName: Platform.didBecomeActive, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { VoiceNoteStore.shared.work() }
        }
    }

    // MARK: Reading

    var pending: [VoiceRecording] { recordings.filter(\.isPending).sorted { $0.createdAt > $1.createdAt } }
    /// Notes that only exist until their text is added to another note stay hidden.
    var visibleNotes: [VoiceNote] {
        let temporary = Set(recordings.filter { $0.state == .adding }.map(\.packID))
        return temporary.isEmpty ? notes : notes.filter { !temporary.contains($0.id) }
    }
    func note(_ id: String) -> VoiceNote? { notes.first { $0.id == id } }
    /// Local audio of a note, oldest first.
    func recordings(of packID: String) -> [VoiceRecording] {
        recordings.filter { $0.state == .done && $0.packID == packID }.sorted { $0.createdAt < $1.createdAt }
    }
    /// Recordings on their way to an existing note.
    func additions(to packID: String) -> [VoiceRecording] { pending.filter { $0.target == packID } }
    var storedBytes: Int64 { recordings.reduce(0) { $0 + $1.bytes } }
    var finishedRecordings: [VoiceRecording] { recordings.filter { !$0.isPending } }

    // MARK: Loading

    /// Reads the files of the current account and continues the queue. Safe to call often.
    func activate() {
        let account = AuthStore.shared.isSignedIn ? AuthStore.shared.account?.uid ?? "" : ""
        guard account != uid else { work(); return }
        worker?.cancel()
        wakeUp?.cancel()
        worker = nil
        uid = account
        (notes, recordings, toolJobs, loaded, loadError, refreshedAt) = ([], [], [:], false, nil, .distantPast)
        guard !uid.isEmpty else { return }
        settings = read(VoiceSettings.self, "voice-settings") ?? VoiceSettings()
        recordings = ToolsStorage.list(of: VoiceRecording.self, from: ToolsStorage.folder(uid).appending(path: "voice-recordings.json"))
        // Before anything else looks at the queue: nothing is being sent when the app starts.
        for index in recordings.indices where recordings[index].state == .uploading { recordings[index].state = .checking }
        Self.finishWriting()
        notes = read([VoiceNote].self, "voice-notes") ?? []
        loaded = !notes.isEmpty
        toolJobs = read([String: String].self, "voice-tool-jobs") ?? [:]
        Task { await recoverFiles(); work() }
    }

    /// For a screen that opens, and for coming back to the app. What is fresh stays.
    func open() async {
        activate()
        if refreshedAt.timeIntervalSinceNow < -60 { await refresh() }
        work()
    }

    func refresh() async {
        activate()
        let account = uid
        guard !account.isEmpty else { return }
        do {
            let started = revision
            var result: [VoiceNote] = [], cursor: String?
            repeat {
                let page = try await APIClient.shared.json("GET", "/api/voice-notes", query: ["limit": "100", "after": cursor])
                result += page.voice_notes.array.map(VoiceNote.init)
                cursor = page.has_more.bool ? page.next_cursor.stringOrNil : nil
            } while cursor != nil
            guard account == uid else { return }
            notes = Self.taking(result, over: notes) { changing[$0, default: 0] > 0 || changedAt[$0, default: 0] > started }
            loaded = true
            refreshedAt = .now
            loadError = nil
            save(notes, "voice-notes")
        } catch {
            let error = APIError.from(error)
            if account == uid, error.code != "cancelled" { loadError = error }
        }
    }

    /// The answer of the website, except for notes that were changed or deleted after it was asked for.
    static func taking(_ answer: [VoiceNote], over mine: [VoiceNote], isNewer: (String) -> Bool) -> [VoiceNote] {
        answer.compactMap { note in isNewer(note.id) ? mine.first { $0.id == note.id } : note }
    }
    private func whileChanging(_ id: String, _ work: () async throws -> Void) async throws {
        changing[id, default: 0] += 1
        defer {
            changing[id, default: 1] -= 1
            revision += 1
            changedAt[id] = revision
        }
        try await work()
    }

    /// A recording whose name was never written to the list, because the app stopped in between, is added again.
    private func recoverFiles() async {
        let account = uid
        // Without all lists it is unknown which files are new. Taking old ones for new would send and pay them again.
        guard let listed = Self.listedFiles(in: URL.applicationSupportDirectory.appending(path: "Tools")) else { return }
        let known = listed.union(recordings.map(\.file))
        let files = (try? FileManager.default.contentsOfDirectory(at: AudioRecorder.folder, includingPropertiesForKeys: [.creationDateKey])) ?? []
        for url in files where url.lastPathComponent.hasPrefix(Self.recordingName + " ") && !known.contains(url.lastPathComponent) {
            let seconds = await ToolsAudio.seconds(url)
            // A file that was still being written when the app stopped cannot be read.
            guard seconds > 0, account == uid, !isRecorderActive else { continue }
            var item = VoiceRecording(file: url.lastPathComponent, title: loc("Recovered recording"), seconds: seconds, bytes: ToolsAudio.bytes(url))
            item.createdAt = (try? url.resourceValues(forKeys: [.creationDateKey]).creationDate)?.timeIntervalSince1970 ?? item.createdAt
            recordings.append(item)
        }
        saveRecordings()
    }

    /// The files in the queues of all accounts, also in a list that an older or newer version of the app wrote. Nil when one cannot be read at all.
    static func listedFiles(in root: URL) -> Set<String>? {
        var found: Set<String> = []
        for account in (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? [] {
            for name in (try? FileManager.default.contentsOfDirectory(atPath: account.path)) ?? [] where name.hasPrefix("voice-recordings") {
                guard let data = try? Data(contentsOf: account.appending(path: name)), let list = JSONValue(json: data) else { return nil }
                found.formUnion(list.array.map(\.file.string))
            }
        }
        return found
    }

    /// Set while the recorder writes a file, so the recovery leaves it alone.
    var isRecorderActive = false

    // MARK: Queue

    /// Puts a finished file from the recordings folder in the queue.
    @discardableResult
    func add(_ url: URL, title: String? = nil, addTo target: String? = nil, madeAt: Date? = nil) async -> VoiceRecording {
        // Single spaces, as the server writes it. By this title a lost upload is found again.
        var item = VoiceRecording(file: url.lastPathComponent, title: title.map { String($0.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(120)).trimmed } ?? loc("Voice note of \(Date.now.formatted(.dateTime.day().month().hour().minute().locale(AppLanguage.current)))"), target: target)
        item.bytes = ToolsAudio.bytes(url)
        // "Tomorrow" in an older recording is not the day after today.
        if let madeAt, madeAt < .now { item.createdAt = madeAt.timeIntervalSince1970 }
        recordings.append(item)
        saveRecordings()
        work()
        let seconds = await ToolsAudio.seconds(url)
        update(item.id) { $0.seconds = seconds }
        return item
    }

    func retry(_ id: String) {
        update(id) {
            $0.attempts = 0
            $0.retryAt = 0
            $0.error = ""
            $0.needsCredits = false
            $0.possiblePackID = ""
            $0.state = !$0.packID.isEmpty && $0.target != nil ? .adding : $0.jobID.isEmpty ? .waiting : .transcribing
        }
        work()
    }

    /// The user confirms that an interrupted upload did arrive.
    func acceptPossibleNote(_ id: String) async {
        guard let packID = recordings.first(where: { $0.id == id })?.possiblePackID, !packID.isEmpty else { return }
        // The job's id ties this file to the same audio on the server, so the note shows it once.
        let pack = try? await APIClient.shared.json("GET", "/api/study-packs/\(packID.pathEscaped)")
        update(id) { item in
            item.packID = packID
            item.possiblePackID = ""
            item.jobID = pack?.audio_sessions.array.last?.session_id.string ?? ""
            item.title = pack?.title.stringOrNil ?? item.title
            item.error = ""
            item.state = item.target == nil ? .done : .adding
        }
        work()
    }

    /// Deletes a recording from this device. The transcript on the server stays.
    func deleteRecording(_ id: String) {
        guard let item = recordings.first(where: { $0.id == id }) else { return }
        if AudioPlayer.shared.sourceID == "voice-\(item.jobID.isEmpty ? item.id : item.jobID)" { AudioPlayer.shared.stop() }
        try? FileManager.default.removeItem(at: item.url)
        CreateCenter.current().forgetRecording(item.file)
        recordings.removeAll { $0.id == id }
        saveRecordings()
        // Stops sending it, or it would still become a note.
        if item.state == .uploading { worker?.cancel() }
    }

    func deleteFinishedRecordings() { finishedRecordings.map(\.id).forEach(deleteRecording) }

    /// Handles the queue one by one, because the server allows few jobs at the same time.
    func work() {
        guard worker == nil, !uid.isEmpty, AuthStore.shared.account?.uid == uid, isOnline else { return }
        guard recordings.contains(where: { $0.isPending && $0.state != .failed }) else { return }
        let account = uid
        worker = Task {
            if recordings.contains(where: { $0.state == .checking }) { await settleInterruptedUploads() }
            while !Task.isCancelled, account == uid, let item = next() {
                guard await handle(item, account) else { break }
            }
            guard account == uid else { return }
            worker = nil
            if Task.isCancelled { work() } else { scheduleWakeUp() }
        }
    }

    private func next() -> VoiceRecording? {
        let now = Date.now.timeIntervalSince1970
        let open = recordings.filter { $0.isPending && ![.failed, .checking].contains($0.state) }
        return open.first { $0.state == .adding && $0.retryAt <= now } ?? open.first { $0.state == .transcribing }
            ?? open.filter { $0.state != .adding && $0.retryAt <= now }.min { $0.createdAt < $1.createdAt }
    }

    private func scheduleWakeUp() {
        wakeUp?.cancel()
        let times = recordings.filter { $0.isPending && $0.state != .failed && !$0.needsCredits }.map(\.retryAt)
        guard let first = times.min() else { return }
        wakeUp = Task {
            try? await Task.sleep(for: .seconds(max(15, first - Date.now.timeIntervalSince1970)))
            if !Task.isCancelled { work() }
        }
    }

    /// One step for one recording. False pauses the queue.
    private func handle(_ item: VoiceRecording, _ account: String) async -> Bool {
        do {
            switch item.state {
            case .waiting, .uploading: try await upload(item)
            case .transcribing: try await follow(item)
            case .adding: try await addToTarget(item)
            case .checking, .done, .failed: break
            }
            return true
        } catch {
            guard account == uid else { return false }
            var failed = recordings.first { $0.id == item.id } ?? item
            let goesOn = failed.fail(.from(error), wasSent: wasSent)
            update(item.id) { $0 = failed }
            return goesOn
        }
    }

    private func upload(_ item: VoiceRecording) async throws {
        guard FileManager.default.fileExists(atPath: item.url.path) else { throw APIError(status: 400, message: loc("The audio file is no longer on this device.")) }
        if !AppSession.shared.canAfford(["voice_note"]) {
            await AppSession.shared.refresh()
            if !AppSession.shared.canAfford(["voice_note"]) {
                throw APIError(status: 402, message: loc("Not enough credits. The recording stays on this device until you have \(AppSession.shared.cost(of: ["voice_note"]) ?? 0) credits."))
            }
        }
        // Somebody can lock the phone right after recording, and the system only takes over when the upload has begun.
        let time = BackgroundTime("Voice note upload")
        defer { time.end() }
        update(item.id) { $0.state = .uploading; $0.uploadStartedAt = Date.now.timeIntervalSince1970; $0.error = ""; $0.needsCredits = false; $0.endedAt = nil }
        (uploadProgress, wasSent) = (0, false)
        let language = settings.language.isEmpty ? AppSession.shared.outputLanguage : settings.language
        let custom = settings.language.isEmpty ? AppSession.shared.outputLanguageCustom : settings.custom
        let answer = try await UploadSession.$name.withValue(item.id) {
            try await APIClient.shared.upload("/api/voice-notes", fields: [
                ("title", item.title), ("custom_instruction", settings.instruction.trimmed),
                ("output_language", language), ("output_language_custom", language == "other" ? custom.trimmed : ""),
            ], files: [UploadFile(field: "audio", url: item.url)]) { self.uploadProgress = $0; if $0 >= 0.999 { self.wasSent = true } }
        }
        guard let job = answer.job_id.stringOrNil else { throw APIError(message: loc("The server sent an invalid answer.")) }
        step = ""
        update(item.id) { $0.jobID = job; $0.state = .transcribing; $0.attempts = 0 }
        Task { await AppSession.shared.refresh() }
        // An addition ends in another note, so only new notes are announced.
        if item.target == nil { JobCenter.shared.track(id: job, mode: "voice-note", title: item.title) }
    }

    private func follow(_ item: VoiceRecording) async throws {
        var failures = 0
        while true {
            try Task.checkCancellation()
            do {
                let answer = try await APIClient.shared.json("GET", "/api/voice-notes/jobs/\(item.jobID.pathEscaped)")
                failures = 0
                step = AppLanguage.server(answer.step_description.string)
                switch answer.status.string {
                case "complete":
                    if let pack = answer.study_pack_id.stringOrNil { return try await finish(item, packID: pack, title: answer.title.string) }
                    return try await findFinishedJob(item, transcript: answer.transcript.string)
                case "error":
                    // The credits are back on the account, so the same recording can be sent again.
                    update(item.id) { $0.jobID = ""; $0.state = .failed; $0.error = answer.error.stringOrNil.map(AppLanguage.server) ?? loc("Processing failed. Please try again.") }
                    await AppSession.shared.refresh()
                    return
                default: break
                }
            } catch {
                let error = APIError.from(error)
                guard error.status == 404 || error.status >= 500 else { throw error }
                failures += 1
                if error.status == 404, failures >= 5 { return try await findFinishedJob(item) }
                if failures >= 12 { throw error }
            }
            try await Task.sleep(for: .seconds(min(12, 2 + Double(failures))))
        }
    }

    private func finish(_ item: VoiceRecording, packID: String, title: String) async throws {
        update(item.id) {
            $0.packID = packID
            if !title.isEmpty { $0.title = title }
            $0.error = ""
            $0.state = $0.target == nil ? .done : .adding
        }
        await refresh()
        if let transcript = note(packID)?.transcript {
            SpokenMomentStore.shared.read(transcript, spokenAt: Date(timeIntervalSince1970: item.createdAt), noteID: item.target ?? packID, title: item.target.flatMap(note)?.title ?? title, asks: true)
        }
        await AppSession.shared.refresh()
    }

    /// The server forgets a job half an hour after it ended, and then it cannot name the note any more.
    /// The note keeps the job's id with its audio, or else its text tells which one it is.
    private func findFinishedJob(_ item: VoiceRecording, transcript: String = "") async throws {
        await refresh()
        if let error = loadError { throw error }
        let taken = Set(recordings.map(\.packID))
        // Some minutes of difference between the clocks of phone and server do not matter.
        let candidates = notes.filter { $0.createdAt >= item.uploadStartedAt - 600 && !taken.contains($0.id) }
        for note in candidates {
            let pack = try await APIClient.shared.json("GET", "/api/study-packs/\(note.id.pathEscaped)")
            if pack.audio_sessions.array.contains(where: { $0.session_id.string == item.jobID }) {
                return try await finish(item, packID: note.id, title: note.title)
            }
        }
        if !transcript.isEmpty, let note = candidates.max(by: { $0.createdAt < $1.createdAt }), note.transcript.trimmed == transcript.trimmed {
            return try await finish(item, packID: note.id, title: note.title)
        }
        update(item.id) { $0.jobID = ""; $0.state = .failed; $0.error = loc("The server lost this job. Send the recording again.") }
    }

    /// Nobody saw how the upload of a recording ended, so it is unknown whether the server has it. Sending twice costs twice.
    private func settleInterruptedUploads() async {
        let account = uid
        // Asked first: an upload that ends after this question is in the answers to the next ones.
        let isSending = await UploadSession.shared.isStillSending(to: "/api/voice-notes")
        let active = isSending ? nil : (try? await APIClient.shared.json("GET", "/api/runtime-jobs/active"))?.jobs.array
        if active != nil { await refresh() }
        guard account == uid, !Task.isCancelled else { return }
        for item in recordings.filter({ $0.state == .checking }) {
            let job = active?.first { $0.mode.string == "voice-note" && $0.study_pack_title.string == item.title && $0.started_at.double >= item.uploadStartedAt - 30 }?.job_id.stringOrNil
            let taken = Set(recordings.flatMap { [$0.packID, $0.possiblePackID] })
            let made = notes.filter { $0.createdAt >= item.uploadStartedAt - 30 && !taken.contains($0.id) }.min { $0.createdAt < $1.createdAt }
            let ended = Date(timeIntervalSince1970: max(item.endedAt ?? 0, item.uploadStartedAt))
            let fate = UploadFate.of(isSending: isSending, answer: UploadSession.answer(to: item.id), job: job, made: made?.id, asked: active != nil && loadError == nil, ended: ended)
            update(item.id) { $0.settle(fate) { note($0)?.title ?? "" } }
            if recordings.first(where: { $0.id == item.id })?.state != .checking { UploadSession.forgetAnswer(to: item.id) }
        }
    }

    // MARK: Adding to a note

    /// The website's API only makes new notes. This gives the new text the place and heading that
    /// the server uses for additions, then archives the separate note, so its audio stays on the account.
    private func addToTarget(_ item: VoiceRecording) async throws {
        guard let target = item.target else { return }
        if !item.added {
            let source = try await APIClient.shared.json("GET", "/api/study-packs/\(item.packID.pathEscaped)")
            let section = Self.section(title: source.title.stringOrNil ?? item.title, text: source.notes_markdown.string)
            for attempt in 1...4 {
                let pack: JSONValue
                do { pack = try await APIClient.shared.json("GET", "/api/study-packs/\(target.pathEscaped)") } catch {
                    guard APIError.from(error).status == 404 else { throw error }
                    return keepSeparate(item, loc("The original note is gone, so this recording became a new note."))
                }
                let notes = pack.notes_markdown.string
                if notes.contains(section) { break }
                let text = (notes.trimmed + "\n\n---\n\n" + section).trimmed
                guard text.unicodeScalars.count <= 180_000 else { return keepSeparate(item, loc("The original note is full, so this recording became a new note.")) }
                var changes: JSONValue = ["notes_markdown": .string(text), "base_content_revision": pack.content_revision]
                if let highlights = VoiceHighlights(pack.notes_highlights, packID: target), notes.trimmed == notes {
                    changes["notes_highlights"] = highlights.payload(packID: target, length: text.utf16.count)
                }
                do { try await APIClient.shared.send("PATCH", "/api/study-packs/\(target.pathEscaped)", body: changes); break } catch {
                    guard APIError.from(error).isConflict, attempt < 4 else { throw error }
                }
            }
            update(item.id) { $0.added = true }
        }
        do { try await APIClient.shared.send("PATCH", "/api/voice-notes/\(item.packID.pathEscaped)/metadata", body: ["archived": true]) } catch {
            guard APIError.from(error).status == 404 else { throw error }
        }
        update(item.id) { $0.packID = target; $0.state = .done; $0.error = "" }
        Toasts.shared.show(loc("Added to the note. The recording itself is in your archive."))
        await refresh()
    }

    private func keepSeparate(_ item: VoiceRecording, _ message: String) {
        update(item.id) { $0.target = nil; $0.state = .done }
        Toasts.shared.show(message)
    }

    /// Same layout as `_append_voice_note_to_existing_pack` on the server.
    static func section(title: String, text: String) -> String {
        let lines = text.trimmed.components(separatedBy: "\n").map { $0.prefixMatch(of: /#{1,5}\s+/) == nil ? $0 : "#" + $0 }
        return "## Added Voice Note: \(title)\n\n\(lines.joined(separator: "\n"))"
    }

    // MARK: Changing notes

    /// Title, tags, pinned and archived. The screen changes at once and goes back when the server refuses.
    func change(_ id: String, _ changes: JSONValue, _ apply: (inout VoiceNote) -> Void) async throws {
        let before = note(id)
        edit(id, apply)
        do { try await whileChanging(id) { try await APIClient.shared.send("PATCH", "/api/voice-notes/\(id.pathEscaped)/metadata", body: changes) } } catch {
            if let before { edit(id) { $0 = before } }
            throw error
        }
    }

    func saveHighlights(_ id: String, _ highlights: VoiceHighlights) async throws {
        guard let note = note(id) else { return }
        if !highlightSaver.isBusy(id) { storedHighlights[id] = note.highlights }
        edit(id) { $0.highlights = highlights }
        do {
            try await highlightSaver.save(highlights, for: id) { [self] newest in
                try await whileChanging(id) {
                    try await APIClient.shared.send("PATCH", "/api/study-packs/\(id.pathEscaped)", body: [
                        "notes_highlights": newest.payload(packID: id, length: note.transcript.utf16.count),
                    ])
                }
                storedHighlights[id] = newest
            }
        } catch {
            edit(id) { $0.highlights = storedHighlights[id] }
            throw error
        }
    }
    @ObservationIgnored private let highlightSaver = NewestSaver<VoiceHighlights>()
    /// What the website has, for when it refuses something newer.
    @ObservationIgnored private var storedHighlights: [String: VoiceHighlights] = [:]

    func deleteNote(_ id: String) async throws {
        do { try await whileChanging(id) { try await APIClient.shared.send("DELETE", "/api/study-packs/\(id.pathEscaped)") } } catch {
            guard APIError.from(error).status == 404 else { throw error }
        }
        recordings.filter { $0.packID == id && !$0.isPending }.map(\.id).forEach(deleteRecording)
        notes.removeAll { $0.id == id }
        save(notes, "voice-notes")
        SpokenMomentStore.shared.forget(id)
    }

    /// Takes over what the pack itself says, for a note that was opened directly.
    func merge(_ note: VoiceNote) {
        if let index = notes.firstIndex(where: { $0.id == note.id }) { notes[index] = note } else { notes.append(note) }
        save(notes, "voice-notes")
    }

    func makeStudyTools(_ id: String, features: String, flashcards: String, questions: String) async throws {
        let answer = try await APIClient.shared.json("POST", "/api/voice-notes/\(id.pathEscaped)/study-tools", body: [
            "study_features": .string(features), "flashcard_amount": .string(flashcards), "question_amount": .string(questions),
        ])
        let job = answer.job_id.string
        toolJobs[id] = job
        save(toolJobs, "voice-tool-jobs")
        Task { await AppSession.shared.refresh() }
        JobCenter.shared.track(id: job, mode: "voice-note-study-tools", title: note(id)?.title ?? "")
    }

    func forgetToolJob(_ id: String) {
        toolJobs[id] = nil
        save(toolJobs, "voice-tool-jobs")
    }

    // MARK: Files

    private func edit(_ id: String, _ apply: (inout VoiceNote) -> Void) {
        guard let index = notes.firstIndex(where: { $0.id == id }) else { return }
        apply(&notes[index])
        save(notes, "voice-notes")
    }
    private func update(_ id: String, _ apply: (inout VoiceRecording) -> Void) {
        guard let index = recordings.firstIndex(where: { $0.id == id }) else { return }
        apply(&recordings[index])
        saveRecordings()
    }
    private func saveRecordings() { save(recordings, "voice-recordings") }
    /// The notes are a copy of what is on the server, and with all transcripts a large one. Other files are written at once: the queue may never be lost.
    private static let disk = DispatchQueue(label: "com.lectureprocessor.voice-notes", qos: .utility)
    static func finishWriting() { disk.sync {} }
    private func save(_ notes: [VoiceNote], _ name: String) {
        guard !uid.isEmpty else { return }
        let url = ToolsStorage.folder(uid).appending(path: "\(name).json")
        Self.disk.async { try? ToolsStorage.write(notes, to: url) }
    }
    private func save(_ value: some Encodable, _ name: String) {
        guard !uid.isEmpty else { return }
        try? ToolsStorage.write(value, to: ToolsStorage.folder(uid).appending(path: "\(name).json"))
    }
    private func read<T: Decodable>(_ type: T.Type, _ name: String) -> T? { ToolsStorage.read(type, from: ToolsStorage.folder(uid).appending(path: "\(name).json")) }
}
