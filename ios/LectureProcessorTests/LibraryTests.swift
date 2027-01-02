import Foundation
import SwiftUI
import Testing
@testable import LectureProcessor

@Suite("Library notes")
struct LibraryNotesTests {
    typealias H = NotesHighlight

    @Test func textMatchesTheWebsite() {
        let source = "# A\n\nx **bold** y\nnext\n\n- one\n  - two\n\n| a | b |\n|---|---|\n| `x|y` | z \\| q |"
        #expect(NotesDocument(source).text == "A\nx bold ynext\nonetwo\nabx|yz | q")
        // With synced audio the website moves the line breaks behind the section.
        #expect(NotesDocument("# A\n\np\n\n## B\n\nq", audioSections: true).text == "Ap\n\nBq\n")
        #expect(NotesHighlights.baseKey(packID: "p", notes: "abc") == "p:notes:440920331:3")
    }

    @Test func emptyListItemsDoNotHang() {
        #expect(NotesDocument("a\n- \nb\n# \n1. ").blocks.count == 5)
        // What the website's own code makes of it. Highlights count from there.
        #expect(NotesDocument("a\n- \n- b").text == "a\nb" && NotesDocument("a\n- \nb\n# \n1. ").text == "a\n\nb\n\n")
        #expect(PackContent.safeNotes("- a\n- \n# \n1. \n  - \nend ") == "- a\n-\n#\n1.\n  -\nend ")
    }

    @Test func paintingMergesSplitsAndClears() {
        var ranges = NotesHighlights.painted(NotesHighlights.painted([], 5..<10, .yellow), 10..<12, .yellow)
        #expect(ranges == [H(start: 5, end: 12, color: .yellow)])
        ranges = NotesHighlights.painted(ranges, 7..<9, .blue)
        #expect(ranges.map(\.color) == [.yellow, .blue, .yellow])
        #expect(NotesHighlights.painted(ranges, 6..<11, nil) == [H(start: 5, end: 6, color: .yellow), H(start: 11, end: 12, color: .yellow)])
    }

    @Test func highlightsFollowEditedNotes() {
        let marks = [H(start: 0, end: 5, color: .green), H(start: 17, end: 22, color: .blue)]
        #expect(NotesHighlights.moved(marks, from: NotesDocument("Alpha beta gamma delta"), to: NotesDocument("Alpha beta x delta")) == [H(start: 0, end: 5, color: .green), H(start: 13, end: 18, color: .blue)])
        #expect(NotesHighlights.moved([H(start: 6, end: 10, color: .pink)], from: NotesDocument("Alpha beta gamma"), to: NotesDocument("Alpha gamma")).isEmpty)
    }
    /// The highlighted words after an edit, with the letter before them to tell them apart.
    private func follow(_ old: String, _ new: String, _ word: String, _ nth: Int) -> [String] {
        let before = NotesDocument(old), after = NotesDocument(new), text = after.text as NSString
        var range = before.text.startIndex..<before.text.startIndex
        for _ in 0...nth { range = before.text.range(of: word, range: range.upperBound..<before.text.endIndex)! }
        let place = NSRange(range, in: before.text)
        return NotesHighlights.moved([H(start: place.location, end: NSMaxRange(place), color: .yellow)], from: before, to: after).map { text.substring(with: NSRange(location: max(0, $0.start - 2), length: $0.end - max(0, $0.start - 2))) }
    }
    /// A word that is there more often cannot be looked up, so the paragraphs around it have to tell which one it was.
    @Test func highlightsSurviveEditsInSeveralPlaces() {
        let old = "# Pain\nIntro wth a typo.\n\nA load.\n\n- B load\n- C load\n\nEnd of it."
        let new = old.replacingOccurrences(of: "wth", with: "with").replacingOccurrences(of: "End of it.", with: "The end.\n\nOne more load.")
        #expect(follow(old, new, "load", 0) == ["A load"] && follow(old, new, "load", 1) == ["B load"] && follow(old, new, "load", 2) == ["C load"])
        // A paragraph that was moved, words typed inside a highlight, and one that went.
        #expect(follow("A load.\n\nB load.\n\nC load.", "C load.\n\nA load.\n\nB load.", "load", 2) == ["C load"])
        #expect(follow("They fire on load.", "They often fire on load.", "They fire on load", 0) == ["They often fire on load"])
        #expect(follow("A load.\n\nOld load here.", "A load.\n\nBrand new.", "load", 1).isEmpty)
    }

    @Test func displayAndWebsitePositionsRoundTrip() {
        let document = NotesDocument("First line\nsecond\n\n1. one **two**\n2. three")
        let text = NotesText(blocks: document.parts.flatMap(\.blocks)), all = text.string.string as NSString
        for word in ["second", "two", "three"] {
            let web = (document.text as NSString).range(of: word), shown = text.display(web.location..<(web.location + web.length))
            #expect(shown.map(all.substring) == [word])
            #expect(shown.first.flatMap(text.web) == web.location..<(web.location + web.length))
        }
        #expect(text.web(NSRange(location: 0, length: all.length)) == 0..<(document.text as NSString).length)
    }

    @Test(arguments: [("Imported from your export", 2, 9, "Imported from"), ("the body.xlsx here", 6, 1, "body.xlsx"), ("I don’t know.", 4, 1, "don’t"), (" two words ", 0, 6, "two words"), ("blok 1.2 is", 5, 1, "1.2"), ("(half) end.", 2, 2, "half"), ("a, b", 1, 1, ",")])
    func aSelectionBecomesWholeWords(_ item: (String, Int, Int, String)) {
        let text = NotesText(blocks: NotesDocument(item.0.trimmingCharacters(in: .newlines)).blocks), shown = text.string.string as NSString
        let offset = shown.range(of: item.0.trimmed).location == 0 ? item.0.prefix { $0 == " " }.count : 0
        #expect(shown.substring(with: text.words(NSRange(location: max(0, item.1 - offset), length: item.2))) == item.3)
    }
    @Test func wordsStopAtTheEndOfABlock() {
        // On the website two list items follow each other without anything in between.
        let text = NotesText(blocks: NotesDocument("- one\n- two").blocks)
        #expect(text.web(text.words(NSRange(location: 3, length: 1))) == 0..<3)
        #expect(text.web(text.words(NSRange(location: 8, length: 1))) == 3..<6)
        // Bold inside a word does not cut it.
        let bold = NotesText(blocks: NotesDocument("un**believ**able").blocks)
        #expect(bold.web(bold.words(NSRange(location: 4, length: 1))) == 0..<12)
    }
    @Test func anOpenedHighlightMovesWithItsHandles() {
        let marks = [H(start: 0, end: 10, color: .yellow), H(start: 20, end: 25, color: .blue)]
        #expect(NotesHighlights.changed(marks, NotesPick(range: 12..<15), .pink).count == 3)
        // Smaller, larger, another colour, and gone.
        #expect(NotesHighlights.changed(marks, NotesPick(range: 0..<5, region: 0..<10, part: 0..<10), .yellow) == [H(start: 0, end: 5, color: .yellow), marks[1]])
        #expect(NotesHighlights.changed(marks, NotesPick(range: 0..<14, region: 0..<10, part: 0..<10), .green) == [H(start: 0, end: 14, color: .green), marks[1]])
        #expect(NotesHighlights.changed(marks, NotesPick(range: 2..<4, region: 0..<10, part: 0..<10), nil) == [marks[1]])
        // What goes on in the next part of the page keeps its colour, unless the whole highlight gets another one.
        #expect(NotesHighlights.changed(marks, NotesPick(range: 0..<4, region: 0..<10, part: 0..<6), .yellow) == [H(start: 0, end: 4, color: .yellow), H(start: 6, end: 10, color: .yellow), marks[1]])
        #expect(NotesHighlights.changed(marks, NotesPick(range: 0..<6, region: 0..<10, part: 0..<6), .pink) == [H(start: 0, end: 10, color: .pink), marks[1]])
        #expect(NotesHighlights.color(marks, in: 0..<8) == .yellow && NotesHighlights.color(marks, in: 5..<22) == nil && NotesHighlights.color(marks, in: 12..<14) == nil)
    }
}

