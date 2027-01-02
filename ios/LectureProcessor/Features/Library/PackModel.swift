import Foundation
import Observation

/// One opened study pack: its content, highlights, audio and progress.
@Observable
final class PackModel {
    enum Source: String, Hashable { case slides, transcript }

    let packID: String
    private(set) var pack: LibraryPackDetail?
    private(set) var document = NotesDocument("")
    private(set) var error: APIError?
    /// Set while the pack on screen comes from this device.
    private(set) var savedAt: Date?
    /// False until this device or the server told what was studied.
    private var knowsProgress = false
    /// Counted from the same progress as a study session, so it is right as soon as a session ends, also offline.
    var stats: LibraryCardStats? {
        let store = StudyProgressStore.shared
        guard knowsProgress, let pack, !pack.cards.isEmpty else { return nil }
        return LibraryCardStats(states: store.states[packID] ?? [:], total: pack.cards.count, today: store.today)
    }
    private(set) var sources: [Source: String] = [:]
    private(set) var sourceErrors: [Source: APIError] = [:]

    private(set) var highlights: [NotesHighlight] = []
    private(set) var undoStack: [[NotesHighlight]] = []
    private(set) var redoStack: [[NotesHighlight]] = []
    /// Why highlights are not on the server, when that is the case.
    private(set) var highlightNotice: String?

    /// Finished notes that the server does not have yet.
    enum NotesState: Equatable { case saved, saving, waiting, failed(String), clash }
    private(set) var notesState = NotesState.saved
    private(set) var notesDraft: PackDraft?

    private var raw: JSONValue = .null
    /// When the pack on screen came from the server.
    private var loadedAt = Date.distantPast
    /// The pack as the server sent it a moment ago, for the editor. Nil when it can be older than what the server has.
    var recent: LibraryPackDetail? { notesDraft == nil && savedAt == nil && -loadedAt.timeIntervalSinceNow < 60 ? LibraryPackDetail(raw) : nil }
    private var parsedKey = ""
    private var sending: Task<Void, Never>?

    init(packID: String) { self.packID = packID }

    // MARK: Loading

    func load() async {
        LibraryAccount.watch()
        guard let account = LibraryAccount.current else { return }
        // The pack editor works on the same draft, so what is on disk counts.
        if notesState != .saving, notesDraft?.isKept == true { notesDraft = nil; notesState = .saved }
        let progress = Task { await loadProgress() }
        if pack == nil, let copy = await LibraryCache.read("pack-\(packID)", account: account), pack == nil {
            savedAt = copy.savedAt
            await apply(copy.value)
        }
        loadedAt = .distantPast
        do {
            let asked = Date.now
            var answer = try await APIClient.shared.json("GET", LibraryAPI.pack(packID))
            guard LibraryAccount.current == account else { return }
            LibraryOutbox.update(&answer, packID: packID, askedAt: asked)
            savedAt = nil
            await apply(answer)
            await PackProgress.settle(packID, answer, askedAt: asked, account: account)
            error = nil
            loadedAt = .now
            await LibraryCache.save(answer, "pack-\(packID)", account: account)
            // Studying this pack can then start at once.
            SessionPackLoader.keep(answer, in: StudyProgressStore.shared.cache)
            await progress.value
            if notesDraft != nil { await sendNotes() }
        } catch {
            // Notes that wait here keep their place and their banner.
            if pack != nil { await apply(raw) }
            let error = APIError.from(error)
            if error.code == "cancelled" { return }
            if [403, 404].contains(error.status) {
                pack = nil
                LibraryCache.remove("pack-\(packID)", account: account)
            }
            self.error = error
        }
    }

    private func apply(_ value: JSONValue) async {
        raw = value
        // Notes that were written here and did not reach the server show as well.
        if notesDraft == nil, let account = LibraryAccount.current, PackDraft.hasWaitingNotes(packID, account: account) {
            let draft = PackDraft(packID: packID)
            draft.start(from: LibraryPackDetail(value), isCopy: savedAt != nil)
            if draft.sendsNotes { notesDraft = draft; notesState = draft.conflict == nil ? .waiting : .clash }
        }
        await show()
    }

