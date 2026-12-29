import Foundation

/// Card progress and streak with the last answers on hold. A held answer counts on this device but is not sent
/// yet: counters on the server only grow, so an answer that was sent cannot be undone.
nonisolated struct StudyLedger: Sendable {
    nonisolated struct Held: Hashable, Sendable {
        var number: Int
        var packID: String
        var cardID: String
        var before: CardState?
        var streakBefore: StreakData
    }
    static let undoLimit = 5

    var states: [String: [String: CardState]] = [:]
    var streak = StreakData()
    private(set) var held: [Held] = []
    private var number = 0

    /// Rates a card and puts the answer on hold. Returns its number.
    mutating func review(_ packID: String, _ cardID: String, _ action: ReviewAction, today: String, device: String, now: Date = .now) -> Int {
        number += 1
        let before = states[packID]?[cardID]
        held.append(Held(number: number, packID: packID, cardID: cardID, before: before, streakBefore: streak))
        states[packID, default: [:]][cardID] = (before ?? CardState()).reviewed(action, today: today, device: device, now: now)
        streak.recordAnswer(on: today, device: device)
        return number
    }

    /// Takes back the last answer as if it was never given.
    mutating func undo() -> Held? {
        guard let last = held.popLast() else { return nil }
        states[last.packID]?[last.cardID] = last.before
        streak = last.streakBefore
        return last
    }

    /// Makes answers final: all, or only those above the limit.
    mutating func release(all: Bool) -> [Held] {
        let count = all ? held.count : max(0, held.count - Self.undoLimit)
        defer { held.removeFirst(count) }
        return Array(held.prefix(count))
    }

    /// Adds what other devices did, also underneath the held answers. Returns the packs that changed.
    mutating func merge(cards: [String: [String: CardState]], streak other: StreakData?) -> Set<String> {
        if let other {
            streak = .merge(streak, other)
            for index in held.indices { held[index].streakBefore = .merge(held[index].streakBefore, other) }
        }
        var changed = Set<String>()
        for (packID, remote) in cards {
            for index in held.indices where held[index].packID == packID { held[index].before = CardState.merge(held[index].before, remote[held[index].cardID]) }
            let merged = CardState.merge(states[packID] ?? [:], remote)
            if merged != states[packID] {
                states[packID] = merged
                changed.insert(packID)
            }
        }
        return changed
    }

    mutating func forget(_ packID: String) {
        held.removeAll { $0.packID == packID }
        states[packID] = nil
    }

    /// What can be sent: everything except the held answers.
    func final(_ packID: String) -> [String: CardState] {
        var result = states[packID] ?? [:]
        // Newest first, so the state before the oldest held answer remains.
        for answer in held.reversed() where answer.packID == packID { result[answer.cardID] = answer.before }
        return result
    }
    var finalStreak: StreakData { held.first?.streakBefore ?? streak }
}
