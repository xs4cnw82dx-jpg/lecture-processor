import Foundation
import Observation
import SwiftUI

nonisolated struct DraftCard: Identifiable, Codable, Hashable, Sendable {
    var id = UUID()
    var front = ""
    var back = ""
    var imageIDs: [String] = []
    /// Position in the saved pack. Learning progress is stored per position, and `PackMove` takes it along.
    var origin: Int?
    var isComplete: Bool { !front.trimmed.isEmpty && !back.trimmed.isEmpty }
    var isBlank: Bool { front.trimmed.isEmpty && back.trimmed.isEmpty && imageIDs.isEmpty }
    /// The server would keep the same.
    func isSame(as other: DraftCard) -> Bool { front.isSame(as: other.front) && back.isSame(as: other.back) && imageIDs == other.imageIDs }
    var json: JSONValue {
        var value: JSONValue = ["front": .string(front.trimmed), "back": .string(back.trimmed)]
        if !imageIDs.isEmpty { value["image_ids"] = JSONValue(imageIDs) }
        return value
    }
}

nonisolated struct DraftQuestion: Identifiable, Codable, Hashable, Sendable {
    var id = UUID()
    var question = ""
    var options = ["", "", "", ""]
    var correct = 0
    var explanation = ""
    var origin: Int?
    var isBlank: Bool { question.trimmed.isEmpty && options.allSatisfy(\.trimmed.isEmpty) && explanation.trimmed.isEmpty }
    /// The server would keep the same.
    func isSame(as other: DraftQuestion) -> Bool {
        question.isSame(as: other.question) && options.count == other.options.count && zip(options, other.options).allSatisfy { $0.isSame(as: $1) } && options[correct].isSame(as: other.options[other.correct]) && explanation.isSame(as: other.explanation)
    }
    /// Why the server would leave this question out.
    var problem: String? {
        if question.trimmed.isEmpty { return loc("Write a question.") }
        if options.contains(where: \.trimmed.isEmpty) { return loc("Fill in all four options.") }
        if Set(options.map(\.trimmed)).count < 4 { return loc("Make the four options different.") }
        return nil
    }
    var json: JSONValue {
        ["question": .string(question.trimmed), "options": JSONValue(options.map(\.trimmed)), "answer": .string(options[correct].trimmed), "explanation": .string(explanation.trimmed)]
    }
}

private nonisolated extension String {
    /// Apart from spaces around it. Most texts are equal to the letter, and then nothing has to be cut off.
    func isSame(as other: String) -> Bool { self == other || trimmed == other.trimmed }
}

nonisolated enum PackField: String, CaseIterable, Codable, Sendable {
    case title, folder = "folder_id", course, subject, semester, block, notes = "notes_markdown", cards = "flashcards", questions = "test_questions"
    /// These fields are covered by `content_revision`.
    var isContent: Bool { [.notes, .cards, .questions].contains(self) }
    var label: String {
        switch self {
        case .title: loc("Title")
        case .folder: loc("Folder")
        case .course: loc("Course")
        case .subject: loc("Subject")
        case .semester: loc("Semester")
        case .block: loc("Block")
        case .notes: loc("Notes")
        case .cards: loc("Flashcards")
        case .questions: loc("Practice questions")
        }
    }
}

