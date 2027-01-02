import Foundation
import Observation

/// State of the logging screen: the exercise in view and the set in hand. Every change goes to `WorkoutStore` at once.
/// The lock screen uses it too, also without a visible screen, so nothing here may depend on a view.
@Observable
final class WorkoutLogger {
    struct Stopwatch: Equatable {
        var ref: WorkoutSetRef
        var start = Date.now
        var seconds: Int { max(0, Int(Date.now.timeIntervalSince(start))) }
    }

    /// The logger on screen. Buttons outside the app act on it, so both show the same set.
    private(set) static weak var current: WorkoutLogger?

    /// The exercise on screen.
    private(set) var focus: UUID? { didSet { Self.lastFocus = focus } }
    /// The set that the controls change. Nil when the exercise on screen has no open set.
    private(set) var selected: WorkoutSetRef? { didSet { if selected != oldValue { typing = nil } } }
    /// Runs while a set is timed.
    private(set) var stopwatch: Stopwatch? { didSet { Self.running = stopwatch } }
    /// Counts completed sets, for the haptic.
    private(set) var completions = 0
    // Shared, because the screen can close and open again during one workout.
    private static var lastFocus: UUID?
    /// Also on disk, because iOS can close the app during a plank.
    private static var running: Stopwatch? = {
        guard let saved = UserDefaults.standard.stringArray(forKey: stopwatchKey), saved.count == 2, let ref = WorkoutSetRef(text: saved[0]), let start = Double(saved[1]) else { return nil }
        return Stopwatch(ref: ref, start: Date(timeIntervalSince1970: start))
    }() { didSet { if running != oldValue { UserDefaults.standard.set(running.map { [$0.ref.text, "\($0.start.timeIntervalSince1970)"] }, forKey: stopwatchKey) } } }
    private static let stopwatchKey = "workoutStopwatch"
    static var lastCompletion = Date.distantPast
    private static var lastPress = Date.distantPast
    /// The set whose weight is being typed, with the later sets that had the same weight when that began.
    @ObservationIgnored private var typing: (ref: WorkoutSetRef, followers: Set<String>)?
    @ObservationIgnored private let store: WorkoutStore
    private var rest: WorkoutRestTimer { .shared }

    init(store: WorkoutStore = .shared) {
        self.store = store
        // Set before the first layout, so the pages open at the right exercise.
        begin()
        if let running = Self.running, position(running.ref) != nil { stopwatch = running }
        // SwiftUI can make a second one that it throws away; `takeOver` settles it.
        if Self.current == nil { Self.current = self }
    }
    /// Called when the logging screen appears. The lock screen still looks at the one before.
    func takeOver() {
        Self.current = self
        #if os(iOS)
        ActivityCenter.shared.follow()
        #endif
    }

    var session: WorkoutSession? { store.active?.session }
    func entry(_ id: UUID?) -> WorkoutEntry? { id.flatMap { id in session?.exercises.first { $0.id == id } } }

    /// The entry with last time's sets. When this routine has none, those of any workout.
    func shown(_ entry: WorkoutEntry) -> WorkoutEntry {
        guard entry.previous.isEmpty else { return entry }
        var entry = entry
        entry.previous = lastSets(of: entry.exerciseID)
        return entry
    }
    private func lastSets(of exerciseID: String) -> [WorkoutPastSet] {
        store.previousSession(with: exerciseID)?.entry.sets.filter(\.completed).map(WorkoutPastSet.init) ?? []
    }

    /// The set with the values that one tap logs.
    func filled(_ entry: WorkoutEntry, _ index: Int) -> WorkoutSet { filled(entry, only: [index])[0] }
    /// All sets in one go, because every look at the goals asks the coach.
    func filled(_ entry: WorkoutEntry) -> [WorkoutSet] { filled(entry, only: entry.sets.indices.map { $0 }) }
    private func filled(_ entry: WorkoutEntry, only indices: [Int]) -> [WorkoutSet] {
        guard let session else { return indices.map { entry.sets[$0] } }
        let shown = shown(entry), planned = startKg(shown, in: session), goals = goals(entry)
        return indices.map { WorkoutFlow.filled(shown, $0, planned: planned, isDeload: session.phase == "Semi-deload", isEdited: entry.isWeightChosen == true, goals: goals) }
    }
    /// The weights of a set that nobody chose: those of the plan, and for an exercise that is not in it those of last time.
    private func startKg(_ shown: WorkoutEntry, in session: WorkoutSession) -> [Double] {
        let planned = store.plannedKg(shown.exerciseID, in: session)
        return planned.isEmpty ? shown.previous.filter { $0.kind != .warmup }.map(\.kg) : planned
    }
    /// The goal for every set, when goals are filled in.
    private func goals(_ entry: WorkoutEntry) -> [WorkoutTip.Goal?] { store.rules.fillsIn ? goals(entry, only: entry.sets.indices.map { $0 }) : [] }
    func goal(_ entry: WorkoutEntry, _ index: Int) -> WorkoutTip.Goal? { goals(entry, only: [index]).first ?? nil }
    private func goals(_ entry: WorkoutEntry, only indices: [Int]) -> [WorkoutTip.Goal?] {
        guard let session, session.phase != "Semi-deload", let tip = store.tip(for: entry) else { return [] }
        return indices.map { WorkoutCoach.goal(tip, for: $0, in: entry, bodyweight: session.bodyweightKg) }
    }

