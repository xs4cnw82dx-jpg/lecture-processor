#if os(iOS)
import ActivityKit
import Foundation
import Observation
import UIKit

/// Keeps the lock screen in step with the focus timer and the open workout, and runs its buttons.
/// The clocks there count by themselves, so an update is only needed when something changes.
final class ActivityCenter {
    static let shared = ActivityCenter()
    private var focus: FocusActivityAttributes.ContentState?
    private var workout: WorkoutActivityAttributes.ContentState?
    private var work: Task<Void, Never>?
    private var isFollowing = false
    /// Goes up with every look, so only the last one waits for a change.
    private var looks = 0
    /// iOS refused to show something, which it does when the app is not open.
    private var isMissing = false
    /// What an earlier start of the app left on the lock screen is only known after the first time.
    private var hasShown = false

    func start() {
        guard !isFollowing else { return }
        isFollowing = true
        restore()
        ActivityCommands.handler = { command in ActivityCenter.shared.run(command); await ActivityCenter.shared.work?.value }
        ActivityCommands.complete = { set in ActivityCenter.shared.completeSet(set); await ActivityCenter.shared.work?.value }
        ActivityCommands.reps = { change, set in ActivityCenter.shared.changeReps(change, set); await ActivityCenter.shared.work?.value }
        ActivityCommands.effort = { left, set in ActivityCenter.shared.setLeft(left, set); await ActivityCenter.shared.work?.value }
        NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in MainActor.assumeIsolated { ActivityCenter.shared.tryAgain() } }
        follow()
    }
    private func tryAgain() {
        guard isMissing else { return }
        (isMissing, focus, workout) = (false, nil, nil)
        follow()
    }

    /// iOS can start the app without a screen for a button on the lock screen. Without this there would be nothing to act on, and the activity would end.
    private func restore() {
        FocusStore.shared.activate()
        WorkoutStore.shared.restore()
    }

    /// Reads everything the lock screen shows, and again after each change.
    func follow() {
        guard isFollowing else { return }
        looks += 1
        let look = looks
        let next = withObservationTracking { (focusState(), workoutState()) } onChange: { Task { @MainActor in if ActivityCenter.shared.looks == look { ActivityCenter.shared.follow() } } }
        let title = WorkoutStore.shared.active?.session.title ?? ""
        guard !hasShown || next.0 != focus || next.1 != workout else { return }
        (focus, workout, hasShown) = (next.0, next.1, true)
        let previous = work
        work = Task {
            await previous?.value
            let hasFocus = await Self.show(next.0, stale: next.0?.paused == nil ? next.0?.end : nil, relevance: next.0?.paused == nil ? 50 : 10, attributes: FocusActivityAttributes())
            let hasWorkout = await Self.show(next.1, stale: next.1?.restEnd, relevance: 100, attributes: WorkoutActivityAttributes(title: title, start: .now))
            isMissing = !hasFocus || !hasWorkout
        }
    }

    /// Starts, updates or ends the one activity of a kind. When both are there, the one with the highest relevance is on top. False when iOS refused.
    private static func show<Attributes: ActivityAttributes & SendableMetatype>(_ state: Attributes.ContentState?, stale: Date?, relevance: Double, attributes: Attributes) async -> Bool where Attributes.ContentState: Sendable {
        let running = Activity<Attributes>.activities
        guard let state else {
            for activity in running { await activity.end(nil, dismissalPolicy: .immediate) }
            return true
        }
        let content = ActivityContent(state: state, staleDate: stale, relevanceScore: relevance)
        if let activity = running.first(where: { $0.activityState == .active || $0.activityState == .stale }) {
            await activity.update(content)
            for other in running where other.id != activity.id { await other.end(nil, dismissalPolicy: .immediate) }
        } else if ActivityAuthorizationInfo().areActivitiesEnabled {
            return (try? Activity.request(attributes: attributes, content: content)) != nil
        }
        return true
    }

    // MARK: What it shows

    private func focusState() -> FocusActivityAttributes.ContentState? {
        let store = FocusStore.shared
        guard let run = store.run else { return nil }
        let now = Date.now, elapsed = run.elapsed(at: now), start = Date(timeIntervalSinceReferenceDate: (now.timeIntervalSinceReferenceDate - elapsed).rounded())
        let title = run.phase.isBreak ? FocusText.phase(run.phase) : store.title
        let detail = run.isPaused ? loc("Paused") : run.phase.isBreak ? loc("After this: round \(run.phase == .longBreak ? 1 : store.rounds.done + 1)") : run.mode == .stopwatch ? loc("Stopwatch") : loc("Round \(store.rounds.done + 1) of \(store.rounds.of)")
        return .init(title: title, detail: detail, isBreak: run.phase.isBreak, start: start, end: run.planned > 0 ? start.addingTimeInterval(run.planned) : nil, paused: run.isPaused ? run.display(at: now) : nil,
                     finished: run.phase.isBreak ? loc("The break is over") : loc("Focus time is over"))
    }

    private func workoutState() -> WorkoutActivityAttributes.ContentState? {
        let store = WorkoutStore.shared, rest = WorkoutRestTimer.shared
        guard let session = store.active?.session, session.status != .completed else { return nil }
        let logger = WorkoutLogger.current ?? WorkoutLogger()
        // Without the warm-ups, as in the app.
        let done = WorkoutMath.completedSets(session), total = WorkoutMath.plannedSets(session)
        var state = WorkoutActivityAttributes.ContentState(exercise: session.title, set: "", target: "", done: done, total: total, restStart: rest.endsAt?.addingTimeInterval(-rest.total), restEnd: rest.endsAt, restTitle: loc("Rest"), finished: total == 0 ? "" : loc("All sets done"))
        if let (ref, entry, index) = logger.inHand {
            state.exercise = entry.name
            state.set = WorkoutFlow.title(entry, index)
            state.setRef = ref.text
            state.needsTime = Self.needsTime(logger, entry, index)
            state.timedSince = logger.stopwatch.flatMap { $0.ref == ref ? $0.start : nil }
            state.target = logger.target(entry, index)
            state.hasReps = entry.tracking != .duration
        }
        if let (ref, entry, index) = logger.askedOutside {
            let set = entry.sets[index]
            state.effortSet = ref.text
            // The number of a set means nothing next to the name of another exercise.
            state.effortTitle = logger.inHand.map { $0.ref.entry != ref.entry } == true ? loc("RIR last set") : loc("RIR set \(WorkoutFlow.label(entry, index))")
            state.effortLeft = WorkoutEffort.left(set.rpe)
            state.effortIsOwn = set.isOwnEffort == true
        }
        return state
    }

    private static func needsTime(_ logger: WorkoutLogger, _ entry: WorkoutEntry, _ index: Int) -> Bool {
        entry.tracking == .duration && logger.stopwatch == nil && logger.filled(entry, index).seconds == 0
    }

    // MARK: Buttons

    /// The same button as on the logging screen: it starts the stopwatch when nothing was timed yet, and otherwise completes the set.
    /// It says itself which set it showed. After a second press that one is done, and the next one has not been lifted yet.
    private func completeSet(_ set: String) {
        restore()
        defer { follow() }
        let logger = WorkoutLogger.current ?? WorkoutLogger()
        guard let ref = WorkoutSetRef(text: set) ?? logger.inHand?.ref, let (entry, index) = logger.position(ref), !entry.sets[index].completed else { return }
        logger.select(ref)
        if Self.needsTime(logger, entry, index) { logger.startStopwatch(ref) } else if logger.stopwatch.map({ $0.ref == ref && $0.seconds < 2 }) != true { logger.completeSelected() }
    }

    /// Also when the check mark was delivered first: the tap was about that set.
    private func changeReps(_ change: Int, _ set: String) {
        restore()
        let logger = WorkoutLogger.current ?? WorkoutLogger()
        if let ref = WorkoutSetRef(text: set) { logger.changeReps(by: change, ref) }
        follow()
    }

    /// iOS can deliver this after another button that was tapped later, so the tap itself says which set it was about.
    private func setLeft(_ left: Int, _ set: String) {
        restore()
        let logger = WorkoutLogger.current ?? WorkoutLogger()
        if let ref = WorkoutSetRef(text: set) ?? logger.askedOutside?.ref { logger.setLeft(left, ref) }
        follow()
    }

    private func run(_ command: ActivityCommand) {
        restore()
        switch command {
        case .focusToggle: FocusStore.shared.run?.isPaused == true ? FocusStore.shared.resume() : FocusStore.shared.pause()
        case .focusFinish: FocusStore.shared.stop()
        case .workoutSkipRest: WorkoutRestTimer.shared.stop()
        case .workoutMoreRest: WorkoutRestTimer.shared.adjust(30)
        }
        follow()
    }
}
#endif
