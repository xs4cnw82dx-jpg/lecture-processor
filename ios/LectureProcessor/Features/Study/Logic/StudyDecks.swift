import Foundation

// The position inside each study mode. Decks hold ids only, are saved on the device, and know nothing about progress or the network.

/// A stack of flashcards that are rated one by one.
nonisolated struct FlashcardDeck: Codable, Hashable, Sendable {
    nonisolated struct Entry: Codable, Hashable, Sendable { var id: String; var action: ReviewAction; var index: Int }
    var order: [String]
    var index = 0
    /// Cards that show their back first.
    var swapped: Set<String> = []
    /// Ratings in the order they were given, for undo and the summary.
    var ratings: [Entry] = []

    var current: String? { order.indices.contains(index) ? order[index] : nil }
    var isFinished: Bool { index >= order.count }
    var missed: [String] {
        let last = Dictionary(ratings.map { ($0.id, $0.action) }, uniquingKeysWith: { $1 })
        return order.reduce(into: []) { if last[$1] == .retry, !$0.contains($1) { $0.append($1) } }
    }

    mutating func rate(_ action: ReviewAction) {
        guard let current else { return }
        ratings.append(Entry(id: current, action: action, index: index))
        index += 1
    }
    mutating func undo() {
        guard let last = ratings.popLast() else { return }
        index = last.index
    }
    mutating func move(by offset: Int) { index = min(max(0, index + offset), order.count) }
}

/// Multiple choice questions. An answer is final.
nonisolated struct TestDeck: Codable, Hashable, Sendable {
    var order: [String]
    var index = 0
    var answers: [String: String] = [:]
    var isFinished = false

    var current: String? { order.indices.contains(index) ? order[index] : nil }
    mutating func answer(_ option: String) -> Bool {
        guard let current, answers[current] == nil else { return false }
        answers[current] = option
        return true
    }
    /// Goes to the next question, or to the result after the last one.
    mutating func next() { if index + 1 < order.count { index += 1 } else { isFinished = true } }
    mutating func previous() { index = max(0, index - 1) }
}

/// Cards whose answer is typed.
nonisolated struct WriteDeck: Codable, Hashable, Sendable {
    nonisolated enum Verdict: String, Codable, Sendable { case correct, wrong, revealed }
    var order: [String]
    var index = 0
    var swapped: Set<String> = []
    var draft = ""
    var verdict: Verdict?
    var results: [String: Bool] = [:]

    var current: String? { order.indices.contains(index) ? order[index] : nil }
    var isFinished: Bool { index >= order.count }
    var missed: [String] { order.filter { results[$0] == false } }

    mutating func finish(_ verdict: Verdict) {
        guard let current, self.verdict == nil else { return }
        self.verdict = verdict
        results[current] = verdict == .correct
    }
    /// The answer was right in other words.
    mutating func acceptAnswer() {
        guard let current, verdict != nil else { return }
        verdict = .correct
        results[current] = true
    }
    mutating func next() {
        index += 1
        draft = ""
        verdict = nil
    }
}