#if os(iOS)
@Suite("Library reader", .serialized)
struct LibraryReaderTests {
    /// Shows a part in a window and gives its text view.
    private func show(_ source: String, marks: NotesMarks, picker: NotesPicker, paint: @escaping (Range<Int>, NotesHighlightColor?) -> Void) async throws -> (UITextView, UIWindow) {
        let document = NotesDocument(source)
        let host = UIHostingController(rootView: ScrollView { NotesParts(document: document, marks: marks, picker: picker, paint: paint, region: { NotesHighlights.region(marks.highlights, at: $0, in: document.text) }) })
        let window = UIWindow(windowScene: try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene))
        window.rootViewController = host
        window.makeKeyAndVisible()
        for _ in 0..<40 {
            window.layoutIfNeeded()
            if let view = find(in: host.view) { return (view, window) }
            try await Task.sleep(for: .milliseconds(50))
        }
        throw APIError(message: "No text view")
    }
    private func find(in view: UIView) -> UITextView? { view as? UITextView ?? view.subviews.lazy.compactMap(find).first }

    /// Nothing is marked before a colour is chosen, however long the selection rests.
    @Test func aSelectionWaitsForAColour() async throws {
        var painted: [String] = []
        let picker = NotesPicker()
        let (view, window) = try await show("Alpha **beta** gamma\n\n- one\n- two", marks: NotesMarks(highlights: [NotesHighlight(start: 0, end: 5, color: .blue)]), picker: picker) { painted.append("\($0) \($1?.rawValue ?? "-")") }
        defer { window.isHidden = true }
        #expect(view.text == "Alpha beta gamma\n•\tone\n•\ttwo")
        #expect(view.textStorage.attribute(.backgroundColor, at: 2, effectiveRange: nil) != nil && view.textStorage.attribute(.backgroundColor, at: 7, effectiveRange: nil) == nil)
        func select(_ location: Int, _ length: Int) {
            view.selectedRange = NSRange(location: location, length: length)
            view.delegate?.textViewDidChangeSelection?(view)
        }
        select(7, 6)
        try await Task.sleep(for: .milliseconds(1200))
        // Half words are completed.
        #expect(painted.isEmpty && picker.pick == NotesPick(range: 6..<16))
        // Over two list items: the bullets on screen are not part of the website's text.
        select(12, 9)
        #expect(picker.pick == NotesPick(range: 11..<20))
        select(12, 0)
        #expect(picker.pick == nil)
        select(6, 4)
        picker.clear()
        #expect(picker.pick == nil && view.selectedRange.length == 0)
    }

    @Test func tappingAHighlightOpensIt() async throws {
        let picker = NotesPicker(), marks = NotesMarks(highlights: [NotesHighlight(start: 6, end: 10, color: .green)])
        let (view, window) = try await show("Alpha beta gamma", marks: marks, picker: picker) { _, _ in }
        defer { window.isHidden = true }
        let coordinator = try #require(view.delegate as? NotesTextView.Coordinator)
        coordinator.touch(1, in: view)
        try await Task.sleep(for: .milliseconds(100))
        #expect(picker.pick == nil)
        coordinator.touch(7, in: view)
        try await Task.sleep(for: .milliseconds(100))
        #expect(picker.pick == NotesPick(range: 6..<10, region: 6..<10, part: 6..<10))
        #expect(view.selectedRange == NSRange(location: 6, length: 4))
        // Its handles move: the highlight stays the one that was opened.
        view.selectedRange = NSRange(location: 6, length: 7)
        view.delegate?.textViewDidChangeSelection?(view)
        #expect(picker.pick == NotesPick(range: 6..<16, region: 6..<10, part: 6..<10))
    }

    @Test func theMarkerPaintsWordsAndTheEraserClearsHighlights() async throws {
        var painted: [String] = []
        let marked = [NotesHighlight(start: 6, end: 10, color: .green)]
        let (view, window) = try await show("Alpha beta gamma", marks: NotesMarks(highlights: marked, marker: .color(.pink)), picker: NotesPicker()) { painted.append("\($0) \($1?.rawValue ?? "-")") }
        #expect(!view.isSelectable)
        (view.delegate as? NotesTextView.Coordinator)?.touch(2, in: view)
        #expect(painted == ["0..<5 pink"])
        window.isHidden = true
        let (other, second) = try await show("Alpha beta gamma", marks: NotesMarks(highlights: marked, marker: .eraser), picker: NotesPicker()) { painted.append("\($0) \($1?.rawValue ?? "-")") }
        defer { second.isHidden = true }
        let eraser = other.delegate as? NotesTextView.Coordinator
        eraser?.touch(1, in: other)
        eraser?.touch(8, in: other)
        #expect(painted == ["0..<5 pink", "6..<10 -"])
    }
}
#endif

@Suite("Library writing")
struct LibraryWritingTests {
    /// Edits text in which "|" marks the cursor, or both ends of the selection.
    private func edit(_ source: String, _ change: (String, Range<String.Index>) -> NotesEdit?) -> String? {
        let parts = source.components(separatedBy: "|"), text = parts.joined()
        let start = text.index(text.startIndex, offsetBy: parts[0].count), end = parts.count > 2 ? text.index(start, offsetBy: parts[1].count) : start
        guard let result = change(text, start..<end) else { return nil }
        var shown = Array(result.text).map(String.init)
        shown.insert("|", at: result.selection.upperBound)
        if !result.selection.isEmpty { shown.insert("|", at: result.selection.lowerBound) }
        return shown.joined()
    }
    @Test func marksGoOnAndOff() {
        let bold = { (text: String, range: Range<String.Index>) in NotesEdit.wrap("**", in: text, range) }, italic = { (text: String, range: Range<String.Index>) in NotesEdit.wrap("*", in: text, range) }
        #expect(edit("a |word| b", bold) == "a **|word|** b")
        #expect(edit("a **|word|** b", bold) == "a |word| b")
        #expect(edit("a |**word**| b", bold) == "a |word| b")
        #expect(edit("a **|word|** b", italic) == "a ***|word|*** b")
        #expect(edit("a *|word|* b", italic) == "a |word| b")
        #expect(edit("a | b", bold) == "a **|** b")
    }
    @Test func linesGetOneMark() {
        let bullet = { (text: String, range: Range<String.Index>) in NotesEdit.line("- ", in: text, range) }, number = { (text: String, range: Range<String.Index>) in NotesEdit.line("1. ", in: text, range) }
        #expect(edit("x\nab|cd\ny", bullet) == "x\n- ab|cd\ny")
        #expect(edit("- ab|cd", bullet) == "ab|cd")
        #expect(edit("|- abcd", bullet) == "|abcd")
        #expect(edit("## ab|cd", bullet) == "- ab|cd")
        #expect(edit("|one\n\ntwo\n- three|", number) == "1. one\n\n2. two\n3. three|")
        #expect(edit("|1. one\n2. two|", number) == "one\ntwo|")
        #expect(edit("|", bullet) == "- |")
    }
    @Test func returnGoesOnWithAList() {
        func typed(_ source: String) -> String? { edit(source) { NotesEdit.newLine(in: $0, at: $1.lowerBound) } }
        #expect(typed("- one\n|") == "- one\n- |")
        #expect(typed("a\n  * one\n|\nb") == "a\n  * one\n  * |\nb")
        #expect(typed("9. nine\n|") == "9. nine\n10. |")
        #expect(typed("> said\n|") == "> said\n> |")
        // Return on an empty item ends the list.
        #expect(typed("- one\n- \n|") == "- one\n|")
        #expect(typed("one\n|") == nil && typed("-one\n|") == nil && typed("|one") == nil)
    }
    @Test func theEditorOpensAtTheTextOnScreen() {
        let source = "# Load\n\nSame words here.\n\n## Tendon\n\nSame words here.\n\n- **Bold** point"
        let document = NotesDocument(source)
        func line(_ block: Int) -> String? { document.place(of: block, in: source).map { String(source.dropFirst($0).prefix { $0 != "\n" }) } }
        #expect(line(2) == "## Tendon" && line(4) == "- **Bold** point")
        #expect(document.place(of: 1, in: source) == 8 && (document.place(of: 3, in: source) ?? 0) > 30)
    }
}

@Suite("Library navigation")
struct LibraryNavigationTests {
    @Test func aFolderOpensOnceAndIsReturnedTo() {
        let path: [Route] = [.library, .folder("a"), .folder("b"), .pack("p")]
        #expect(LibraryPath.opening(.pack("p"), in: path) == path)
        #expect(LibraryPath.opening(.folder("c"), in: path) == path + [.folder("c")])
        // From a pack to its folder, and along the path at the top of a folder.
        #expect(LibraryPath.up(to: .folder("b"), in: path) == [.library, .folder("a"), .folder("b")])
        #expect(LibraryPath.up(to: .folder("a"), in: path) == [.library, .folder("a")])
        #expect(LibraryPath.up(to: .library, in: path) == [.library])
        // The pack was opened from the study page or from the list of all packs.
        #expect(LibraryPath.up(to: .folder("b"), in: [.pack("p")]) == [.folder("b")])
        #expect(LibraryPath.up(to: .folder("a"), in: [.library, .folder("b")]) == [.library, .folder("a")])
        #expect(LibraryPath.up(to: .library, in: [.folder("b")]) == [.library])
    }
    @Test func aDeletedFolderClosesWithEverythingInIt() {
        let router = Router()
        router.show(.study)
        for route in [Route.library, .folder("a"), .folder("b"), .pack("p")] { router.openOnce(route) }
        router.close(.folder("a"))
        #expect(router.paths[.study] == [.library])
        router.close(.folder("zz"))
        #expect(router.paths[.study] == [.library])
    }
}