    /// The set that comes now, also when nothing is chosen. The lock screen and the notification name this one.
    /// A set that is done can be on screen to correct it. That is not the one to do.
    var inHand: (ref: WorkoutSetRef, entry: WorkoutEntry, index: Int)? {
        guard let session else { return nil }
        for case let ref? in [stopwatch?.ref, selected, entry(focus).flatMap(WorkoutFlow.open), WorkoutFlow.firstOpen(in: session)] {
            if let (entry, index) = position(ref), !entry.sets[index].completed { return (ref, entry, index) }
        }
        return nil
    }
    /// "Bench Press, set 2: 70 kg × 8", for the notification at the end of a rest.
    static var inHandText: String {
        let logger = current ?? WorkoutLogger()
        guard let (_, entry, index) = logger.inHand else { return "" }
        let target = logger.target(entry, index), number = entry.sets[...index].count { $0.kind != .warmup }
        let name = entry.sets[index].kind == .warmup ? entry.name + ", " + WorkoutFlow.title(entry, index).lowercasedFirst : loc("\(entry.name), set \(number)")
        return name + (target.isEmpty ? "" : ": " + target)
    }
    /// "70 kg × 8". Without the weight when it still has to be chosen.
    func target(_ entry: WorkoutEntry, _ index: Int) -> String {
        let set = filled(entry, index)
        if entry.tracking == .duration { return set.seconds > 0 ? WorkoutFormat.rest(set.seconds) : "" }
        return entry.usesWeight && (set.kg > 0 || entry.tracking != .weightReps) ? "\(WorkoutFormat.kg(set.kg)) × \(set.reps)" : loc("\(set.reps) reps")
    }

    // MARK: Moving around

    /// Continues where the workout was when the screen opens, or when its exercise is gone.
    func begin() {
        guard let session else { focus = nil; selected = nil; return }
        guard entry(focus) == nil else {
            if let selected, position(selected) == nil { self.selected = entry(focus).flatMap(WorkoutFlow.open) }
            return
        }
        if let last = entry(Self.lastFocus) {
            focus = last.id
            selected = WorkoutFlow.open(last)
        } else {
            selected = latest.map { WorkoutFlow.next(after: $0, in: session, alternates: store.settings.supersetScrolling) } ?? WorkoutFlow.firstOpen(in: session)
            focus = selected?.entry ?? session.exercises.last?.id
        }
    }

    func show(_ id: UUID) {
        guard focus != id, let entry = entry(id) else { return }
        focus = id
        selected = WorkoutFlow.open(entry)
    }
    func select(_ ref: WorkoutSetRef) { focus = ref.entry; selected = ref }
    /// Back to the first open set of the exercise on screen after correcting another set.
    func deselect() { selected = entry(focus).flatMap(WorkoutFlow.open) }

    /// The first exercise with an open set after the one on screen, or before it.
    var upcoming: WorkoutEntry? {
        guard let session, let position = session.exercises.firstIndex(where: { $0.id == focus }) else { return nil }
        let order = session.exercises[(position + 1)...] + session.exercises[..<position]
        return order.first { WorkoutFlow.open($0) != nil }
    }

    // MARK: Logging a set

