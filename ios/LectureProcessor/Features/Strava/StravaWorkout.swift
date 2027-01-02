import Foundation

nonisolated struct StravaSettings: Codable, Equatable {
    /// Strava only takes something stricter than what the athlete chose there.
    enum Visibility: String, Codable, CaseIterable, Identifiable {
        case usual, followers = "followers_only", onlyMe = "only_me"
        var id: Self { self }
        var name: String {
            switch self {
            case .usual: loc("As set on Strava")
            case .followers: loc("Followers")
            case .onlyMe: loc("Only you")
            }
        }
    }
    /// Every workout goes to Strava as soon as it is saved.
    var isAutomatic = true
    var visibility = Visibility.usual
    /// The sets and the muscles in words, under the title of the activity.
    var describes = true
    /// Two dumbbells of 20 kg as 40 kg, so that the total volume is the same as in this app.
    var addsPairs = false

    /// The first version only named the muscles, and its files have to stay readable.
    private enum CodingKeys: String, CodingKey { case isAutomatic, visibility, describes = "namesMuscles", addsPairs }
}

/// A workout as Strava takes it: a file with every set. Strava makes the workout log, the total volume and the muscle map from it.
/// Notes and body weight stay here, because others can see an activity.
nonisolated enum StravaWorkout {
    /// What Strava counts as strength training.
    static let sports = ["WeightTraining", "Workout", "HighIntensityIntervalTraining", "Crossfit"]

    /// Nil when there is nothing to send. A new attempt begins a second later for each one, so that Strava does not take it for the file it had before.
    static func file(_ session: WorkoutSession, settings: StravaSettings, warmups: Bool, attempt: Int = 0, timeZone: TimeZone = .current) -> JSONValue? {
        guard let start = start(session)?.addingTimeInterval(Double(attempt)) else { return nil }
        let sets = done(session, warmups: warmups).flatMap { entry, sets in sets.map { set($0, entry, settings) } }
        guard !sets.isEmpty else { return nil }
        return ["version": "1.0", "start_time": .string(start.formatted(.iso8601)), "utc_offset": JSONValue(timeZone.secondsFromGMT(for: start)), "elapsed_time": JSONValue(max(1, session.elapsedSeconds)),
                "creator": ["name": "Management"], "sets": .array(sets)]
    }

    /// The exercises with the sets that go to Strava.
    private static func done(_ session: WorkoutSession, warmups: Bool) -> [(entry: WorkoutEntry, sets: [WorkoutSet])] {
        let isOnlyWarmups = !session.exercises.contains { $0.sets.contains { $0.completed && $0.kind != .warmup } }
        return session.exercises.map { entry in (entry, entry.sets.filter { $0.completed && (warmups || isOnlyWarmups || $0.kind != .warmup) }) }.filter { !$0.1.isEmpty }
    }

    private static func set(_ set: WorkoutSet, _ entry: WorkoutEntry, _ settings: StravaSettings) -> JSONValue {
        var value: JSONValue = ["exercise_type": .string(StravaExercise.type(entry))]
        if entry.tracking == .duration { if set.seconds > 0 { value["duration"] = JSONValue(set.seconds) } } else if set.reps > 0 { value["repetitions"] = JSONValue(set.reps) }
        // The weight of an assisted pull-up is help, and Strava would count it as lifted.
        if entry.usesWeight, entry.tracking != .assistedBodyweight, set.kg > 0 { value["weight"] = .number((set.kg * (settings.addsPairs ? Double(entry.pairMultiplier) : 1) * 100).rounded() / 100) }
        return value
    }

    static func start(_ session: WorkoutSession) -> Date? {
        func date(_ text: String) -> Date? { text.isEmpty ? nil : try? Date(text.prefix(19) + "Z", strategy: .iso8601) }
        // A duration that was raised by hand would otherwise end in the future.
        let latest = date(session.finishedAt)?.addingTimeInterval(-Double(session.elapsedSeconds))
        guard let start = date(session.startedAt) else { return latest }
        return latest.map { min(start, $0) } ?? start
    }

    /// The description of the activity: every exercise with its sets, and then the muscles.
    ///
    ///     Bench Press (Barbell)
    ///     Set 1: 50kg x 10
    ///     Set 2: 50kg x 9
    ///
    ///     Primary muscles worked: Chest
    ///     Secondary muscles worked: Triceps, Front delts
    static func text(_ session: WorkoutSession, warmups: Bool) -> String {
        let exercises = done(session, warmups: warmups).map { entry, sets in
            ([entry.name + (StravaExercise.equipment(entry).map { " (\($0))" } ?? "")] + sets.enumerated().map { loc("Set \($0.offset + 1): \(result($0.element, entry))") }).joined(separator: "\n")
        }
        let load = MuscleLoad([session]), main = load.mains.map(\.name).joined(separator: ", "), also = load.helpers.map(\.name).joined(separator: ", ")
        let muscles = [main.isEmpty ? "" : loc("Primary muscles worked: \(main)"), also.isEmpty ? "" : loc("Secondary muscles worked: \(also)")].filter { !$0.isEmpty }.joined(separator: "\n")
        return (exercises + [muscles]).filter { !$0.isEmpty }.joined(separator: "\n\n")
    }
    /// "50kg x 10", with the weight as it was logged: of one dumbbell, as it is written on it.
    private static func result(_ set: WorkoutSet, _ entry: WorkoutEntry) -> String {
        if entry.tracking == .duration { return Format.duration(Double(set.seconds)) }
        guard entry.usesWeight, set.kg > 0 else { return loc("\(set.reps) reps") }
        let sign = entry.tracking == .weightedBodyweight ? "+" : entry.tracking == .assistedBodyweight ? "-" : ""
        return "\(sign)\(WorkoutFormat.number(set.kg, digits: 2))kg x \(set.reps)"
    }

    /// Strava keeps this with the activity, so a workout that was sent without an answer is found again.
    static func externalID(_ session: WorkoutSession, attempt: Int = 0) -> String { "management-" + session.id.fileNameSafe + (attempt > 0 ? "-again-\(attempt)" : "") }
}
