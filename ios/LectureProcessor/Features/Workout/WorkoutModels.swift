import Foundation

/// How an exercise is logged. Unknown values from the server fall back to weight and reps.
nonisolated enum WorkoutTracking: String, Codable, CaseIterable, Identifiable {
    case weightReps = "weight_reps", bodyweight, weightedBodyweight = "weighted_bodyweight", assistedBodyweight = "assisted_bodyweight", duration
    var id: String { rawValue }
    var name: String {
        switch self {
        case .weightReps: loc("Weight and reps")
        case .bodyweight: loc("Bodyweight")
        case .weightedBodyweight: loc("Weighted bodyweight")
        case .assistedBodyweight: loc("Assisted bodyweight")
        case .duration: loc("Duration")
        }
    }
}

nonisolated enum WorkoutSetKind: String, Codable, CaseIterable, Identifiable {
    case normal, warmup, drop, failure
    var id: String { rawValue }
    var name: String {
        switch self {
        case .normal: loc("Normal")
        case .warmup: loc("Warm-up")
        case .drop: loc("Drop set")
        case .failure: loc("To failure")
        }
    }
}

nonisolated enum WorkoutLimits {
    static let exercises = 24, sets = 12, notes = 2000
    /// Shorter workouts are discarded instead of saved.
    static let minutes = 10
    static let weeks = 1...52
    /// Workouts in one week of a plan: the days A to N.
    static let days = 14
}

nonisolated struct WorkoutSet: Codable, Hashable, Identifiable {
    var id: String
    var kind: WorkoutSetKind = .normal
    var kg = 0.0
    var reps = 0
    var rpe = 0.0
    var seconds = 0
    var completed = false
    var completedAt = ""
    var doneAt: Date? { completed ? try? Date(completedAt.prefix(19) + "Z", strategy: .iso8601) : nil }
    /// The user said how many reps were left. Otherwise the effort is an estimate; see `WorkoutEffort`.
    var isOwnEffort: Bool?

    init(id: String, kind: WorkoutSetKind = .normal, kg: Double = 0, reps: Int = 0, rpe: Double = 0) {
        self.id = id; self.kind = kind; self.kg = kg; self.reps = reps; self.rpe = rpe
    }
    init(_ value: JSONValue, index: Int) {
        id = value.id.stringOrNil ?? "set-\(index + 1)"
        kind = WorkoutSetKind(rawValue: value.type.string) ?? .normal
        kg = value.kg.double
        reps = value.reps.int
        rpe = value.rpe.double
        seconds = value.duration_seconds.int
        completed = value.completed.bool
        completedAt = value.completed_at.string
    }
    var json: JSONValue {
        ["id": .string(id), "type": .string(kind.rawValue), "kg": .number(kg), "reps": JSONValue(reps), "rpe": .number(rpe),
         "duration_seconds": JSONValue(seconds), "completed": .bool(completed), "completed_at": .string(completedAt)]
    }
}

/// What was done last time for one set.
nonisolated struct WorkoutPastSet: Codable, Hashable {
    var kind: WorkoutSetKind
    var kg: Double
    var reps: Int
    var rpe: Double
    init(_ value: JSONValue) {
        kind = WorkoutSetKind(rawValue: value.type.string) ?? .normal
        kg = value.kg.double; reps = value.reps.int; rpe = value.rpe.double
    }
    init(_ set: WorkoutSet) { kind = set.kind; kg = set.kg; reps = set.reps; rpe = set.rpe }
}