@Suite("Library import")
struct LibraryImportTests {
    @Test func readsCardsWithQuotesAndReportsRows() {
        let data = CSVImport("\u{FEFF}Front,Back\n\"a, \"\"b\"\"\",\"line 1\nline 2\"\n\n x , y \nonly\n,z\n", expecting: .questions)
        #expect(data.kind == .cards)
        #expect(data.cards.map(\.front) == ["a, \"b\"", "x"])
        #expect(data.cards[0].back == "line 1\nline 2")
        #expect(data.errors.count == 2)
    }
    @Test func readsQuestionsWithLettersAndSemicolons() {
        let data = CSVImport("question;option a;Option-B;option_c;option_d;answer;explanation\nq;1;2;3;4;b;why\nq2;1;1;3;4;A;\nq3;1;2;3;4;9;", expecting: .cards)
        #expect(data.questions.map(\.correct) == [1])
        #expect(data.errors.count == 2)
    }
    /// The website keeps one question with the same text, so the second one has to be said.
    @Test func reportsAQuestionThatIsThereTwice() {
        let file = CSVImport("question,option_a,option_b,option_c,option_d,answer\nWhat?,1,2,3,4,A\nwhat?,5,6,7,8,B\nWho?,1,2,3,4,C", expecting: .questions)
        #expect(file.questions.map(\.question) == ["What?", "Who?"] && file.errors.count == 1 && file.errors.first?.contains("3") == true)
    }
    /// Excel in Dutch expects semicolons, so the template has them there. What comes back is read either way.
    @Test(arguments: ["nl_NL", "en_US"]) func theTemplateCanBeReadAgain(_ region: String) {
        let locale = Locale(identifier: region), cards = CSVImport(CSVImport.template(.cards).rows.text(locale: locale), expecting: .questions), questions = CSVImport(CSVImport.template(.questions).rows.text(locale: locale), expecting: .cards)
        #expect(cards.kind == .cards && cards.cards.count == 2 && cards.cards[0].front == "Cell membrane" && cards.errors.isEmpty)
        #expect(questions.kind == .questions && questions.questions.map(\.correct) == [1] && questions.errors.isEmpty)
    }
    @Test func rejectsFilesWithoutUsableColumns() {
        #expect(CSVImport("", expecting: .cards).errors.count == 1)
        #expect(CSVImport("front\nx", expecting: .cards).errors.count == 1)
        #expect(CSVImport("front,back\n\"x,y", expecting: .cards).errors.count == 1)
    }
    @Test(arguments: [("ATP", "What is ATP?"), ("The heart", "What is heart?"), ("Name the parts.", "Name the parts?"), ("The steps of gait", "List all steps of gait?"), ("Why not!", "Why not?"), ("Ready?", "Ready?")])
    func frontsAreRewrittenAsOnTheServer(_ item: (String, String)) { #expect(PackContent.savedFront(item.0) == item.1) }
}

/// Runs against ios/Tools/preview_server.py: set LPBaseURL in the app's defaults first.
@Suite("Library on the preview server", .serialized, .enabled(if: UserDefaults.standard.string(forKey: "LPBaseURL") != nil))
struct LibraryServerTests {
    private let api = APIClient.shared
    private func signIn() async throws {
        if !AuthStore.shared.isSignedIn { try await AuthStore.shared.signIn(email: "student@example.edu", password: "preview-only") }
        LibraryAccount.watch()
        LibraryStore.shared.use(account: LibraryAccount.current)
    }
    private func pack(_ id: String) async throws -> LibraryPackDetail { LibraryPackDetail(try await api.json("GET", LibraryAPI.pack(id))) }
    private func make(_ notes: String = "# Title\n\nAlpha beta gamma\n\nLast line", cards: Int = 5) async throws -> String {
        let items: [JSONValue] = (0..<cards).map { ["front": .string("Card \($0)?"), "back": .string("Answer \($0)")] }
        let questions: [JSONValue] = (0..<3).map { ["question": .string("Q\($0)"), "options": ["a", "b", "c", "d"], "answer": "b"] }
        return try await api.json("POST", "/api/study-packs", body: ["title": "Test pack", "notes_markdown": .string(notes), "flashcards": .array(items), "test_questions": .array(questions)]).study_pack_id.string
    }

    @Test func createsAPackFromTheEditor() async throws {
        try await signIn()
        let draft = PackDraft(packID: nil)
        await draft.load(folderID: "")
        draft.discard()
        draft.content.title = "From the phone"
        draft.content.notes = "- one\n- "
        draft.content.cards = [DraftCard(front: "ATP", back: "Energy"), DraftCard()]
        draft.content.questions = [DraftQuestion(question: "Pick", options: ["1", "2", "3", "4"], correct: 2)]
        draft.keepNow()
        // Leaving the app: a new editor finds the draft.
        let again = PackDraft(packID: nil)
        await again.load(folderID: "")
        #expect(again.content.title == "From the phone" && again.restoredAt != nil)
        let id = try #require(try await again.save())
        let saved = try await pack(id)
        #expect(saved.notes == "- one\n-" && saved.cards.map(\.front) == ["What is ATP?"] && saved.questions[0].answer == "3")
        let next = PackDraft(packID: nil)
        await next.load(folderID: "")
        #expect(next.restoredAt == nil && next.content.title.isEmpty)
        try await LibraryStore.shared.delete([id])
        await #expect(throws: APIError.self) { try await pack(id) }
    }