    private func show() async {
        var next = LibraryPackDetail(raw)
        if let notesDraft, notesDraft.sendsNotes { next.notes = notesDraft.content.notes }
        let key = NotesHighlights.baseKey(packID: packID, notes: next.notes) + (next.audioSections.isEmpty ? "" : ":audio")
        if key != parsedKey {
            document = await Self.parse(next.notes, audioSections: !next.audioSections.isEmpty)
            parsedKey = key
            undoStack = []
            redoStack = []
        }
        pack = next
        restoreHighlights(next)
    }

    @concurrent nonisolated static func parse(_ notes: String, audioSections: Bool) async -> NotesDocument { NotesDocument(notes, audioSections: audioSections) }

    private func loadProgress() async {
        let store = StudyProgressStore.shared
        store.prepare(packID)
        if store.states[packID]?.isEmpty == false { knowsProgress = true }
        if await store.refresh(packID) { knowsProgress = true }
    }

    /// The text the notes were made from. The server only offers it as an export.
    func loadSource(_ source: Source) async {
        guard sources[source] == nil else { return }
        sourceErrors[source] = nil
        do {
            let data = try await APIClient.shared.send("GET", LibraryAPI.pack(packID, "export-source"), query: ["type": source.rawValue, "format": "md"]).data
            sources[source] = String(decoding: data, as: UTF8.self)
        } catch { if !APIError.isCancellation(error) { sourceErrors[source] = .from(error) } }
    }

    // MARK: Writing notes

    /// The notes for writing. Every word is kept on this device from the first key on.
    func startWriting() -> PackDraft? {
        guard pack != nil else { return nil }
        let draft = notesDraft ?? PackDraft(packID: packID)
        // Not the pack on screen: that one can show notes that the server does not have yet, and then they would seem to be saved.
        draft.start(from: LibraryPackDetail(raw), isCopy: savedAt != nil)
        guard draft.loaded else { return nil }
        draft.beginNotes()
        return draft
    }

    /// Shows what was written at once and sends it. Without a connection it is sent later.
    func finishWriting(_ draft: PackDraft) async {
        let before = document, marks = highlights
        draft.finishNotes()
        notesDraft = draft.sendsNotes ? draft : nil
        await show()
        if draft.sendsNotes, !marks.isEmpty, let pack {
            let moved = NotesHighlights.moved(marks, from: before, to: document)
            LibraryOutbox.store(NotesHighlights(baseKey: NotesHighlights.baseKey(packID: packID, notes: pack.notes), ranges: moved, updatedAt: Date.now.timeIntervalSince1970), packID: packID)
            highlights = moved
        }
        await sendNotes()
    }

    func sendNotes() async {
        guard let draft = notesDraft, notesState != .saving else { return }
        guard draft.conflict == nil else { notesState = .clash; return }
        notesState = .saving
        do {
            // Not cancelled together with the screen: leaving it right after writing must still save.
            guard try await Task(operation: { try await draft.save(only: [.notes]) }).value != nil else { notesState = .clash; return }
            notesDraft = nil
            notesState = .saved
            await load()
        } catch {
            let error = APIError.from(error)
            notesState = error.isOffline || error.code == "cancelled" ? .waiting : .failed(error.message)
        }
    }

    /// Both versions changed, and the user chose per part which one stays.
    func resolve(_ conflict: PackConflict, keepingMine fields: Set<PackField>) async {
        guard let draft = notesDraft else { return }
        draft.resolve(conflict, keepingMine: fields)
        draft.finishNotes()
        notesState = .waiting
        await show()
        await sendNotes()
    }

    // MARK: Highlights

    /// Gives a selection a colour, or no colour.
    func mark(_ pick: NotesPick, _ color: NotesHighlightColor?) { change(to: NotesHighlights.changed(highlights, pick, color)) }

    private func restoreHighlights(_ pack: LibraryPackDetail) {
        func usable(_ value: NotesHighlights?) -> NotesHighlights? { value.flatMap { NotesHighlights.isCompatible($0.baseKey, packID: packID, notes: pack.notes) ? $0 : nil } }
        let server = usable(pack.highlights), local = usable(LibraryOutbox.pending(packID))
        // The newest version wins, as on the website.
        if let local, local.updatedAt > (server?.updatedAt ?? 0) {
            highlights = NotesHighlights.normalized(local.ranges)
            send(after: 0)
        } else {
            LibraryOutbox.discard(packID)
            highlights = NotesHighlights.normalized(server?.ranges ?? [])
        }
    }

