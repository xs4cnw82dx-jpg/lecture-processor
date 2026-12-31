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
        /// The answer or the estimate.
        var effortLeft: Int?
        var effortIsOwn: Bool?
    }
    var title: String
    var start: Date
}

/// Buttons on the lock screen. iOS runs them inside the app, where `handler` is set.
nonisolated enum ActivityCommand: String, Sendable { case focusToggle, focusFinish, workoutSet, workoutSkipRest, workoutMoreRest }

enum ActivityCommands {
    static var handler: ((ActivityCommand) async -> Void)?
    static var effort: ((Int) async -> Void)?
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
    func perform() async throws -> some IntentResult { await ActivityCommands.handler?(.workoutSet); return .result() }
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
    init() {}
    init(left: Int) { self.left = left }
    func perform() async throws -> some IntentResult { await ActivityCommands.effort?(left); return .result() }
}
struct WorkoutMoreRestIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Rest 30 seconds longer"
    static let isDiscoverable = false
    func perform() async throws -> some IntentResult { await ActivityCommands.handler?(.workoutMoreRest); return .result() }
}
