import Foundation
import Synchronization

/// Reps in reserve (RIR): how many reps were still possible when a set ended. It travels as RPE, which is 10 minus RIR,
/// so the website can read it too. After each set the app estimates it, and the user can give the real number.
nonisolated enum WorkoutEffort {
    /// The last one means "or more".
    static let choices = 0...4

    static func rpe(_ left: Int) -> Double { 10 - Double(left) }
    static func left(_ rpe: Double) -> Int? { rpe > 0 ? min(max(Int((10 - rpe).rounded()), choices.lowerBound), choices.upperBound) : nil }
    static func number(_ left: Int) -> String { left >= choices.upperBound ? "\(left)+" : "\(left)" }
    /// "2 RIR", or "≈2 RIR" for an estimate.
    static func text(_ set: WorkoutSet) -> String? { left(set.rpe).map { (set.isOwnEffort == true ? "" : "≈") + number($0) + " RIR" } }

    // MARK: Who said it

    /// The website keeps the number, but not whether it is an answer or an estimate. This device remembers which sets were answered, by their moment and number.
    private static let key = "workoutOwnEffort"
    private static let own = Mutex(Set(UserDefaults.standard.stringArray(forKey: key) ?? []))
    private static func stamp(_ set: WorkoutSet) -> String? { set.completedAt.isEmpty ? nil : "\(set.completedAt.prefix(19)) \(set.id)" }
    static func isOwn(_ set: WorkoutSet) -> Bool { stamp(set).map { stamp in own.withLock { $0.contains(stamp) } } ?? false }
    static func setOwn(_ set: WorkoutSet, _ isOwn: Bool) {
        guard let stamp = stamp(set) else { return }
        let list = own.withLock { stamps in
            if isOwn { stamps.insert(stamp) } else { stamps.remove(stamp) }
            if stamps.count > 4000 { stamps = Set(stamps.sorted().suffix(3000)) }
            return Array(stamps)
        }
        UserDefaults.standard.set(list, forKey: key)
    }

    /// Before this moment the planned effort was logged as if it was measured. Only numbers that were changed by hand say something.
    private static let measuredSince = "2026-12-31T12:00:00"
    static func settle(_ set: inout WorkoutSet, planned: Double) {
        guard set.completed else { return }
        if set.completedAt.prefix(19) >= measuredSince { set.isOwnEffort = isOwn(set) ? true : nil } else if set.kind == .warmup || abs(set.rpe - planned) < 0.01 { set.rpe = 0 } else { set.isOwnEffort = set.rpe > 0 ? true : nil }
    }

    // MARK: Estimate

    static func counts(_ set: WorkoutSet, _ tracking: WorkoutTracking) -> Bool { tracking != .duration && set.kind != .warmup && set.kind != .drop }

    /// What was left after a set. The set before it says most: what was done, what was left, and some tiredness. The first set is
    /// compared with the last workouts. Nil when there is nothing to compare with.
    static func estimate(_ entry: WorkoutEntry, _ index: Int, results: [WorkoutResult], bodyweight: Double, minimum: Int) -> Int? {
        let set = entry.sets[index]
        guard counts(set, entry.tracking), set.reps > 0 else { return nil }
        if set.kind == .failure { return 0 }
        func load(_ kg: Double) -> Double { WorkoutResult.load(kg, tracking: entry.tracking, bodyweight: bodyweight) }
        guard load(set.kg) > 0 else { return nil }
        let before = entry.sets[..<index].last { $0.completed && counts($0, entry.tracking) && $0.reps > 0 && load($0.kg) > 0 }
        let strength: Double
        if let before {
            // Without an answer or estimate: the plan asks to stop with about this many left.
            let left = Double(Self.left(before.rpe) ?? Self.left(entry.earlyRPE) ?? 2)
            var tired = left < 1 ? 1.5 : left < 2 ? 1 : 0.5
            if let rest = WorkoutCoach.rests(entry.sets)[index], rest < 75 { tired += 0.5 }
            strength = load(before.kg) * (1 + (Double(before.reps) + left - tired) / 30)
        } else if let fresh = fresh(results) { strength = fresh } else { return nil }
        var left = 30 * (strength / load(set.kg) - 1) - Double(set.reps)
        // Clearly fewer reps than the set before, or fewer than the plan asks: nobody stops there with plenty left.
        let fellBack = before.map { abs($0.kg - set.kg) < 0.001 && $0.reps - set.reps >= 2 } ?? false
        if fellBack || set.reps < minimum { left = min(left, 1) }
        return min(max(Int(left.rounded()), choices.lowerBound), choices.upperBound)
    }

    /// Estimated one-rep max at the start of a workout, from the first sets of the last two workouts.
    private static func fresh(_ results: [WorkoutResult], today: Date = .now) -> Double? {
        results.filter { !$0.isDeload && today.timeIntervalSince($0.date) < 42 * 86_400 }.suffix(2).flatMap { result in
            result.sets.prefix(2).map { result.load($0.kg) * (1 + Double($0.reps + (left($0.rpe) ?? 1)) / 30) }
        }.filter { $0 > 0 }.max()
    }

    /// Estimates every set that is done and has no answer of the user, in order, because each one builds on the set before it.
    static func fill(_ entry: inout WorkoutEntry, results: [WorkoutResult], bodyweight: Double, minimum: Int) {
        for index in entry.sets.indices where entry.sets[index].completed && entry.sets[index].isOwnEffort != true {
            entry.sets[index].rpe = estimate(entry, index, results: results, bodyweight: bodyweight, minimum: minimum).map(rpe) ?? 0
        }
    }
}
