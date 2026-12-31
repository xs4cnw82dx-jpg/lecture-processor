import Foundation

/// The muscles on the body map.
nonisolated enum Muscle: String, CaseIterable, Identifiable, Hashable {
    case chest, frontDelts, sideDelts, rearDelts, biceps, triceps, forearms, abs, obliques, traps, upperBack, lats, lowerBack, glutes, quads, hamstrings, adductors, calves
    var id: Self { self }
    var name: String {
        switch self {
        case .chest: loc("Chest")
        case .frontDelts: loc("Front delts")
        case .sideDelts: loc("Side delts")
        case .rearDelts: loc("Rear delts")
        case .biceps: loc("Biceps")
        case .triceps: loc("Triceps")
        case .forearms: loc("Forearms")
        case .abs: loc("Abs")
        case .obliques: loc("Obliques")
        case .traps: loc("Traps")
        case .upperBack: loc("Upper back")
        case .lats: loc("Lats")
        case .lowerBack: loc("Lower back")
        case .glutes: loc("Glutes")
        case .quads: loc("Quads")
        case .hamstrings: loc("Hamstrings")
        case .adductors: loc("Adductors")
        case .calves: loc("Calves")
        }
    }
}

/// Which muscles an exercise trains, from its name and its muscle group.
nonisolated struct WorkoutMuscles: Hashable {
    /// What the exercise is for.
    var main: Set<Muscle>
    /// What helps along.
    var also: Set<Muscle>

    private struct Rule { var words: [String]; var main: Set<Muscle>; var also: Set<Muscle> }
    /// The first rule that fits counts, so special movements come before general ones.
    private static let rules: [Rule] = [
        Rule(words: ["leg curl", "hamstring curl", "nordic", "beencurl"], main: [.hamstrings], also: [.calves]),
        Rule(words: ["wrist curl", "farmer", "polscurl"], main: [.forearms], also: [.traps]),
        Rule(words: ["leg extension", "beenextensie", "sissy squat", "wall sit"], main: [.quads], also: []),
        Rule(words: ["leg raise", "knee raise", "hanging raise"], main: [.abs], also: [.obliques]),
        Rule(words: ["calf", "kuit"], main: [.calves], also: []),
        Rule(words: ["hip thrust", "glute bridge", "kickback glute", "glute kickback", "hip abduction"], main: [.glutes], also: [.hamstrings]),
        Rule(words: ["adduct"], main: [.adductors], also: []),
        Rule(words: ["romanian", "rdl", "stiff leg", "good morning"], main: [.hamstrings], also: [.glutes, .lowerBack, .forearms]),
        Rule(words: ["back extension", "hyperextension", "superman"], main: [.lowerBack], also: [.glutes, .hamstrings]),
        Rule(words: ["deadlift"], main: [.glutes, .hamstrings, .lowerBack], also: [.quads, .traps, .upperBack, .forearms]),
        Rule(words: ["squat", "leg press", "lunge", "step up", "step-up", "pistol"], main: [.quads, .glutes], also: [.hamstrings, .adductors]),
        Rule(words: ["side plank", "russian twist", "woodchop", "side bend", "pallof", "copenhagen"], main: [.obliques], also: [.abs]),
        Rule(words: ["crunch", "sit-up", "sit up", "plank", "ab wheel", "rollout", "dead bug", "hollow", "mountain climber"], main: [.abs], also: [.obliques]),
        Rule(words: ["face pull"], main: [.rearDelts], also: [.upperBack, .traps]),
        Rule(words: ["rear delt", "reverse fly", "reverse db fly", "reverse pec", "bent-over fly", "bent over fly"], main: [.rearDelts], also: [.upperBack]),
        Rule(words: ["upright row"], main: [.sideDelts, .traps], also: [.biceps]),
        Rule(words: ["lateral raise", "side raise"], main: [.sideDelts], also: [.traps]),
        Rule(words: ["front raise"], main: [.frontDelts], also: [.sideDelts]),
        Rule(words: ["shrug"], main: [.traps], also: [.forearms]),
        Rule(words: ["pushdown", "triceps", "skull", "kickback", "overhead extension", "french press"], main: [.triceps], also: []),
        Rule(words: ["close-grip", "close grip bench", "diamond push"], main: [.triceps], also: [.chest, .frontDelts]),
        Rule(words: ["shoulder press", "overhead press", "military", "arnold", "pike push", "handstand", "landmine press", "z press"], main: [.frontDelts, .sideDelts], also: [.triceps, .traps]),
        Rule(words: ["fly", "flye", "pec deck", "crossover", "cable cross"], main: [.chest], also: [.frontDelts]),
        Rule(words: ["dip"], main: [.chest, .triceps], also: [.frontDelts]),
        Rule(words: ["bench", "incline", "decline", "chest press", "push-up", "push up", "pushup", "floor press", "opdruk"], main: [.chest], also: [.triceps, .frontDelts]),
        Rule(words: ["pullover", "straight-arm", "straight arm"], main: [.lats], also: [.triceps, .chest]),
        Rule(words: ["pulldown", "pull-up", "pull up", "pullup", "chin-up", "chin up", "chinup", "optrek"], main: [.lats], also: [.biceps, .upperBack, .forearms]),
        Rule(words: ["barbell row", "pendlay", "bent-over row", "bent over row", "t-bar"], main: [.upperBack, .lats], also: [.biceps, .rearDelts, .lowerBack]),
        Rule(words: ["row", "roei"], main: [.upperBack], also: [.lats, .biceps, .rearDelts]),
        Rule(words: ["hammer", "reverse curl", "zottman"], main: [.biceps], also: [.forearms]),
        Rule(words: ["curl"], main: [.biceps], also: [.forearms]),
    ]
    private static let groups: [(words: [String], muscles: Set<Muscle>)] = [
        (["rear delt", "achterste schouder"], [.rearDelts]), (["side delt"], [.sideDelts]), (["shoulder", "schouder", "delt"], [.frontDelts, .sideDelts]),
        (["chest", "borst", "pec"], [.chest]), (["lat"], [.lats]), (["lower back", "onderrug"], [.lowerBack]), (["back", "rug"], [.upperBack]), (["trap"], [.traps]),
        (["triceps"], [.triceps]), (["biceps"], [.biceps]), (["forearm", "onderarm", "grip"], [.forearms]), (["oblique"], [.obliques]), (["abs", "core", "buik"], [.abs, .obliques]),
        (["quad", "bovenbe"], [.quads]), (["glute", "bil"], [.glutes]), (["ham"], [.hamstrings]), (["adduct"], [.adductors]), (["cal", "kuit"], [.calves]), (["leg", "been", "benen"], [.quads, .glutes, .hamstrings]),
    ]

    init(name: String, group: String) {
        let name = name.lowercased()
        // A group can name two, such as "Quads/Glutes".
        var named = group.lowercased().split(whereSeparator: { "/,&+".contains($0) }).reduce(into: Set<Muscle>()) { all, part in
            if let found = Self.groups.first(where: { $0.words.contains { part.contains($0) } }) { all.formUnion(found.muscles) }
        }
        // In "Back/Lats" the first word says where the lats are.
        if named.contains(.lats) { named.remove(.upperBack) }
        // The group decides between rules: an incline curl is not an incline press.
        let rule = Self.rules.first { rule in (named.isEmpty || !rule.main.union(rule.also).isDisjoint(with: named)) && rule.words.contains { name.contains($0) } }
        // A row can be meant for the lats: then the group says what is the main muscle.
        let main = rule.map { named.isEmpty || !$0.main.isDisjoint(with: named) ? $0.main : named } ?? named
        self.main = main
        also = rule.map { $0.main.union($0.also).subtracting(main) } ?? []
    }
    init(_ entry: WorkoutEntry) { self.init(name: entry.name, group: entry.muscle) }
}

