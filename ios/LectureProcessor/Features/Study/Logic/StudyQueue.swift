import Foundation

// Port of static/js/study-session-utils.js: which cards a session shows, in which order, and how typed answers are graded.

nonisolated enum CardStatus: String, Sendable, CaseIterable {
    case new, viewed, familiar, retry, hard, remaster, mastered

    init(_ state: CardState?, today: String) {
        guard let state, state.isEngaged else { self = .new; return }
        let due = state.isDue(on: today)
        let wasMastered = state.level == .mastered || max(state.intervalDays, state.maxIntervalDays) >= 14
        let onlyViewed = state.counters.flips > 0 && state.counters == CardCounters(flips: state.counters.flips)
        self = wasMastered && (due || state.needsRetry || state.isHard) ? .remaster : state.needsRetry ? .retry : state.isHard ? .hard
            : onlyViewed ? .viewed : state.intervalDays >= 14 && !due ? .mastered : .familiar
    }

    /// The priority slots that can pick a card. A mastered card is only picked by "random".
    static func slots(_ state: CardState?, today: String) -> Set<ReviewSlot> {
        var slots: Set<ReviewSlot> = [.random]
        switch CardStatus(state, today: today) {
        case .new: slots.insert(.new)
        case .viewed, .familiar: slots.insert(.familiar)
        case .remaster: slots.insert(.remaster)
        case .retry, .hard, .mastered: break
        }
        if let state, state.isEngaged {
            if state.needsRetry { slots.insert(.retry) }
            if state.isHard { slots.insert(.hard) }
        }
        return slots
    }
}

private extension CardState {
    nonisolated var needsRetry: Bool { lastAction == .retry || counters.wrong > counters.correct }
    nonisolated var isHard: Bool { !needsRetry && (difficulty == "hard" || lastAction == .hard) }
}

/// One of the five repeating slots that decide which kind of card comes next.
nonisolated enum ReviewSlot: String, Codable, CaseIterable, Sendable { case new, familiar, retry, remaster, hard, random }

nonisolated enum ReviewPreset: String, CaseIterable, Sendable {
    case balanced, random, lastMinute, fixMistakes, hardFirst
    var slots: [ReviewSlot] {
        switch self {
        case .balanced: [.new, .familiar, .retry, .hard, .remaster]
        case .random: [.random, .random, .random, .random, .random]
        case .lastMinute: [.remaster, .hard, .familiar, .retry, .familiar]
        case .fixMistakes: [.retry, .hard, .retry, .remaster, .familiar]
        case .hardFirst: [.hard, .retry, .hard, .remaster, .familiar]
        }
    }
}

/// Answer and order settings of a session, kept for the next one.
nonisolated struct StudySettings: Codable, Hashable, Sendable {
    var swapSides = false
    var randomSwap = false
    var caseSensitive = false
    var ignoreArticles = false
    var ignoreDeterminers = false
    var ignoreBrackets = false
    var slots = ReviewPreset.balanced.slots
    var shuffleQuestions = false
    /// Cards or questions per session, 0 for all.
    var limit = 0
    /// The cards come as they stand in the pack, and the slots wait. Optional, so settings saved by an earlier version can be read.
    var keepsListOrder: Bool?

    var isListOrder: Bool { keepsListOrder == true }
    var preset: ReviewPreset? { ReviewPreset.allCases.first { $0.slots == slots } }
}