/// An exercise inside a workout that was started or finished.
nonisolated struct WorkoutEntry: Codable, Hashable, Identifiable {
    /// Identity on this device: the same exercise can occur twice in one workout.
    var id = UUID()
    var exerciseID: String
    var name: String
    var tracking: WorkoutTracking
    var loadType: String
    var muscle: String
    var pairMultiplier: Int
    var bodyweightContributes: Bool
    var targetSets: Int
    var repMin: Int
    var repMax: Int
    var earlyRPE: Double
    var lastRPE: Double
    var restSeconds: Int
    var restRange: String
    var technique: String
    var cues: String
    var notes: String
    var supersetID: String
    var sets: [WorkoutSet]
    var previous: [WorkoutPastSet] = []
    /// The weight was changed by hand, so no goal takes its place. Only this device knows that.
    var isWeightChosen: Bool?

    init(_ value: JSONValue) {
        exerciseID = value.exercise_id.string
        name = value.exercise_name.stringOrNil ?? exerciseID
        tracking = WorkoutTracking(rawValue: value.tracking_type.string) ?? .weightReps
        loadType = value.load_type.string
        muscle = value.muscle_group.string
        pairMultiplier = value.pair_multiplier.int == 2 ? 2 : 1
        bodyweightContributes = value.bodyweight_contributes.bool
        var seen = Set<String>()
        sets = value.sets.array.enumerated().map { index, item in
            var set = WorkoutSet(item, index: index)
            if !seen.insert(set.id).inserted { set.id += "-\(index + 1)"; seen.insert(set.id) }
            return set
        }
        targetSets = value.target_sets.intOrNil ?? max(sets.count, 1)
        repMin = value.rep_min.int
        repMax = value.rep_max.int
        earlyRPE = value.early_rpe.doubleOrNil ?? 8
        lastRPE = value.last_rpe.doubleOrNil ?? 9
        restSeconds = value.rest_seconds.int
        restRange = value.rest_range.string
        technique = value.technique.string
        cues = value.cues.string
        notes = value.notes.string
        supersetID = value.superset_id.string
        previous = value.previous_sets.array.map(WorkoutPastSet.init)
        // As it was planned and logged then: by the place in the list, with the warm-ups.
        for index in sets.indices { WorkoutEffort.settle(&sets[index], planned: index == max(targetSets, 1) - 1 || index == sets.count - 1 ? lastRPE : earlyRPE) }
    }

    /// A planned exercise as the server turns it into a session (create_session_snapshot).
    init(plan: WorkoutPlanItem, exercise: WorkoutExercise?) {
        exerciseID = plan.exerciseID
        name = exercise?.name ?? (plan.name.isEmpty ? plan.exerciseID : plan.name)
        tracking = exercise?.tracking ?? .weightReps
        loadType = [exercise?.loadType ?? "", plan.loadType].first { !$0.isEmpty } ?? ""
        muscle = [exercise?.muscle ?? "", plan.muscle].first { !$0.isEmpty } ?? ""
        pairMultiplier = exercise?.pairMultiplier ?? 1
        bodyweightContributes = exercise?.bodyweightContributes ?? false
        targetSets = plan.sets
        repMin = plan.repMin
        repMax = plan.repMax
        earlyRPE = plan.earlyRPE ?? 8
        lastRPE = plan.lastRPE ?? 9
        restSeconds = plan.restSeconds
        restRange = plan.restRange
        technique = plan.technique
        cues = plan.cues
        notes = ""
        supersetID = plan.supersetID
        sets = (0..<plan.sets).map { index in
            WorkoutSet(id: "set-\(index + 1)", kg: plan.startKg, rpe: (index == plan.sets - 1 ? plan.lastRPE : plan.earlyRPE) ?? 0)
        }
    }

    /// An exercise added while training: three sets of 8 to 12.
    init(adding exercise: WorkoutExercise, defaultRest: Int, previous: [WorkoutPastSet]) {
        self.init(plan: WorkoutPlanItem(exercise: exercise, defaultRest: defaultRest), exercise: exercise)
        self.previous = previous
        let work = previous.filter { $0.kind != .warmup }
        for index in sets.indices where !work.isEmpty { sets[index].kg = work[min(index, work.count - 1)].kg }
    }

    var json: JSONValue {
        ["exercise_id": .string(exerciseID), "exercise_name": .string(name), "tracking_type": .string(tracking.rawValue), "load_type": .string(loadType),
         "muscle_group": .string(muscle), "pair_multiplier": JSONValue(pairMultiplier), "bodyweight_contributes": .bool(bodyweightContributes),
         "target_sets": JSONValue(targetSets), "rep_min": JSONValue(repMin), "rep_max": JSONValue(repMax), "early_rpe": .number(earlyRPE),
         "last_rpe": .number(lastRPE), "rest_seconds": JSONValue(restSeconds), "rest_range": .string(restRange), "technique": .string(technique),
         "cues": .string(cues), "notes": .string(notes), "superset_id": .string(supersetID), "sets": .array(sets.map(\.json))]
    }

    var usesWeight: Bool { tracking != .duration && tracking != .bodyweight }
    /// What the plan asks of a set. The last one may be harder. Warm-ups do not count.
    func plannedRPE(_ index: Int) -> Double {
        let place = sets[..<index].count { $0.kind != .warmup }
        return place == max(targetSets, 1) - 1 || place == sets.count { $0.kind != .warmup } - 1 ? lastRPE : earlyRPE
    }
    var target: String { tracking == .duration ? loc("\(targetSets) sets") : "\(targetSets) × \(repMin)–\(repMax)" }
    /// Last time's result for the set at this index. Warm-ups are matched with warm-ups.
    func past(for index: Int) -> WorkoutPastSet? {
        guard sets.indices.contains(index) else { return nil }
        let warmup = sets[index].kind == .warmup
        let position = sets[..<index].count { ($0.kind == .warmup) == warmup }
        let list = previous.filter { ($0.kind == .warmup) == warmup }
        return list.indices.contains(position) ? list[position] : nil
    }
}

