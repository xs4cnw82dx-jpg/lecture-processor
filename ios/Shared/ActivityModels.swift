#if os(iOS)
import ActivityKit
import AppIntents
import Foundation

/// The focus timer on the lock screen. Texts arrive translated, because the widget does not know the language of the app.
nonisolated struct FocusActivityAttributes: ActivityAttributes {
    nonisolated struct ContentState: Codable, Hashable, Sendable {
        var title: String
        var detail: String
        var isBreak = false
        /// Where the clock counts from. For a stopwatch this is the start without pauses.
        var start: Date
        /// Empty for a stopwatch.
        var end: Date?
        /// The time on the clock while it stands still.
        var paused: Double?
        /// Shown when the end has passed.
        var finished: String
    }
}

/// The open workout on the lock screen.
nonisolated struct WorkoutActivityAttributes: ActivityAttributes {
    nonisolated struct ContentState: Codable, Hashable, Sendable {
        var exercise: String
        /// "Set 2 of 4"
        var set: String
        /// Which set that is. The button completes this one, also when the workout has gone on in the meantime.
        var setRef: String?
        /// "60 kg × 8"
        var target: String
        var done: Int
        var total: Int
        var restStart: Date?
        var restEnd: Date?
        var restTitle: String
        var finished: String
        /// A plank or run that starts with the stopwatch instead of a check mark.
        var needsTime = false
        /// The stopwatch runs since this moment.
        var timedSince: Date?
        /// "RIR set 2": how many reps were left in the set that was just done.
        var effortTitle: String?
        /// The set that is asked about: a tap can arrive when the workout has already gone on.
        var effortSet: String?
        /// The answer or the estimate.
        var effortLeft: Int?
        var effortIsOwn: Bool?
        /// The set that comes now is counted in reps, so they can be changed before the check mark.
        var hasReps: Bool?
    }
    var title: String
    var start: Date
}

/// Buttons on the lock screen. iOS runs them inside the app, where `handler` is set.
nonisolated enum ActivityCommand: String, Sendable { case focusToggle, focusFinish, workoutSkipRest, workoutMoreRest }

enum ActivityCommands {
    static var handler: ((ActivityCommand) async -> Void)?
    static var complete: ((_ set: String) async -> Void)?
    static var effort: ((_ left: Int, _ set: String) async -> Void)?
    static var reps: ((_ change: Int, _ set: String) async -> Void)?
}

struct FocusToggleIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Pause or resume the focus timer"
    static let isDiscoverable = false
    func perform() async throws -> some IntentResult { await ActivityCommands.handler?(.focusToggle); return .result() }
}
struct FocusFinishIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Finish the focus timer"
    static let isDiscoverable = false
    func perform() async throws -> some IntentResult { await ActivityCommands.handler?(.focusFinish); return .result() }
}
struct WorkoutSetIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Complete the set"
    static let isDiscoverable = false
    @Parameter(title: "Set") var set: String
    init() {}
    init(set: String) { self.set = set }
    func perform() async throws -> some IntentResult { await ActivityCommands.complete?(set); return .result() }
}
struct WorkoutSkipRestIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Skip the rest"
    static let isDiscoverable = false
    func perform() async throws -> some IntentResult { await ActivityCommands.handler?(.workoutSkipRest); return .result() }
}
struct WorkoutEffortIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Set the reps in reserve"
    static let isDiscoverable = false
    @Parameter(title: "Reps in reserve") var left: Int
    @Parameter(title: "Set") var set: String
    init() {}
    init(left: Int, set: String) { self.left = left; self.set = set }
    func perform() async throws -> some IntentResult { await ActivityCommands.effort?(left, set); return .result() }
}
struct WorkoutRepsIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Change the reps"
    static let isDiscoverable = false
    @Parameter(title: "Change") var change: Int
    @Parameter(title: "Set") var set: String
    init() {}
    init(change: Int, set: String) { self.change = change; self.set = set }
    func perform() async throws -> some IntentResult { await ActivityCommands.reps?(change, set); return .result() }
}
struct WorkoutMoreRestIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Rest 30 seconds longer"
    static let isDiscoverable = false
    func perform() async throws -> some IntentResult { await ActivityCommands.handler?(.workoutMoreRest); return .result() }
}
#endif
