import Foundation
import Testing
@testable import LectureProcessor

/// Progress is stored by place, so it has to follow cards and questions that get another one.
struct PackProgressTests {
    private func card(_ name: String, _ origin: Int? = nil) -> DraftCard { DraftCard(front: name + "?", back: "Answer " + name, origin: origin) }
    private func pack(_ names: String) -> PackContent {
        var pack = PackContent()
        pack.cards = names.enumerated().map { card(String($1), $0) }
        pack.questions = names.enumerated().map { DraftQuestion(question: "Q\($1)", options: ["a", "b", "c", "d"], origin: $0) }
        return pack
    }
    /// The seen count says which card a state belongs to.
    private func states(_ prefix: String, _ seen: [Int: Int]) -> [String: CardState] {
        Dictionary(uniqueKeysWithValues: seen.map { place, count in
            var state = CardState()
            state.count(CardCounters(seen: count), device: "phone")
            state.nextReviewDate = "2027-01-0\(count)"
            return (prefix + String(place), state)
        })
    }
    /// What the website has after the states were sent: it merges them with its own.
    private func seen(_ old: [String: CardState], _ move: PackMove?) -> [String: Int] {
        CardState.merge(old, move?.changes(in: old, stamp: 1000) ?? [:]).mapValues(\.counters.seen).filter { $0.value > 0 }
    }

    @Test func aDeletedCardTakesOnlyItsOwnProgress() throws {
        let saved = pack("ABCDE"), old = states("fc_", [0: 1, 1: 2, 2: 3, 4: 5])
        var next = saved
        next.cards.remove(at: 1)
        let move = try #require(PackMove(from: saved, to: next, changed: [.cards]))
        #expect(seen(old, move) == ["fc_0": 1, "fc_1": 3, "fc_3": 5])
        // What did not move is not written, and the schedule goes along.
        let written = move.changes(in: old, stamp: 1000)
        #expect(Set(written.keys) == ["fc_1", "fc_2", "fc_3", "fc_4"] && written["fc_1"]?.nextReviewDate == "2027-01-03" && written["fc_4"]?.isEngaged == false)
        // The last card: nothing that is added later begins with its progress.
        next = saved
        next.cards.removeLast()
        #expect(seen(old, PackMove(from: saved, to: next, changed: [.cards])) == ["fc_0": 1, "fc_1": 2, "fc_2": 3])
    }

    @Test func nothingIsWrittenWhenNoStudiedCardMoved() {
        let saved = pack("ABCDE"), old = states("fc_", [0: 1, 1: 2])
        var next = saved
        next.cards[0].back = "Other words"
        next.cards[2].front = "Something else?"
        #expect(PackMove(from: saved, to: next, changed: [.cards]) == nil)
        next.cards.append(card("F"))
        next.cards.remove(at: 3)
        next.cards.swapAt(2, 3)
        #expect(PackMove(from: saved, to: next, changed: [.cards])?.changes(in: old, stamp: 1000).isEmpty == true)
        // Only what is part of this save counts.
        #expect(PackMove(from: saved, to: next, changed: [.notes, .questions]) == nil)
    }

    @Test func questionsAndCardsMoveApart() {
        let saved = pack("ABC"), old = states("fc_", [0: 1, 2: 3]).merging(states("q_", [0: 4, 1: 5, 2: 6])) { $1 }
        var next = saved
        next.questions.move(fromOffsets: [2], toOffset: 0)
        #expect(seen(old, PackMove(from: saved, to: next, changed: [.questions])) == ["fc_0": 1, "fc_2": 3, "q_0": 6, "q_1": 4, "q_2": 5])
    }

    /// The server rewrites a front, leaves out doubles and half cards, and then the places are different from those in the editor.
    @Test func placesAreThoseOfTheServer() throws {
        let saved = pack("ABC"), old = states("fc_", [0: 1, 1: 2, 2: 3])
        var next = saved
        next.cards = [DraftCard(front: "ATP", back: "Energy"), card("a"), DraftCard(front: "Half"), card("B", 1), card("A", 0), card("C", 2)]
        next.cards[1].back = "answer A"
        let move = try #require(PackMove(from: saved, to: next, changed: [.cards]))
        var answer = PackContent()
        answer.cards = [DraftCard(front: "What is ATP?", back: "Energy"), DraftCard(front: "a?", back: "answer A"), card("B"), card("C")]
        #expect(move.fits(answer) && !move.fits(saved))
        #expect(seen(old, move) == ["fc_1": 1, "fc_2": 2, "fc_3": 3])
        // Something else came after it.
        answer.cards.removeLast()
        #expect(!move.fits(answer))
    }

    /// The pack changed on the website while it was edited here. Places are then those of the newer version.
    @Test func placesAreFoundInANewerVersion() {
        let before = pack("ABCD")
        var mine = before, newer = PackContent()
        mine.cards[2] = DraftCard(front: "Completely?", back: "Different", origin: 2)
        mine.cards.append(card("X"))
        newer.cards = [card("D"), card("C"), card("B")]
        mine.findOrigins(in: newer, before: before)
        #expect(mine.cards.map(\.origin) == [nil, 2, 1, 0, nil])
        // A file with the same cards: the front is enough, also as the server writes it.
        var file = PackContent(), saved = PackContent()
        saved.cards = [DraftCard(front: "What is ATP?", back: "Energy"), card("A")]
        file.cards = [card("A"), DraftCard(front: "ATP", back: "Fuel"), DraftCard(front: "ATP", back: "More")]
        file.findOrigins(in: saved)
        #expect(file.cards.map(\.origin) == [1, 0, nil])
    }

    /// Items that were edited once more while the pack was sent are found by name.
    @Test func placesAfterSaving() {
        var sent = pack("ABC")
        sent.cards.remove(at: 0)
        sent.cards.insert(DraftCard(front: "Half"), at: 0)
        var content = sent
        content.cards[1].front = "Typed on?"
        content.cards.append(card("New"))
        content.takeOrigins(from: sent, [.cards])
        #expect(content.cards.map(\.origin) == [nil, 0, 1, nil] && content.questions.map(\.origin) == [0, 1, 2])
    }
}