nonisolated struct WorkoutRecord: Codable, Hashable, Identifiable {
    var exerciseID: String
    var name: String
    var type: String
    var value: Double
    var id: String { exerciseID + type }
    init(_ value: JSONValue) {
        exerciseID = value.exercise_id.string; name = value.name.string; type = value.type.string; self.value = value.value.double
    }
    var title: String {
        switch type {
        case "duration": loc("Longest set")
        case "heaviest_weight": loc("Heaviest weight")
        case "most_reps": loc("Most reps")
        case "estimated_1rm": loc("Estimated 1RM")
        case "set_volume": loc("Most volume in a set")
        case "session_volume": loc("Most volume in a workout")
        default: loc("Personal record")
        }
    }
    var result: String {
        switch type {
        case "duration": Format.duration(value)
        case "most_reps": loc("\(Int(value)) reps")
        default: WorkoutFormat.kg(value)
        }
    }
}

nonisolated struct WorkoutSession: Codable, Hashable, Identifiable {
    enum Status: String, Codable { case active, paused, completed, discarded }
    var id: String
    var occurrenceID = ""
    var routineID = ""
    var cycleID = ""
    var week = 0
    var phase = ""
    var day = ""
    var name = ""
    var date = ""
    var optional = false
    var status = Status.active
    var revision = 0
    var bodyweightKg = 0.0
    var elapsedSeconds = 0
    var startedAt = ""
    var finishedAt = ""
    var notes = ""
    var exercises: [WorkoutEntry] = []
    var records: [WorkoutRecord] = []

    init(id: String) { self.id = id }
    init(_ value: JSONValue) {
        id = value.id.string
        occurrenceID = value.occurrence_id.string
        routineID = value.routine_id.string
        cycleID = value.cycle_id.string
        week = value.week.int
        phase = value.phase.string
        day = value.day.string
        name = value.name.string
        date = value["date"].string
        optional = value.optional.bool
        status = Status(rawValue: value.status.string) ?? .active
        revision = value.revision.int
        bodyweightKg = value.bodyweight_kg.double
        elapsedSeconds = value.elapsed_seconds.int
        startedAt = value.started_at.string
        finishedAt = value.finished_at.string
        notes = value.notes.string
        exercises = value.exercises.array.map(WorkoutEntry.init)
        records = value.personal_records.array.map(WorkoutRecord.init)
    }

    /// The fields a session update may change.
    func body(status: Status, elapsed: Int) -> JSONValue {
        ["name": .string(name), "notes": .string(notes), "elapsed_seconds": JSONValue(elapsed), "status": .string(status.rawValue),
         "exercises": .array(exercises.map(\.json))]
    }
    var title: String { name.isEmpty ? loc("Workout") : name }
    /// The day it was really done. `date` is the day in the plan, which can be another one.
    var dayDone: String { exercises.lazy.flatMap(\.sets).filter(\.completed).map(\.completedAt).filter { !$0.isEmpty }.min().flatMap { try? Date($0.prefix(19) + "Z", strategy: .iso8601) }.map { Format.dayKey($0) } ?? String(date.prefix(10)) }
    var hasLoggedSets: Bool { exercises.contains { $0.sets.contains(where: \.completed) } }
}

