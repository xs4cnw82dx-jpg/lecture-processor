import Foundation
import SwiftUI
import Testing
import UIKit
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
        #expect(NotesDocument("a\n- \nb\n# \n1. ").blocks.count == 4)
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
        #expect(NotesHighlights.moved(marks, from: "Alpha beta gamma delta", to: "Alpha beta x delta") == [H(start: 0, end: 5, color: .green), H(start: 13, end: 18, color: .blue)])
        #expect(NotesHighlights.moved([H(start: 6, end: 10, color: .pink)], from: "Alpha beta gamma", to: "Alpha gamma").isEmpty)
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
}

@Suite("Library reader", .serialized)
struct LibraryReaderTests {
    /// Shows a part in a window and gives its text view.
    private func show(_ source: String, marks: NotesMarks, paint: @escaping (Range<Int>, NotesHighlightColor?) -> Void) async throws -> (UITextView, UIWindow) {
        let document = NotesDocument(source)
        let host = UIHostingController(rootView: ScrollView { NotesParts(document: document, marks: marks, paint: paint, region: { NotesHighlights.region(marks.highlights, at: $0, in: document.text) }) })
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

    @Test func editMenuPaintsTheSelection() async throws {
        var painted: [String] = []
        let (view, window) = try await show("Alpha **beta** gamma\n\n- one\n- two", marks: NotesMarks(highlights: [NotesHighlight(start: 0, end: 5, color: .blue)])) { painted.append("\($0) \($1?.rawValue ?? "-")") }
        defer { window.isHidden = true }
        #expect(view.text == "Alpha beta gamma\n•\tone\n•\ttwo")
        #expect(view.textStorage.attribute(.backgroundColor, at: 2, effectiveRange: nil) != nil && view.textStorage.attribute(.backgroundColor, at: 7, effectiveRange: nil) == nil)
        func menu(_ range: NSRange) -> [UIAction] { ((view.delegate?.textView?(view, editMenuForTextIn: range, suggestedActions: []))?.children.first as? UIMenu)?.children.compactMap { $0 as? UIAction } ?? [] }
        #expect(menu(NSRange(location: 6, length: 4)).count == 4)
        menu(NSRange(location: 6, length: 5))[1].performWithSender(nil, target: nil)
        // Over two list items: the bullets on screen are not part of the website's text.
        menu(NSRange(location: 11, length: 13))[0].performWithSender(nil, target: nil)
        menu(NSRange(location: 1, length: 2)).last?.performWithSender(nil, target: nil)
        #expect(painted == ["6..<10 green", "11..<20 yellow", "1..<3 -"])
        #expect(menu(NSRange(location: 17, length: 2)).isEmpty)
    }

    @Test func markingPaintsAfterTheSelectionRests() async throws {
        var painted: [String] = []
        let (view, window) = try await show("Alpha beta gamma", marks: NotesMarks(marker: .color(.pink))) { painted.append("\($0) \($1?.rawValue ?? "-")") }
        defer { window.isHidden = true }
        view.selectedRange = NSRange(location: 0, length: 3)
        view.delegate?.textViewDidChangeSelection?(view)
        try await Task.sleep(for: .milliseconds(300))
        view.selectedRange = NSRange(location: 0, length: 5)
        view.delegate?.textViewDidChangeSelection?(view)
        #expect(painted.isEmpty)
        try await Task.sleep(for: .milliseconds(1300))
        #expect(painted == ["0..<5 pink"] && view.selectedRange.length == 0)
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

    /// Like the website, the editor never touches learning progress. Only study sessions write it.
    @Test func editingLeavesProgressAlone() async throws {
        try await signIn()
        let id = try await make()
        func state(_ seen: Int) -> JSONValue { ["seen": JSONValue(seen), "correct": JSONValue(seen), "wrong": 0, "level": "familiar", "interval_days": 3, "last_review_date": "2026-12-20", "next_review_date": "2026-12-23"] }
        _ = try await api.json("PUT", "/api/study-progress", body: ["card_states": .object([id: .object(["fc_0": state(1), "fc_1": state(2), "q_2": state(7)])])])
        let before = try await api.json("GET", "/api/study-progress/packs/\(id)").card_states[id]
        let draft = PackDraft(packID: id)
        await draft.load(folderID: "")
        draft.content.cards.remove(at: 1)
        draft.content.cards.move(fromOffsets: [2], toOffset: 0)
        #expect(try await draft.save() == id)
        #expect(try await pack(id).cards.map(\.front) == ["Card 3?", "Card 0?", "Card 2?", "Card 4?"])
        #expect(try await api.json("GET", "/api/study-progress/packs/\(id)").card_states[id] == before)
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
        await store.loadMore()
        #expect(!store.canLoadMore && store.packs.count >= 104 && Set(store.packs.map(\.id)).isSuperset(of: ids))
        // A refresh keeps the pages that were loaded.
        await store.refresh()
        #expect(store.packs.count >= 104)
        let folder = try await store.saveFolder(["name": "Many"], id: nil)
        try await store.move(ids, to: folder)
        #expect(store.packs.count { $0.folderID == folder } == 104)
        try await store.deleteFolder(folder)
        try await store.delete(ids)
        #expect(!store.canLoadMore && Set(store.packs.map(\.id)).isDisjoint(with: ids))
    }

    @Test func picturesUploadAndStayOnTheirCard() async throws {
        try await signIn()
        let id = try await make()
        let picture = UIGraphicsImageRenderer(size: CGSize(width: 60, height: 40)).jpegData(withCompressionQuality: 0.8) { UIColor.red.setFill(); $0.fill(CGRect(x: 0, y: 0, width: 60, height: 40)) }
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
        await store.refresh()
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
