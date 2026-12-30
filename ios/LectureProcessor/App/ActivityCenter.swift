import ActivityKit
import Foundation
import Observation

/// Keeps the lock screen in step with the focus timer and the open workout, and runs its buttons.
/// The clocks there count by themselves, so an update is only needed when something changes.
final class ActivityCenter {
    static let shared = ActivityCenter()
    private var focus: FocusActivityAttributes.ContentState?
    private var workout: WorkoutActivityAttributes.ContentState?
    private var work: Task<Void, Never>?
    private var isFollowing = false

    func start() {
        guard !isFollowing else { return }
        isFollowing = true
        restore()
        ActivityCommands.handler = { command in ActivityCenter.shared.run(command); await ActivityCenter.shared.work?.value }
        follow()
    }

    /// iOS can start the app without a screen for a button on the lock screen. Without this there would be nothing to act on, and the activity would end.
    private func restore() {
        FocusStore.shared.activate()
        WorkoutStore.shared.restore()
    }

    /// Reads everything the lock screen shows, and again after each change.
    private func follow() {
        let next = withObservationTracking { (focusState(), workoutState()) } onChange: { Task { @MainActor in ActivityCenter.shared.follow() } }
        let title = WorkoutStore.shared.active?.session.title ?? ""
        guard next.0 != focus || next.1 != workout else { return }
        (focus, workout) = next
        let previous = work
        work = Task {
            await previous?.value
            await Self.show(next.0, stale: next.0?.paused == nil ? next.0?.end : nil, relevance: next.0?.paused == nil ? 50 : 10, attributes: FocusActivityAttributes())
            await Self.show(next.1, stale: next.1?.restEnd, relevance: 100, attributes: WorkoutActivityAttributes(title: title, start: .now))
        }
    }

    /// Starts, updates or ends the one activity of a kind. When both are there, the one with the highest relevance is on top.
    private static func show<Attributes: ActivityAttributes & SendableMetatype>(_ state: Attributes.ContentState?, stale: Date?, relevance: Double, attributes: Attributes) async where Attributes.ContentState: Sendable {
        let running = Activity<Attributes>.activities
        guard let state else {
            for activity in running { await activity.end(nil, dismissalPolicy: .immediate) }
            return
        }
        let content = ActivityContent(state: state, staleDate: stale, relevanceScore: relevance)
        if let activity = running.first(where: { $0.activityState == .active || $0.activityState == .stale }) {
            await activity.update(content)
            for other in running where other.id != activity.id { await other.end(nil, dismissalPolicy: .immediate) }
        } else if ActivityAuthorizationInfo().areActivitiesEnabled {
            _ = try? Activity.request(attributes: attributes, content: content)
        }
    }

    // MARK: What it shows

    private func focusState() -> FocusActivityAttributes.ContentState? {
        let store = FocusStore.shared
        guard let run = store.run else { return nil }
        let now = Date.now, elapsed = run.elapsed(at: now), start = Date(timeIntervalSinceReferenceDate: (now.timeIntervalSinceReferenceDate - elapsed).rounded())
        let title = run.phase.isBreak ? FocusText.phase(run.phase) : store.subject.isEmpty ? FocusText.name(store.label) : store.subject
        let detail = run.isPaused ? loc("Paused") : run.phase.isBreak ? loc("After this: round \(store.rounds.done + 1)") : run.mode == .stopwatch ? loc("Stopwatch") : loc("Round \(store.rounds.done + 1) of \(store.rounds.of)")
        return .init(title: title, detail: detail, isBreak: run.phase.isBreak, start: start, end: run.planned > 0 ? start.addingTimeInterval(run.planned) : nil, paused: run.isPaused ? run.display(at: now) : nil,
                     finished: run.phase.isBreak ? loc("The break is over") : loc("Focus time is over"))
    }

    private func workoutState() -> WorkoutActivityAttributes.ContentState? {
        let store = WorkoutStore.shared, rest = WorkoutRestTimer.shared
        guard let session = store.active?.session, session.status != .completed else { return nil }
        let logger = WorkoutLogger.current ?? WorkoutLogger()
        let done = WorkoutMath.completedSets(session), total = max(done, session.exercises.reduce(0) { $0 + $1.sets.count })
        var state = WorkoutActivityAttributes.ContentState(exercise: session.title, set: "", target: "", done: done, total: total, restStart: rest.endsAt?.addingTimeInterval(-rest.total), restEnd: rest.endsAt, restTitle: loc("Rest"), finished: total == 0 ? "" : loc("All sets done"))
        if let ref = logger.stopwatch?.ref ?? logger.selected ?? WorkoutFlow.firstOpen(in: session), let entry = logger.entry(ref.entry), let index = entry.sets.firstIndex(where: { $0.id == ref.set }) {
            let set = logger.filled(entry, index)
            state.exercise = entry.name
            state.set = loc("Set \(index + 1) of \(entry.sets.count)")
            state.needsTime = Self.needsTime(logger, entry, index)
            state.timedSince = logger.stopwatch?.start
            state.target = entry.tracking == .duration ? (set.seconds > 0 ? WorkoutFormat.rest(set.seconds) : "") : (entry.usesWeight ? "\(WorkoutFormat.kg(set.kg)) × \(set.reps)" : loc("\(set.reps) reps"))
        }
        return state
    }

    private static func needsTime(_ logger: WorkoutLogger, _ entry: WorkoutEntry, _ index: Int) -> Bool {
        entry.tracking == .duration && logger.stopwatch == nil && logger.filled(entry, index).seconds == 0
    }

    // MARK: Buttons

    /// The same button as on the logging screen: it starts the stopwatch when nothing was timed yet, and otherwise completes the set.
    private func completeSet() {
        let logger = WorkoutLogger.current ?? WorkoutLogger()
        guard let session = logger.session, let ref = logger.stopwatch?.ref ?? logger.selected ?? WorkoutFlow.firstOpen(in: session), let entry = logger.entry(ref.entry), let index = entry.sets.firstIndex(where: { $0.id == ref.set }) else { return }
        logger.select(ref)
        if Self.needsTime(logger, entry, index) { logger.startStopwatch(ref) } else { logger.completeSelected() }
    }

    private func run(_ command: ActivityCommand) {
        restore()
        switch command {
        case .focusToggle: FocusStore.shared.run?.isPaused == true ? FocusStore.shared.resume() : FocusStore.shared.pause()
        case .focusFinish: FocusStore.shared.stop()
        case .workoutSet: completeSet()
        case .workoutSkipRest: WorkoutRestTimer.shared.stop()
        case .workoutMoreRest: WorkoutRestTimer.shared.adjust(30)
        }
        follow()
    }
}