    /// A plank or run that nobody timed yet: it starts with the stopwatch.
    func needsTime(_ entry: WorkoutEntry, _ index: Int) -> Bool {
        entry.tracking == .duration && stopwatch?.ref != WorkoutSetRef(entry: entry.id, set: entry.sets[index].id) && filled(entry, index).seconds == 0
    }
    /// The main button for the set in hand, and Return on a Mac. There one press can arrive twice, from the field in which somebody types and from
    /// the button, and a key that is held repeats itself. So only the first counts until it was quiet for half a second.
    func press(at now: Date = .now) {
        let last = Self.lastPress
        Self.lastPress = now
        guard let selected, let (entry, index) = position(selected), abs(now.timeIntervalSince(last)) > 0.5 else { return }
        // Corrections are saved while typing, so this only goes back to the set that was in hand.
        if entry.sets[index].completed { deselect() } else if needsTime(entry, index) { startStopwatch(selected) } else { completeSelected() }
    }
    /// The button under the thumb. A second tap within half a second is an accident.
    func completeSelected() {
        guard let selected, Date.now.timeIntervalSince(Self.lastCompletion) > 0.5 else { return }
        complete(selected)
    }

    func complete(_ ref: WorkoutSetRef) {
        guard let (entry, index) = position(ref) else { return }
        let wasDone = entry.sets[index].completed
        var set = filled(entry, index)
        if stopwatch?.ref == ref { set.seconds = stopwatch?.seconds ?? 0; stopwatch = nil }
        change(ref.entry) { entry in
            self.fixWeights(&entry)
            set.completed = true
            if !wasDone { set.completedAt = Date.now.formatted(.iso8601); set.isOwnEffort = nil }
            entry.sets[index] = set
        }
        guard let session, !wasDone else { deselect(); return }
        completions += 1
        Self.lastCompletion = .now
        guard let next = WorkoutFlow.next(after: ref, in: session, alternates: store.settings.supersetScrolling) else {
            rest.stop()
            selected = nil
            return
        }
        // First the next set, because the notification of the rest names it.
        select(next)
        if WorkoutFlow.rests(after: ref, before: next, in: session) { rest.start(store.rules.rest(after: entry.sets[index].kind, usual: entry.restSeconds)) } else { rest.stop() }
    }

    /// The set that was completed last.
    private var latest: WorkoutSetRef? {
        var latest: (date: Substring, ref: WorkoutSetRef)?
        for entry in session?.exercises ?? [] {
            // Up to the seconds: the server may write the time zone in another way.
            for set in entry.sets where set.completed && set.completedAt.prefix(19) >= latest?.date ?? "" { latest = (set.completedAt.prefix(19), WorkoutSetRef(entry: entry.id, set: set.id)) }
        }
        return latest?.ref
    }
    var canUndo: Bool { latest != nil }
    /// Takes back the set that was completed last, and the rest it started.
    func undo() { if let latest { uncheck(latest) } }
    func uncheck(_ ref: WorkoutSetRef) {
        guard let (_, index) = position(ref) else { return }
        if latest == ref { rest.stop() }
        change(ref.entry) { $0.sets[index].completed = false; $0.sets[index].completedAt = "" }
        Self.lastCompletion = .distantPast
        select(ref)
    }

    func startStopwatch(_ ref: WorkoutSetRef) { rest.stop(); stopwatch = Stopwatch(ref: ref) }
    func cancelStopwatch() { stopwatch = nil }

    // MARK: Changing a set

