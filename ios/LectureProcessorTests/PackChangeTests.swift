import Foundation
import Testing
@testable import LectureProcessor

/// The editor asks after every letter whether something changed. The quick answer has to be the one that saving gives.
struct PackChangeTests {
    private func slowly(_ mine: PackContent, _ saved: PackContent) -> [PackField] { PackField.allCases.filter { mine.value($0) != saved.value($0) } }

    @Test func whatIsSavedDecidesWhatChanged() {
        var saved = PackContent()
        saved.title = "Pain"
        saved.cards = [DraftCard(front: "A", back: "1"), DraftCard(front: "B", back: "2")]
        saved.questions = [DraftQuestion(question: "Q", options: ["a", "b", "a", "c"], correct: 0)]
        var mine = saved
        #expect(mine.changes(from: saved).isEmpty)
        // Spaces around a text and empty items are not kept by the server.
        mine.title = " Pain\n"
        mine.cards.insert(DraftCard(front: " ", back: ""), at: 1)
        mine.cards[0].front = "A "
        mine.cards.append(DraftCard())
        #expect(mine.changes(from: saved).isEmpty)
        // Another option that says the same is the same answer.
        mine.questions[0].correct = 2
        #expect(mine.changes(from: saved).isEmpty)
        mine.questions[0].correct = 1
        #expect(mine.changes(from: saved) == [.questions])
        mine.cards.swapAt(0, 2)
        #expect(mine.changes(from: saved) == [.cards, .questions])
    }

    /// Made-up packs with empty items, spaces, doubles, other orders and pictures.
    @Test func theQuickAnswerIsTheRightOne() {
        func text() -> String { ["", " ", "a", "a ", "b", "é", "e\u{301}", "a\n"].randomElement()! }
        func card() -> DraftCard { DraftCard(front: text(), back: text(), imageIDs: Bool.random() ? [] : ["p"]) }
        func question() -> DraftQuestion { DraftQuestion(question: text(), options: (0..<4).map { _ in text() }, correct: Int.random(in: 0..<4), explanation: text()) }
        for _ in 0..<4000 {
            var saved = PackContent()
            (saved.title, saved.course, saved.notes, saved.folderID) = (text(), text(), text(), text())
            saved.cards = (0..<Int.random(in: 0...4)).map { _ in card() }
            saved.questions = (0..<Int.random(in: 0...3)).map { _ in question() }
            var mine = saved
            for _ in 0..<Int.random(in: 0...3) {
                switch Int.random(in: 0..<8) {
                case 0: mine.title = text()
                case 1: mine.notes = text()
                case 2: mine.cards.insert(card(), at: Int.random(in: 0...mine.cards.count))
                case 3: if !mine.cards.isEmpty { mine.cards.remove(at: Int.random(in: mine.cards.indices)) }
                case 4: if !mine.cards.isEmpty { mine.cards[Int.random(in: mine.cards.indices)].back = text() }
                case 5: mine.cards.shuffle()
                case 6: mine.questions.append(question())
                default: if !mine.questions.isEmpty { mine.questions[0].correct = Int.random(in: 0..<4); mine.questions[0].options[Int.random(in: 0..<4)] = text() }
                }
            }
            #expect(mine.changes(from: saved) == slowly(mine, saved))
        }
    }

    /// A draft that is written while somebody types can never come after the last version.
    @Test func theLastVersionStaysOnTheDisk() async {
        let account = "draft-order-\(UUID().uuidString)"
        defer { LibraryCache.removeDraft("pack-x", account: account) }
        var written: [Task<Bool, Never>] = []
        for number in 0..<20 { written.append(Task { await LibraryCache.saveDraftLater(Array(repeating: number, count: 20_000), "pack-x", account: account) }) }
        for task in written { #expect(await task.value) }
        LibraryCache.saveDraft([99], "pack-x", account: account)
        #expect(LibraryCache.draft("pack-x", account: account, as: [Int].self) == [99])
        LibraryCache.removeDraft("pack-x", account: account)
        #expect(LibraryCache.draft("pack-x", account: account, as: [Int].self) == nil)
    }
}