/// One exercise of a routine or a planned workout.
nonisolated struct WorkoutPlanItem: Codable, Hashable, Identifiable {
    var id = UUID()
    var exerciseID: String
    var name: String
    var muscle: String
    var loadType: String
    var sets: Int
    var repMin: Int
    var repMax: Int
    var startKg: Double
    var restSeconds: Int
    var restRange: String
    var earlyRPE: Double?
    var lastRPE: Double?
    var technique: String
    var cues: String
    var supersetID: String

    init(_ value: JSONValue) {
        exerciseID = value.exercise_id.string
        name = value.exercise_name.string
        muscle = value.muscle_group.string
        loadType = value.load_type.string
        sets = min(max(value.sets.intOrNil ?? 3, 1), WorkoutLimits.sets)
        repMin = value.rep_min.intOrNil ?? 1
        repMax = value.rep_max.intOrNil ?? 1
        startKg = value.start_kg.double
        restSeconds = value.rest_seconds.intOrNil ?? 150
        restRange = value.rest_range.string
        earlyRPE = value.early_rpe.doubleOrNil
        lastRPE = value.last_rpe.doubleOrNil
        technique = value.technique.string
        cues = value.cues.string
        supersetID = value.superset_id.string
    }
    init(exercise: WorkoutExercise, defaultRest: Int) {
        exerciseID = exercise.id
        name = exercise.name
        muscle = exercise.muscle
        loadType = exercise.loadType
        sets = 3; repMin = 8; repMax = 12; startKg = 0
        restSeconds = exercise.restSeconds > 0 ? exercise.restSeconds : defaultRest
        restRange = ""
        earlyRPE = 8; lastRPE = 9
        technique = exercise.technique
        cues = exercise.cues
        supersetID = ""
    }
    var json: JSONValue {
        ["exercise_id": .string(exerciseID), "sets": JSONValue(sets), "rep_min": JSONValue(repMin), "rep_max": JSONValue(repMax), "start_kg": .number(startKg),
         "rest_seconds": JSONValue(restSeconds), "rest_range": .string(restRange), "load_type": .string(loadType), "early_rpe": earlyRPE.map(JSONValue.number) ?? .null,
         "last_rpe": lastRPE.map(JSONValue.number) ?? .null, "technique": .string(technique), "cues": .string(cues), "superset_id": .string(supersetID)]
    }
}

nonisolated struct WorkoutExercise: Codable, Hashable, Identifiable {
    var id: String
    var name: String
    var tracking: WorkoutTracking
    var loadType: String
    var equipment: String
    var muscle: String
    var notes: String
    var restSeconds: Int
    var bodyweightContributes: Bool
    var pairMultiplier: Int
    var seeded: Bool
    var archived: Bool
    var revision: Int
    var technique: String
    var cues: String
    init(_ value: JSONValue) {
        id = value.id.string
        name = value.name.string
        tracking = WorkoutTracking(rawValue: value.tracking_type.string) ?? .weightReps
        loadType = value.load_type.string
        equipment = value.equipment.string
        muscle = value.muscle_group.string
        notes = value.notes.string
        restSeconds = value.default_rest_seconds.int
        bodyweightContributes = value.bodyweight_contributes.bool
        pairMultiplier = value.pair_multiplier.int == 2 ? 2 : 1
        seeded = value.seeded.bool
        archived = value.archived.bool
        revision = value.revision.int
        technique = value.technique.string
        cues = value.cues.string
    }
    func matches(_ query: String) -> Bool { [name, muscle, equipment].haveWords(of: query) }
}