    /// - Parameter isTyped: One of the numbers on the way to the weight that somebody means.
    func setKg(_ kg: Double, _ ref: WorkoutSetRef, isTyped: Bool = false) {
        guard let (_, index) = position(ref) else { return }
        change(ref.entry) { entry in
            self.fixWeights(&entry)
            entry.isWeightChosen = true
            let known = isTyped && self.typing?.ref == ref ? self.typing?.followers : nil, followers = known ?? WorkoutFlow.followers(of: index, in: entry)
            self.typing = isTyped ? (ref, followers) : nil
            WorkoutFlow.setWeight(min(max(kg, 0), 500), at: index, in: &entry, followers: followers)
        }
    }
    func stepKg(up: Bool, _ ref: WorkoutSetRef) {
        guard let (entry, index) = position(ref) else { return }
        setKg(WorkoutMath.step(filled(entry, index).kg, up: up, loads: store.loads(for: entry.loadType, exerciseID: entry.exerciseID)), ref)
    }
    func setReps(_ reps: Int, _ ref: WorkoutSetRef) { change(ref) { $0.reps = min(max(reps, 1), 1000) } }
    /// More or fewer reps than the set shows now.
    func changeReps(by change: Int, _ ref: WorkoutSetRef) {
        guard let (entry, index) = position(ref), entry.tracking != .duration else { return }
        setReps(filled(entry, index).reps + change, ref)
    }
    func setSeconds(_ seconds: Int, _ ref: WorkoutSetRef) { change(ref) { $0.seconds = min(max(seconds, 0), 86_400) } }
    /// The set to ask the reps in reserve of on the logging screen. One that is being corrected there asks for itself.
    var asked: (ref: WorkoutSetRef, entry: WorkoutEntry, index: Int)? {
        if let selected, let (chosen, place) = position(selected), chosen.sets[place].completed { return nil }
        // Here only during the rest and until the next exercise has begun, because the set that comes needs the room.
        guard let asked = askedOutside else { return nil }
        return rest.isRunning || (selected?.entry != asked.ref.entry && asked.entry.sets[asked.index].isOwnEffort != true) ? asked : nil
    }
    /// The same for the lock screen, where the question stays until the next set is done: the rest can be over before the phone is in hand.
    var askedOutside: (ref: WorkoutSetRef, entry: WorkoutEntry, index: Int)? {
        guard store.settings.rpe, let latest, let (entry, index) = position(latest), WorkoutEffort.counts(entry.sets[index], entry.tracking) else { return nil }
        return (latest, entry, index)
    }
    /// The answer of the user. The same one again takes it back to the estimate.
    func setLeft(_ left: Int, _ ref: WorkoutSetRef) {
        guard let (entry, index) = position(ref), entry.sets[index].completed else { return }
        let isSame = entry.sets[index].isOwnEffort == true && WorkoutEffort.left(entry.sets[index].rpe) == left
        WorkoutEffort.setOwn(entry.sets[index], !isSame)
        change(ref) { $0.rpe = WorkoutEffort.rpe(left); $0.isOwnEffort = isSame ? nil : true }
    }
    func setKind(_ kind: WorkoutSetKind, _ ref: WorkoutSetRef) { change(ref) { $0.kind = kind } }
    func setRest(_ seconds: Int, _ id: UUID) { change(id) { $0.restSeconds = seconds } }
    func setNotes(_ text: String, _ id: UUID) { change(id) { $0.notes = text } }

    func addSet(_ id: UUID) {
        guard let entry = entry(id) else { return }
        guard entry.sets.count < WorkoutLimits.sets else { return tooManySets() }
        let kg = entry.sets.indices.last.map { filled(entry, $0).kg } ?? 0
        let set = WorkoutSet(id: "set-\(entry.sets.count + 1)-\(Self.stamp)", kg: kg, rpe: entry.lastRPE > 0 ? entry.lastRPE : 9)
        change(id) { self.fixWeights(&$0); $0.sets.append(set) }
        select(WorkoutSetRef(entry: id, set: set.id))
    }
    func removeSet(_ ref: WorkoutSetRef) {
        let removed = position(ref)
        if stopwatch?.ref == ref { stopwatch = nil }
        change(ref.entry) { entry in self.fixWeights(&entry); entry.sets.removeAll { $0.id == ref.set } }
        deselect()
        // The result of a set that was done is gone with it.
        guard let (entry, index) = removed, entry.sets[index].completed else { return }
        Toasts.shared.show(loc("Set removed"), action: ("Undo", { [store] in
            store.edit { session in
                guard let place = session.exercises.firstIndex(where: { $0.id == ref.entry }) else { return }
                let sets = session.exercises[place].sets
                guard sets.count < WorkoutLimits.sets, !sets.contains(where: { $0.id == ref.set }) else { return }
                session.exercises[place].sets.insert(entry.sets[index], at: min(index, sets.count))
            }
        }))
    }
    func addWarmups(_ id: UUID) {
        guard let entry = entry(id), let data = store.data else { return }
        let target = entry.sets.indices.first { entry.sets[$0].kind != .warmup }.map { filled(entry, $0).kg } ?? 0
        let sets = WorkoutMath.warmups(target: target, loads: store.loads(for: entry.loadType, exerciseID: entry.exerciseID), steps: data.warmupSteps).enumerated().map { index, step in
            WorkoutSet(id: "warmup-\(Self.stamp)-\(index)", kind: .warmup, kg: step.kg, reps: step.reps)
        }
        guard entry.sets.count + sets.count <= WorkoutLimits.sets else { return tooManySets() }
        change(id) { $0.sets.insert(contentsOf: sets, at: 0) }
        if let first = sets.first { select(WorkoutSetRef(entry: id, set: first.id)) }
    }

    // MARK: Changing the exercises