nonisolated enum StudyQueue {
    typealias Random = () -> Double

    static func shuffled<Item>(_ items: [Item], random: Random) -> [Item] {
        var items = items
        for index in stride(from: items.count - 1, to: 0, by: -1) { items.swapAt(index, Int(random() * Double(index + 1))) }
        return items
    }

    /// Orders cards by the repeating slots: first what needs attention, then the rest.
    static func ordered<Item: Hashable>(_ items: [Item], slots: [ReviewSlot], today: String, random: Random = { .random(in: 0..<1) }, state: (Item) -> CardState?) -> [Item] {
        let slots = slots.isEmpty ? [.random] : slots
        if slots.allSatisfy({ $0 == .random }) { return shuffled(items, random: random) }
        let entries = items.map { item in (item: item, state: state(item)) }
        let active = entries.filter { needsAttention($0.state, today: today) }.map(\.item)
        let activeSet = Set(active), deferred = items.filter { !activeSet.contains($0) }
        let pools = Dictionary(entries.map { ($0.item, CardStatus.slots($0.state, today: today)) }, uniquingKeysWith: { first, _ in first })
        return [active, deferred].flatMap { fill($0, slots: slots, random: random) { pools[$0] ?? [] } }
    }

    /// Cards as they stand in the pack. A shorter session takes the first ones that are new or need attention, so the next
    /// session goes on where this one stopped.
    static func listed<Item: Hashable>(_ items: [Item], limit: Int = 0, today: String, state: (Item) -> CardState?) -> [Item] {
        guard limit > 0, limit < items.count else { return items }
        let active = items.filter { needsAttention(state($0), today: today) }, activeSet = Set(active)
        let chosen = Set((active + items.filter { !activeSet.contains($0) }).prefix(limit))
        return items.filter(chosen.contains)
    }
    /// New, due, or not known yet.
    static func needsAttention(_ state: CardState?, today: String) -> Bool {
        guard let state, state.isEngaged else { return true }
        return state.isDue(on: today) || [.retry, .hard, .remaster].contains(CardStatus(state, today: today))
    }

    /// What a round with a limit leaves for the next one. A card that was right today can wait, also when it stays a hard one.
    static func isOpen(_ state: CardState?, today: String) -> Bool {
        needsAttention(state, today: today) && !(state?.lastReviewDate == today && state?.lastAction?.isCorrect == true)
    }

    private static func fill<Item: Hashable>(_ items: [Item], slots: [ReviewSlot], random: Random, memberships: (Item) -> Set<ReviewSlot>) -> [Item] {
        guard !items.isEmpty else { return [] }
        var pools: [ReviewSlot: [Item]] = [:]
        // The order of these draws is part of the contract with the website's tests.
        for name in [ReviewSlot.new, .familiar, .retry, .remaster, .hard, .random] {
            pools[name] = shuffled(items.filter { memberships($0).contains(name) }, random: random)
        }
        var result: [Item] = [], used = Set<Item>()
        while result.count < items.count {
            let before = result.count
            for name in slots {
                if let next = pools[name]?.first(where: { !used.contains($0) }) { result.append(next); used.insert(next) }
            }
            if result.count == before { break }
        }
        return result + (pools[.random] ?? []).filter { !used.contains($0) }
    }

    // MARK: Typed answers

    static func normalized(_ answer: String, _ settings: StudySettings) -> String {
        var text = answer.precomposedStringWithCanonicalMapping.trimmed
        // The keyboard of the phone types curly quotes.
        for (typed, plain) in ["’": "'", "‘": "'", "“": "\"", "”": "\""] { text = text.replacingOccurrences(of: typed, with: plain) }
        if !settings.caseSensitive { text = text.lowercased() }
        if settings.ignoreBrackets { text = text.replacing(/\([^)]*\)/, with: "").replacing(/\[[^\]]*\]/, with: "") }
        if settings.ignoreArticles {
            text = text.replacing(/\b(a|an|the|de|het|een)\b/.ignoresCase().wordBoundaryKind(.simple).asciiOnlyCharacterClasses(), with: "")
        }
        if settings.ignoreDeterminers { text = text.replacing(/[;,\/]/, with: "") }
        return text.replacing(/\s+/, with: " ").trimmed
    }
    static func isCorrect(_ answer: String, expected: String, _ settings: StudySettings) -> Bool {
        normalized(answer, settings) == normalized(expected, settings)
    }
}

/// How well a pack is known, for the overview in the session settings.
nonisolated struct MasteryOverview: Hashable, Sendable {
    var total = 0, seen = 0, mastered = 0, due = 0
    var actions: [ReviewAction: Int] = [:]
    var familiar: Int { seen - mastered }
    var unmastered: Int { total - mastered }

    init(_ states: [CardState?], today: String) {
        total = states.count
        for case let state? in states where state.isEngaged {
            seen += 1
            if state.intervalDays >= 14 { mastered += 1 }
            if state.isDue(on: today) { due += 1 }
            actions[state.lastAction ?? ReviewAction(correct: true, difficulty: state.difficulty), default: 0] += 1
        }
    }
}