nonisolated struct WorkoutRoutine: Codable, Hashable, Identifiable {
    var id: String
    var name: String
    var focus: String
    var block: Int
    var day: String
    var optional: Bool
    var seeded: Bool
    var archived: Bool
    var revision: Int
    var exercises: [WorkoutPlanItem]
    init(_ value: JSONValue) {
        id = value.id.string
        name = value.name.string
        focus = value.focus.string
        block = value.block.int
        day = value.day.string
        optional = value.optional.bool
        seeded = value.seeded.bool
        archived = value.archived.bool
        revision = value.revision.int
        exercises = value.exercises.array.map(WorkoutPlanItem.init)
    }
}

/// A planned workout in the 10-week calendar.
nonisolated struct WorkoutOccurrence: Codable, Hashable, Identifiable {
    enum Status: String, Codable { case planned, active, completed, skipped }
    var id: String
    var cycleID: String
    var week: Int
    var phase: String
    var day: String
    var date: String
    var name: String
    var focus: String
    var optional: Bool
    var status: Status
    var sessionID: String
    var revision: Int
    var exercises: [WorkoutPlanItem]
    // Optional, because copies on disk from before an update do not have them.
    var block: Int?
    var routineID: String?
    init(_ value: JSONValue) {
        block = value.block.intOrNil
        routineID = value.routine_id.stringOrNil
        id = value.id.string
        cycleID = value.cycle_id.string
        week = value.week.int
        phase = value.phase.string
        day = value.day.string
        date = value["date"].string
        name = value.name.string
        focus = value.focus.string
        optional = value.optional.bool
        status = Status(rawValue: value.status.string) ?? .planned
        sessionID = value.session_id.string
        revision = value.revision.int
        exercises = value.exercises.array.map(WorkoutPlanItem.init)
    }
}

nonisolated struct WorkoutCycle: Codable, Hashable, Identifiable {
    var id: String
    var name: String
    var startMonday: String
    var endDate: String
    var status: String
    var revision: Int?
    var weeks: Int?
    /// The user's own plan. Nil for the built-in one.
    var plan: WorkoutPlan?
    var weekCount: Int { max(plan?.weeks ?? weeks ?? 10, 1) }
    init(_ value: JSONValue) {
        revision = value.revision.intOrNil; weeks = value.weeks.intOrNil
        plan = value.plan.days.array.isEmpty ? nil : WorkoutPlan(value.plan)
        id = value.id.string; name = value.name.string; startMonday = value.start_monday.string; endDate = value.end_date.string; status = value.status.string
    }
}

nonisolated struct WorkoutWarmupStep: Codable, Hashable {
    var percent: Int
    var reps: Int
    init(percent: Int, reps: Int) { self.percent = percent; self.reps = reps }
    init(_ value: JSONValue) { percent = value.percent.int; reps = value.reps.int }
    var json: JSONValue { ["percent": JSONValue(percent), "reps": JSONValue(reps)] }
}

nonisolated struct WorkoutSettings: Codable, Hashable {
    var timerSound: Bool
    var timerVolume: Double
    var defaultRest: Int
    var previousScope: String
    var rpe: Bool
    var warmupsInStatistics: Bool
    var supersetScrolling: Bool
    var keepAwake: Bool
    var recordAlerts: Bool
    var restNotifications: Bool
    var warmupSteps: [WorkoutWarmupStep]
    init(_ value: JSONValue) {
        timerSound = value.timer_sound.isNull || value.timer_sound.bool
        timerVolume = value.timer_volume.doubleOrNil ?? 0.75
        defaultRest = value.default_rest_seconds.intOrNil ?? 150
        previousScope = value.previous_values_scope.stringOrNil ?? "same_routine"
        rpe = value.rpe_enabled.isNull || value.rpe_enabled.bool
        warmupsInStatistics = value.warmup_sets_in_statistics.bool
        supersetScrolling = value.smart_superset_scrolling.isNull || value.smart_superset_scrolling.bool
        keepAwake = value.keep_awake.isNull || value.keep_awake.bool
        recordAlerts = value.live_pr_notifications.isNull || value.live_pr_notifications.bool
        restNotifications = value.rest_notifications.bool
        warmupSteps = value.warmup_steps.array.map(WorkoutWarmupStep.init)
    }
    var json: JSONValue {
        ["timer_sound": .bool(timerSound), "timer_volume": .number(timerVolume), "default_rest_seconds": JSONValue(defaultRest),
         "previous_values_scope": .string(previousScope), "rpe_enabled": .bool(rpe), "warmup_sets_in_statistics": .bool(warmupsInStatistics),
         "smart_superset_scrolling": .bool(supersetScrolling), "keep_awake": .bool(keepAwake), "live_pr_notifications": .bool(recordAlerts),
         "rest_notifications": .bool(restNotifications), "warmup_steps": .array(warmupSteps.map(\.json))]
    }
}