/// What the muscles did in one or more workouts.
nonisolated struct MuscleLoad: Hashable {
    /// The sets of one exercise.
    struct Part: Hashable, Identifiable { var name: String; var sets: Int; var isMain: Bool; var id: String { name } }
    /// Main sets first, then the most sets.
    private(set) var parts: [Muscle: [Part]] = [:]

    /// Completed sets without warm-ups.
    init(_ sessions: [WorkoutSession]) {
        for session in sessions { for entry in session.exercises { add(WorkoutMuscles(entry), entry.name, entry.sets.count { $0.completed && $0.kind != .warmup }) } }
        sort()
    }
    /// What a planned workout will train.
    init(planned items: [(name: String, group: String, sets: Int)]) {
        for item in items { add(WorkoutMuscles(name: item.name, group: item.group), item.name, item.sets) }
        sort()
    }
    private mutating func add(_ muscles: WorkoutMuscles, _ name: String, _ sets: Int) {
        guard sets > 0 else { return }
        for (list, isMain) in [(muscles.main, true), (muscles.also, false)] {
            for muscle in list {
                if let index = parts[muscle]?.firstIndex(where: { $0.name == name && $0.isMain == isMain }) { parts[muscle]?[index].sets += sets } else { parts[muscle, default: []].append(Part(name: name, sets: sets, isMain: isMain)) }
            }
        }
    }
    private mutating func sort() { parts = parts.mapValues { $0.sorted { ($0.isMain ? 1 : 0, $0.sets, $1.name) > ($1.isMain ? 1 : 0, $1.sets, $0.name) } } }

    var isEmpty: Bool { parts.isEmpty }
    func main(_ muscle: Muscle) -> Int { parts[muscle]?.reduce(0) { $0 + ($1.isMain ? $1.sets : 0) } ?? 0 }
    func also(_ muscle: Muscle) -> Int { parts[muscle]?.reduce(0) { $0 + ($1.isMain ? 0 : $1.sets) } ?? 0 }
    /// Main muscles, most sets first.
    var mains: [Muscle] { Muscle.allCases.filter { main($0) > 0 }.sorted { main($0) > main($1) } }
    var helpers: [Muscle] { Muscle.allCases.filter { main($0) == 0 && also($0) > 0 } }
}