    @Test func mergesChangesOfTwoDevicesAndAsksWhenTheyClash() async throws {
        try await signIn()
        let id = try await make()
        let draft = PackDraft(packID: id)
        await draft.load(folderID: "")
        draft.content.cards[0].back = "Changed on the phone"
        _ = try await api.json("PATCH", LibraryAPI.pack(id), body: ["notes_markdown": "Changed on the website", "title": "Website title"])
        #expect(try await draft.save() == id)
        var saved = try await pack(id)
        #expect(saved.cards[0].back == "Changed on the phone" && saved.notes == "Changed on the website" && saved.summary.title == "Website title")
        // Cards that only changed on the website have its places, and those that only changed here get them.
        draft.content.questions.swapAt(0, 1)
        _ = try await api.json("PATCH", LibraryAPI.pack(id), body: ["flashcards": .array(PackContent(saved).cards.dropFirst().map(\.json))])
        #expect(try await draft.save() == id)
        #expect(draft.content.cards.map(\.origin) == [0, 1, 2, 3] && draft.content.questions.map(\.question) == ["Q1", "Q0", "Q2"])
        _ = try await api.json("PATCH", LibraryAPI.pack(id), body: ["flashcards": .array(PackContent(saved).cards.map(\.json))])
        draft.content.questions.swapAt(0, 1)
        #expect(try await draft.save() == id)

        draft.content.notes = "Phone notes"
        _ = try await api.json("PATCH", LibraryAPI.pack(id), body: ["notes_markdown": "Newer website notes"])
        #expect(try await draft.save() == nil)
        let conflict = try #require(draft.conflict)
        #expect(conflict.fields == [.notes] && conflict.saved.notes == "Newer website notes")
        #expect(try await pack(id).notes == "Newer website notes")
        // The clash survives leaving the app.
        let reopened = PackDraft(packID: id)
        await reopened.load(folderID: "")
        #expect(reopened.conflict?.fields == [.notes])
        reopened.resolve(try #require(reopened.conflict), keepingMine: [.notes])
        #expect(try await reopened.save() == id)
        saved = try await pack(id)
        #expect(saved.notes == "Phone notes" && saved.cards.count == 5)
        try await LibraryStore.shared.delete([id])
    }

    /// How often each card and question was seen, as the website has it.
    private func seen(_ id: String) async throws -> [String: Int] {
        await StudyProgressStore.shared.sync()
        return try await api.json("GET", "/api/study-progress/packs/\(id)").card_states[id].object.mapValues(\.seen.int).filter { $0.value > 0 }
    }
    private func study(_ id: String, _ seen: [String: Int]) async throws {
        _ = try await api.json("PUT", "/api/study-progress", body: ["card_states": .object([id: .object(seen.mapValues { ["seen": JSONValue($0), "correct": JSONValue($0), "wrong": 0, "level": "familiar", "interval_days": 3, "last_review_date": "2026-12-20", "next_review_date": "2026-12-23"] })])])
    }

    /// The alert says that the other cards keep their progress.
    @Test func progressFollowsItsCard() async throws {
        try await signIn()
        let id = try await make(), progress = StudyProgressStore.shared
        try await study(id, ["fc_0": 1, "fc_1": 2, "fc_2": 3, "fc_4": 5, "q_0": 6, "q_2": 7])
        await progress.refresh(id)
        let streak = progress.streak, answers = progress.answeredToday, goal = progress.dailyGoal
        let draft = PackDraft(packID: id)
        await draft.load(folderID: "")
        draft.content.cards.remove(at: 1)
        draft.content.cards.move(fromOffsets: [2], toOffset: 0)
        draft.content.questions.remove(at: 1)
        // The server rewrites this front and leaves out the double.
        draft.content.cards.append(DraftCard(front: "ATP", back: "Energy"))
        draft.content.cards.append(DraftCard(front: "Card 0?", back: "Answer 0"))
        #expect(try await draft.save() == id)
        #expect(try await pack(id).cards.map(\.front) == ["Card 3?", "Card 0?", "Card 2?", "Card 4?", "What is ATP?"])
        #expect(try await seen(id) == ["fc_1": 1, "fc_2": 3, "fc_3": 5, "q_0": 6, "q_1": 7])
        #expect(progress.streak.lastStudyDate == streak.lastStudyDate && progress.currentStreak == streak.streak(on: progress.today) && progress.answeredToday == answers && progress.dailyGoal == goal)
        // A browser that still has the old places does not bring them back.
        try await study(id, ["fc_0": 1, "fc_1": 2])
        #expect(try await seen(id) == ["fc_1": 1, "fc_2": 3, "fc_3": 5, "q_0": 6, "q_1": 7])

        // A file with the same cards in another order takes the place of all cards.
        var sheet = draft.content
        sheet.cards = [DraftCard(front: "Card 4?", back: "Answer 4"), DraftCard(front: "New?", back: "Yes"), DraftCard(front: "Card 2?", back: "Another answer")]
        sheet.findOrigins(in: draft.baseline)
        draft.content = sheet
        #expect(try await draft.save() == id)
        #expect(try await seen(id) == ["fc_0": 5, "fc_2": 3, "q_0": 6, "q_1": 7])
        // Changing a text or adding a card at the end moves nothing.
        draft.content.cards[0].back = "Shorter"
        draft.content.cards.append(DraftCard(front: "Last?", back: "Yes"))
        await progress.refresh(id)
        let states = progress.states[id]
        #expect(try await draft.save() == id)
        #expect(progress.states[id] == states)
        #expect(try await seen(id) == ["fc_0": 5, "fc_2": 3, "q_0": 6, "q_1": 7])
        try await LibraryStore.shared.delete([id])
    }

    /// The pack was saved, but the connection or the app stopped before the progress was in its place.
    @Test func progressThatCouldNotMoveMovesLater() async throws {
        try await signIn()
        let id = try await make(), account = try #require(LibraryAccount.current)
        try await study(id, ["fc_0": 1, "fc_1": 2, "fc_2": 3])
        let saved = try await pack(id), before = PackContent(saved)
        var after = before
        after.cards.removeFirst()
        PackProgress.willSend(id, PackMove(from: before, to: after, changed: [.cards]), account: account)
        // An answer that is read while the pack is on its way decides nothing.
        await PackProgress.settle(id, try await api.json("GET", LibraryAPI.pack(id)), account: account)
        #expect(PackProgress.isWaiting(id, account: account))
        _ = try await api.json("PATCH", LibraryAPI.pack(id), body: ["flashcards": after.value(.cards), "base_content_revision": .string(saved.revision)])
        PackProgress.sent(id, account: account)
        let answer = try await api.json("GET", LibraryAPI.pack(id)), provider = api.tokenProvider
        api.tokenProvider = { _ in throw APIError.offline }
        #expect(await !PackProgress.settle(id, answer, account: account))
        #expect(PackProgress.isWaiting(id, account: account))
        api.tokenProvider = provider
        #expect(try await seen(id) == ["fc_0": 1, "fc_1": 2, "fc_2": 3])
        await PackProgress.settleAll(account: account)
        #expect(!PackProgress.isWaiting(id, account: account))
        #expect(try await seen(id) == ["fc_0": 2, "fc_1": 3])
        // Not once more.
        await PackProgress.settleAll(account: account)
        #expect(try await seen(id) == ["fc_0": 2, "fc_1": 3])
        // A change that never arrived moves nothing.
        PackProgress.willSend(id, PackMove(from: after, to: before, changed: [.cards]), account: account)
        PackProgress.sent(id, account: account)
        await PackProgress.settleAll(account: account)
        #expect(!PackProgress.isWaiting(id, account: account))
        #expect(try await seen(id) == ["fc_0": 2, "fc_1": 3])
        try await LibraryStore.shared.delete([id])
    }

    /// The pack was asked for before the highlight, and its answer came after it.
    @Test func anOlderAnswerKeepsANewerHighlight() async throws {
        try await signIn()
        let id = try await make()
        let model = PackModel(packID: id)
        await model.load()
        let asked = Date.now, old = try await api.json("GET", LibraryAPI.pack(id))
        model.paint(0..<5, .green)
        await model.sendHighlights()
        var answer = old
        LibraryOutbox.update(&answer, packID: id, askedAt: asked)
        #expect(LibraryPackDetail(answer).highlights?.ranges.count == 1)
        // What is asked for afterwards knows better.
        answer = old
        LibraryOutbox.update(&answer, packID: id, askedAt: .now)
        #expect(LibraryPackDetail(answer).highlights == nil)
        try await LibraryStore.shared.delete([id])
    }

    /// The server leaves the last card out of a full pack without an error.
    @Test func aCardFromAPDFIsNotLostInAFullPack() async throws {
        try await signIn()
        let id = try await make(cards: LibraryLimits.items)
        await #expect(throws: APIError.self) { try await PDFCardSheet.add(front: "One more?", back: "No", to: id) }
        #expect(try await pack(id).cards.count == LibraryLimits.items)
        try await LibraryStore.shared.delete([id])
    }

    @Test func highlightsSyncUndoAndSurviveEditedNotes() async throws {
        try await signIn()
        let id = try await make()
        let model = PackModel(packID: id)
        await model.load()
        let range = (model.document.text as NSString).range(of: "beta")
        model.paint(range.location..<(range.location + range.length), .green)
        #expect(LibraryOutbox.pending(id) != nil)
        await model.sendHighlights()
        #expect(LibraryOutbox.pending(id) == nil)
        var marks = try #require(try await pack(id).highlights)
        #expect(marks.ranges == [NotesHighlight(start: 12, end: 16, color: .green)])
        #expect(marks.baseKey == NotesHighlights.baseKey(packID: id, notes: model.pack!.notes))
        model.undo()
        await model.sendHighlights()
        #expect(try await pack(id).highlights == nil)
        model.redo()
        await model.sendHighlights()

        let draft = PackDraft(packID: id)
        await draft.load(folderID: "")
        draft.content.notes = "# New title\n\nAlpha beta gamma\n\nLast line"
        #expect(try await draft.save() == id)
        await model.load()
        marks = try #require(try await pack(id).highlights)
        #expect(marks.baseKey == NotesHighlights.baseKey(packID: id, notes: model.pack!.notes))
        #expect(model.highlights.map { (model.document.text as NSString).substring(with: NSRange(location: $0.start, length: $0.end - $0.start)) } == ["beta"])
        try await LibraryStore.shared.delete([id])
    }

    @Test func notesFromThePackPageSaveAndKeepHighlights() async throws {
        try await signIn()
        let id = try await make("Alpha beta gamma")
        let model = PackModel(packID: id)
        await model.load()
        model.mark(NotesPick(range: 6..<10), .green)
        await model.sendHighlights()
        let draft = try #require(model.startWriting())
        #expect(draft.content.notes == "Alpha beta gamma")
        draft.content.notes = "New first line\n\nAlpha beta gamma\n- "
        await model.finishWriting(draft)
        #expect(model.notesState == .saved && model.notesDraft == nil)
        let saved = try await pack(id)
        #expect(saved.notes == "New first line\n\nAlpha beta gamma\n-" && saved.cards.count == 5)
        #expect(saved.highlights?.ranges == [NotesHighlight(start: 21, end: 25, color: .green)] && saved.highlights?.baseKey == NotesHighlights.baseKey(packID: id, notes: saved.notes))
        #expect(model.highlights == saved.highlights?.ranges)
        // While writing goes on, a refresh does not send half a sentence. When the app closes, it is sent the next time.
        let half = try #require(model.startWriting())
        half.content.notes += " more"
        half.keepNow()
        await LibraryStore.shared.reload()
        #expect(try await pack(id).notes == saved.notes)
        half.content.notes = saved.notes
        await model.finishWriting(half)
        // Closing without a change sends nothing and leaves no draft.
        let again = try #require(model.startWriting())
        await model.finishWriting(again)
        #expect(!PackDraft.hasWaitingNotes(id, account: try #require(LibraryAccount.current)) && model.notesState == .saved)
        try await LibraryStore.shared.delete([id])
    }

    @Test func notesWrittenOfflineAreSentLater() async throws {
        try await signIn()
        let id = try await make("Alpha beta gamma"), account = try #require(LibraryAccount.current)
        let model = PackModel(packID: id)
        await model.load()
        let provider = api.tokenProvider
        api.tokenProvider = { _ in throw APIError.offline }
        let draft = try #require(model.startWriting())
        draft.content.notes = "Written on the train"
        await model.finishWriting(draft)
        #expect(model.notesState == .waiting && model.pack?.notes == "Written on the train" && model.document.text == "Written on the train")
        model.mark(NotesPick(range: 0..<7), .pink)
        // After closing the app the notes still show, without a connection.
        let later = PackModel(packID: id)
        await later.load()
        #expect(later.pack?.notes == "Written on the train" && later.highlights == [NotesHighlight(start: 0, end: 7, color: .pink)])
        api.tokenProvider = provider
        #expect(try await pack(id).notes == "Alpha beta gamma")
        await LibraryStore.shared.refresh()
        let saved = try await pack(id)
        #expect(saved.notes == "Written on the train" && !PackDraft.hasWaitingNotes(id, account: account))
        #expect(saved.highlights?.ranges == [NotesHighlight(start: 0, end: 7, color: .pink)] && LibraryOutbox.pending(id) == nil)
        await later.load()
        #expect(later.notesState == .saved && later.notesDraft == nil)
        try await LibraryStore.shared.delete([id])
    }

    @Test func notesThatClashWaitForAChoice() async throws {
        try await signIn()
        let id = try await make("Alpha beta gamma")
        let model = PackModel(packID: id)
        await model.load()
        // Cards that changed somewhere else do not get in the way.
        var other = try await pack(id)
        _ = try await api.json("PATCH", LibraryAPI.pack(id), body: ["flashcards": [["front": "Website card?", "back": "Yes"]], "base_content_revision": .string(other.revision)])
        var draft = try #require(model.startWriting())
        draft.content.notes = "Phone"
        await model.finishWriting(draft)
        other = try await pack(id)
        #expect(model.notesState == .saved && other.notes == "Phone" && other.cards.map(\.front) == ["Website card?"])

        draft = try #require(model.startWriting())
        draft.content.notes = "Phone again"
        _ = try await api.json("PATCH", LibraryAPI.pack(id), body: ["notes_markdown": "Website"])
        await model.finishWriting(draft)
        #expect(model.notesState == .clash && model.pack?.notes == "Phone again")
        #expect(try await pack(id).notes == "Website")
        // A refresh of the library does not choose, and the page still asks after it is opened again.
        await LibraryStore.shared.refresh()
        #expect(try await pack(id).notes == "Website")
        let reopened = PackModel(packID: id)
        await reopened.load()
        #expect(reopened.notesState == .clash)
        // Writing goes on in the meantime.
        draft = try #require(reopened.startWriting())
        draft.content.notes += ", and more"
        await reopened.finishWriting(draft)
        #expect(reopened.notesState == .clash)
        await reopened.resolve(try #require(reopened.notesDraft?.conflict), keepingMine: [.notes])
        #expect(reopened.notesState == .saved)
        #expect(try await pack(id).notes == "Phone again, and more")
        try await LibraryStore.shared.delete([id])
    }

    /// The editor keeps other unsaved changes when only the notes are sent.
    @Test func sendingNotesLeavesTheRestOfADraft() async throws {
        try await signIn()
        let id = try await make("Alpha")
        let editor = PackDraft(packID: id)
        await editor.load(folderID: "")
        editor.content.cards[0].back = "Not saved yet"
        editor.content.cards.append(DraftCard(front: "Half"))
        editor.keepNow()
        let model = PackModel(packID: id)
        await model.load()
        let draft = try #require(model.startWriting())
        draft.content.notes = "Beta"
        await model.finishWriting(draft)
        let saved = try await pack(id)
        #expect(saved.notes == "Beta" && saved.cards.count == 5 && saved.cards[0].back == "Answer 0")
        let reopened = PackDraft(packID: id)
        await reopened.load(folderID: "")
        #expect(reopened.content.cards[0].back == "Not saved yet" && reopened.content.cards.count == 6 && reopened.content.notes == "Beta" && !reopened.sendsNotes)
        reopened.discard()
        try await LibraryStore.shared.delete([id])
    }

    /// A list that was asked for before a change must not bring the old state back.
    @Test func changesShowAtOnceAndStay() async throws {
        try await signIn()
        let store = LibraryStore.shared
        await store.refresh()
        async let slow: Void = store.refresh()
        let parent = try await store.saveFolder(["name": "Now"], id: nil), child = try await store.saveFolder(["name": "Inside", "parent_folder_id": .string(parent)], id: nil)
        #expect(store.folder(parent)?.name == "Now" && store.subfolders(of: parent).map(\.id) == [child])
        await slow
        #expect(store.folder(parent) != nil)
        let id = try await make(cards: 1)
        await store.reload()
        try await store.move([id], to: child)
        #expect(store.packs(inside: parent).map(\.id) == [id])
        try await store.saveFolder(["name": "Renamed"], id: child)
        #expect(store.folder(child)?.name == "Renamed" && store.pack(id)?.folderName == "Renamed" && store.folder(child)?.parentID == parent)
        #expect(store.ancestors(of: try #require(store.folder(child))).map(\.id) == [parent])
        // Deleting the parent moves the subfolder up; the server says the same.
        try await store.deleteFolder(parent)
        #expect(store.folder(child)?.parentID == "" && store.pack(id)?.folderID == child)
        try await store.deleteFolder(child)
        #expect(store.pack(id)?.folderID == "")
        await store.refresh()
        #expect(store.folder(child) == nil && store.folder(parent) == nil && store.pack(id)?.folderID == "")
        try await store.delete([id])
        #expect(store.pack(id) == nil)
        await store.refresh()
        #expect(store.pack(id) == nil)
    }

    /// Without a study plan nothing asks for due cards. With one, the study page, the library and the pack count the same.
    @Test func dueCardsAreTheSameEverywhere() async throws {
        try await signIn()
        let id = try await make(cards: 6), home = HomeModel.shared, progress = StudyProgressStore.shared
        // Cards of which only the answer was looked at are due, as on the website.
        _ = try await api.json("PUT", "/api/study-progress", body: ["card_states": .object([id: ["fc_0": ["flip_count": 1], "fc_1": ["flip_count": 2], "fc_9": ["flip_count": 1]]])])
        await LibraryStore.shared.reload()
        await home.load()
        let model = PackModel(packID: id)
        await model.load()
        func count() -> Int { home.due?.first { $0.id == id }?.count ?? 0 }
        #expect(home.due != nil && count() == 0 && home.today?.reviews.contains { $0.id == id } == false && model.stats?.due == 2)
        try await session("d\(Int.random(in: 100_000...999_999))", id, day: 3, cards: 6)
        await home.load()
        #expect(count() == 2 && model.stats?.due == 2 && model.stats?.familiar == 2)
        #expect(home.dueCount == home.due?.reduce(0) { $0 + $1.count })
        // Studying counts at once, before the server knows.
        progress.review(id, "fc_0", .good)
        #expect(count() == 1 && model.stats?.due == 1)
        progress.undo()
        #expect(count() == 2 && model.stats?.due == 2)
        progress.review(id, "fc_0", .easy)
        progress.review(id, "fc_1", .easy)
        progress.releaseHeld()
        #expect(count() == 0 && model.stats?.due == 0)
        await progress.sync()
        await home.load()
        #expect(count() == 0)
        #expect(try await api.json("GET", "/api/study-progress/due").packs.array.allSatisfy { $0.study_pack_id.string != id })
        try await plan.clear()
        try await LibraryStore.shared.delete([id])
    }

    /// The server used to keep the highest streak of all devices.
    @Test func theStreakCanBeReset() async throws {
        try await signIn()
        let progress = StudyProgressStore.shared, home = HomeModel.shared, pack = try await make(cards: 5)
        await LibraryStore.shared.reload()
        progress.review(pack, "fc_0", .good)
        progress.releaseHeld()
        await progress.sync()
        await home.load()
        let old = progress.streak.json, answers = progress.answeredToday
        #expect(home.streak >= 1 && answers >= 1)
        await progress.resetStreak()
        #expect(progress.currentStreak == 0 && home.streak == 0 && progress.answeredToday == answers)
        await home.load()
        #expect(home.streak == 0)
        #expect(try await api.json("GET", "/api/study-progress/summary").current_streak.int == 0)
        // A browser with the old streak does not bring it back.
        _ = try await api.json("PUT", "/api/study-progress", body: ["streak_data": old])
        await progress.refreshAll()
        #expect(progress.currentStreak == 0)
        // Studying makes it day 1.
        progress.review(pack, "fc_1", .good)
        progress.releaseHeld()
        await progress.sync()
        #expect(progress.currentStreak == 1)
        #expect(try await api.json("GET", "/api/study-progress/summary").current_streak.int == 1)
        try await LibraryStore.shared.delete([pack])
    }

    /// A card is turned here while this device does not know yet that it was rated somewhere else.
    @Test func turningACardKeepsTheRatingOfAnotherDevice() async throws {
        try await signIn()
        let progress = StudyProgressStore.shared, pack = try await make(cards: 2)
        await LibraryStore.shared.reload()
        progress.review(pack, "fc_0", .good)
        progress.releaseHeld()
        await progress.sync()
        let rated = try #require(progress.state(pack, "fc_0")).reviewed(.easy, today: progress.today, device: "web_laptop")
        _ = try await api.json("PUT", "/api/study-progress", body: ["card_states": .object([pack: ["fc_0": rated.json]])])
        progress.count(CardCounters(flips: 1), pack, "fc_0")
        await progress.sync()
        await progress.refresh(pack)
        let server = CardState(try await api.json("GET", "/api/study-progress/packs/" + pack).card_states[pack].fc_0)
        for card in [server, try #require(progress.state(pack, "fc_0"))] {
            #expect(card.intervalDays == rated.intervalDays && card.nextReviewDate == rated.nextReviewDate && card.lastAction == .easy)
            #expect(card.counters.seen == 2 && card.counters.flips == 1)
        }
        try await LibraryStore.shared.delete([pack])
    }

    /// Everything that was learned is gone, here and on the server, and the plan goes on with the other pack.
    @Test func aPackCanBeReset() async throws {
        try await signIn()
        let home = HomeModel.shared, progress = StudyProgressStore.shared, a = try await make(cards: 10), b = try await make(cards: 10), key = "r\(Int.random(in: 100_000...999_999))"
        try await plan.clear()
        await LibraryStore.shared.reload()
        // One goal for both, one for this pack alone, and a session of its own.
        var both = goal("Both", a).goal
        both["pack_ids"] = [.string(a), .string(b)]
        try await plan.apply(try await plan.preview(goal: both, preferences: goal("Both", a).preferences), key: "a" + key)
        let alone = goal("Alone", a, days: 9, at: "20:00")
        try await plan.apply(try await plan.preview(goal: alone.goal, preferences: alone.preferences), key: "b" + key)
        try await session(key, a, day: 2, "07:00", cards: 0, origin: "manual")
        for id in ["fc_0", "fc_1", "fc_2"] { progress.review(a, id, .good); progress.review(b, id, .good) }
        progress.releaseHeld()
        await progress.sync()
        await home.load()
        let streak = home.streak, model = PackModel(packID: a)
        await model.load()
        #expect(plan.suggestedIDs == [a, b] && model.stats?.fresh == 7 && streak >= 1)

        let old = try await api.json("GET", "/api/study-progress/packs/" + a).card_states[a]
        #expect(old.object.count == 3)
        // An answer that was not sent yet must not bring the old numbers back.
        progress.review(a, "fc_3", .easy)
        try await plan.remove(packID: a)
        try await progress.reset(a)
        #expect(plan.activeGoals.map(\.packIDs) == [[b]] && plan.activeGoals.first?.title == "Both" && plan.suggestedIDs == [b])
        #expect(!plan.sessions.contains { $0.packID == a && $0.status == .planned } && plan.sessions.contains { $0.packID == b && $0.status == .planned })
        #expect(model.stats?.fresh == 10 && model.stats?.due == 0)
        await progress.sync()
        await home.load()
        #expect(await progress.refresh(a))
        func onServer() async throws -> [String: CardState] { CardState.map(try await api.json("GET", "/api/study-progress/packs/" + a).card_states[a]) }
        #expect(try await onServer().values.allSatisfy { !$0.isEngaged } && progress.states[a]?.values.allSatisfy { !$0.isEngaged } != false)
        // Another device that did not hear of it sends its old numbers once more.
        _ = try await api.json("PUT", "/api/study-progress", body: ["card_states": .object([a: .object(old.object)])])
        #expect(try await onServer().values.allSatisfy { !$0.isEngaged })
        // The other pack and the streak stay.
        #expect(progress.states[b]?["fc_0"]?.counters.seen == 1 && home.streak == streak)
        // It can be studied again from the start.
        progress.review(a, "fc_0", .good)
        progress.releaseHeld()
        await progress.sync()
        #expect(progress.states[a]?["fc_0"]?.counters.seen == 1 && model.stats?.fresh == 9)
        try await plan.clear()
        try await LibraryStore.shared.delete([a, b])
    }

    // MARK: Study plan

    private var plan: PlanStore { .shared }
    private func goal(_ title: String, _ pack: String, days: Int = 14, at start: String = "17:00") -> JSONValue {
        ["goal": ["title": .string(title), "exam_date": .string(StudyDay.adding(days, to: plan.today)), "pack_ids": [.string(pack)]],
         "preferences": ["timezone": "Europe/Amsterdam", "cadence": "daily", "availability_preset": "daily", "daily_start": .string(start), "default_session_minutes": 30, "reminder_offset_minutes": 30,
                         "availability": .array((0..<7).map { ["weekday": JSONValue($0), "start": .string(start), "end": .string(PlanText.end(of: start, after: 30)!)] })]]
    }
    private func session(_ id: String, _ pack: String, day: Int = 0, _ time: String = "09:00", cards: Int, goal: String = "", origin: String = "automatic") async throws {
        _ = try await api.json("PUT", "/api/study-plan/items/\(id)", body: ["title": .string("Study \(id)"), "pack_id": .string(pack), "date": .string(StudyDay.adding(day, to: plan.today)), "time": .string(time), "duration": 30, "status": "planned",
            "locked": false, "origin": .string(origin), "goal_id": .string(goal), "planned_outcomes": ["flashcards": JSONValue(cards), "questions": 0, "notes_minutes": 0]])
    }
    private func item(_ id: String) -> StudyToday.Item? { HomeModel.shared.today?.item(id) }

    @Test func reviewingDueCardsCountsForTheSessionOfToday() async throws {
        try await signIn()
        let home = HomeModel.shared, progress = StudyProgressStore.shared, pack = try await make(cards: 8), key = "t\(Int.random(in: 100_000...999_999))"
        try await plan.clear()
        _ = try await api.json("PUT", "/api/study-progress", body: ["card_states": .object([pack: ["fc_0": ["flip_count": 1], "fc_1": ["flip_count": 1]]])])
        try await session(key, pack, cards: 4)
        await LibraryStore.shared.reload()
        await home.load()
        // Its two due cards belong to the session and not also to the reviews. A session that has passed is still today's work.
        #expect(item(key)?.work == StudyWork(reviews: 2, new: 2))
        #expect(home.today?.reviews.contains { $0.id == pack } == false && home.due?.contains { $0.id == pack } == true)
        for id in ["fc_0", "fc_1"] { progress.review(pack, id, .good) }
        #expect(item(key)?.work == StudyWork(new: 2) && item(key)?.isDone == false)
        for id in ["fc_2", "fc_3"] { progress.review(pack, id, .good) }
        #expect(item(key)?.isWaiting == true)
        progress.releaseHeld()
        await progress.sync()
        await plan.settle()
        // Now the plan says it too, also on the website, and card progress was written once.
        let saved = try await api.json("GET", "/api/study-plan", query: ["from": plan.today, "to": plan.today]).sessions.array.first { $0.id.string == key }
        #expect(saved?.status.string == "completed" && item(key)?.isWaiting == false && item(key)?.isDone == true)
        #expect((0..<4).allSatisfy { progress.states[pack]?["fc_\($0)"]?.counters.seen == 1 })
        // Nobody logged time for it, so the plan does not say so.
        await plan.load()
        #expect(plan.progress.loggedMinutes == 0 && plan.sessions.first { $0.id == key }.map(StudyToday.isCovered) == true)
        try await plan.clear()
        try await LibraryStore.shared.delete([pack])
    }

    @Test func aNewScheduleClosesMissedSessions() async throws {
        try await signIn()
        let pack = try await make(cards: 20), key = "t\(Int.random(in: 100_000...999_999))"
        try await plan.clear()
        let first = goal("Exam", pack)
        try await plan.apply(try await plan.preview(goal: first.goal, preferences: first.preferences), key: "k" + key)
        let made = try #require(plan.activeGoals.first)
        try await session(key, pack, day: -1, cards: 5, goal: made.id)
        // Opened once, so the website made a list for it. Such a session stayed missed after the new schedule.
        _ = try await api.json("POST", "/api/study-plan/items/\(key)/run", body: [:])
        await plan.load()
        #expect(plan.missedCount == 1 && plan.catchUpGoal?.id == made.id)
        var again = first.goal
        again["goal_id"] = .string(made.id)
        again["revision"] = JSONValue(made.revision)
        try await plan.apply(try await plan.preview(goal: again, preferences: first.preferences), key: "l" + key, replacing: made.id)
        #expect(plan.missedCount == 0 && plan.sessions.first { $0.id == key }?.status == .skipped)
        // Deleting the goal leaves nothing behind either.
        try await session(key + "b", pack, day: -1, "10:00", cards: 5, goal: made.id)
        await plan.load()
        #expect(plan.missedCount == 1)
        try await plan.delete(try #require(plan.activeGoals.first))
        #expect(plan.missedCount == 0 && plan.isEmpty && plan.outline == nil)
        try await plan.clear()
        try await LibraryStore.shared.delete([pack])
    }

    /// The missed sessions decide which goal gets a new schedule, and not the first exam.
    @Test func catchingUpOpensTheGoalThatNeedsIt() {
        let goals = ["first", "second"].map { PlanGoal(["goal_id": .string($0), "status": "active"]) }, missed = PlanSession(["id": "s", "goal_id": "second"]), other = PlanSession(["id": "o", "goal_id": "passed"])
        #expect(PlanStore.catchUpGoal([other, missed], goals, changed: ["first"])?.id == "second")
        #expect(PlanStore.catchUpGoal([], goals, changed: ["second"])?.id == "second")
        // The goal of an exam that has passed cannot be planned again.
        #expect(PlanStore.catchUpGoal([other], goals, changed: []) == nil)
    }

    /// The sheet keeps the session it was opened with, also after the message that it was changed somewhere else.
    @Test func aChangedSessionCanBeSavedOnTheSecondTry() async throws {
        try await signIn()
        let pack = try await make(cards: 5), key = "t\(Int.random(in: 100_000...999_999))"
        try await plan.clear()
        try await session(key, pack, day: 1, cards: 5, origin: "manual")
        await plan.load()
        let old = try #require(plan.sessions.first { $0.id == key })
        _ = try await api.json("PUT", "/api/study-plan/items/\(key)", body: ["revision": JSONValue(old.revision), "time": "11:00"])
        let draft = PlanStore.Draft(title: "Mine", packID: pack, date: old.date, time: "12:00", duration: 30, isLocked: true)
        await #expect(throws: APIError.self) { try await plan.save(draft, replacing: old) }
        try await plan.save(draft, replacing: old)
        #expect(plan.sessions.first { $0.id == key }.map { [$0.title, $0.time] } == ["Mine", "12:00"])
        try await plan.clear()
        try await LibraryStore.shared.delete([pack])
    }

    // MARK: Planned sessions

    private func openPlanned(_ mode: StudyRequest.Mode, _ pack: String, _ key: String) async throws -> StudySessionModel {
        let model = StudySessionModel(StudyRequest(packIDs: [pack], mode: mode, sessionID: key))
        await model.load()
        try await model.startPlanned(StudyMode(mode), timer: .countdown)
        guard case .studying = model.phase else { throw APIError(message: "The planned session did not open") }
        return model
    }

    /// What goes wrong comes back in a second round. The result used to be that of the second round alone.
    @Test func aPlannedTestCountsAllItsRounds() async throws {
        try await signIn()
        let pack = try await make(cards: 0), key = "t\(Int.random(in: 100_000...999_999))"
        try await plan.clear()
        try await session(key, pack, cards: 0)
        await plan.load()
        let model = try await openPlanned(.test, pack, key), planned = try #require(model.planned)
        #expect(model.test.order.count == 3)
        for answer in ["a", "b", "b"] { model.answer(answer); model.nextQuestion() }
        #expect(model.test.order.count == 1 && model.rightSoFar == 2)
        model.answer("b")
        model.nextQuestion()
        guard case .summary = model.phase else { Issue.record("The session did not end"); return }
        #expect((model.summary.answered, model.summary.correct) == (4, 3) && model.summary.missed.isEmpty)
        // The app finishes by itself now. The button for it waits for that and gives no error.
        try await model.finishPlanned()
        #expect(planned.isFinished && plan.sessions.first { $0.id == key }?.status == .completed)
        model.leave()
        try await plan.clear()
        try await LibraryStore.shared.delete([pack])
    }

    /// In the planned mix the question stays on screen after the answer, which has been counted by then.
    @Test func aQuestionInThePlannedMixCountsWhenItIsAnswered() async throws {
        try await signIn()
        let pack = try await make(cards: 0), key = "t\(Int.random(in: 100_000...999_999))"
        try await plan.clear()
        try await session(key, pack, cards: 0)
        await plan.load()
        let model = try await openPlanned(.learn, pack, key), planned = try #require(model.planned), first = try #require(model.plannedItem)
        model.answerPlannedQuestion("b")
        #expect(planned.run.answers[first.id]?.correct == true && model.plannedItem == first && model.choice == "b")
        // A second tap does nothing.
        model.answerPlannedQuestion("a")
        #expect(planned.run.answers.count == 1)
        model.continuePlannedQuestion()
        #expect(model.choice == nil && model.plannedItem != first && planned.run.answers.count == 1)
        model.leave()
        try await plan.clear()
        try await LibraryStore.shared.delete([pack])
    }

    /// Offline in the evening and sent the next day: the website counts the answers then, so this device has to know about today.
    @Test func aPlannedSessionWithoutAConnectionIsADayOfStudying() async throws {
        try await signIn()
        let progress = StudyProgressStore.shared, pack = try await make(cards: 4), key = "t\(Int.random(in: 100_000...999_999))"
        try await plan.clear()
        try await session(key, pack, cards: 4)
        await plan.load()
        let model = try await openPlanned(.flashcards, pack, key)
        await progress.resetStreak()
        #expect(progress.currentStreak == 0)
        let provider = api.tokenProvider
        api.tokenProvider = { _ in throw APIError.offline }
        model.rate(.good)
        #expect(progress.streak.lastStudyDate == progress.today && progress.currentStreak == 1)
        api.tokenProvider = provider
        model.leave()
        await progress.sync()
        try await plan.clear()
        try await LibraryStore.shared.delete([pack])
    }

    /// Yesterday was studied on another device, and this one did not hear of it before its first answer of today.
    @Test func aDeviceThatWasBehindKeepsTheStreak() async throws {
        try await signIn()
        let progress = StudyProgressStore.shared, pack = try await make(cards: 2)
        await progress.resetStreak()
        #expect(await progress.sync())
        let yesterday = StudyDay.adding(-1, to: progress.today)
        _ = try await api.json("PUT", "/api/study-progress", body: ["streak_data": ["last_study_date": .string(yesterday), "current_streak": 40, "reset_at": .number(progress.streak.resetAt)]])
        // As after starting the app again: nothing was heard today.
        AuthStore.shared.signOut()
        progress.activate()
        try await signIn()
        progress.activate()
        progress.review(pack, "fc_0", .good)
        progress.releaseHeld()
        #expect(await progress.sync())
        #expect(progress.currentStreak == 41)
        #expect(try await api.json("GET", "/api/study-progress/summary").current_streak.int == 41)
        await progress.resetStreak()
        try await LibraryStore.shared.delete([pack])
    }

    /// For the editor, when cards get another place.
    @Test func progressCanBeWrittenAtAnotherPlace() async throws {
        try await signIn()
        let progress = StudyProgressStore.shared, pack = try await make(cards: 2)
        progress.review(pack, "fc_0", .easy)
        progress.releaseHeld()
        await progress.sync()
        let now = Date.now
        var moved = try #require(progress.state(pack, "fc_0"))
        moved.resetAt = CardState(resetAt: now).resetAt
        // This one could still be taken back, at its old place.
        progress.review(pack, "fc_0", .easy)
        progress.replace(pack, with: ["fc_0": CardState(resetAt: now), "fc_1": moved])
        #expect(!progress.canUndo)
        await progress.sync()
        let server = CardState.map(try await api.json("GET", "/api/study-progress/packs/" + pack).card_states[pack])
        for states in [server, progress.states[pack] ?? [:]] { #expect(states["fc_0"]?.isEngaged == false && states["fc_1"]?.counters.seen == 1 && states["fc_1"]?.lastAction == .easy) }
        try await LibraryStore.shared.delete([pack])
    }

    /// Packs from a file, in a tree of folders. Starting again after a break makes no doubles.
    @Test func packsFromAFileComeInFolders() async throws {
        try await signIn()
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString), waiting = StudyPackImport(root: root), mark = "\(Int.random(in: 100_000...999_999))"
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        func pack(_ id: String, _ folder: String) -> JSONValue {
            ["id": .string(id), "title": .string("Pack \(id) \(mark)"), "folder_id": .string(folder), "flashcards": .array((0..<60).map { ["front": .string("Front \($0)"), "back": "Back"] }),
             "test_questions": .array((0..<30).map { ["question": .string("Question \($0)?"), "options": ["A", "B", "C", "D"], "answer": "C", "explanation": "Because."] })]
        }
        let value: JSONValue = ["title": "Test", "folders": [["id": "top", "name": .string("Top " + mark)], ["id": "sub", "name": .string("Sub " + mark), "parent_id": "top"]], "packs": [pack("1", "sub"), pack("2", "sub"), pack("3", "top")]]
        try JSONEncoder().encode(value).write(to: root.appending(path: "packs-incoming.json"))
        let account = try #require(AuthStore.shared.account?.uid)
        waiting.load(account)
        #expect(waiting.packs.count == 3 && waiting.counts == (180, 90) && !waiting.isStarted)
        try await waiting.add()
        #expect(waiting.waiting == nil && waiting.packs.isEmpty)
        let store = LibraryStore.shared, sub = try #require(store.folders.first { $0.name == "Sub " + mark }), top = try #require(store.folders.first { $0.name == "Top " + mark })
        #expect(sub.parentID == top.id && store.packs.filter { $0.title.hasSuffix(mark) }.count == 3 && store.packs.filter { $0.folderID == sub.id }.count == 2)
        let id = try #require(store.packs.first { $0.title == "Pack 1 " + mark }?.id), made = try await api.json("GET", "/api/study-packs/" + id)
        #expect(made.flashcards.array.count == 60 && made.test_questions.array.count == 30 && made.test_questions.array[0].answer.string == "C")
        try await store.delete(store.packs.filter { $0.title.hasSuffix(mark) }.map(\.id))
    }

    /// The app was closed after the website made the pack, but before its answer came.
    @Test func aLostAnswerMakesNoSecondPack() async throws {
        try await signIn()
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString), waiting = StudyPackImport(root: root), mark = "\(Int.random(in: 100_000...999_999))", account = try #require(AuthStore.shared.account?.uid)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let cards: JSONValue = [["front": "Front", "back": "Back"]], packs: [JSONValue] = ["1", "2"].map { ["id": .string($0), "title": .string("Lost \($0) \(mark)"), "flashcards": cards, "test_questions": []] }
        try JSONEncoder().encode(["title": "Test", "folders": [], "packs": .array(packs)] as JSONValue).write(to: root.appending(path: "packs-incoming.json"))
        let made = try await api.json("POST", "/api/study-packs", body: ["title": .string("Lost 1 " + mark), "flashcards": cards]).study_pack_id.string
        try JSONEncoder().encode(["pack-1"]).write(to: root.appending(path: "packs-\(account.fileNameSafe)-asked.json"))
        // The file that just arrived is a new one, so what was asked for an earlier file does not count.
        waiting.load(account)
        try JSONEncoder().encode(["pack-1"]).write(to: root.appending(path: "packs-\(account.fileNameSafe)-asked.json"))
        try await waiting.add()
        let found = LibraryStore.shared.packs.filter { $0.title.hasSuffix(mark) }
        #expect(found.count == 2 && found.contains { $0.id == made })
        try await LibraryStore.shared.delete(found.map(\.id))
    }

    @Test func thePlanStartsAgainOrGoesAway() async throws {
        try await signIn()
        let home = HomeModel.shared, a = try await make(cards: 20), b = try await make(cards: 20), key = "t\(Int.random(in: 100_000...999_999))"
        try await plan.clear()
        for (index, (title, pack, start)) in [("First exam", a, "17:00"), ("Second exam", b, "19:00")].enumerated() {
            let wanted = goal(title, pack, days: 10 + index, at: start)
            try await plan.apply(try await plan.preview(goal: wanted.goal, preferences: wanted.preferences), key: "\(index)" + key)
        }
        _ = try await api.json("PUT", "/api/study-progress", body: ["card_states": .object([a: ["fc_0": ["seen": 1, "correct": 1, "interval_days": 3, "last_review_date": .string(plan.today), "next_review_date": .string(StudyDay.adding(3, to: plan.today))]]])])
        // One missed, one of your own, and one from before the days that the app loads.
        try await session(key + "missed", a, day: -2, cards: 5, goal: plan.activeGoals[0].id)
        try await session(key + "own", b, day: 1, "08:00", cards: 0, origin: "manual")
        try await session(key + "old", a, day: -40, cards: 5)
        await plan.load()
        let old = Set(plan.goals.map(\.id)), before = plan.activeGoals
        #expect(plan.canReset && plan.missedCount == 1)

        let count = try await plan.restart()
        #expect(plan.activeGoals.map(\.title) == ["First exam", "Second exam"] && plan.activeGoals.map(\.examDate) == before.map(\.examDate) && plan.activeGoals.map(\.packIDs) == [[a], [b]])
        #expect(old.isDisjoint(with: plan.activeGoals.map(\.id)))
        #expect(plan.activeGoals.map(\.preferences?.dailyStart) == ["17:00", "19:00"])
        #expect(plan.missedCount == 0 && !plan.hasUnfinishedRestart && count == plan.sessions.count { $0.status == .planned } && count > 15)
        let all = try await api.json("GET", "/api/study-plan", query: ["from": StudyDay.adding(-60, to: plan.today), "to": plan.today]).sessions.array
        #expect(all.allSatisfy { !$0.id.string.hasPrefix(key) || $0.status.string == "cancelled" })
        await home.load()
        #expect(home.today?.items.allSatisfy { $0.isDone || [a, b].contains($0.session.packID) } == true && LibraryStore.shared.plannedIDs == [a, b])
        // Asked for itself: late in the day the pack has no session left today, and its progress is not loaded.
        #expect(await StudyProgressStore.shared.refresh(a))
        #expect(StudyProgressStore.shared.states[a]?["fc_0"]?.counters.seen == 1)

        try await plan.clear()
        #expect(plan.isEmpty && !plan.sessions.contains { $0.status == .planned })
        #expect(home.today?.items.contains { !$0.isDone } == false && LibraryStore.shared.plannedIDs.isEmpty)
        for id in [a, b] { try await LibraryStore.shared.delete([id]) }
    }

    /// The connection is lost between removing the old plan and saving the new one.
    @Test func anInterruptedRestartIsFinishedOnce() async throws {
        try await signIn()
        let pack = try await make(cards: 20), wanted = goal("Exam", pack), files = StudyProgressStore.shared.files
        func interrupt(cleared: Bool) { files.write("plan-restart") { ["isCleared": .bool(cleared), "goals": [["goal": wanted.goal, "preferences": wanted.preferences, "proposal": "", "key": ""]]] as JSONValue } }
        func settled() async throws { for _ in 0..<100 where plan.hasUnfinishedRestart || plan.isRestarting { try await Task.sleep(for: .milliseconds(100)) } }
        try await plan.clear()
        interrupt(cleared: true)
        await plan.load()
        try await settled()
        #expect(plan.activeGoals.map(\.title) == ["Exam"] && plan.sessions.contains { $0.status == .planned })
        // The answer to the last step got lost: the goal is there already and does not come twice.
        interrupt(cleared: true)
        await plan.load()
        try await settled()
        #expect(plan.activeGoals.count == 1 && !plan.hasUnfinishedRestart)
        // It stopped before anything was removed: the plan stays as it is.
        interrupt(cleared: false)
        let ids = plan.activeGoals.map(\.id)
        await plan.load()
        try await settled()
        #expect(plan.activeGoals.map(\.id) == ids && (files.read("plan-restart") as JSONValue?) == nil)
        try await plan.clear()
        try await LibraryStore.shared.delete([pack])
    }

    @Test func exportsEveryFormat() async throws {
        try await signIn()
        await LibraryStore.shared.refresh()
        let lecture = try #require(LibraryStore.shared.packs.first { $0.kind == .lectureNotes })
        let model = PackModel(packID: lecture.id)
        await model.load()
        model.paint(0..<4, .yellow)
        let groups = model.exports(try #require(model.pack))
        #expect(groups.flatMap(\.items).count == 12)
        for item in groups.flatMap(\.items) {
            let url = try await model.file(for: item)
            #expect((try Data(contentsOf: url)).count > 20, "\(item.title)")
            if item.path.contains("pdf") { #expect(try Data(contentsOf: url).starts(with: Data("%PDF".utf8))) }
        }
        model.undo()
        await model.sendHighlights()
        let audio = try await model.audioURL()
        #expect(try await URLSession.shared.data(from: audio).0.count > 100)
        await model.loadSource(.transcript)
        #expect(model.sources[.transcript]?.isEmpty == false)
    }

    @Test func pagesThroughALargeLibrary() async throws {
        try await signIn()
        let store = LibraryStore.shared
        var ids: [String] = []
        for _ in 0..<104 { ids.append(try await make("", cards: 0)) }
        await store.refresh()
        #expect(store.canLoadMore && store.packs.count <= 100)
        // Without a connection the list says so, and goes on when it is there again.
        let provider = api.tokenProvider
        api.tokenProvider = { _ in throw APIError.offline }
        await store.loadAll()
        #expect(store.pageError?.isOffline == true && store.canLoadMore)
        api.tokenProvider = provider
        await store.loadAll()
        #expect(store.pageError == nil)
        #expect(!store.canLoadMore && store.packs.count >= 104 && Set(store.packs.map(\.id)).isSuperset(of: ids))
        // A refresh keeps the pages that were loaded.
        await store.refresh()
        #expect(store.packs.count >= 104)
        let folder = try await store.saveFolder(["name": "Many"], id: nil)
        try await store.move(ids, to: folder)
        #expect(store.packs.count { $0.folderID == folder } == 104)
        try await store.deleteFolder(folder)
        try await store.delete(ids)
        await store.refresh()
        #expect(!store.canLoadMore && Set(store.packs.map(\.id)).isDisjoint(with: ids))
    }

    @Test func picturesUploadAndStayOnTheirCard() async throws {
        try await signIn()
        let id = try await make()
        let picture = try #require(samplePicture(CGSize(width: 60, height: 40)).jpegData(compressionQuality: 0.8))
        let url = FileManager.default.temporaryDirectory.appending(path: "test.jpg")
        try picture.write(to: url)
        let image = try await api.upload(LibraryAPI.pack(id, "images"), files: [UploadFile(field: "image", url: url)]).image.id.string
        #expect(image.count == 64)
        let draft = PackDraft(packID: id)
        await draft.load(folderID: "")
        #expect(draft.picturesEnabled)
        draft.content.cards[1].imageIDs = [image]
        draft.content.cards[1].back = "With a picture"
        draft.content.cards.swapAt(0, 1)
        #expect(try await draft.save() == id)
        #expect(try await pack(id).cards.map(\.imageIDs) == [[image], [], [], [], []])
        #expect(try await RemoteImageStore.shared.image(LibraryAPI.picture(pack: id, id: image)).size.width > 0)
        try await LibraryStore.shared.delete([id])
    }

    @Test func playsFromASection() async throws {
        try await signIn()
        await LibraryStore.shared.refresh()
        let id = try #require(LibraryStore.shared.packs.first { $0.title == "Lecture with synced audio" }?.id)
        let model = PackModel(packID: id), player = AudioPlayer.shared
        await model.load()
        #expect(model.pack?.audioSections.count == 3)
        let start = Date.now
        await model.play(from: 2, section: 1)
        print("AUDIO after", -start.timeIntervalSinceNow, "loading", player.isLoading, "duration", player.duration, "time", player.currentTime, "error", player.error ?? "-")
        try await Task.sleep(for: .milliseconds(900))
        print("AUDIO later loading", player.isLoading, "duration", player.duration, "time", player.currentTime, "playing", player.isPlaying)
        #expect(player.currentTime >= 2 && player.currentTime < 5)
        #expect(model.activeSection == 1)
        await model.play(from: 2, section: 1)
        #expect(!player.isPlaying)
        player.stop()
    }

    @Test func foldersMoveNestShareAndDelete() async throws {
        try await signIn()
        let store = LibraryStore.shared
        let parent = try await store.saveFolder(["name": "Parent", "course": "C", "exam_date": "2027-02-01"], id: nil)
        let child = try await store.saveFolder(["name": "Child", "parent_folder_id": .string(parent)], id: nil)
        #expect(store.descendants(of: parent) == [child] && store.folder(parent)?.examDate == "2027-02-01")
        let first = try await make(cards: 1), second = try await make(cards: 1)
        await store.reload()
        try await store.move([first, second], to: child)
        #expect(store.pack(first)?.folderID == child && store.pack(second)?.folderName == "Child")
        let link = try await api.json("PUT", LibraryAPI.folder(parent, "share"), body: ["access_scope": "public"]).share_url.string
        let token = try #require(link.split(separator: "/").last.map(String.init))
        let shared = try await api.json("GET", "/api/shared/\(token)")
        #expect(shared.study_packs.array.count == 2)
        #expect(LibraryPackDetail(try await api.json("GET", "/api/shared/\(token)/packs/\(first)")).cards.count == 1)
        try await store.deleteFolder(child)
        #expect(store.pack(first)?.folderID == "")
        try await store.deleteFolder(parent)
        try await store.delete([first, second])
    }

    @Test func readsAndEditsOfflineAndSavesLater() async throws {
        try await signIn()
        let id = try await make()
        let online = PackModel(packID: id)
        await online.load()
        let provider = api.tokenProvider
        api.tokenProvider = { _ in throw APIError.offline }
        let model = PackModel(packID: id)
        await model.load()
        #expect(model.pack?.cards.count == 5 && model.savedAt != nil && model.error?.isOffline == true)
        model.paint(0..<5, .blue)
        await model.sendHighlights()
        #expect(model.highlightNotice != nil && LibraryOutbox.pending(id)?.ranges.count == 1)
        let draft = PackDraft(packID: id)
        await draft.load(folderID: "")
        #expect(draft.isOffline)
        draft.content.cards[0].back = "Written offline"
        await #expect(throws: APIError.self) { try await draft.save() }
        draft.keepNow()
        api.tokenProvider = provider
        // Highlights go out with the next library refresh, the draft with the next save.
        await LibraryStore.shared.refresh()
        #expect(LibraryOutbox.pending(id) == nil)
        #expect(try await pack(id).highlights?.ranges.count == 1)
        let later = PackDraft(packID: id)
        await later.load(folderID: "")
        #expect(later.restoredAt != nil && later.content.cards[0].back == "Written offline")
        #expect(try await later.save() == id)
        #expect(try await pack(id).cards[0].back == "Written offline")
        try await LibraryStore.shared.delete([id])
    }

    @Test func savedCopiesOpenOfflineAndDisappearAfterSigningOut() async throws {
        try await signIn()
        let id = try await make()
        let model = PackModel(packID: id)
        await model.load()
        let account = try #require(LibraryAccount.current)
        #expect(await LibraryCache.read("pack-\(id)", account: account) != nil)
        await LibraryStore.shared.refresh()
        #expect(await LibraryCache.read("list", account: account) != nil)
        LibraryCache.saveDraft("draft", "test", account: account)
        AuthStore.shared.signOut()
        for _ in 0..<40 where await LibraryCache.read("list", account: account) != nil { try await Task.sleep(for: .milliseconds(50)) }
        #expect(await LibraryCache.read("list", account: account) == nil)
        #expect(await LibraryCache.read("pack-\(id)", account: account) == nil)
        #expect(LibraryStore.shared.packs.isEmpty)
        #expect(LibraryCache.draft("test", account: account, as: String.self) == "draft")
        LibraryCache.removeDraft("test", account: account)
        try await signIn()
        try await LibraryStore.shared.delete([id])
    }
}