nonisolated struct WorkoutStartTest: Codable, Hashable, Identifiable {
    var exerciseID: String
    var name: String
    var loadType: String
    var repMin: Int
    var repMax: Int
    var kg: Double
    var reps: Int?
    var advice: String
    var suggestedKg: Double
    var id: String { exerciseID }
    init(_ value: JSONValue) {
        exerciseID = value.exercise_id.string
        name = value.exercise_name.string
        loadType = value.load_type.string
        repMin = value.rep_min.int
        repMax = value.rep_max.int
        kg = value.test_kg.double
        reps = value.test_reps.intOrNil
        advice = value.advice.string
        suggestedKg = value.suggested_start_kg.double
    }
    var json: JSONValue { ["exercise_id": .string(exerciseID), "test_kg": .number(kg), "test_reps": reps.map { JSONValue($0) } ?? .null] }
}

nonisolated struct WorkoutProfile: Codable, Hashable {
    var revision: Int
    var bodyweightKg: Double
    /// Nothing calculates with it, here or on the website. It is only kept as it is.
    var handleKg: Double
    var optionalDay: Bool
    var trainingDays: [String: Int]
    var activeCycleID: String
    var startTests: [WorkoutStartTest]
    var settings: WorkoutSettings
    init(_ value: JSONValue) {
        revision = value.revision.int
        bodyweightKg = value.bodyweight_kg.double
        handleKg = value.handle_weight_kg.double
        optionalDay = value.optional_day_enabled.isNull || value.optional_day_enabled.bool
        trainingDays = value.training_days.object.mapValues(\.int)
        activeCycleID = value.active_cycle_id.string
        startTests = value.start_tests.array.map(WorkoutStartTest.init)
        settings = WorkoutSettings(value.settings)
    }
}

nonisolated struct WorkoutWeight: Codable, Hashable, Identifiable {
    var date: String
    var kg: Double
    var id: String { date }
    init(date: String, kg: Double) { self.date = date; self.kg = kg }
    init(_ value: JSONValue) { date = value["date"].string; kg = value.weight_kg.double }
}

nonisolated struct WorkoutShare: Codable, Hashable, Identifiable {
    var token: String
    var kind: String
    var sourceID: String
    var revoked: Bool
    var createdAt: String
    var id: String { token }
    init(_ value: JSONValue) {
        token = value.token.string; kind = value.kind.string; sourceID = value.source_id.string; revoked = value.revoked.bool; createdAt = value.created_at.string
    }
    @MainActor var url: URL { AppConfig.webURL("/workout-shares/\(token.pathEscaped)") }
}

