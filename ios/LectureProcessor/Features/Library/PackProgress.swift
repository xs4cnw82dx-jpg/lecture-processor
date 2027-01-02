import Foundation

/// Cards and questions that get another place in a saved pack. Progress belongs to the place, here and on the website (`fc_3` is the
/// fourth card), so it has to go along.
nonisolated struct PackMove: Codable, Hashable, Sendable {
    /// One item as the server keeps it, and its place before the change. A new one has none.
    struct Item: Codable, Hashable, Sendable { var text: String; var origin: Int? }
    /// Nil for a list in which everything stays where it is.
    var cards: [Item]?
    var questions: [Item]?
    var madeAt = Date.now
    /// The moment the states are written with, in milliseconds. Known just before that, so they are never written twice.
    var stamp: Double?

    /// Nil when nothing gets another place.
    init?(from saved: PackContent, to next: PackContent, changed: [PackField]) {
        func moved(_ items: [Item], _ count: Int) -> [Item]? { items.map(\.origin) == (0..<count).map(Optional.some) ? nil : items }
        if changed.contains(.cards) { cards = moved(next.keptCards.map { Item(text: Self.text($0), origin: $0.origin) }, saved.keptCards.count) }
        if changed.contains(.questions) { questions = moved(next.keptQuestions.map { Item(text: Self.text($0), origin: $0.origin) }, saved.keptQuestions.count) }
        if cards == nil, questions == nil { return nil }
    }

    private static func text(_ card: DraftCard) -> String { PackContent.savedFront(card.front) + "\n" + card.back.trimmed }
    private static func text(_ question: DraftQuestion) -> String { question.question.trimmed }

    /// The pack is what this change made of it. Otherwise it never arrived, or something else came after it.
    func fits(_ pack: PackContent) -> Bool {
        (cards.map { $0.map(\.text) == pack.cards.map(Self.text) } ?? true) && (questions.map { $0.map(\.text) == pack.questions.map(Self.text) } ?? true)
    }

    /// The states to write, by their new place. Empty when nothing that was studied moved.
    func changes(in states: [String: CardState], stamp: Double) -> [String: CardState] {
        var next: [String: CardState] = [:]
        // The website keeps the state with the newest reset and forgets the other one, so a state with a new moment takes a place over.
        func write(_ state: CardState?, _ key: String) {
            var state = state ?? CardState()
            state.resetAt = stamp
            next[key] = state
        }
        func move(_ items: [Item]?, _ prefix: String) {
            guard let items else { return }
            func studied(_ place: Int) -> CardState? { states[prefix + String(place)].flatMap { $0.isEngaged ? $0 : nil } }
            for (place, item) in items.enumerated() where item.origin != place {
                let state = item.origin.flatMap(studied)
                if state != nil || studied(place) != nil { write(state, prefix + String(place)) }
            }
            // Places at the end that are free now. A card that is added later would begin with what was left there.
            for (key, state) in states where state.isEngaged && key.hasPrefix(prefix) {
                if let place = Int(key.dropFirst(prefix.count)), place >= items.count { write(nil, key) }
            }
        }
        move(cards, "fc_")
        move(questions, "q_")
        return next
    }
}