    func add(_ exercises: [WorkoutExercise]) {
        guard let count = session?.exercises.count else { return }
        let new = exercises.prefix(max(0, WorkoutLimits.exercises - count)).map { exercise in
            WorkoutEntry(adding: exercise, defaultRest: store.settings.defaultRest, previous: store.data?.previous[exercise.id] ?? lastSets(of: exercise.id))
        }
        if new.count < exercises.count { Toasts.shared.show(loc("A workout can have \(WorkoutLimits.exercises) exercises."), error: true) }
        store.edit { $0.exercises += new }
        // Nothing left to do: go on with the first one that was added.
        if let first = new.first, let session, WorkoutFlow.firstOpen(in: session)?.entry == first.id { show(first.id) }
    }
    func replace(_ id: UUID, with exercise: WorkoutExercise) {
        change(id) { entry in
            var next = WorkoutEntry(adding: exercise, defaultRest: store.settings.defaultRest, previous: store.data?.previous[exercise.id] ?? lastSets(of: exercise.id))
            // The sets that were done stay; the open ones start with the weight of the new exercise.
            let fresh = next.sets.first?.kg ?? 0
            next.id = entry.id
            next.sets = entry.sets
            for index in next.sets.indices where !next.sets[index].completed { next.sets[index].kg = fresh; next.sets[index].reps = 0 }
            next.targetSets = entry.targetSets
            next.supersetID = entry.supersetID
            entry = next
        }
    }
    func remove(_ id: UUID) {
        guard let session, let position = session.exercises.firstIndex(where: { $0.id == id }) else { return }
        if stopwatch?.ref.entry == id { stopwatch = nil }
        store.edit { session in
            session.exercises.remove(at: position)
            for (index, group) in WorkoutFlow.supersets(session.exercises.map(\.supersetID)).enumerated() { session.exercises[index].supersetID = group }
        }
        guard focus == id, let entries = self.session?.exercises, !entries.isEmpty else { begin(); return }
        show(entries[min(position, entries.count - 1)].id)
    }
    func move(from: IndexSet, to: Int) { store.edit { $0.exercises.move(fromOffsets: from, toOffset: to) } }

    /// The exercise that `pairWithNext` would link.
    func next(to id: UUID) -> WorkoutEntry? {
        guard let entries = session?.exercises, let index = entries.firstIndex(where: { $0.id == id }), index + 1 < entries.count else { return nil }
        return entries[index + 1]
    }
    func pairWithNext(_ id: UUID) {
        store.edit { session in
            guard let index = session.exercises.firstIndex(where: { $0.id == id }), index + 1 < session.exercises.count else { return }
            let group = [session.exercises[index + 1].supersetID, session.exercises[index].supersetID].first { !$0.isEmpty } ?? "superset-\(Self.stamp)"
            session.exercises[index].supersetID = group
            session.exercises[index + 1].supersetID = group
        }
    }
    func unpair(_ id: UUID) {
        guard let group = entry(id)?.supersetID, !group.isEmpty else { return }
        store.edit { session in for index in session.exercises.indices where session.exercises[index].supersetID == group { session.exercises[index].supersetID = "" } }
    }

    // MARK: Helpers

    private static var stamp: Int { Int(Date.now.timeIntervalSince1970 * 1000) }

    func position(_ ref: WorkoutSetRef) -> (entry: WorkoutEntry, index: Int)? {
        guard let entry = entry(ref.entry), let index = entry.sets.firstIndex(where: { $0.id == ref.set }) else { return nil }
        return (entry, index)
    }
    private func change(_ id: UUID, _ change: (inout WorkoutEntry) -> Void) {
        // The change may read the store, which is not allowed inside `edit`.
        guard var entry = entry(id) else { return }
        change(&entry)
        WorkoutEffort.fill(&entry, results: store.results(for: entry.exerciseID), bodyweight: session?.bodyweightKg ?? 0, minimum: store.rules.range(entry).lowerBound)
        store.edit { session in
            guard let index = session.exercises.firstIndex(where: { $0.id == id }) else { return }
            session.exercises[index] = entry
        }
    }
    private func change(_ ref: WorkoutSetRef, _ change: (inout WorkoutSet) -> Void) {
        self.change(ref.entry) { entry in
            guard let index = entry.sets.firstIndex(where: { $0.id == ref.set }) else { return }
            change(&entry.sets[index])
        }
    }
    private func fixWeights(_ entry: inout WorkoutEntry) {
        guard let session else { return }
        let previous = entry.previous
        entry.previous = shown(entry).previous
        WorkoutFlow.fixWeights(&entry, planned: startKg(entry, in: session), isDeload: session.phase == "Semi-deload", isEdited: entry.isWeightChosen == true, goals: goals(entry))
        entry.previous = previous
    }
    private func tooManySets() { Toasts.shared.show(loc("An exercise can have \(WorkoutLimits.sets) sets."), error: true) }
}