nonisolated struct WorkoutStatistics: Codable, Hashable {
    struct Week: Codable, Hashable {
        var target: Int, done: Int, volumeKg: Double, seconds: Int
        var muscles: [String: Int]
    }
    struct Point: Codable, Hashable {
        var date: String, name: String, bestKg: Double, bestReps: Int, oneRepMax: Double, volumeKg: Double
    }
    struct Best: Codable, Hashable {
        var name: String, heaviestKg: Double, mostReps: Int, oneRepMax: Double, setVolumeKg: Double, seconds: Int
    }
    struct MuscleTarget: Codable, Hashable {
        var muscle: String, weeklySets: [Int]
    }
    var completedWorkouts: Int
    var optionalCompleted: Int
    var adherence: Double
    var volumeKg: Double
    var seconds: Int
    var weekly: [String: Week]
    var history: [String: [Point]]
    var records: [String: Best]
    var muscleTargets: [MuscleTarget]
    init(_ value: JSONValue) {
        completedWorkouts = value.summary.completed_workouts.int
        optionalCompleted = value.summary.optional_d_completed.int
        adherence = value.summary.adherence_percent.double
        volumeKg = value.summary.total_volume_kg.double
        seconds = value.summary.total_duration_seconds.int
        weekly = value.weekly.object.mapValues {
            Week(target: $0.target_sets.int, done: $0.completed_sets.int, volumeKg: $0.volume_kg.double, seconds: $0.duration_seconds.int, muscles: $0.muscles.object.mapValues(\.int))
        }
        history = value.exercise_history.object.mapValues { list in
            list.array.map { Point(date: $0["date"].string, name: $0.name.string, bestKg: $0.best_weight.double, bestReps: $0.best_reps.int, oneRepMax: $0.estimated_1rm.double, volumeKg: $0.volume_kg.double) }
        }
        records = value.records.object.mapValues {
            Best(name: $0.name.string, heaviestKg: $0.heaviest_kg.double, mostReps: $0.most_reps.int, oneRepMax: $0.estimated_1rm.double, setVolumeKg: $0.set_volume_kg.double, seconds: $0.duration_seconds.int)
        }
        muscleTargets = value.muscle_targets.array.map { MuscleTarget(muscle: $0.muscle_group.string, weeklySets: $0.weekly_sets.array.map(\.int)) }
    }
}

extension WorkoutStatistics {
    /// Takes one workout out of the totals, as the website counts them (build_statistics).
    nonisolated mutating func remove(_ session: WorkoutSession, warmups: Bool) {
        let volume = WorkoutMath.volume(session, warmups: warmups)
        completedWorkouts = max(0, completedWorkouts - 1)
        if session.optional { optionalCompleted = max(0, optionalCompleted - 1) }
        volumeKg = max(0, volumeKg - volume)
        seconds = max(0, seconds - session.elapsedSeconds)
        if var week = weekly["\(session.week)"] {
            week.done = max(0, week.done - WorkoutMath.completedSets(session, warmups: warmups))
            week.volumeKg = max(0, week.volumeKg - volume)
            week.seconds = max(0, week.seconds - session.elapsedSeconds)
            for entry in session.exercises {
                let muscle = entry.muscle.isEmpty ? "Other" : entry.muscle
                week.muscles[muscle] = max(0, (week.muscles[muscle] ?? 0) - entry.sets.count { $0.completed && $0.kind != .warmup })
            }
            weekly["\(session.week)"] = week
        }
        for entry in session.exercises {
            let done = entry.sets.filter { $0.completed && $0.kind != .warmup }
            guard let kg = done.map(\.kg).max(), let reps = done.map(\.reps).max(), var points = history[entry.exerciseID],
                  let index = points.lastIndex(where: { $0.date == session.date && abs($0.bestKg - kg) < 0.001 && $0.bestReps == reps }) else { continue }
            points.remove(at: index)
            history[entry.exerciseID] = points.isEmpty ? nil : points
            guard !points.isEmpty, var best = records[entry.exerciseID] else { records[entry.exerciseID] = nil; continue }
            best.heaviestKg = points.map(\.bestKg).max() ?? 0
            best.mostReps = points.map(\.bestReps).max() ?? 0
            best.oneRepMax = points.map(\.oneRepMax).max() ?? 0
            records[entry.exerciseID] = best
        }
    }
}