nonisolated extension PackContent {
    /// What the server keeps: complete, one of each, and not more than fit.
    var keptCards: [DraftCard] {
        Self.kept(cards.filter(\.isComplete), origin: \.origin) { Self.savedFront($0.front).lowercased() + "\n" + $0.back.trimmed.lowercased() }
    }
    var keptQuestions: [DraftQuestion] { Self.kept(questions.filter { $0.problem == nil }, origin: \.origin) { $0.question.trimmed.lowercased() } }

    /// The positions after `sent` was saved. Items that were edited once more meanwhile are still found.
    mutating func takeOrigins(from sent: PackContent, _ changed: [PackField]) {
        if changed.contains(.cards) {
            let places = Dictionary(sent.keptCards.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { first, _ in first })
            for index in cards.indices { cards[index].origin = places[cards[index].id] }
        }
        if changed.contains(.questions) {
            let places = Dictionary(sent.keptQuestions.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { first, _ in first })
            for index in questions.indices { questions[index].origin = places[questions[index].id] }
        }
    }

    private static func kept<Item>(_ items: [Item], origin: WritableKeyPath<Item, Int?>, _ text: (Item) -> String) -> [Item] {
        var places: [String: Int] = [:], result: [Item] = []
        for item in items {
            let text = text(item)
            // Of two that are the same, the progress of the studied one stays.
            if let place = places[text] { if result[place][keyPath: origin] == nil { result[place][keyPath: origin] = item[keyPath: origin] }; continue }
            places[text] = result.count
            result.append(item)
        }
        return Array(result.prefix(LibraryLimits.items))
    }
}

/// Lets progress follow the cards after a pack was saved. What has to move is on the disk before the pack is sent, so a lost answer or
/// an app that closes does not leave progress at the wrong card.
enum PackProgress {
    /// Packs that are being sent now. The server does not have their change yet, and then it would look as if it never arrived.
    private static var sending: Set<String> = []
    static func name(_ packID: String) -> String { "moves-\(packID)" }
    private static func waiting(_ packID: String, _ account: String) -> PackMove? { LibraryCache.draft(name(packID), account: account) }

    static func isWaiting(_ packID: String, account: String) -> Bool { waiting(packID, account) != nil }

    /// Call just before the pack is sent, and `sent` when that is over.
    static func willSend(_ packID: String, _ move: PackMove?, account: String) {
        sending.insert(packID)
        if let move { LibraryCache.saveDraft(move, name(packID), account: account) }
    }
    /// With `arrived` false the server refused it, so nothing moved.
    static func sent(_ packID: String, arrived: Bool = true, account: String) {
        sending.remove(packID)
        if !arrived { LibraryCache.removeDraft(name(packID), account: account) }
    }

    /// Moves what waits for this pack, when `answer` is the pack after the change. Returns false when it still waits.
    /// An answer that was asked for before the change says nothing about it.
    @discardableResult
    static func settle(_ packID: String, _ answer: JSONValue, askedAt: Date = .now, account: String) async -> Bool {
        guard !sending.contains(packID), let move = waiting(packID, account), move.madeAt <= askedAt else { return true }
        func done() -> Bool { LibraryCache.removeDraft(name(packID), account: account); return true }
        guard move.fits(PackContent(LibraryPackDetail(answer))) else { return done() }
        let store = StudyProgressStore.shared
        // What other devices did has to be known first, because it is replaced. Without an answer this waits for the next time.
        guard await store.refresh(packID), store.uid == account else { return false }
        // Somebody else can have done it meanwhile.
        guard !sending.contains(packID), var move = waiting(packID, account) else { return true }
        let states = store.states[packID] ?? [:]
        if let stamp = move.stamp, states.values.contains(where: { $0.resetAt == stamp }) { return done() }
        // The clock of another device can be ahead.
        let stamp = max((Date.now.timeIntervalSince1970 * 1000).rounded(.down), (states.values.map(\.resetAt).max() ?? 0) + 1)
        move.stamp = stamp
        guard LibraryCache.saveDraft(move, name(packID), account: account) else { return false }
        store.replace(packID, with: move.changes(in: states, stamp: stamp))
        StudyFiles.finishWriting()
        return done()
    }

    /// For packs that were saved just before the connection was lost or the app closed.
    static func settleAll(account: String) async {
        for name in LibraryCache.drafts("moves-", account: account) {
            let id = String(name.dropFirst("moves-".count))
            let asked = Date.now
            guard !sending.contains(id), let answer = try? await APIClient.shared.json("GET", LibraryAPI.pack(id)) else { continue }
            await settle(id, answer, askedAt: asked, account: account)
        }
    }
}