    func paint(_ range: Range<Int>, _ color: NotesHighlightColor?) { change(to: NotesHighlights.painted(highlights, range, color)) }

    func region(at offset: Int) -> Range<Int>? { NotesHighlights.region(highlights, at: offset, in: document.text) }

    func clearHighlights() { change(to: []) }

    func undo() {
        guard let previous = undoStack.popLast() else { return }
        redoStack.append(highlights)
        store(previous)
    }
    func redo() {
        guard let next = redoStack.popLast() else { return }
        undoStack.append(highlights)
        store(next)
    }

    private func change(to next: [NotesHighlight]) {
        guard next != highlights else { return }
        guard next.count <= NotesHighlights.maxRanges, (next.last?.end ?? 0) <= NotesHighlights.maxOffset else {
            Toasts.shared.show(loc("This pack has the maximum number of highlights."), error: true)
            return
        }
        undoStack = undoStack.suffix(49) + [highlights]
        redoStack = []
        store(next)
    }

    private func store(_ next: [NotesHighlight]) {
        guard let pack else { return }
        highlights = next
        let payload = NotesHighlights(baseKey: NotesHighlights.baseKey(packID: packID, notes: pack.notes), ranges: next, updatedAt: Date.now.timeIntervalSince1970)
        if !LibraryOutbox.store(payload, packID: packID) { highlightNotice = loc("Highlights could not be saved on this device. Keep this screen open until they are synced.") }
        send(after: 450)
    }

    private func send(after milliseconds: Int) {
        sending?.cancel()
        sending = Task {
            if milliseconds > 0 { try? await Task.sleep(for: .milliseconds(milliseconds)) }
            if !Task.isCancelled { await sendHighlights() }
        }
    }

    func sendHighlights() async {
        // They belong to the new notes, so those go first.
        guard notesDraft == nil else { return }
        guard LibraryOutbox.pending(packID) != nil else { return }
        do {
            // Not cancelled together with the screen: leaving it right after a change must still save.
            try await Task { try await LibraryOutbox.send(packID) }.value
            highlightNotice = nil
            LibraryOutbox.update(&raw, packID: packID)
            if let account = LibraryAccount.current { await LibraryCache.save(raw, "pack-\(packID)", account: account) }
        } catch {
            let error = APIError.from(error)
            if error.code == "cancelled" { return }
            highlightNotice = [400, 403, 404].contains(error.status) ? loc("These highlights could not be saved to this pack.") : loc("Highlights are saved on this device and sync when you are online.")
        }
    }

    // MARK: Audio

    /// The server gives a link that works for an hour without a sign-in header.
    func audioURL() async throws -> URL {
        let answer = try await APIClient.shared.json("POST", LibraryAPI.pack(packID, "audio-token"))
        guard let path = answer.stream_url.stringOrNil else { throw APIError(message: loc("Could not prepare audio playback.")) }
        return AppConfig.webURL(path)
    }

    func audioSection(_ index: Int?) -> LibraryPackDetail.Section? { index.flatMap { index in pack?.audioSections.first { $0.index == index } } }

    /// The section that is playing now.
    var activeSection: Int? {
        let player = AudioPlayer.shared
        guard player.sourceID == packID, player.isPlaying || player.currentTime > 0 else { return nil }
        return pack?.audioSections.first { player.currentTime >= $0.start && player.currentTime <= $0.end }?.index
    }

    /// Plays from a moment in the recording, or pauses when `section` is already playing.
    func play(from start: Double, section: Int? = nil) async {
        let player = AudioPlayer.shared
        if let section, activeSection == section, player.isPlaying { player.pause(); return }
        do {
            if player.sourceID != packID || player.error != nil {
                let url = try await audioURL()
                if player.sourceID == packID { player.stop() }
                player.load(url, id: packID, title: pack?.summary.displayTitle ?? "")
                player.seek(to: start)
                player.play()
                // A stream that is still opening can ignore the jump, so it is repeated once the length is known.
                for _ in 0..<200 where player.duration == 0 && player.error == nil && player.sourceID == packID { try await Task.sleep(for: .milliseconds(50)) }
                if player.sourceID == packID, abs(player.currentTime - start) > 1.5 { player.seek(to: start) }
                return
            }
            player.seek(to: start)
            player.play()
        } catch { Toasts.shared.show(error) }
    }

