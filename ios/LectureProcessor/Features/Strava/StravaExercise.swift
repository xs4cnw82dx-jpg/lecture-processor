import Foundation

/// The name that Strava has for an exercise. Strava makes its workout log and its muscle map from these names, and refuses a whole workout with a name
/// that is not in its list: developers.strava.com/docs/uploads, under "Supported Exercises".
nonisolated enum StravaExercise {
    private enum Gear { case barbell, dumbbell, kettlebell, cable, machine, smith, body }

    private struct Rule {
        /// One of these has to be in the name, and all of `also`.
        var words: [String]
        var also: [String]
        var type: String
        var by: [Gear: String]
        init(_ words: [String], also: [String] = [], _ type: String, _ by: [Gear: String] = [:]) { (self.words, self.also, self.type, self.by) = (words, also, type, by) }
    }

    /// The first rule that fits counts, so special movements come before general ones.
    private static let rules: [Rule] = [
        // Carries and cardio
        Rule(["farmer"], "FARMERS_WALK"), Rule(["suitcase"], "SUITCASE_CARRY"), Rule(["dead hang"], "DEAD_HANG"),
        Rule(["rowing machine", "roeimachine", "rower"], "ROWING_MACHINE"), Rule(["ski erg", "skierg"], "SKI_ERG"), Rule(["jump rope", "touwtje"], "JUMP_ROPE"),
        Rule(["kettlebell swing", "kb swing"], "KETTLEBELL_SWING"), Rule(["burpee"], "BURPEE"), Rule(["box jump"], "BOX_JUMP"), Rule(["jumping jack"], "JUMPING_JACKS"),
        Rule(["thruster"], "THRUSTERS", [.dumbbell: "DUMBBELL_THRUSTERS"]), Rule(["clean and jerk"], "CLEAN_AND_JERK"), Rule(["power clean"], "BARBELL_POWER_CLEAN"), Rule(["snatch"], "BARBELL_SNATCH", [.dumbbell: "SINGLE_ARM_DUMBBELL_SNATCH", .kettlebell: "SINGLE_ARM_KETTLEBELL_SNATCH"]),
        Rule(["turkish get"], "TURKISH_GET_UP"),
        // Legs
        Rule(["nordic"], "NORDIC_CURL"),
        Rule(["leg curl", "hamstring curl", "beencurl"], also: ["seated"], "MACHINE_LEG_CURL_SEATED"), Rule(["leg curl", "hamstring curl", "beencurl"], also: ["standing"], "STANDING_LEG_CURL"),
        Rule(["leg curl", "hamstring curl", "beencurl"], "LEG_CURL_GENERIC"),
        Rule(["leg extension", "beenextensie"], "MACHINE_LEG_EXTENSION"), Rule(["sissy squat"], "SISSY_SQUAT"), Rule(["wall sit"], "WALL_SIT"),
        Rule(["calf", "kuit"], also: ["seated"], "SEATED_CALF_RAISE", [.dumbbell: "SEATED_DUMBBELL_CALF_RAISE"]),
        Rule(["calf", "kuit"], also: ["single"], "SINGLE_LEG_STANDING_CALF_RAISE", [.dumbbell: "SINGLE_LEG_DUMBBELL_STANDING_CALF_RAISE", .barbell: "SINGLE_LEG_BARBELL_CALF_RAISE"]),
        Rule(["calf press"], "MACHINE_CALF_PRESS"), Rule(["calf", "kuit"], also: ["standing"], "STANDING_CALF_RAISE"), Rule(["calf", "kuit"], "CALF_RAISE_GENERIC"), Rule(["tibialis"], "TIBIALIS_RAISE"),
        Rule(["hip thrust"], "HIP_THRUST", [.barbell: "BARBELL_HIP_THRUST", .dumbbell: "DUMBBELL_HIP_THRUST", .machine: "MACHINE_HIP_THRUST"]),
        Rule(["glute bridge"], also: ["single"], "SINGLE_LEG_GLUTE_BRIDGE"), Rule(["glute bridge"], "GLUTE_BRIDGE"),
        Rule(["glute kickback", "kickback glute"], "GLUTE_KICKBACK_ON_FLOOR", [.cable: "CABLE_KICKBACK", .machine: "MACHINE_GLUTE_KICKBACK"]),
        Rule(["hip abduct", "abductor", "abductie"], "MACHINE_HIP_ABDUCTION", [.cable: "CABLE_HIP_ABDUCTION", .body: "STANDING_HIP_ABDUCTION"]), Rule(["adduct"], "MACHINE_HIP_ADDUCTION", [.cable: "STANDING_ADDUCTION", .body: "STANDING_ADDUCTION"]),
        Rule(["romanian", "rdl", "stiff leg"], also: ["single"], "SINGLE_LEG_ROMANIAN_DEADLIFTS", [.dumbbell: "SINGLE_LEG_DUMBBELL_ROMANIAN_DEADLIFTS", .barbell: "SINGLE_LEG_BARBELL_ROMANIAN_DEADLIFTS", .body: "SINGLE_LEG_BODYWEIGHT_ROMANIAN_DEADLIFTS"]),
        Rule(["romanian", "rdl", "stiff leg"], "ROMANIAN_DEADLIFTS", [.dumbbell: "DUMBBELL_ROMANIAN_DEADLIFTS", .barbell: "BARBELL_ROMANIAN_DEADLIFT", .cable: "CABLE_RDL"]),
        Rule(["good morning"], "GOOD_MORNING", [.barbell: "BARBELL_GOOD_MORNING", .cable: "CABLE_GOOD_MORNING"]),
        Rule(["reverse hyper"], "REVERSE_HYPER"), Rule(["back extension", "hyperextension", "rugextensie"], "BACK_EXTENSION", [.machine: "MACHINE_BACK_EXTENSION"]), Rule(["superman"], "SUPERMAN_FROM_FLOOR"),
        Rule(["deadlift"], also: ["sumo"], "SUMO_DEADLIFT"), Rule(["trap bar", "hex bar"], "TRAP_BAR_DEADLIFT"), Rule(["rack pull"], "RACK_PULL"),
        Rule(["deadlift"], "DEADLIFT_GENERIC", [.barbell: "BARBELL_DEADLIFT", .dumbbell: "DUMBBELL_DEADLIFT", .kettlebell: "KETTLEBELL_DEADLIFT"]),
        Rule(["bulgarian"], "DUMBBELL_BULGARIAN_SPLIT_SQUATS", [.barbell: "BARBELL_BULGARIAN_SPLIT_SQUAT"]), Rule(["split squat"], "STATIC_LUNGE", [.dumbbell: "DUMBBELL_SPLIT_SQUAT", .barbell: "BARBELL_SPLIT_SQUAT"]),
        Rule(["goblet"], "GOBLET_SQUAT"), Rule(["hack squat"], "MACHINE_HACK_SQUAT"), Rule(["front squat"], "BARBELL_FRONT_SQUAT"), Rule(["overhead squat"], "OVERHEAD_SQUAT"), Rule(["pistol"], "PISTOL_SQUAT"), Rule(["sumo squat"], "SUMO_SQUAT"), Rule(["belt squat"], "BELT_SQUAT"),
        Rule(["leg press"], also: ["single"], "MACHINE_SINGLE_LEG_PRESS"), Rule(["leg press", "beenpers"], "MACHINE_LEG_PRESS"),
        Rule(["walking lunge"], "WALKING_LUNGE", [.dumbbell: "DUMBBELL_WALKING_LUNGES"]), Rule(["reverse lunge"], "REVERSE_LUNGE", [.dumbbell: "DUMBBELL_REVERSE_LUNGE", .barbell: "BARBELL_REVERSE_LUNGE"]),
        Rule(["side lunge", "lateral lunge"], "SIDE_LUNGE"), Rule(["lunge", "uitval"], "LUNGE_GENERIC", [.barbell: "BARBELL_LUNGE", .smith: "SMITH_MACHINE_LUNGE", .kettlebell: "KETTLEBELL_LUNGE"]), Rule(["step up"], "STEP_UP", [.barbell: "BARBELL_STEP_UP"]),
        Rule(["squat"], "SQUAT_GENERIC", [.barbell: "BARBELL_BACK_SQUAT", .dumbbell: "DUMBBELL_SQUAT", .kettlebell: "KETTLEBELL_SQUAT", .smith: "SMITH_MACHINE_SQUAT", .body: "AIR_SQUAT"]),
        // Core
        Rule(["toes to bar"], "TOES_TO_BAR"), Rule(["hanging leg raise", "hanging raise"], "HANGING_LEG_RAISE"), Rule(["knee raise"], "HANGING_KNEE_RAISE"), Rule(["leg raise"], "LYING_STRAIGHT_LEG_RAISE"),
        Rule(["copenhagen"], "LL_COPENHAGEN_PLANK"), Rule(["side plank", "zijplank"], "SIDE_PLANK"), Rule(["plank"], "PLANK_GENERIC"), Rule(["russian twist"], "RUSSIAN_TWIST", [.dumbbell: "DUMBBELL_RUSSIAN_TWIST"]),
        Rule(["woodchop", "wood chop"], "CABLE_WOODCHOP"), Rule(["side bend"], "SIDE_BEND", [.dumbbell: "DUMBBELL_SIDE_BEND", .cable: "CABLE_SIDE_BEND"]), Rule(["pallof"], "PALLOF_PRESS"),
        Rule(["bicycle"], "BICYCLE_CRUNCH"), Rule(["reverse crunch"], "REVERSE_CRUNCH"), Rule(["crunch"], "CRUNCH", [.cable: "CABLE_CRUNCH", .machine: "AB_CRUNCH_MACHINE"]), Rule(["sit up", "situp"], "SIT_UP_GENERIC"),
        Rule(["ab wheel", "rollout"], "AB_WHEEL_ROLLOUT", [.barbell: "BARBELL_ROLLOUT"]), Rule(["dead bug", "deadbug"], "DEADBUG"), Rule(["hollow"], "HOLLOW_ROCK"), Rule(["mountain climber"], "MOUNTAIN_CLIMBER"), Rule(["bird dog"], "BIRD_DOG"),
        // Shoulders
        Rule(["face pull"], "FACE_PULL"),
        Rule(["rear delt", "reverse fly", "reverse db fly", "reverse dumbbell fly", "reverse pec", "bent over fly"], "DUMBBELL_REAR_DELT_FLY", [.cable: "CABLE_REAR_DELT_FLY", .machine: "MACHINE_REAR_DELT_REVERSE_FLY"]),
        Rule(["upright row"], "BARBELL_UPRIGHT_ROW", [.cable: "CABLE_UPRIGHT_ROW", .kettlebell: "KETTLEBELL_UPRIGHT_ROW"]),
        Rule(["lateral raise", "side raise"], also: ["seated"], "SEATED_DUMBBELL_LATERAL_RAISE", [.cable: "CABLE_LATERAL_RAISE"]), Rule(["lateral raise", "side raise"], "LATERAL_RAISE_GENERIC", [.cable: "CABLE_LATERAL_RAISE"]), Rule(["front raise"], "FRONT_RAISE"),
        // Push-ups and dips, before the presses with the same words
        Rule(["handstand"], "HANDSTAND_PUSH_UP"), Rule(["pike push"], "PIKE_PUSH_UP"),
        Rule(["push up", "pushup", "opdruk"], also: ["close grip"], "DIAMOND_PUSH_UP"), Rule(["diamond"], "DIAMOND_PUSH_UP"), Rule(["push up", "pushup"], also: ["elevated"], "DECLINE_PUSH_UP"), Rule(["push up", "pushup"], also: ["decline"], "DECLINE_PUSH_UP"),
        Rule(["push up", "pushup"], also: ["incline"], "INCLINE_PUSH_UP"), Rule(["push up", "pushup", "opdruk"], "PUSH_UP_GENERIC"),
        Rule(["bench dip"], "BENCH_DIP"), Rule(["dip"], also: ["assist"], "ASSISTED_CHEST_DIP"), Rule(["dip"], also: ["weight"], "WEIGHTED_CHEST_DIP"), Rule(["dip"], also: ["machine"], "SEATED_DIP_MACHINE"), Rule([" dip", "dips"], "CHEST_DIP"),
        // Triceps
        Rule(["skull"], "SKULL_CRUSHER", [.dumbbell: "DUMBBELL_SKULLCRUSHER"]),
        Rule(["french press", "overhead triceps", "overhead tricep", "overhead extension"], "OVERHEAD_DUMBBELL_TRICEPS_EXTENSION", [.cable: "CABLE_OVERHEAD_TRICEPS_EXTENSION", .machine: "CABLE_OVERHEAD_TRICEPS_EXTENSION", .barbell: "SEATED_BARBELL_OVERHEAD_TRICEPS_EXTENSION"]),
        Rule(["kickback"], "DUMBBELL_KICKBACK"), Rule(["pushdown", "pressdown"], "CABLE_TRICEPS_PUSHDOWN"), Rule(["tricep"], "TRICEPS_EXTENSION_GENERIC", [.machine: "MACHINE_TRICEP_EXTENSION"]),
        // Curls, before "incline" and "machine" can mean a press
        Rule(["wrist curl", "polscurl"], also: ["reverse"], "DUMBBELL_REVERSE_WRIST_CURL", [.barbell: "BARBELL_REVERSE_WRIST_CURL"]), Rule(["wrist curl", "polscurl"], "DUMBBELL_WRIST_CURL", [.barbell: "BARBELL_WRIST_CURL"]),
        Rule(["cross body"], "CROSS_BODY_HAMMER_CURL"), Rule(["hammer"], also: ["curl"], "DUMBBELL_HAMMER_CURL", [.cable: "CABLE_HAMMER_CURL"]), Rule(["zottman"], "DUMBBELL_ZOTTMAN_CURL"), Rule(["concentration"], "CONCENTRATION_CURL"), Rule(["spider"], "SPIDER_CURL"), Rule(["bayesian"], "BAYESIAN_CURL"),
        Rule(["preacher", "scott"], "CURL_GENERIC", [.machine: "PREACHER_CURL_MACHINE", .barbell: "EZ_BAR_PREACHER_CURL"]), Rule(["reverse curl"], "BARBELL_REVERSE_CURL"), Rule(["curl"], also: ["incline"], "INCLINE_DUMBBELL_BICEPS_CURL"),
        Rule(["curl"], "CURL_GENERIC", [.dumbbell: "STANDING_DUMBBELL_BICEPS_CURL", .barbell: "BARBELL_BICEPS_CURL", .cable: "CABLE_BICEPS_CURL", .machine: "MACHINE_BICEP_CURL", .kettlebell: "KETTLEBELL_BICEPS_CURL"]),
        // Shoulder presses
        Rule(["arnold"], "ARNOLD_PRESS"), Rule(["z press"], "Z_PRESS"), Rule(["push press"], "PUSH_PRESS", [.barbell: "BARBELL_PUSH_PRESS", .dumbbell: "DUMBBELL_PUSH_PRESS"]),
        Rule(["shoulder press", "overhead press", "military", "schouderdruk"], also: ["seated"], "SEATED_DUMBBELL_SHOULDER_PRESS", [.barbell: "SEATED_BARBELL_PRESS", .machine: "MACHINE_SEATED_SHOULDER_PRESS", .smith: "SMITH_MACHINE_OVERHEAD_PRESS"]),
        Rule(["shoulder press", "overhead press", "military", "schouderdruk"], "SHOULDER_PRESS_GENERIC", [.dumbbell: "OVERHEAD_DUMBBELL_PRESS", .barbell: "OVERHEAD_BARBELL_PRESS", .machine: "MACHINE_SEATED_SHOULDER_PRESS", .smith: "SMITH_MACHINE_OVERHEAD_PRESS"]),
        // Chest
        Rule(["pec deck", "butterfly"], "PEC_DECK_BUTTERFLY"), Rule(["crossover", "cable cross"], "CABLE_CROSSOVER"), Rule([" fly", "chest fly"], also: ["incline"], "INCLINE_DUMBBELL_FLYE", [.cable: "INCLINE_CABLE_FLY"]),
        Rule([" fly", "chest fly"], "FLYE_GENERIC", [.dumbbell: "DUMBBELL_FLYE", .cable: "CABLE_CROSSOVER", .machine: "MACHINE_CHEST_FLY", .kettlebell: "KETTLEBELL_FLYE"]),
        Rule(["floor press"], "FLOOR_BENCH_PRESS", [.dumbbell: "DUMBBELL_FLOOR_PRESS", .barbell: "BARBELL_FLOOR_PRESS"]), Rule(["close grip"], also: ["bench"], "CLOSE_GRIP_BARBELL_BENCH_PRESS", [.dumbbell: "CLOSE_GRIP_DUMBBELL_CHEST_PRESS"]),
        Rule(["press", "bench"], also: ["incline"], "INCLINE_BARBELL_BENCH_PRESS", [.dumbbell: "INCLINE_DUMBBELL_BENCH_PRESS", .machine: "MACHINE_INCLINE_CHEST_PRESS", .smith: "SMITH_MACHINE_INCLINE_BENCH_PRESS"]), Rule(["press", "bench"], also: ["decline"], "MACHINE_DECLINE_BENCH_PRESS", [.dumbbell: "DECLINE_DUMBBELL_BENCH_PRESS"]),
        Rule(["bench", "chest press", "bankdruk", "borstpers"], "BENCH_PRESS_GENERIC", [.dumbbell: "DUMBBELL_BENCH_PRESS", .barbell: "BARBELL_BENCH_PRESS", .machine: "MACHINE_CHEST_PRESS"]),
        // Back
        Rule(["straight arm"], "STRAIGHT_ARM_PULLDOWN"), Rule(["pullover"], "DUMBBELL_PULLOVER", [.machine: "MACHINE_PULLOVER", .cable: "STRAIGHT_ARM_PULLDOWN"]),
        Rule(["pulldown", "pull down"], also: ["single"], "SINGLE_ARM_LAT_PULLDOWN"), Rule(["pulldown", "pull down"], also: ["neutral"], "NEUTRAL_GRIP_LAT_PULLDOWN"), Rule(["pulldown", "pull down"], "LAT_PULLDOWN"),
        Rule(["muscle up"], "MUSCLE_UP"), Rule(["chin up", "chinup"], also: ["assist"], "ASSISTED_CHIN_UP"), Rule(["chin up", "chinup"], also: ["weighted"], "WEIGHTED_CHIN_UP"), Rule(["chin up", "chinup"], "CLOSE_GRIP_CHIN_UP"),
        Rule(["pull up", "pullup", "optrek"], also: ["assist"], "MACHINE_ASSISTED_PULL_UP"), Rule(["pull up", "pullup"], also: ["neutral"], "NEUTRAL_GRIP_PULL_UP"), Rule(["pull up", "pullup"], also: ["wide"], "WIDE_PULL_UP"), Rule(["pull up", "pullup"], also: ["lean back"], "GIRONDA_STERNUM_PULL_UP"),
        Rule(["pull up", "pullup", "optrek"], "PULL_UP_GENERIC"),
        Rule(["t bar"], "T_BAR_ROW"), Rule(["landmine row"], "LANDMINE_ROW"), Rule(["inverted row"], "INVERTED_ROW"), Rule(["chest supported", "seal row"], "CHEST_SUPPORTED_ROW", [.machine: "MACHINE_CHEST_SUPPORTED_ROW"]), Rule(["renegade"], "RENEGADE_ROW"), Rule(["pendlay"], "BENT_OVER_BARBELL_ROW"),
        Rule([" row", "row ", "roei"], also: ["bent over"], "BENT_OVER_ROW", [.dumbbell: "BENT_OVER_DUMBBELL_ROW", .barbell: "BENT_OVER_BARBELL_ROW"]), Rule([" row", "row ", "roei"], also: ["cable"], "SEATED_CABLE_ROW"),
        Rule([" row", "row ", "roei"], "ROW_GENERIC", [.dumbbell: "DUMBBELL_ROW", .barbell: "BENT_OVER_BARBELL_ROW", .kettlebell: "KETTLEBELL_ROW", .machine: "MACHINE_SEATED_ROW", .smith: "SMITH_MACHINE_ROW"]),
        Rule(["shrug"], "SHRUG_GENERIC", [.barbell: "BARBELL_SHRUG", .dumbbell: "DUMBBELL_SHRUG"]),
    ]

    /// For an exercise with a name that says nothing. The muscle map is then still right.
    private static let general: [Muscle: String] = [
        .chest: "BENCH_PRESS_GENERIC", .frontDelts: "SHOULDER_PRESS_GENERIC", .sideDelts: "LATERAL_RAISE_GENERIC", .rearDelts: "DUMBBELL_REAR_DELT_FLY", .biceps: "CURL_GENERIC", .triceps: "TRICEPS_EXTENSION_GENERIC", .forearms: "DUMBBELL_WRIST_CURL",
        .abs: "CORE_GENERIC", .obliques: "CORE_GENERIC", .traps: "SHRUG_GENERIC", .upperBack: "ROW_GENERIC", .lats: "PULL_UP_GENERIC", .lowerBack: "HYPEREXTENSION_GENERIC", .glutes: "HIP_RAISE_GENERIC", .quads: "SQUAT_GENERIC", .hamstrings: "LEG_CURL_GENERIC",
        .adductors: "HIP_STABILITY_GENERIC", .calves: "CALF_RAISE_GENERIC",
    ]

    static func type(name: String, group: String, load: String) -> String {
        let name = name.lowercased().replacing("-", with: " ")
        if let rule = rules.first(where: { rule in rule.words.contains { name.contains($0) } && rule.also.allSatisfy { name.contains($0) } }) { return gear(name, load).flatMap { rule.by[$0] } ?? rule.type }
        let main = WorkoutMuscles(name: name, group: group).main
        return Muscle.allCases.first { main.contains($0) }.flatMap { general[$0] } ?? "TOTAL_BODY_GENERIC"
    }
    static func type(_ entry: WorkoutEntry) -> String { type(name: entry.name, group: entry.muscle, load: entry.loadType) }
    /// What it is done with, in one word. Nil when nothing says so.
    static func equipment(_ entry: WorkoutEntry) -> String? {
        switch gear(entry.name.lowercased().replacing("-", with: " "), entry.loadType) {
        case .barbell: loc("Barbell")
        case .dumbbell: loc("Dumbbell")
        case .kettlebell: loc("Kettlebell")
        // The app does not know which of these a pulldown is, so they share a word.
        case .cable, .machine, .smith: loc("Machine")
        case .body: loc("Bodyweight")
        case nil: entry.usesWeight ? nil : loc("Bodyweight")
        }
    }
    /// Every name that can be sent, to compare with the list of Strava.
    static var all: Set<String> { Set(rules.flatMap { [$0.type] + $0.by.values } + general.values + ["TOTAL_BODY_GENERIC"]) }

    /// What the name says goes before the kind of weight that was chosen.
    private static func gear(_ name: String, _ load: String) -> Gear? {
        let words = Set(name.split(separator: " ").map(String.init)), load = load.lowercased()
        if name.contains("smith") { return .smith }
        if name.contains("cable") || name.contains("kabel") { return .cable }
        if name.contains("machine") { return .machine }
        if name.contains("kettlebell") || words.contains("kb") { return .kettlebell }
        if name.contains("barbell") || words.contains("bb") || words.contains("ez") { return .barbell }
        if name.contains("dumbbell") || words.contains("db") { return .dumbbell }
        if load.contains("barbell") { return .barbell }
        if load.contains("db") || load.contains("dumbbell") { return .dumbbell }
        if load.contains("machine") { return .machine }
        return load.contains("bodyweight") || load.contains("bw") ? .body : nil
    }
}