/// A board of six pairs, as on the website.
nonisolated struct MatchBoard: Hashable, Sendable {
    nonisolated struct Cell: Hashable, Identifiable, Sendable {
        var cardID: String
        var isFront: Bool
        var text: String
        var isMatched = false
        var id: String { cardID + (isFront ? "-front" : "-back") }
    }
    /// A card that still has to be found, with the texts of its two tiles in a fixed order.
    private nonisolated struct Card: Hashable, Sendable { var id: String; var texts: [String] }
    nonisolated enum Move: Equatable, Sendable { case selected, deselected, matched(String), wrong(String, String), ignored }
    static let pairs = 6

    var cells: [Cell]
    var selected: String?
    private var open: [Card]

    /// - Parameter sides: The texts of a card. Without them only the two tiles of one card belong together.
    init(cards: [String], sides: (String) -> (front: String, back: String)? = { _ in nil }, random: StudyQueue.Random = { .random(in: 0..<1) }) {
        let picked = StudyQueue.shuffled(cards, random: random).prefix(Self.pairs).map { id in
            let texts = sides(id) ?? (id + "-front", id + "-back")
            return [Cell(cardID: id, isFront: true, text: Self.clean(texts.front)), Cell(cardID: id, isFront: false, text: Self.clean(texts.back))]
        }
        open = picked.map { Card(id: $0[0].cardID, texts: $0.map(\.text).sorted()) }
        cells = StudyQueue.shuffled(picked.flatMap { $0 }, random: random)
    }
    /// Capitals count: Na and NA are different answers.
    private static func clean(_ text: String) -> String { text.precomposedStringWithCanonicalMapping.replacing(/\s+/, with: " ").trimmed }
    /// The same board in other words.
    mutating func reword(_ sides: (String) -> (front: String, back: String)?) {
        for index in cells.indices { if let texts = sides(cells[index].cardID) { cells[index].text = Self.clean(cells[index].isFront ? texts.front : texts.back) } }
        for index in open.indices { if let texts = sides(open[index].id) { open[index].texts = [texts.front, texts.back].map(Self.clean).sorted() } }
    }
    var matchedPairs: Int { cells.count { $0.isMatched } / 2 }
    var isFinished: Bool { cells.allSatisfy(\.isMatched) }

    mutating func tap(_ id: String) -> Move {
        guard let index = cells.firstIndex(where: { $0.id == id }), !cells[index].isMatched else { return .ignored }
        guard let first = selected.flatMap({ id in cells.firstIndex { $0.id == id } }) else { selected = id; return .selected }
        selected = nil
        if first == index { return .deselected }
        // Tiles with the same text look the same, so a pair is right when a card that is still open has both texts.
        // What stays on the board are then always the texts of the other open cards, so it can be finished.
        let texts = [cells[first].text, cells[index].text].sorted(), right = open.filter { $0.texts == texts }
        guard let card = right.first(where: { $0.id == cells[first].cardID }) ?? right.first else { return .wrong(cells[first].id, id) }
        open.removeAll { $0.id == card.id }
        cells[first].isMatched = true
        cells[index].isMatched = true
        return .matched(card.id)
    }
}

/// The app's own "learn" mode, on the same cards and questions: recognise the answer
/// first, then recall it. What goes wrong comes back at the end of the round.
nonisolated struct LearnDeck: Codable, Hashable, Sendable {
    nonisolated enum Task: String, Codable, Sendable { case choose, recall, question }
    nonisolated struct Step: Codable, Hashable, Sendable {
        var id: String
        var task: Task
        var round: Int
        var isRepeat = false
    }
    static let roundSize = 6

    var steps: [Step] = []
    var index = 0
    var missed: Set<String> = []
    var completed: Set<String> = []

    /// - Parameter canChoose: false when a pack has too few different answers for multiple choice.
    init(cards: [String], questions: [String], canChoose: Bool) {
        let rounds = stride(from: 0, to: cards.count, by: Self.roundSize).map { cards[$0..<min($0 + Self.roundSize, cards.count)] }
        var questions = questions[...]
        for (round, group) in rounds.enumerated() {
            if canChoose { steps += group.map { Step(id: $0, task: .choose, round: round) } }
            steps += group.map { Step(id: $0, task: .recall, round: round) }
            // Spreads the questions over the rounds.
            let share = questions.count / (rounds.count - round)
            steps += questions.prefix(share).map { Step(id: $0, task: .question, round: round) }
            questions = questions.dropFirst(share)
        }
        steps += questions.map { Step(id: $0, task: .question, round: rounds.count) }
    }

    var current: Step? { steps.indices.contains(index) ? steps[index] : nil }
    var isFinished: Bool { index >= steps.count }
    var itemCount: Int { Set(steps.map(\.id)).count }

    /// Returns true when this answer decides the review of the item: its first mistake, or all its steps without a mistake.
    mutating func answer(correct: Bool) -> Bool {
        guard let step = current else { return false }
        index += 1
        if correct {
            guard step.task != .choose else { return false }
            completed.insert(step.id)
            return !missed.contains(step.id)
        }
        // After a wrong choice the recall step still follows, so only the last step of an item comes back.
        if step.task != .choose {
            let end = (steps.lastIndex { $0.round == step.round } ?? index - 1) + 1
            steps.insert(Step(id: step.id, task: step.task, round: step.round, isRepeat: true), at: max(index, end))
        }
        return missed.insert(step.id).inserted
    }
}