/// Everything from /api/admin/workout/bootstrap, kept on disk for use without a connection.
nonisolated struct WorkoutData: Codable {
    var dumbbellLoads: [Double]
    var backpackLoads: [Double]
    var warmupDefaults: [WorkoutWarmupStep]
    var startTestPlan: [WorkoutStartTest]
    var profile: WorkoutProfile
    var exercises: [WorkoutExercise]
    var routines: [WorkoutRoutine]
    var activeCycle: WorkoutCycle?
    var occurrences: [WorkoutOccurrence]
    var history: [WorkoutSession]
    var previous: [String: [WorkoutPastSet]]
    var weights: [WorkoutWeight]
    var shares: [WorkoutShare]
    var statistics: WorkoutStatistics
    /// What this version of the website can do beyond the first one.
    var features: [String]?
    var loadedAt = Date.now

    init(_ value: JSONValue) {
        dumbbellLoads = value.seed.available_loads.dumbbell_per_hand_kg.array.map(\.double).sorted()
        backpackLoads = value.seed.available_loads.backpack_kg.array.map(\.double).sorted()
        warmupDefaults = value.seed.warmup_defaults.array.map(WorkoutWarmupStep.init)
        startTestPlan = value.seed.start_tests.array.map(WorkoutStartTest.init)
        profile = WorkoutProfile(value.profile)
        exercises = value.exercises.array.map(WorkoutExercise.init)
        routines = value.routines.array.map(WorkoutRoutine.init)
        activeCycle = value.active_cycle.isNull ? nil : WorkoutCycle(value.active_cycle)
        occurrences = value.occurrences.array.map(WorkoutOccurrence.init)
        history = value.history.array.map(WorkoutSession.init)
        previous = value.previous_values.object.mapValues { $0.array.map(WorkoutPastSet.init) }
        weights = value.bodyweight.array.map(WorkoutWeight.init)
        shares = value.shares.array.map(WorkoutShare.init)
        statistics = WorkoutStatistics(value.statistics)
        features = value.features.strings
    }

    func loads(for type: String) -> [Double] { type == "Backpack/BW" ? backpackLoads : WorkoutGymLoad(rawValue: type)?.loads ?? dumbbellLoads }
    func exercise(_ id: String) -> WorkoutExercise? { exercises.first { $0.id == id } }
    var warmupSteps: [WorkoutWarmupStep] { profile.settings.warmupSteps.isEmpty ? warmupDefaults : profile.settings.warmupSteps }
}

/// Weights in a gym. The value is stored with the exercise as its kind of weight; other exercises use the weights at home.
nonisolated enum WorkoutGymLoad: String, CaseIterable, Identifiable {
    case barbell = "Barbell", dumbbells = "Gym dumbbells", machine = "Machine or cable"
    var id: Self { self }
    var name: String { switch self { case .barbell: loc("Barbell"); case .dumbbells: loc("Dumbbells in the gym"); case .machine: loc("Machine or cable") } }
    /// The weights of a machine, learned from the log. Many stacks go in steps of their own, such as 41, 48, 55 and 62 kg.
    /// Nil when the usual steps of 2.5 kg fit.
    static func stack(_ logged: [Double]) -> [Double]? {
        let known = Set(logged.map { ($0 * 10).rounded() / 10 }).filter { $0 > 0 }.sorted()
        guard known.count >= 3, known.count(where: { ($0 * 10).truncatingRemainder(dividingBy: 25) != 0 }) * 2 >= known.count else { return nil }
        // A little more than the weight below it is that weight with a small plate on top, not a step of the stack.
        let stack = known.enumerated().filter { $0.offset == 0 || $0.element - known[$0.offset - 1] >= 3 }.map(\.element)
        let steps = zip(stack, stack.dropFirst()).map { $1 - $0 }.filter { $0 <= 12 }.sorted()
        guard !steps.isEmpty, let low = stack.first, let high = stack.last else { return nil }
        let step = steps[steps.count / 2]
        // Weights that were never used: between two that were, and below and above them.
        let between = zip(stack, stack.dropFirst()).flatMap { Array(stride(from: $0 + step, through: $1 - step * 0.6, by: step)) }
        let all = known + between + Array(stride(from: low - step, to: 0, by: -step)) + Array(stride(from: high + step, through: 300, by: step))
        return Set(all.map { ($0 * 10).rounded() / 10 }).sorted()
    }
    var loads: [Double] {
        switch self {
        case .barbell: [10, 15] + Array(stride(from: 20, through: 300, by: 2.5))
        case .dumbbells: Array(stride(from: 1, through: 10, by: 1)) + Array(stride(from: 12, through: 60, by: 2))
        case .machine: Array(stride(from: 2.5, through: 300, by: 2.5))
        }
    }
}
