import Foundation

/// Points at one set of the open workout.
nonisolated struct WorkoutSetRef: Hashable {
    var entry: UUID
    var set: String

    init(entry: UUID, set: String) { self.entry = entry; self.set = set }
    /// As text, for a button on the lock screen.
    init?(text: String) {
        let parts = text.split(separator: "/", maxSplits: 1)
        guard parts.count == 2, let entry = UUID(uuidString: String(parts[0])) else { return nil }
        self.init(entry: entry, set: String(parts[1]))
    }
    var text: String { entry.uuidString + "/" + set }
}

/// The rules of logging: what a set starts with and which set comes after it.
nonisolated enum WorkoutFlow {
    // MARK: What a set starts with

    /// A set as it is logged with one tap. An open set takes last time's result, then the set before it, then the plan.
    /// - Parameters:
    ///   - planned: Start weights of the plan. A set that still has one of these was not changed by hand.
    ///   - isEdited: The weight was changed on this screen, so it is never replaced.
    ///   - goals: What the coach suggests for each set. It goes before last time's result.
    static func filled(_ entry: WorkoutEntry, _ index: Int, planned: [Double], isDeload: Bool = false, isEdited: Bool = false, goals: [WorkoutTip.Goal?] = []) -> WorkoutSet {
        var set = entry.sets[index]
        guard !set.completed else { return set }
        let before = entry.sets[..<index].last { $0.completed && $0.kind == set.kind }
        if entry.tracking == .duration {
            if set.seconds == 0 { set.seconds = before?.seconds ?? 0 }
            return set
        }
        let work = entry.previous.filter { $0.kind != .warmup }
        let goal = !isDeload && set.kind != .warmup && set.kind != .drop && goals.indices.contains(index) ? goals[index] : nil
        let past = entry.past(for: index)
        let hasChosenReps = set.reps > 0
        if !hasChosenReps {
            let last = set.kind == .warmup ? nil : work.last
            set.reps = [goal?.reps, past?.reps, before?.reps, last?.reps, entry.repMin].compactMap { $0 }.first { $0 > 0 } ?? 1
        }
        // From the first completed set on, the weights of the other sets are fixed.
        let hasStarted = entry.sets.contains { $0.completed && $0.kind != .warmup }
        // A deload week follows the plan. A plan of your own can have no weight at all, and then last time's says more than 0 kg.
        let followsPlan = isDeload && (set.kg > 0 || entry.tracking != .weightReps)
        if entry.usesWeight, set.kind != .warmup, !followsPlan, !isEdited, !hasStarted, planned.contains(where: { abs($0 - set.kg) < 0.001 }), let kg = goal?.kg ?? (past ?? work.last)?.kg, kg > 0 || goal != nil { set.kg = kg }
        // Another weight than the goal: the reps that fit with it.
        if let goal, !hasChosenReps, entry.tracking == .weightReps, set.kg > 0, goal.kg > 0, abs(set.kg - goal.kg) > 0.001 {
            set.reps = min(max(1, Int((30 * (goal.kg * (1 + Double(goal.reps) / 30) / set.kg - 1)).rounded())), max(goal.reps, 30))
        }
        return set
    }

    /// Writes the shown weights into the open sets, so they stay as they are from now on.
    static func fixWeights(_ entry: inout WorkoutEntry, planned: [Double], isDeload: Bool, isEdited: Bool, goals: [WorkoutTip.Goal?] = []) {
        let shown = entry.sets.indices.map { filled(entry, $0, planned: planned, isDeload: isDeload, isEdited: isEdited, goals: goals).kg }
        for index in entry.sets.indices where !entry.sets[index].completed { entry.sets[index].kg = shown[index] }
    }

    /// The later sets that still have the same weight, and so follow along.
    static func followers(of index: Int, in entry: WorkoutEntry) -> Set<String> {
        let set = entry.sets[index]
        return set.completed ? [] : Set(entry.sets[(index + 1)...].filter { !$0.completed && $0.kind == set.kind && abs($0.kg - set.kg) < 0.001 }.map(\.id))
    }
    /// - Parameter followers: Known from before the first digit while somebody types. On its way to 10.5 a weight is also 10, and a set of 10 kg has nothing to do with that.
    static func setWeight(_ kg: Double, at index: Int, in entry: inout WorkoutEntry, followers: Set<String>? = nil) {
        let followers = followers ?? self.followers(of: index, in: entry)
        entry.sets[index].kg = kg
        for later in entry.sets.indices where followers.contains(entry.sets[later].id) && !entry.sets[later].completed { entry.sets[later].kg = kg }
    }

    /// The superset of each exercise, without those that only one exercise has left: one exercise is not a superset.
    static func supersets(_ groups: [String]) -> [String] { groups.map { group in groups.count { $0 == group } > 1 ? group : "" } }

    // MARK: Finishing

    /// Longer than any rest: by then somebody forgot to finish.
    private static let forgottenAfter: TimeInterval = 600

    /// When the last set was done and how long the workout had lasted by then, if it was left open since. Nil while it still goes on.
    static func untilLastSet(_ log: WorkoutLog, now: Date = .now) -> (date: Date, seconds: Int)? {
        guard let last = log.session.exercises.lazy.flatMap(\.sets).compactMap(\.doneAt).max(), now.timeIntervalSince(last) > forgottenAfter else { return nil }
        // Pauses do not count, and a pause after that set says nothing about the time before it.
        let sinceStart = (try? Date(log.session.startedAt.prefix(19) + "Z", strategy: .iso8601)).map { Int(last.timeIntervalSince($0)) } ?? .max
        let seconds = min(log.elapsed(at: last), sinceStart)
        // A shorter workout is not saved, so that time is no suggestion.
        return seconds >= WorkoutLimits.minutes * 60 && seconds < log.elapsed(at: now) - 60 ? (last, seconds) : nil
    }

    // MARK: Which set comes next

    static func open(_ entry: WorkoutEntry) -> WorkoutSetRef? {
        entry.sets.first { !$0.completed }.map { WorkoutSetRef(entry: entry.id, set: $0.id) }
    }
    static func firstOpen(in session: WorkoutSession) -> WorkoutSetRef? { session.exercises.lazy.compactMap(open).first }

    /// The set to do after this one: the paired exercise, the rest of this exercise, then the exercises that follow.
    static func next(after ref: WorkoutSetRef, in session: WorkoutSession, alternates: Bool) -> WorkoutSetRef? {
        guard let position = session.exercises.firstIndex(where: { $0.id == ref.entry }) else { return firstOpen(in: session) }
        let entry = session.exercises[position]
        if !entry.supersetID.isEmpty, alternates {
            let group = session.exercises.indices.filter { session.exercises[$0].supersetID == entry.supersetID }
            for index in group.filter({ $0 > position }) + group.filter({ $0 < position }) { if let ref = open(session.exercises[index]) { return ref } }
        }
        if let ref = open(entry) { return ref }
        return session.exercises[(position + 1)...].lazy.compactMap(open).first ?? firstOpen(in: session)
    }

    /// Whether the rest starts between two sets. The exercises of one superset round and drop sets follow each other directly.
    static func rests(after ref: WorkoutSetRef, before next: WorkoutSetRef, in session: WorkoutSession) -> Bool {
        guard let from = session.exercises.firstIndex(where: { $0.id == ref.entry }), let to = session.exercises.firstIndex(where: { $0.id == next.entry }) else { return true }
        if to > from, !session.exercises[from].supersetID.isEmpty, session.exercises[from].supersetID == session.exercises[to].supersetID { return false }
        return to != from || session.exercises[to].sets.first { $0.id == next.set }?.kind != .drop
    }

    // MARK: Names

    /// "Set 2 of 4", or the name of the warm-up. Warm-ups are counted separately.
    static func title(_ entry: WorkoutEntry, _ index: Int) -> String {
        let isWarmup = entry.sets[index].kind == .warmup
        let same = entry.sets.indices.filter { (entry.sets[$0].kind == .warmup) == isWarmup }
        let number = (same.firstIndex(of: index) ?? 0) + 1
        return isWarmup ? loc("Warm-up \(number) of \(same.count)") : loc("Set \(number) of \(same.count)")
    }
    static func label(_ entry: WorkoutEntry, _ index: Int) -> String {
        entry.sets[index].kind == .warmup ? loc("W") : "\(entry.sets[...index].count { $0.kind != .warmup })"
    }
}

