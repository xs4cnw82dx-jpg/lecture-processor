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
    private(set) var stats: LibraryCardStats?
    private(set) var sources: [Source: String] = [:]
    private(set) var sourceErrors: [Source: APIError] = [:]

    private(set) var highlights: [NotesHighlight] = []
    private(set) var undoStack: [[NotesHighlight]] = []
    private(set) var redoStack: [[NotesHighlight]] = []
    /// Why highlights are not on the server, when that is the case.
    private(set) var highlightNotice: String?

    private var raw: JSONValue = .null
    private var parsedKey = ""
    private var sending: Task<Void, Never>?

    init(packID: String) { self.packID = packID }

    // MARK: Loading

    func load() async {
        LibraryAccount.watch()
        guard let account = LibraryAccount.current else { return }
        if pack == nil, let copy = await LibraryCache.read("pack-\(packID)", account: account), pack == nil {
            await apply(copy.value)
            savedAt = copy.savedAt
        }
        do {
            let answer = try await APIClient.shared.json("GET", LibraryAPI.pack(packID))
            guard LibraryAccount.current == account else { return }
            await apply(answer)
            savedAt = nil
            error = nil
            await LibraryCache.save(answer, "pack-\(packID)", account: account)
            // Studying this pack can then start at once.
            StudyProgressStore.shared.activate()
            SessionPackLoader.keep(answer, in: StudyProgressStore.shared.cache)
            await loadStats()
        } catch {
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
        let next = LibraryPackDetail(value)
        let key = NotesHighlights.baseKey(packID: packID, notes: next.notes) + (next.audioSections.isEmpty ? "" : ":audio")
        if key != parsedKey {
            document = await Self.parse(next.notes, audioSections: !next.audioSections.isEmpty)
            parsedKey = key
            undoStack = []
            redoStack = []
        }
        raw = value
        pack = next
        restoreHighlights(next)
    }

    @concurrent nonisolated static func parse(_ notes: String, audioSections: Bool) async -> NotesDocument { NotesDocument(notes, audioSections: audioSections) }

    private func loadStats() async {
        guard let pack, !pack.cards.isEmpty else { stats = nil; return }
        guard let answer = try? await APIClient.shared.json("GET", "/api/study-progress/packs/\(packID.pathEscaped)") else { return }
        let zone = TimeZone(identifier: answer.timezone.string) ?? .current
        stats = LibraryCardStats(states: answer.card_states[packID], total: pack.cards.count, today: Format.dayKey(.now, timeZone: zone))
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

    // MARK: Highlights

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
        guard let payload = LibraryOutbox.pending(packID) else { return }
        do {
            // Not cancelled together with the screen: leaving it right after a change must still save.
            try await Task { try await LibraryOutbox.send(packID) }.value
            highlightNotice = nil
            raw["notes_highlights"] = payload.ranges.isEmpty ? .null : payload.json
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
                Export(title: loc("Annotated notes"), detail: loc("PDF with your highlights"), icon: "highlighter", path: "export-annotated-pdf", fileName: "\(name) - Annotated.pdf", isAnnotated: true),
            ]))
        }
        groups.append((loc("Complete pack"), [
            Export(title: loc("PDF with answers"), detail: loc("Notes, flashcards and questions"), icon: "doc.text.fill", path: "export-pdf", query: ["include_answers": "1"], fileName: "\(name).pdf"),
            Export(title: loc("PDF without answers"), detail: loc("To print and practise"), icon: "doc.text", path: "export-pdf", query: ["include_answers": "0"], fileName: "\(name) - No answers.pdf"),
        ]))
        var lists: [Export] = []
        if !pack.cards.isEmpty { lists.append(Export(title: loc("Flashcards"), detail: loc("CSV with questions and answers"), icon: "tablecells", path: "export-flashcards-csv", query: ["type": "flashcards"], fileName: "\(name) - Flashcards.csv")) }
        if !pack.questions.isEmpty { lists.append(Export(title: loc("Practice test"), detail: loc("CSV with options and explanations"), icon: "tablecells", path: "export-flashcards-csv", query: ["type": "test"], fileName: "\(name) - Practice test.csv")) }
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