    // MARK: Exports

    struct Export: Identifiable, Hashable {
        var id: String { title }
        var title: String
        var detail: String
        var icon: String
        var path: String
        var query: [String: String] = [:]
        var fileName: String
        var isAnnotated = false
    }

    func exports(_ pack: LibraryPackDetail) -> [(title: String, items: [Export])] {
        let name = pack.summary.displayTitle, hasNotes = !pack.notes.trimmed.isEmpty
        func source(_ type: Source, _ format: String, _ label: String) -> Export {
            Export(title: format == "md" ? loc("\(label), text") : loc("\(label), Word"), detail: format == "md" ? loc("Markdown file") : loc("Word document"),
                   icon: format == "md" ? "doc.plaintext" : "doc.richtext", path: "export-source", query: ["type": type.rawValue, "format": format], fileName: "\(name) - \(label).\(format)")
        }
        var groups: [(String, [Export])] = []
        if hasNotes {
            groups.append((loc("Notes"), [
                Export(title: loc("Notes, Word"), detail: loc("Word document"), icon: "doc.richtext", path: "export-notes", query: ["format": "docx"], fileName: "\(name).docx"),
                Export(title: loc("Notes, text"), detail: loc("Markdown file"), icon: "doc.plaintext", path: "export-notes", query: ["format": "md"], fileName: "\(name).md"),
                Export(title: loc("Annotated notes"), detail: loc("PDF with your highlights"), icon: "highlighter", path: "export-annotated-pdf", fileName: "\(name) - \(loc("Annotated")).pdf", isAnnotated: true),
            ]))
        }
        groups.append((loc("Complete pack"), [
            Export(title: loc("PDF with answers"), detail: loc("Notes, flashcards and questions"), icon: "doc.text.fill", path: "export-pdf", query: ["include_answers": "1"], fileName: "\(name).pdf"),
            Export(title: loc("PDF without answers"), detail: loc("To print and practise"), icon: "doc.text", path: "export-pdf", query: ["include_answers": "0"], fileName: "\(name) - \(loc("No answers")).pdf"),
        ]))
        var lists: [Export] = []
        if !pack.cards.isEmpty { lists.append(Export(title: loc("Flashcards"), detail: loc("CSV with questions and answers"), icon: "tablecells", path: "export-flashcards-csv", query: ["type": "flashcards"], fileName: "\(name) - \(loc("Flashcards")).csv")) }
        if !pack.questions.isEmpty { lists.append(Export(title: loc("Practice test"), detail: loc("CSV with options and explanations"), icon: "tablecells", path: "export-flashcards-csv", query: ["type": "test"], fileName: "\(name) - \(loc("Practice test")).csv")) }
        if !lists.isEmpty { groups.append((loc("Spreadsheet"), lists)) }
        var sources: [Export] = []
        if pack.hasSlidesSource { sources += [source(.slides, "docx", loc("Slide extract")), source(.slides, "md", loc("Slide extract"))] }
        if pack.hasTranscriptSource { sources += [source(.transcript, "docx", pack.summary.kind.transcriptLabel), source(.transcript, "md", pack.summary.kind.transcriptLabel)] }
        if !sources.isEmpty { groups.append((loc("Source"), sources)) }
        if pack.hasAudio { groups.append((loc("Recording"), [Export(title: loc("Audio file"), detail: loc("The recording is temporary. Keep a copy."), icon: "waveform", path: "audio", query: ["download": "1"], fileName: "")])) }
        return groups
    }

    func file(for export: Export) async throws -> URL {
        let path = LibraryAPI.pack(packID, export.path)
        guard export.isAnnotated else { return try await APIClient.shared.download(path, query: export.query, fileName: export.fileName.isEmpty ? nil : export.fileName) }
        let html = document.html(highlights: highlights)
        guard html.count <= 500_000 else { throw APIError(message: loc("These notes are too long for an annotated PDF.")) }
        return try await APIClient.shared.download(path, method: "POST", body: ["title": .string(pack?.summary.displayTitle ?? ""), "annotated_html": .string(html)], fileName: export.fileName)
    }
}