/// One calendar week of training. It counts every workout by the day it was done, whether it came from the plan or not.
nonisolated struct WorkoutWeekTotal: Identifiable, Hashable {
    var monday: Date
    var sets = 0, planned = 0, workouts = 0, plannedWorkouts = 0, seconds = 0
    var volume = 0.0
    var muscles: [String: Int] = [:]
    var plannedMuscles: [String: Int] = [:]
    var id: Date { monday }

    /// The last twelve weeks, from the first one with a workout, up to the last week of the plan.
    static func all(_ history: [WorkoutSession], _ occurrences: [WorkoutOccurrence], _ exercises: [WorkoutExercise], warmups: Bool, today: Date = .now) -> [WorkoutWeekTotal] {
        var weeks: [Date: WorkoutWeekTotal] = [:]
        let current = WorkoutMath.monday(today), oldest = Calendar.current.date(byAdding: .weekOfYear, value: -11, to: current) ?? current
        func change(_ day: String, _ change: (inout WorkoutWeekTotal) -> Void) {
            guard let date = Format.day(day) else { return }
            let monday = WorkoutMath.monday(date)
            guard monday >= oldest else { return }
            change(&weeks[monday, default: WorkoutWeekTotal(monday: monday)])
        }
        for session in history {
            change(session.dayDone) { week in
                week.workouts += 1
                week.seconds += session.elapsedSeconds
                week.sets += WorkoutMath.completedSets(session, warmups: warmups)
                week.volume += WorkoutMath.volume(session, warmups: warmups)
                for entry in session.exercises {
                    let sets = entry.sets.count { $0.completed && $0.kind != .warmup }
                    if sets > 0 { week.muscles[group(entry.muscle), default: 0] += sets }
                }
            }
        }
        let known = Dictionary(exercises.map { ($0.id, $0.muscle) }, uniquingKeysWith: { first, _ in first })
        for item in occurrences where !item.optional && item.status != .skipped {
            change(item.date) { week in
                week.plannedWorkouts += 1
                for exercise in item.exercises {
                    week.planned += exercise.sets
                    week.plannedMuscles[group([known[exercise.exerciseID] ?? "", exercise.muscle].first { !$0.isEmpty } ?? ""), default: 0] += exercise.sets
                }
            }
        }
        guard let first = weeks.keys.min(), let last = weeks.keys.max() else { return [] }
        // Weeks without training stay visible as a gap.
        return sequence(first: min(first, current)) { Calendar.current.date(byAdding: .weekOfYear, value: 1, to: $0) }.prefix { $0 <= max(last, current) }.map { weeks[$0] ?? WorkoutWeekTotal(monday: $0) }
    }
    private static func group(_ name: String) -> String { name.isEmpty ? loc("Other") : name }
}