/// Everything that can be edited in a pack.
nonisolated struct PackContent: Codable, Hashable, Sendable {
    var title = "", folderID = "", course = "", subject = "", semester = "", block = "", notes = ""
    var cards: [DraftCard] = []
    var questions: [DraftQuestion] = []

    init() {}
    init(_ pack: LibraryPackDetail) {
        title = pack.summary.title
        folderID = pack.summary.folderID
        course = pack.summary.course
        subject = pack.summary.subject
        semester = pack.summary.semester
        block = pack.summary.block
        notes = pack.notes
        cards = pack.cards.enumerated().map { DraftCard(front: $1.front, back: $1.back, imageIDs: $1.imageIDs, origin: $0) }
        questions = pack.questions.enumerated().map { index, item in
            DraftQuestion(question: item.question, options: Array((item.options + ["", "", "", ""]).prefix(4)), correct: item.options.prefix(4).firstIndex(of: item.answer) ?? 0, explanation: item.explanation, origin: index)
        }
    }

    func value(_ field: PackField) -> JSONValue {
        switch field {
        case .title: .string(title.trimmed)
        case .folder: .string(folderID)
        case .course: .string(course.trimmed)
        case .subject: .string(subject.trimmed)
        case .semester: .string(semester.trimmed)
        case .block: .string(block.trimmed)
        case .notes: .string(notes)
        case .cards: .array(cards.filter { !$0.isBlank }.map(\.json))
        case .questions: .array(questions.filter { !$0.isBlank }.map(\.json))
        }
    }

    mutating func take(_ field: PackField, from other: PackContent) {
        switch field {
        case .title: title = other.title
        case .folder: folderID = other.folderID
        case .course: course = other.course
        case .subject: subject = other.subject
        case .semester: semester = other.semester
        case .block: block = other.block
        case .notes: notes = other.notes
        case .cards: cards = other.cards
        case .questions: questions = other.questions
        }
    }

    func changes(from other: PackContent) -> [PackField] { PackField.allCases.filter { isChanged($0, from: other) } }

    /// The same as comparing `value(_:)`, without making JSON of every item. This runs after each letter.
    func isChanged(_ field: PackField, from other: PackContent) -> Bool {
        func differs<Item>(_ mine: [Item], _ theirs: [Item], _ isBlank: (Item) -> Bool, _ isSame: (Item, Item) -> Bool) -> Bool {
            var (left, right) = (mine.startIndex, theirs.startIndex)
            while true {
                // Almost always the items at the same place are the same. Only where they are not, empty ones have to be skipped.
                if left < mine.count, right < theirs.count, isSame(mine[left], theirs[right]) { left += 1; right += 1; continue }
                if left < mine.count, isBlank(mine[left]) { left += 1; continue }
                if right < theirs.count, isBlank(theirs[right]) { right += 1; continue }
                return left < mine.count || right < theirs.count
            }
        }
        return switch field {
        case .title: !title.isSame(as: other.title)
        case .folder: folderID != other.folderID
        case .course: !course.isSame(as: other.course)
        case .subject: !subject.isSame(as: other.subject)
        case .semester: !semester.isSame(as: other.semester)
        case .block: !block.isSame(as: other.block)
        case .notes: notes != other.notes
        case .cards: differs(cards, other.cards, \.isBlank) { $0.isSame(as: $1) }
        case .questions: differs(questions, other.questions, \.isBlank) { $0.isSame(as: $1) }
        }
    }

    /// Cards the server removes because an equal one exists.
    var duplicateCards: Int {
        var seen = Set<String>()
        return cards.filter(\.isComplete).count { !seen.insert("\($0.front.trimmed.lowercased())\n\($0.back.trimmed.lowercased())").inserted }
    }

    /// Questions the server removes because another one asks the same, also when the options are different.
    var duplicateQuestions: Int {
        var seen = Set<String>()
        return questions.filter { !$0.isBlank && $0.problem == nil }.count { !seen.insert($0.question.trimmed.lowercased()).inserted }
    }

    /// Finds the saved position of cards and questions again after the saved pack changed. `before` is the version their positions are from.
    mutating func findOrigins(in saved: PackContent, before: PackContent? = nil) {
        func places<Item>(_ mine: [Item], _ theirs: [Item], _ old: [Item], _ origin: (Item) -> Int?, _ texts: [(Item) -> String]) -> [Int?] {
            // What a card was in the saved pack tells more than what it was changed into.
            let known = mine.map { item in origin(item).flatMap { old.indices.contains($0) ? old[$0] : nil } ?? item }
            var found = [Int?](repeating: nil, count: mine.count), used = Set<Int>()
            for text in texts {
                let free = Dictionary(theirs.enumerated().filter { !used.contains($0.offset) }.map { (text($0.element), $0.offset) }, uniquingKeysWith: { first, _ in first })
                for index in mine.indices where found[index] == nil {
                    if let place = free[text(known[index])], used.insert(place).inserted { found[index] = place }
                }
            }
            return found
        }
        // The server rewrites a front such as "ATP", so both are compared as it keeps them.
        for (index, place) in places(cards, saved.cards, before?.cards ?? [], \.origin, [{ Self.savedFront($0.front) + "\n" + $0.back.trimmed }, { Self.savedFront($0.front) }]).enumerated() { cards[index].origin = place }
        for (index, place) in places(questions, saved.questions, before?.questions ?? [], \.origin, [{ $0.question.trimmed }]).enumerated() { questions[index].origin = place }
    }

    /// The website's page stops responding on an empty list item or heading that ends in one space.
    static func safeNotes(_ notes: String) -> String {
        notes.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n").map { line in
            // Few lines are that short, and the pattern takes longer than all the rest.
            guard line.utf8.count < 40, line.last?.isWhitespace == true else { return line }
            return line.wholeMatch(of: /(\s*(?:#{1,6}|[-*+]|\d+[.)]))\s/).map { String($0.1) } ?? line
        }.joined(separator: "\n")
    }

    /// How the server rewrites the front of a card (study_generation.normalize_flashcard_front).
    static func savedFront(_ raw: String) -> String {
        let front = raw.trimmed
        if front.isEmpty || front.hasSuffix("?") { return front }
        var text = front.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        func question() -> String { String(text.reversed().drop { ".!".contains($0) }.reversed()) + "?" }
        let lower = text.lowercased()
        if ["what ", "which ", "who ", "when ", "where ", "why ", "how ", "list ", "name ", "identify ", "describe ", "define ", "explain ", "give "].contains(where: lower.hasPrefix) { return question() }
        if let match = text.wholeMatch(of: /(?i)(?:the|a|an)\s+(.+)/) { text = String(match.1).trimmed }
        let isList = lower.firstMatch(of: /\b(?:components|parts|steps|stages|types|examples|causes|effects|symptoms|features)\b/) != nil
        return (isList ? "List all " : "What is ") + question()
    }
}

/// Fields that changed on the website and in the app at the same time.
struct PackConflict: Identifiable {
    var id = UUID()
    var saved: PackContent
    var mine: PackContent
    var fields: [PackField]
    var revision: String
}

/// The state of the editor. Unsaved work is on disk within half a second, so it survives leaving the app.
@Observable
final class PackDraft {
    private nonisolated struct Stored: Codable, Sendable {
        var baseline: PackContent
        var content: PackContent
        var revision: String
        var savedAt: Date
        /// The notes are finished and go to the server without the editor. Older drafts do not have this.
        var sendsNotes: Bool?
    }

    let packID: String?
    var content = PackContent() { didSet { if loaded, content != oldValue { compare(); keep() } } }
    private(set) var baseline = PackContent() { didSet { compare() } }
    private(set) var loaded = false { didSet { compare() } }
    /// Something is not saved yet. It is kept, because several buttons ask for it at every redraw.
    private(set) var isDirty = false
    private func compare() {
        let next = loaded && !content.changes(from: baseline).isEmpty
        if next != isDirty { isDirty = next }
    }
    private(set) var error: APIError?
    private(set) var restoredAt: Date?
    private(set) var picturesEnabled = false
    private(set) var isOffline = false
    /// False when the device could not store the draft.
    private(set) var isKept = true
    /// Set while finished notes wait for the server.
    private(set) var sendsNotes = false
    var conflict: PackConflict?

    private var revision = ""
    private var saved: LibraryPackDetail?
    private var keeping: Task<Void, Never>?
    private var draftName: String { "pack-\(packID ?? "new")" }

    init(packID: String?) { self.packID = packID }

    // MARK: Loading

    func load(folderID: String) async {
        guard !loaded, let account = LibraryAccount.current else { return }
        if let packID {
            do { use(LibraryPackDetail(try await APIClient.shared.json("GET", LibraryAPI.pack(packID)))) } catch {
                let failure = APIError.from(error)
                if failure.code == "cancelled" { return }
                // Editing goes on without a connection; saving waits until there is one.
                guard ![403, 404].contains(failure.status), let copy = await LibraryCache.read("pack-\(packID)", account: account) else { self.error = failure; return }
                use(LibraryPackDetail(copy.value))
                isOffline = true
            }
        } else { baseline.folderID = folderID }
        restore(folderID: folderID, account: account)
    }

    /// Starts from the pack that is on screen, so writing does not wait for the server. When that pack is old, saving finds out.
    func start(from pack: LibraryPackDetail, isCopy: Bool) {
        guard !loaded, let account = LibraryAccount.current else { return }
        use(pack)
        isOffline = isCopy
        restore(folderID: "", account: account)
    }

    private func restore(folderID: String, account: String) {
        content = baseline
        error = nil
        if let draft: Stored = LibraryCache.draft(draftName, account: account) {
            let fresh = baseline, freshRevision = revision
            content = draft.content
            baseline = draft.baseline
            revision = draft.revision
            sendsNotes = draft.sendsNotes ?? false
            if packID == nil { if content.folderID == baseline.folderID { content.folderID = folderID }; baseline = PackContent(); baseline.folderID = folderID } else if !isOffline { rebase(onto: fresh, revision: freshRevision) }
            if conflict != nil || !content.changes(from: baseline).isEmpty { restoredAt = draft.savedAt } else { LibraryCache.removeDraft(draftName, account: account) }
        }
        loaded = true
    }

    private func use(_ pack: LibraryPackDetail) {
        saved = pack
        baseline = PackContent(pack)
        revision = pack.revision
        picturesEnabled = pack.picturesEnabled
    }

    /// Puts the edits on top of a newer saved version. Fields that only one side changed merge by themselves.
    private func rebase(onto server: PackContent, revision next: String) {
        var merged = server, conflicts: [PackField] = [], content = content
        // Only of what comes from here: the lists of the server already have its places.
        if server.value(.cards) != baseline.value(.cards) || server.value(.questions) != baseline.value(.questions) { content.findOrigins(in: server, before: baseline) }
        for field in PackField.allCases {
            let mine = content.value(field), base = baseline.value(field), theirs = server.value(field)
            guard mine != base, mine != theirs else { continue }
            merged.take(field, from: content)
            if theirs != base { conflicts.append(field) }
        }
        if conflicts.isEmpty {
            baseline = server
            revision = next
            self.content = merged
        } else { conflict = PackConflict(saved: server, mine: merged, fields: conflicts, revision: next) }
    }

    func resolve(_ conflict: PackConflict, keepingMine fields: Set<PackField>) {
        var result = conflict.mine
        for field in conflict.fields where !fields.contains(field) { result.take(field, from: conflict.saved) }
        baseline = conflict.saved
        revision = conflict.revision
        self.conflict = nil
        content = result
        keep()
    }

    // MARK: The draft on this device

    private func keep() {
        keeping?.cancel()
        keeping = Task {
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled, loaded, let account = LibraryAccount.current else { return }
            guard isDirty else { return keepNow() }
            let isStored = await LibraryCache.saveDraftLater(stored, draftName, account: account)
            if isStored != isKept { isKept = isStored }
        }
    }
    private var stored: Stored { Stored(baseline: baseline, content: content, revision: revision, savedAt: .now, sendsNotes: sendsNotes) }

    func keepNow() {
        keeping?.cancel()
        guard loaded, let account = LibraryAccount.current else { return }
        if isDirty { isKept = LibraryCache.saveDraft(stored, draftName, account: account) } else { LibraryCache.removeDraft(draftName, account: account); isKept = true }
    }

    // MARK: Notes that send themselves

    /// Packs whose notes are being written now. Those are not sent halfway a sentence.
    private static var written: Set<String> = []

    /// From the first word on the notes are kept, and sent later when the app closes before the user is done.
    func beginNotes() {
        sendsNotes = true
        if let packID { Self.written.insert(packID) }
    }
    /// The user is done writing. The notes stay on this device until the server has them.
    func finishNotes() {
        if let packID { Self.written.remove(packID) }
        content.notes = PackContent.safeNotes(content.notes)
        // Writing can go on while two versions wait for a choice.
        conflict?.mine.notes = content.notes
        sendsNotes = content.notes != baseline.notes
        keepNow()
    }
    static func hasWaitingNotes(_ packID: String, account: String) -> Bool {
        !written.contains(packID) && (LibraryCache.draft("pack-\(packID)", account: account) as Stored?)?.sendsNotes == true
    }
    /// Sends notes that were written without a connection. A clash with a newer version waits until the pack is opened.
    static func sendWaitingNotes(account: String) async {
        for name in LibraryCache.drafts("pack-", account: account) {
            let id = String(name.dropFirst("pack-".count))
            guard hasWaitingNotes(id, account: account) else { continue }
            let draft = PackDraft(packID: id)
            await draft.load(folderID: "")
            if draft.loaded, !draft.isOffline, draft.conflict == nil { _ = try? await draft.save(only: [.notes]) }
        }
    }

    func discard() {
        keeping?.cancel()
        content = baseline
        keeping?.cancel()
        restoredAt = nil
        sendsNotes = false
        if let account = LibraryAccount.current { LibraryCache.removeDraft(draftName, account: account) }
    }

    // MARK: Saving

    var incompleteCards: Int { content.cards.count { !$0.isBlank && !$0.isComplete } }
    var incompleteQuestions: Int { content.questions.count { !$0.isBlank && $0.problem != nil } }
    var duplicateCards: Int { content.duplicateCards }
    var duplicateQuestions: Int { content.duplicateQuestions }

    func removeIncomplete() {
        content.cards.removeAll { !$0.isComplete }
        content.questions.removeAll { $0.problem != nil }
    }

    /// Saves the pack, or some of its fields, and returns its id. Nil when the user has to choose between two versions first.
    func save(only fields: Set<PackField>? = nil) async throws -> String? {
        guard let account = LibraryAccount.current else { throw APIError(message: loc("Please sign in again.")) }
        guard let packID else { return try await create(account) }
        // A second round follows when the saved pack changed in the meantime.
        for _ in 0..<3 {
            let changed = content.changes(from: baseline).filter { fields?.contains($0) ?? true }
            guard !changed.isEmpty else {
                if fields == nil { discard() } else { sendsNotes = false; keepNow() }
                return packID
            }
            // The places of an earlier change that is not finished count first.
            if PackProgress.isWaiting(packID, account: account), changed.contains(.cards) || changed.contains(.questions) {
                guard await PackProgress.settle(packID, try await APIClient.shared.json("GET", LibraryAPI.pack(packID)), account: account) else { throw APIError.offline }
            }
            var body: JSONValue = [:]
            for field in changed { body[field.rawValue] = field == .notes ? .string(PackContent.safeNotes(content.notes)) : content.value(field) }
            if changed.contains(where: \.isContent), !revision.isEmpty { body["base_content_revision"] = .string(revision) }
            let sent = content
            PackProgress.willSend(packID, revision.isEmpty ? nil : PackMove(from: baseline, to: sent, changed: changed), account: account)
            do {
                let answer = try await APIClient.shared.json("PATCH", LibraryAPI.pack(packID), body: body, timeout: 120)
                revision = answer.content_revision.stringOrNil ?? revision
                PackProgress.sent(packID, account: account)
            } catch let error as APIError where error.isConflict && error.code == "content_revision_conflict" {
                PackProgress.sent(packID, arrived: false, account: account)
                let latest = LibraryPackDetail(try await APIClient.shared.json("GET", LibraryAPI.pack(packID)))
                saved = latest
                rebase(onto: PackContent(latest), revision: latest.revision)
                if conflict != nil { keepNow(); return nil }
                continue
            } catch {
                PackProgress.sent(packID, account: account)
                throw error
            }
            await finish(packID, sent: sent, changed: changed, account: account)
            return packID
        }
        throw APIError(message: loc("This pack keeps changing somewhere else. Close it there and save again."))
    }

    private func create(_ account: String) async throws -> String {
        var body: JSONValue = [:]
        for field in PackField.allCases { body[field.rawValue] = content.value(field) }
        body["notes_markdown"] = .string(PackContent.safeNotes(content.notes))
        if content.title.trimmed.isEmpty { body["title"] = .string(loc("Untitled pack")) }
        let answer = try await APIClient.shared.json("POST", "/api/study-packs", body: body, timeout: 120)
        guard let id = answer.study_pack_id.stringOrNil else { throw APIError(message: loc("The server sent an invalid answer.")) }
        // Closing the editor keeps the draft once more, so nothing may count as unsaved any longer.
        baseline = content
        keepNow()
        await LibraryStore.shared.reload()
        return id
    }

    /// The pack is saved. What follows keeps highlights in place and may fail without losing the edit.
    private func finish(_ packID: String, sent: PackContent, changed: [PackField], account: String) async {
        let before = saved
        for field in changed { baseline.take(field, from: sent) }
        baseline.takeOrigins(from: sent, changed)
        content.takeOrigins(from: sent, changed)
        if content.notes == baseline.notes { sendsNotes = false }
        restoredAt = nil
        keepNow()
        guard let answer = try? await APIClient.shared.json("GET", LibraryAPI.pack(packID)) else { return }
        let after = LibraryPackDetail(answer), fresh = PackContent(after)
        await PackProgress.settle(packID, answer, account: account)
        if let before, changed.contains(.notes) { await moveHighlights(from: before, to: after) }
        // What was typed during the request, and fields that were not part of it, stay.
        var next = fresh
        let kept = content.changes(from: baseline)
        for field in kept { next.take(field, from: content) }
        // The server leaves out what has no text on both sides. In a draft it is still being written.
        if !kept.contains(.cards) { next.cards += content.cards.filter { !$0.isBlank && !$0.isComplete } }
        if !kept.contains(.questions) { next.questions += content.questions.filter { !$0.isBlank && $0.problem != nil } }
        use(after)
        content = next
        keepNow()
        await LibraryCache.save(answer, "pack-\(packID)", account: account)
        LibraryStore.shared.replace(after.summary)
    }

    private func moveHighlights(from old: LibraryPackDetail, to new: LibraryPackDetail) async {
        let pending = LibraryOutbox.pending(new.id)
        // Made on the new notes, before the server had them.
        if let pending, NotesHighlights.isCompatible(pending.baseKey, packID: new.id, notes: new.notes) { try? await LibraryOutbox.send(new.id); return }
        guard let marks = [pending, new.highlights].compactMap({ $0 }).filter({ NotesHighlights.isCompatible($0.baseKey, packID: old.id, notes: old.notes) }).max(by: { $0.updatedAt < $1.updatedAt }), !marks.ranges.isEmpty else { return }
        let before = await PackModel.parse(old.notes, audioSections: !old.audioSections.isEmpty), after = await PackModel.parse(new.notes, audioSections: !new.audioSections.isEmpty)
        let moved = NotesHighlights.moved(NotesHighlights.normalized(marks.ranges), from: before, to: after)
        LibraryOutbox.store(NotesHighlights(baseKey: NotesHighlights.baseKey(packID: new.id, notes: new.notes), ranges: moved, updatedAt: Date.now.timeIntervalSince1970), packID: new.id)
        try? await LibraryOutbox.send(new.id)
    }
}

extension View {
    /// The last letters too, when another app comes in front or the app quits. While typing, a draft is written half a second later.
    func keeps(_ draft: PackDraft) -> some View {
        onReceive(NotificationCenter.default.publisher(for: Platform.willResignActive)) { _ in draft.keepNow() }
            .onReceive(NotificationCenter.default.publisher(for: Platform.willQuit)) { _ in draft.keepNow() }
    }
}