/// One day of the week strip on the training screen.
nonisolated struct WorkoutWeekDay: Identifiable, Hashable {
    /// A planned workout that was done on another day is `.elsewhere` on its own day. That day had no training.
    enum State { case free, planned, missed, skipped, active, done, elsewhere }
    var key: String
    var occurrence: WorkoutOccurrence?
    var session: WorkoutSession?
    var isToday: Bool
    var isPast: Bool
    var id: String { key }
    /// A workout was done on this day, planned or not.
    var hasTrained: Bool { session != nil }

    var state: State {
        switch occurrence?.status {
        case .active: .active
        case _ where hasTrained: .done
        case .completed: .elsewhere
        case .planned: isPast ? .missed : .planned
        case .skipped: .skipped
        case nil: .free
        }
    }

    /// Monday to Sunday around a date, with what was planned and what was done.
    static func week(of date: Date, occurrences: [WorkoutOccurrence], history: [WorkoutSession]) -> [WorkoutWeekDay] {
        var calendar = Calendar(identifier: .iso8601)
        calendar.timeZone = .current
        let today = Format.dayKey(date)
        guard let monday = calendar.dateInterval(of: .weekOfYear, for: date)?.start else { return [] }
        let done = Dictionary(history.map { ($0.dayDone, $0) }, uniquingKeysWith: { first, _ in first })
        return (0..<7).compactMap { calendar.date(byAdding: .day, value: $0, to: monday) }.map { Format.dayKey($0) }.map { key in
            let items = occurrences.filter { $0.date == key }
            // Two workouts on one day: the one that is still open counts.
            let item = items.first { $0.status == .active } ?? items.first { $0.status == .planned } ?? items.first
            return WorkoutWeekDay(key: key, occurrence: item, session: done[key], isToday: key == today, isPast: key < today)
        }
    }
}

extension WorkoutStore {
    /// Today's planned workout, or the first one after today. A missed one only counts when nothing follows this week.
    var nextWorkout: WorkoutOccurrence? { Self.next(in: occurrences, on: .now) }

    nonisolated static func next(in occurrences: [WorkoutOccurrence], on date: Date) -> WorkoutOccurrence? {
        let today = Format.dayKey(date)
        let planned = occurrences.filter { $0.status == .planned }.sorted { ($0.date, $0.day) < ($1.date, $1.day) }
        let lastWeek = Format.dayKey(date.addingTimeInterval(-7 * 86_400))
        return planned.first { $0.date >= today } ?? planned.last { $0.date > lastWeek }
    }

    /// Start weights of the plan for an exercise in this workout.
    func plannedKg(_ exerciseID: String, in session: WorkoutSession) -> [Double] {
        let items = session.occurrenceID.isEmpty ? data?.routines.first { $0.id == session.routineID }?.exercises : data?.occurrences.first { $0.id == session.occurrenceID }?.exercises
        return (items ?? []).filter { $0.exerciseID == exerciseID }.map(\.startKg)
    }
}
