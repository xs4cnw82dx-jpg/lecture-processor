import Foundation
import Network
import Observation

/// The training log: cached data, the workout in progress and the queue of changes.
@Observable
final class WorkoutStore {
    static let shared: WorkoutStore = {
        let store = WorkoutStore()
        store.onFinished = { StravaStore.shared.add($0) }
        store.onDeleted = { StravaStore.shared.forget($0) }
        return store
    }()

    enum Sync: Equatable {
        case done, sending
        /// No connection. Changes are on this device and are sent later.
        case waiting
        /// The queue needs an answer from the user.
        case conflict
        case failed(String)
    }

    private(set) var data: WorkoutData?
    private(set) var loadError: APIError?
    /// The shown data comes from this device because the server could not be reached.
    private(set) var isOffline = false
    private(set) var queue = WorkoutQueue()
    private(set) var sync = Sync.done
    /// The workout could not be written on this device, so closing the app would lose it. Apart from `sync`, because sending goes on.
    private(set) var cannotSave = false
    /// The workout that was finished last, for the summary. Records arrive with the server's answer.
    var finished: WorkoutSession?
    private(set) var finishedIsSent = false
    /// How reps and weight go up; see `WorkoutCoach`.
    var rules = WorkoutRules.saved { didSet { if rules != oldValue, self === WorkoutStore.shared { rules.save() } } }
    /// Older workouts than the ones in `data`, for graphs and suggestions.
    private(set) var archive: [WorkoutSession] = []
    @ObservationIgnored private var archivedAt = Date.distantPast
    /// Workouts that were deleted here. They never come back, whatever the website sends.
    private(set) var deletions: [WorkoutDeletion] = []
    @ObservationIgnored private var stacks: (stamp: ResultStamp, values: [String: [Double]])?
    @ObservationIgnored private var results: (stamp: ResultStamp, values: [String: [WorkoutResult]])?
    /// The logging screen is open. `WorkoutView` presents it; set this after `start` to open it from elsewhere.
    var showsLogger = false

    /// Replaced in tests.
    @ObservationIgnored var request: (_ method: String, _ path: String, _ body: JSONValue?) async throws -> JSONValue = {
        try await APIClient.shared.json($0, $1, body: $2, timeout: 20)
    }
    /// The website has a workout that was finished on this device. Called once for each.
    @ObservationIgnored var onFinished: (WorkoutSession) -> Void = { _ in }
    @ObservationIgnored var onDeleted: (WorkoutSession) -> Void = { _ in }
    /// Whether this account is still the one that is signed in. The queue must never be sent with somebody else's token.
    @ObservationIgnored var isSignedIn: (_ uid: String) -> Bool = { _ in true }
    @ObservationIgnored private var disk: WorkoutDisk?
    @ObservationIgnored private var uid = ""
    @ObservationIgnored private var flushing: Task<Void, Never>?
    @ObservationIgnored private var flushAgain = false
    @ObservationIgnored private var retry: Task<Void, Never>?
    @ObservationIgnored private var waiting: Task<Void, Never>?
    @ObservationIgnored private var retryCount = 0
    /// Counts changes of the queue, to recognise server data that was requested before them.
    @ObservationIgnored private var queueChanges = 0
    /// The same for `data`: an answer that was asked for before a change here would take that change back.
    @ObservationIgnored private var changes = 0
    @ObservationIgnored private var monitor: NWPathMonitor?

    private static let api = "/api/admin/workout"

    // MARK: Loading

    /// Opens the log of the account that is signed in, and again when the app comes back. What waits is always sent, but news is only asked for after a minute.
    func activate(after seconds: Double = 60) async {
        guard restore() else { return }
        if let data, loadError == nil, abs(data.loadedAt.timeIntervalSinceNow) < seconds { await flush() } else { await refresh(joins: true) }
    }
    /// Only reads what is on this device, so a button on the lock screen works right after the app was started for it.
    @discardableResult
    func restore() -> Bool {
        guard let uid = AuthStore.shared.account?.uid else { return false }
        isSignedIn = { AuthStore.shared.account?.uid == $0 }
        load(uid: uid)
        return true
    }

    /// Reads what is on this device at once, then sends the queue and asks the server for news.
    func open(uid: String, folder: URL? = nil) async {
        load(uid: uid, folder: folder)
        await refresh()
    }

    private func load(uid: String, folder: URL? = nil) {
        if uid != self.uid {
            retry?.cancel()
            self.uid = uid
            let disk = WorkoutDisk(folder: folder ?? WorkoutDisk.root.appending(path: uid.fileNameSafe))
            self.disk = disk
            data = disk.loadData()
            queue = disk.loadQueue()
            deletions = disk.loadDeletions()
            archive = disk.loadArchive().filter(isKept)
            archivedAt = disk.archivedAt ?? .distantPast
            loadError = nil
            finished = nil
            // `refresh` tries to send at once. "No connection" only shows after that failed.
            sync = queue.isEmpty ? .done : .sending
            if folder == nil {
                WorkoutDisk.removeOthers(keeping: uid.fileNameSafe)
                watchConnection()
            }
        }
    }

    /// The round that is fetching now. Several screens ask at the same moment when the app opens or the connection comes back.
    @ObservationIgnored private var refreshing: (uid: String, task: Task<Void, Never>)?
    /// It has asked the website already, so its answer can be older than a change that was made since then.
    @ObservationIgnored private var hasAsked = false
    @ObservationIgnored private var refreshAgain = false

    /// - Parameter joins: The answer of a round that is running already is good enough. Not after a change.
    func refresh(joins: Bool = false) async {
        guard isSignedIn(uid) else { return }
        if let refreshing, refreshing.uid == uid {
            if hasAsked, !joins { refreshAgain = true }
            return await refreshing.task.value
        }
        let account = uid
        let task = Task {
            repeat {
                (hasAsked, refreshAgain) = (false, false)
                await fetch()
            } while refreshAgain && account == uid
            if refreshing?.uid == account { refreshing = nil }
        }
        refreshing = (account, task)
        await task.value
    }

    private func fetch() async {
        let account = uid
        await flush()
        await sendDeletions()
        guard account == uid else { return }
        do {
            guard try await load() else { return }
            // The website can delete workouts since this answer.
            if await sendDeletions() { guard try await load() else { return } }
            loadError = nil
            isOffline = false
            await loadArchive()
        } catch {
            let error = APIError.from(error)
            guard account == uid, error.code != "cancelled" else { return }
            loadError = error
            isOffline = error.isConnectionProblem
            // Never show a cached log to an account that lost its access.
            if error.status == 403 { data = nil }
        }
    }

    /// False when somebody else signed in meanwhile.
    private func load() async throws -> Bool {
        let account = uid
        hasAsked = true
        for attempt in 1...3 {
            let requested = queueChanges, known = changes
            let answer = try await request("GET", Self.api + "/bootstrap", nil)
            guard account == uid else { return false }
            // Something was moved, skipped or saved in the meantime.
            if changes != known, attempt < 3 { continue }
            merge(answer, mayChangeQueue: requested == queueChanges)
            break
        }
        return true
    }

    private func merge(_ answer: JSONValue, mayChangeQueue: Bool) {
        var next = WorkoutData(answer)
        if case .array = answer.history { forgetMissing(next.history) }
        for deletion in deletions { next.remove(deletion.session, counts: !deletion.isSent) }
        for weight in queue.weights { next.setWeight(weight.kg, on: weight.date) }
        data = next
        keepData()
        guard mayChangeQueue else { return }
        let server = answer.active_session.isNull ? nil : withPrevious(WorkoutSession(answer.active_session), next)
        let open = queue.logs.firstIndex { $0.closing == nil }
        if let server {
            if let index = queue.logs.firstIndex(where: { $0.start == nil && $0.session.id == server.id }) {
                if queue.logs[index].isClean, server.revision > queue.logs[index].session.revision { queue.logs[index] = WorkoutLog(session: server); saveQueue() }
            } else if let open {
                if queue.logs[open].isClean { queue.logs[open] = WorkoutLog(session: server); saveQueue() }
            } else {
                queue.logs.append(WorkoutLog(session: server))
                saveQueue()
            }
        } else if let open, queue.logs[open].isClean {
            // Finished or discarded on another device.
            queue.logs.remove(at: open)
            saveQueue()
        }
    }

    /// The website sends the latest thirty workouts. One of that time that is not among them was deleted on another device.
    private func forgetMissing(_ latest: [WorkoutSession]) {
        let ids = Set(latest.map(\.id)), oldest = latest.count < 30 ? "" : String(latest.map(\.finishedAt).min()?.prefix(19) ?? "")
        let kept = archive.filter { ids.contains($0.id) || $0.finishedAt.prefix(19) <= oldest }
        guard kept.count < archive.count else { return }
        archive = kept
        disk?.save(archive: kept)
    }

    private func withPrevious(_ session: WorkoutSession, _ data: WorkoutData) -> WorkoutSession {
        var session = session
        for index in session.exercises.indices where session.exercises[index].previous.isEmpty {
            session.exercises[index].previous = data.previous[session.exercises[index].exerciseID] ?? []
        }
        return session
    }

    /// A signal from the system that a connection is back sends the queue without waiting for the next retry.
    private func watchConnection() {
        guard monitor == nil else { return }
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { path in
            guard path.status == .satisfied else { return }
            Task { @MainActor in
                let store = WorkoutStore.shared
                if store.isOffline || store.sync == .waiting { await store.refresh(joins: true) }
            }
        }
        monitor.start(queue: .global(qos: .utility))
        self.monitor = monitor
    }

    // MARK: Deleting a workout

    func can(_ feature: String) -> Bool { data?.features?.contains(feature) ?? false }
    private func isKept(_ session: WorkoutSession) -> Bool { !deletions.contains { $0.session.id == session.id } }

    /// Removes a finished workout from every list and total at once.
    func delete(_ session: WorkoutSession) {
        if finished?.id == session.id { finished = nil }
        onDeleted(session)
        if let index = queue.logs.firstIndex(where: { $0.closing == .finish && $0.session.id == session.id }) {
            // The website does not have it as finished yet, so it is discarded there.
            if queue.logs[index].start != nil, !queue.logs[index].startSent { queue.logs.remove(at: index) } else {
                queue.logs[index].closing = .discard
                queue.logs[index].conflict = nil
            }
            saveQueue()
            Task { await flush() }
            return
        }
        hide(session)
        Task { await refresh() }
    }
    private func hide(_ session: WorkoutSession) {
        guard isKept(session) else { return }
        deletions.append(WorkoutDeletion(session: session))
        disk?.save(deletions: deletions)
        data?.remove(session, counts: true)
        archive.removeAll { $0.id == session.id }
        disk?.save(archive: archive)
        saveData()
    }

    /// True when the website deleted at least one. A website that cannot do it yet is asked again after an update.
    @discardableResult
    private func sendDeletions() async -> Bool {
        guard can("delete_session"), isSignedIn(uid) else { return false }
        let account = uid
        var changed = false
        for deletion in deletions where !deletion.isSent {
            do {
                let answer = try await request("DELETE", Self.api + "/sessions/" + deletion.session.id.pathEscaped, nil)
                guard account == uid else { return changed }
                if !answer.occurrence.isNull, let index = data?.occurrences.firstIndex(where: { $0.id == answer.occurrence.id.string }) { data?.occurrences[index] = WorkoutOccurrence(answer.occurrence) }
            } catch {
                let error = APIError.from(error)
                // Without the reason it is the page that is missing, not the workout.
                guard account == uid, error.status == 404, !error.payload.isNull else { continue }
            }
            if let index = deletions.firstIndex(where: { $0.session.id == deletion.session.id }) { deletions[index].isSent = true }
            changed = true
        }
        if changed { disk?.save(deletions: deletions); saveData() }
        return changed
    }

    // MARK: What screens show

    /// The workout that is open now.
    var active: WorkoutLog? { queue.logs.last { $0.closing == nil } }
    var conflicted: WorkoutLog? { queue.logs.first { $0.conflict != nil } }
    /// Finished workouts that the server does not have yet.
    var unsentWorkouts: [WorkoutSession] { queue.logs.filter { $0.closing == .finish }.map(\.session).reversed() }
    var settings: WorkoutSettings { data?.profile.settings ?? WorkoutSettings(.null) }
    /// Completed workouts, newest first.
    var history: [WorkoutSession] {
        let unsent = unsentWorkouts, sent = data?.history ?? []
        guard !unsent.isEmpty else { return sent }
        // When only the answer to finishing one got lost, the website has it already.
        let ids = Set(unsent.map(\.id))
        return unsent + sent.filter { !ids.contains($0.id) }
    }

    var occurrences: [WorkoutOccurrence] {
        guard let data else { return [] }
        return data.occurrences.map { item in
            var item = item
            guard let log = queue.logs.last(where: { $0.session.occurrenceID == item.id }) else {
                if isExtra(item) { item.status = .planned }
                return item
            }
            item.status = log.closing == .finish ? .completed : log.closing == .discard ? .planned : .active
            return item
        }
        // Only the built-in plan has one switch for its optional workouts.
        .filter { $0.optional && data.activeCycle?.plan == nil ? data.profile.optionalDay || $0.status != .planned : true }
    }
    /// A workout of the plan that was done before the plan began was an extra one. The plan still asks for it on its own day.
    private func isExtra(_ item: WorkoutOccurrence) -> Bool {
        guard item.status == .completed, let start = data?.activeCycle?.startMonday, Format.dayKey(.now) <= item.date || item.date >= start,
              let session = history.first(where: { $0.occurrenceID == item.id }), session.dayDone < start else { return false }
        // The website keeps the first one with the plan, so doing it again is a workout next to it.
        return !history.contains { $0.occurrenceID.isEmpty && $0.cycleID == item.cycleID && $0.week == item.week && $0.day == item.day && $0.dayDone >= start }
    }
    var cycle: WorkoutCycle? { data?.activeCycle }
    var week: Int { cycle.map { WorkoutMath.week(of: $0.startMonday, weeks: $0.weekCount) } ?? 0 }
    /// The routine of the workout that is open now, also when it was started from the plan.
    var activeRoutineID: String? { active.flatMap { $0.session.sourceID.isEmpty ? nil : $0.session.sourceID } }
    var routines: [WorkoutRoutine] { (data?.routines ?? []).filter { !$0.archived } }
    var exercises: [WorkoutExercise] { (data?.exercises ?? []).filter { !$0.archived } }

    func name(of item: WorkoutPlanItem) -> String { data?.exercise(item.exerciseID)?.name ?? (item.name.isEmpty ? item.exerciseID : item.name) }

    func previousSession(with exerciseID: String) -> (session: WorkoutSession, entry: WorkoutEntry)? {
        // The latest thirty come with every answer of the website. What was done longer ago is only in the archive.
        for session in [history, archive].joined() { if let entry = session.exercises.first(where: { $0.exerciseID == exerciseID && $0.sets.contains(where: \.completed) }) { return (session, entry) } }
        return nil
    }

    // MARK: Coach

    private struct ResultStamp: Equatable { var loadedAt: Date?; var unsent: [String]; var archive: Int; var archivedAt: Date; var finished: String?; var deleted: Int }

    private var resultStamp: ResultStamp { ResultStamp(loadedAt: data?.loadedAt, unsent: unsentWorkouts.map(\.id), archive: archive.count, archivedAt: archivedAt, finished: finished?.id, deleted: deletions.count) }

    /// Everything that is known, newest first. The workout that was just finished counts, also while it is being sent.
    var fullHistory: [WorkoutSession] {
        var known = history, ids = Set(known.map(\.id))
        if let finished, ids.insert(finished.id).inserted { known.insert(finished, at: 0) }
        return known + archive.filter { !ids.contains($0.id) }
    }
    /// All workouts with this exercise, oldest first.
    func results(for exerciseID: String) -> [WorkoutResult] {
        let stamp = resultStamp
        if results?.stamp != stamp { results = (stamp, [:]) }
        if let known = results?.values[exerciseID] { return known }
        let found = WorkoutCoach.results(fullHistory, exerciseID: exerciseID)
        results?.values[exerciseID] = found
        return found
    }

    /// The weights to choose from. For a machine these come from what was used for this exercise: every machine has steps of its own.
    func loads(for type: String, exerciseID: String) -> [Double] {
        guard let data else { return [] }
        guard type == WorkoutGymLoad.machine.rawValue else { return data.loads(for: type) }
        let stamp = resultStamp
        if stacks?.stamp != stamp { stacks = (stamp, [:]) }
        if let known = stacks?.values[exerciseID] { return known }
        let logged = fullHistory.flatMap(\.exercises).filter { $0.exerciseID == exerciseID }.flatMap(\.sets).filter(\.completed).map(\.kg)
        let loads = WorkoutGymLoad.stack(logged) ?? data.loads(for: type)
        stacks?.values[exerciseID] = loads
        return loads
    }

    /// "3 × 8–12", with the range that counts.
    func target(_ entry: WorkoutEntry) -> String {
        guard entry.tracking != .duration else { return entry.target }
        let range = rules.range(entry)
        return "\(entry.targetSets) × \(range.lowerBound)–\(range.upperBound)"
    }
    /// Exercises of the last six weeks that ask for something else than one more rep.
    var standouts: [(id: String, name: String, tip: WorkoutTip)] {
        let since = Format.dayKey(Date.now.addingTimeInterval(-42 * 86_400))
        var seen = Set<String>(), found: [(id: String, name: String, tip: WorkoutTip)] = []
        for session in fullHistory where session.dayDone >= since {
            for entry in session.exercises where seen.insert(entry.exerciseID).inserted {
                if let tip = tip(for: entry.exerciseID), tip.step == .addWeight || tip.step == .lessWeight || tip.isStuck { found.append((entry.exerciseID, data?.exercise(entry.exerciseID)?.name ?? entry.name, tip)) }
            }
        }
        return found.filter { $0.tip.isStuck || $0.tip.step == .lessWeight } + found.filter { !$0.tip.isStuck && $0.tip.step == .addWeight }
    }

    func tip(for item: WorkoutPlanItem) -> WorkoutTip? {
        guard let exercise = data?.exercise(item.exerciseID) else { return nil }
        return tip(for: item.exerciseID, sets: item.sets, range: rules.range(exercise.tracking, min: item.repMin, max: item.repMax), loadType: exercise.loadType.isEmpty ? item.loadType : exercise.loadType)
    }
    func tip(for entry: WorkoutEntry) -> WorkoutTip? {
        tip(for: entry.exerciseID, sets: max(1, entry.sets.count { $0.kind != .warmup && $0.kind != .drop }), range: rules.range(entry), loadType: entry.loadType)
    }
    /// Without a plan at hand: the same number of sets as last time.
    func tip(for exerciseID: String) -> WorkoutTip? {
        guard let last = results(for: exerciseID).last else { return nil }
        return tip(for: exerciseID, sets: max(last.targetSets, 1), range: rules.range(last.tracking, min: last.planned.lowerBound, max: last.planned.upperBound), loadType: data?.exercise(exerciseID)?.loadType ?? "")
    }
    /// What comes after the workout that is still open.
    func tip(after entry: WorkoutEntry, in session: WorkoutSession) -> WorkoutTip? {
        var session = session
        if session.date.isEmpty { session.date = Format.dayKey(.now) }
        guard let result = WorkoutResult(entry, in: session), let data else { return nil }
        return WorkoutCoach.tip(comparable(entry.exerciseID, rules.range(entry)) + [result], sets: max(entry.targetSets, 1), loads: loads(for: entry.loadType, exerciseID: entry.exerciseID), range: rules.range(entry), rules: rules)
    }
    private func tip(for exerciseID: String, sets: Int, range: ClosedRange<Int>, loadType: String) -> WorkoutTip? {
        guard let data else { return nil }
        return WorkoutCoach.tip(comparable(exerciseID, range), sets: sets, loads: loads(for: loadType, exerciseID: exerciseID), range: range, rules: rules)
    }
    /// With the ranges of the routines, a heavy and a light day of one exercise are two separate lines.
    private func comparable(_ exerciseID: String, _ range: ClosedRange<Int>) -> [WorkoutResult] {
        let all = results(for: exerciseID)
        guard rules.followsRoutine else { return all }
        let same = all.filter { $0.planned == range }
        return same.isEmpty ? all : same
    }

    /// Gets older workouts, at most twice a day unless somebody asks for it. The latest thirty come with every answer.
    func loadArchive(isAsked: Bool = false) async {
        guard data != nil, isAsked || abs(archivedAt.timeIntervalSinceNow) > 12 * 3600 else { return }
        let account = uid
        guard let sessions = try? await loadHistory(), account == uid else { return }
        archivedAt = .now
        archive = sessions
        disk?.save(archive: sessions)
    }

    // MARK: The workout in progress

    func start(_ occurrence: WorkoutOccurrence) {
        var session = WorkoutSession(id: "")
        session.occurrenceID = occurrence.id
        session.routineID = occurrence.routineID ?? ""
        session.cycleID = occurrence.cycleID
        session.week = occurrence.week
        session.phase = occurrence.phase
        session.day = occurrence.day
        session.name = occurrence.name
        session.date = occurrence.date
        session.optional = occurrence.optional
        // The website still calls this one completed when its workout was only deleted here.
        let isLocked = deletions.contains { !$0.isSent && $0.session.occurrenceID == occurrence.id } || isExtra(data?.occurrences.first { $0.id == occurrence.id } ?? occurrence)
        begin(session, plan: occurrence.exercises, request: isLocked ? WorkoutLog.separateStart(session, exercises: occurrence.exercises) : ["occurrence_id": .string(occurrence.id)])
    }

    func start(_ routine: WorkoutRoutine) {
        var session = WorkoutSession(id: "")
        session.routineID = routine.id
        session.day = routine.day
        session.name = routine.name
        session.optional = routine.optional
        begin(session, plan: routine.exercises, request: ["routine_id": .string(routine.id)])
    }

    func startEmpty() {
        var session = WorkoutSession(id: "")
        session.name = loc("Empty workout")
        begin(session, plan: [], request: ["routine": ["id": "", "name": .string(session.name), "exercises": []]])
    }

    private func begin(_ session: WorkoutSession, plan: [WorkoutPlanItem], request: JSONValue) {
        guard active == nil, let data else { return }
        finished = nil
        var session = session
        session.id = "local-\(UUID().uuidString)"
        if session.date.isEmpty { session.date = Format.dayKey(.now) }
        session.bodyweightKg = data.profile.bodyweightKg
        session.startedAt = Date.now.formatted(.iso8601)
        let previous = WorkoutMath.previousValues(fullHistory, routineID: session.routineID, day: session.day, scope: data.profile.settings.previousScope)
        session.exercises = plan.prefix(WorkoutLimits.exercises).map { item in
            var entry = WorkoutEntry(plan: item, exercise: data.exercise(item.exerciseID))
            entry.previous = previous[item.exerciseID] ?? []
            return entry
        }
        queue.logs.append(WorkoutLog(session: session, start: request))
        saveQueue()
        remind()
        Task { await flush() }
    }
    /// A workout that has begun or is done needs no reminder any more, also before the website knows.
    private func remind() { if self === WorkoutStore.shared { TrainingReminders.shared.update() } }

    /// Changes the open workout: first on disk, then on the server.
    func edit(_ change: (inout WorkoutSession) -> Void) {
        guard let index = queue.logs.lastIndex(where: { $0.closing == nil }) else { return }
        change(&queue.logs[index].session)
        queue.logs[index].version += 1
        saveQueue()
        flushSoon()
    }

    func setPaused(_ paused: Bool) {
        guard let index = queue.logs.lastIndex(where: { $0.closing == nil }) else { return }
        queue.logs[index].setPaused(paused)
        queue.logs[index].version += 1
        saveQueue()
        flushSoon()
    }

    func finish(elapsed: Int) {
        guard let index = queue.logs.lastIndex(where: { $0.closing == nil }) else { return }
        queue.logs[index].runningSince = nil
        queue.logs[index].session.elapsedSeconds = min(max(0, elapsed), 172_800)
        queue.logs[index].session.status = .completed
        queue.logs[index].session.finishedAt = Date.now.formatted(.iso8601)
        queue.logs[index].closing = .finish
        queue.logs[index].version += 1
        finished = queue.logs[index].session
        finishedIsSent = false
        saveQueue()
        remind()
        Task { await flush() }
    }

    func discard() {
        guard let index = queue.logs.lastIndex(where: { $0.closing == nil }) else { return }
        if queue.logs[index].start != nil, !queue.logs[index].startSent { queue.logs.remove(at: index) } else {
            queue.logs[index].closing = .discard
            queue.logs[index].conflict = nil
        }
        saveQueue()
        remind()
        Task { await flush() }
    }

    // MARK: Sending the queue

    /// Waits until the typing or tapping stops for a moment, so a note does not go to the website letter by letter.
    private func flushSoon() {
        waiting?.cancel()
        // A button on the lock screen comes here too, and then iOS would put the app back to sleep before this is over.
        let time = Platform.isActive ? nil : BackgroundTime("workout")
        waiting = Task {
            defer { time?.end() }
            try? await Task.sleep(for: .milliseconds(700))
            guard !Task.isCancelled else { return }
            await flush()
        }
    }

    /// Sends everything that waits, one request at a time.
    func flush() async {
        if let flushing {
            flushAgain = true
            await flushing.value
            return
        }
        guard !queue.isEmpty else { sync = .done; return }
        guard isSignedIn(uid) else { return }
        let task = Task {
            repeat {
                flushAgain = false
                await sendAll()
            } while flushAgain && (sync == .done || sync == .sending)
            flushing = nil
        }
        flushing = task
        await task.value
    }

    private func sendAll() async {
        let account = uid
        guard !queue.weights.isEmpty || queue.logs.contains(where: { $0.hasUnsentChanges || $0.conflict != nil }) else { sync = .done; return }
        sync = .sending
        var closed = false
        do {
            while let weight = queue.weights.first {
                try await send(weight)
                guard account == uid, isSignedIn(uid) else { return }
            }
            // A conflict stops everything after it: the server allows one open workout at a time.
            while let log = queue.logs.first(where: { $0.hasUnsentChanges || $0.conflict != nil }), log.conflict == nil {
                try await send(log)
                guard account == uid, isSignedIn(uid) else { return }
                if log.closing != nil { closed = true }
            }
            retryCount = 0
            sync = conflicted == nil ? .done : .conflict
        } catch {
            guard account == uid else { return }
            let error = APIError.from(error)
            if error.isConnectionProblem {
                sync = .waiting
                retryLater()
            } else if error.code != "cancelled" { sync = .failed(error.message) }
        }
        if closed { Task { await refresh() } }
    }

    private func retryLater() {
        retry?.cancel()
        let delay = [5, 10, 20, 40, 60][min(retryCount, 4)]
        retryCount += 1
        retry = Task {
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled else { return }
            await flush()
        }
    }

    private func send(_ log: WorkoutLog) async throws {
        if let start = log.start { return try await sendStart(log, start) }
        let path = Self.api + "/sessions/" + log.session.id.pathEscaped
        if log.closing == .discard {
            do { _ = try await request("POST", path + "/discard", ["base_revision": JSONValue(log.session.revision)]) } catch {
                // Already gone or finished elsewhere: there is nothing left to discard.
                let error = APIError.from(error)
                guard error.status == 404 || (error.status == 409 && error.code != "account_deletion_in_progress") else { throw error }
                // It was finished and then deleted here, and only the answer to the first got lost. The website has it as a finished one.
                if error.status == 409, log.session.status == .completed { hide(log.session) }
            }
            queue.logs.removeAll { $0.id == log.id }
            saveQueue()
            return
        }
        var body = log.body
        body["base_revision"] = JSONValue(log.session.revision)
        let print = WorkoutLog.fingerprint(body)
        // All of them, until an answer comes: the website can have the first one, and a minute without a connection adds many.
        update(log.id) { if !$0.unanswered.contains(print) { $0.unanswered.append(print) } }
        do {
            if log.closing == .finish {
                let answer = try await request("POST", path + "/finish", body)
                let session = WorkoutSession(answer.session), wasDeleted = queue.logs.first { $0.id == log.id }?.closing != .finish
                // It was finished on the website before, and the answer is that version. What was logged here may not disappear without a word.
                if !wasDeleted, Self.done(session) != Self.done(log.session) { return update(log.id) { $0.conflict = .closed } }
                queue.logs.removeAll { $0.id == log.id }
                saveQueue()
                // Deleted while it was being sent.
                if wasDeleted { return hide(session) }
                data?.history.removeAll { $0.id == session.id }
                data?.history.insert(session, at: 0)
                if let index = data?.occurrences.firstIndex(where: { $0.id == session.occurrenceID }) { data?.occurrences[index].status = .completed }
                saveData()
                if finished?.id == log.session.id || finished?.startedAt == log.session.startedAt { finished = session; finishedIsSent = true }
                onFinished(session)
            } else {
                let answer = try await request("PATCH", path, body)
                update(log.id) {
                    $0.session.revision = answer.session.revision.int
                    $0.sentVersion = log.version
                    $0.unanswered = []
                }
            }
        } catch { try resolve(APIError.from(error), for: log) }
    }

    private func sendStart(_ log: WorkoutLog, _ start: JSONValue) async throws {
        if log.closing == .discard, !log.startSent {
            queue.logs.removeAll { $0.id == log.id }
            saveQueue()
            return
        }
        update(log.id) { $0.startSent = true }
        do {
            let answer = try await request("POST", Self.api + "/sessions", start)
            let server = WorkoutSession(answer.session)
            // Another workout is open on the website, and this one was discarded. Then there is nothing left to decide.
            if answer.resumed.bool, let current = queue.logs.first(where: { $0.id == log.id }), current.closing == .discard, !current.matches(server) {
                queue.logs.removeAll { $0.id == log.id }
                saveQueue()
                return
            }
            update(log.id) { log in
                guard !answer.resumed.bool || log.matches(server) else { log.conflict = .otherOpen(server); return }
                if finished?.id == log.session.id { finished?.id = server.id }
                log.start = nil
                log.session.id = server.id
                log.session.revision = server.revision
                log.session.date = server.date
                log.session.bodyweightKg = server.bodyweightKg
                if log.version > 0 { log.sentVersion = -1; return }
                // Nothing was logged yet, so the server's version of the plan counts.
                for index in server.exercises.indices {
                    var entry = server.exercises[index]
                    if log.session.exercises.indices.contains(index), log.session.exercises[index].exerciseID == entry.exerciseID { entry.id = log.session.exercises[index].id }
                    if log.session.exercises.indices.contains(index) { log.session.exercises[index] = entry } else { log.session.exercises.append(entry) }
                }
                log.session.exercises = Array(log.session.exercises.prefix(server.exercises.count))
            }
        } catch {
            let error = APIError.from(error)
            guard error.status == 404 || (error.status == 409 && error.code != "account_deletion_in_progress") else { throw error }
            update(log.id) { $0.conflict = .closed }
        }
    }

    /// How much was done of each exercise: sets, reps and seconds.
    private static func done(_ session: WorkoutSession) -> [String: [Int]] {
        session.exercises.reduce(into: [:]) { totals, entry in
            for set in entry.sets where set.completed { totals[entry.exerciseID] = zip(totals[entry.exerciseID] ?? [0, 0, 0], [1, set.reps, set.seconds]).map(+) }
        }
    }

    private func resolve(_ error: APIError, for log: WorkoutLog) throws {
        if error.status == 404 { update(log.id) { $0.conflict = .closed }; return }
        guard error.status == 409, error.code != "account_deletion_in_progress" else { throw error }
        let current = error.payload.current
        guard !current.isNull else { update(log.id) { $0.conflict = .closed }; return }
        let server = WorkoutSession(current)
        update(log.id) {
            if server.status == .completed || server.status == .discarded { $0.conflict = .closed }
            else if $0.unanswered.contains(WorkoutLog.fingerprint(current)) {
                // The server did receive an earlier request; only its answer was lost.
                $0.session.revision = server.revision
                $0.unanswered = []
            } else { $0.conflict = .changed(server) }
        }
    }

    private func send(_ weight: WorkoutPendingWeight) async throws {
        do {
            let answer = try await request("PUT", Self.api + "/bodyweight", ["date": .string(weight.date), "weight_kg": .number(weight.kg)])
            data?.profile = WorkoutProfile(answer.profile)
            saveData()
        } catch {
            // The server will never accept this value, so do not block the queue with it.
            guard APIError.from(error).status == 400 else { throw error }
        }
        queue.weights.removeAll { $0 == weight }
        saveQueue()
    }

    private func update(_ id: UUID, _ change: (inout WorkoutLog) -> Void) {
        guard let index = queue.logs.firstIndex(where: { $0.id == id }) else { return }
        change(&queue.logs[index])
        saveQueue()
    }

    private func saveQueue() {
        queueChanges += 1
        do { try disk?.save(queue); if cannotSave { cannotSave = false } } catch { cannotSave = true }
    }
    /// After every change that was made here.
    private func saveData() { changes += 1; keepData() }
    private func keepData() {
        if let data { disk?.save(data) }
        guard self === WorkoutStore.shared else { return }
        TrainingReminders.shared.update()
        TrainingCalendar.shared.update()
    }

    // MARK: Conflicts

    func keepMine(_ log: WorkoutLog) async {
        update(log.id) {
            if case .changed(let server) = $0.conflict { $0.session.revision = server.revision }
            $0.conflict = nil
            $0.version += 1
        }
        await flush()
    }

    func useTheirs(_ log: WorkoutLog) async {
        let server: WorkoutSession? = switch log.conflict {
        case .changed(let session), .otherOpen(let session): session
        default: nil
        }
        guard let index = queue.logs.firstIndex(where: { $0.id == log.id }) else { return }
        if let server, let data { queue.logs[index] = WorkoutLog(session: withPrevious(server, data)) } else { queue.logs.remove(at: index) }
        saveQueue()
        await refresh()
    }

    /// Closes the workout that is open on the server, so the one from this device can be sent.
    func closeOther(_ log: WorkoutLog, finish: Bool) async throws {
        guard case .otherOpen(let server) = log.conflict else { return }
        do { _ = try await request("POST", "\(Self.api)/sessions/\(server.id.pathEscaped)/\(finish ? "finish" : "discard")", [:]) } catch {
            // Deleted or finished on the other device meanwhile, so it no longer stands in the way. Sending this one asks the website again.
            let error = APIError.from(error)
            guard error.status == 404 || (!finish && error.status == 409 && error.code != "account_deletion_in_progress") else { throw error }
        }
        update(log.id) { $0.conflict = nil }
        await flush()
    }

    func saveSeparately(_ log: WorkoutLog) async {
        update(log.id) {
            $0.start = WorkoutLog.separateStart($0.session)
            $0.startSent = false
            $0.session.occurrenceID = ""
            $0.session.routineID = ""
            $0.session.revision = 0
            $0.unanswered = []
            $0.version += 1
            $0.conflict = nil
        }
        await flush()
    }

    // MARK: Body weight

    func logWeight(_ kg: Double, on day: String) {
        let kg = min(max(kg, 20), 400)
        queue.weights.removeAll { $0.date == day }
        queue.weights.append(WorkoutPendingWeight(date: day, kg: kg))
        data?.setWeight(kg, on: day)
        data?.profile.bodyweightKg = kg
        saveQueue()
        saveData()
        Task { await flush() }
    }

    // MARK: Changes that need a connection

    /// Something was changed on another device. Takes what the website has now, so that saving again keeps what is on screen.
    private func newer(_ error: Error, _ message: String, take: (_ current: JSONValue) -> Void) -> APIError {
        let error = APIError.from(error)
        guard error.isConflict, !error.payload.current.isNull else { return error }
        take(error.payload.current)
        return APIError(status: 409, message: message)
    }

    func saveProfile(_ changes: JSONValue) async throws {
        var body = changes
        body["base_revision"] = JSONValue(data?.profile.revision ?? 0)
        do {
            data?.profile = WorkoutProfile(try await request("PUT", Self.api + "/profile", body).profile)
        } catch { throw profileChanged(error) }
        saveData()
    }

    func saveStartTests(_ tests: [WorkoutStartTest]) async throws {
        do {
            let answer = try await request("PUT", Self.api + "/start-tests",
                                           ["base_revision": JSONValue(data?.profile.revision ?? 0), "tests": .array(tests.map(\.json))])
            data?.profile = WorkoutProfile(answer.profile)
        } catch { throw profileChanged(error) }
        saveData()
    }
    /// Body weight, settings, start tests and a new plan share one revision.
    private func profileChanged(_ error: Error) -> APIError {
        newer(error, loc("Your settings changed on another device. Save again to use the values on this screen.")) { data?.profile.revision = $0.revision.int }
    }

    /// The built-in plan of ten weeks.
    func startCycle(monday: String, originalPlan: Bool) async throws {
        take(try await request("POST", Self.api + "/cycles", ["start_monday": .string(monday), "restore_excel_baseline": .bool(originalPlan)]))
        await refresh()
    }
    /// A plan of your own. It replaces the one that runs.
    func start(_ plan: WorkoutPlan, monday: String) async throws {
        take(try await request("POST", Self.api + "/cycles", ["start_monday": .string(monday), "plan": plan.json]))
        await refresh()
    }
    /// The same plan from another week. Days that were skipped beforehand stay skipped when they are still in it.
    func restart(_ cycle: WorkoutCycle, monday: String) async throws {
        let today = Format.dayKey(.now), skipped = Set(occurrences.filter { $0.status == .skipped && $0.date >= today }.map(\.date))
        if let plan = cycle.plan { try await start(plan, monday: monday) } else { try await startCycle(monday: monday, originalPlan: false) }
        await skip(skipped)
    }
    /// Skips planned workouts on these days, such as the ones just before a race. One that does not work out can still be skipped by hand.
    func skip(_ dates: Set<String>) async {
        for item in occurrences where item.status == .planned && dates.contains(item.date) { try? await update(item, skipped: true) }
    }
    /// Changes the running plan from today on.
    func change(_ cycle: WorkoutCycle, to plan: WorkoutPlan) async throws {
        var body: JSONValue = ["plan": plan.json]
        if let revision = cycle.revision { body["base_revision"] = JSONValue(revision) }
        do { take(try await request("PATCH", Self.api + "/cycles/" + cycle.id.pathEscaped, body)) } catch {
            let error = APIError.from(error)
            guard error.isConflict, !error.payload.current.isNull else { throw error }
            // Take the newer revision, so saving again keeps the changes on screen.
            data?.activeCycle?.revision = error.payload.current.revision.int
            throw APIError(status: 409, message: loc("This plan changed on another device. Save again to replace it with this version."))
        }
        await refresh()
    }
    /// Ends the plan. Workouts that were done stay in the history.
    func stop(_ cycle: WorkoutCycle) async throws {
        let answer = try await request("DELETE", Self.api + "/cycles/" + cycle.id.pathEscaped, nil)
        data?.activeCycle = nil
        data?.occurrences = []
        if !answer.profile.isNull { data?.profile = WorkoutProfile(answer.profile) }
        saveData()
        await refresh()
    }
    private func take(_ answer: JSONValue) {
        data?.activeCycle = WorkoutCycle(answer.cycle)
        data?.occurrences = answer.occurrences.array.map(WorkoutOccurrence.init)
        if !answer.profile.isNull { data?.profile = WorkoutProfile(answer.profile) }
        saveData()
    }

    func update(_ occurrence: WorkoutOccurrence, date: String? = nil, skipped: Bool? = nil) async throws {
        var body: JSONValue = ["base_revision": JSONValue(occurrence.revision)]
        if let date { body["date"] = .string(date) }
        if let skipped { body["status"] = .string(skipped ? "skipped" : "planned") }
        let answer: JSONValue
        do { answer = try await request("PATCH", Self.api + "/occurrences/" + occurrence.id.pathEscaped, body) } catch {
            // Moved, done or gone since the last answer: show how it is now.
            if APIError.from(error).isConflict || APIError.from(error).status == 404 { await refresh() }
            throw error
        }
        if let index = data?.occurrences.firstIndex(where: { $0.id == occurrence.id }) { data?.occurrences[index] = WorkoutOccurrence(answer.occurrence) }
        data?.occurrences.sort { ($0.date, $0.day) < ($1.date, $1.day) }
        saveData()
    }

    /// Creates a routine, or changes one and the planned workouts that use it. Returns how many of those changed.
    @discardableResult
    func save(_ routine: WorkoutRoutine) async throws -> Int {
        var body: JSONValue = ["name": .string(routine.name.trimmed), "focus": .string(routine.focus), "exercises": .array(routine.exercises.map(\.json))]
        if routine.id.isEmpty {
            data?.routines.append(WorkoutRoutine(try await request("POST", Self.api + "/routines", body).routine))
            saveData()
            return 0
        }
        body["base_revision"] = JSONValue(routine.revision)
        body["block"] = JSONValue(routine.block)
        body["day"] = .string(routine.day)
        body["optional"] = .bool(routine.optional)
        let answer: JSONValue
        do { answer = try await request("PATCH", Self.api + "/routines/" + routine.id.pathEscaped, body) } catch {
            let error = APIError.from(error)
            if error.isConflict, let index = data?.routines.firstIndex(where: { $0.id == routine.id }), !error.payload.current.isNull {
                data?.routines[index] = WorkoutRoutine(error.payload.current)
                throw APIError(status: 409, message: loc("This routine changed on another device. Save again to replace it with this version."))
            }
            throw error
        }
        if let index = data?.routines.firstIndex(where: { $0.id == routine.id }) { data?.routines[index] = WorkoutRoutine(answer.routine) }
        saveData()
        let changed = answer.propagated_occurrences.int
        if changed > 0 { await refresh() }
        return changed
    }

    /// A copy that belongs to nobody's plan. The website's own copy keeps the day of the built-in plan and would change with it.
    func duplicate(_ routine: WorkoutRoutine) async throws {
        var copy = routine
        copy.id = ""
        copy.name = String(loc("\(routine.name) (copy)").prefix(100))
        try await save(copy)
    }

    func delete(_ routine: WorkoutRoutine) async throws {
        if routine.seeded {
            // The website refuses to delete a built-in routine, but it can put it away. Without its block, the planned workouts stay as they are.
            try await setArchived(true, routine)
        } else {
            _ = try await request("DELETE", Self.api + "/routines/" + routine.id.pathEscaped, nil)
            update(routine.id) { $0.archived = true; $0.revision += 1 }
        }
    }
    /// Undo of `delete`, with the routine as it was.
    func restore(_ routine: WorkoutRoutine) async throws { try await setArchived(false, routine) }

    private func setArchived(_ archived: Bool, _ routine: WorkoutRoutine) async throws {
        let current = data?.routines.first { $0.id == routine.id } ?? routine, answer: JSONValue
        do {
            answer = try await request("PATCH", Self.api + "/routines/" + routine.id.pathEscaped, [
                "base_revision": JSONValue(current.revision), "name": .string(routine.name), "focus": .string(routine.focus), "exercises": .array(routine.exercises.map(\.json)),
                "block": JSONValue(archived ? 0 : routine.block), "day": .string(routine.day), "optional": .bool(routine.optional), "archived": .bool(archived),
            ])
        } catch { throw newer(error, loc("This changed on another device. Try again.")) { current in update(routine.id) { $0 = WorkoutRoutine(current) } } }
        let saved = WorkoutRoutine(answer.routine)
        update(routine.id) { $0 = saved }
        if answer.propagated_occurrences.int > 0 { await refresh() }
    }
    private func update(_ id: String, _ change: (inout WorkoutRoutine) -> Void) {
        guard let index = data?.routines.firstIndex(where: { $0.id == id }) else { return }
        change(&data!.routines[index])
        saveData()
    }

    func restoreOriginalPlan() async throws -> Int {
        let answer = try await request("POST", Self.api + "/program/restore", [:])
        await refresh()
        return answer.restored_occurrences.int
    }

    func save(_ exercise: WorkoutExercise) async throws {
        var body: JSONValue = [
            "name": .string(exercise.name.trimmed), "tracking_type": .string(exercise.tracking.rawValue), "default_rest_seconds": JSONValue(exercise.restSeconds),
            "equipment": .string(exercise.equipment), "muscle_group": .string(exercise.muscle), "pair_multiplier": JSONValue(exercise.pairMultiplier),
            "bodyweight_contributes": .bool(exercise.bodyweightContributes), "notes": .string(exercise.notes), "archived": .bool(exercise.archived),
        ]
        if !exercise.loadType.isEmpty { body["load_type"] = .string(exercise.loadType) }
        if exercise.id.isEmpty {
            data?.exercises.append(WorkoutExercise(try await request("POST", Self.api + "/exercises", body).exercise))
        } else {
            body["base_revision"] = JSONValue(exercise.revision)
            let answer: JSONValue
            do { answer = try await request("PATCH", Self.api + "/exercises/" + exercise.id.pathEscaped, body) } catch {
                throw newer(error, loc("This changed on another device. Try again.")) { current in
                    if let index = data?.exercises.firstIndex(where: { $0.id == exercise.id }) { data?.exercises[index].revision = current.revision.int }
                }
            }
            var saved = WorkoutExercise(answer.exercise)
            // The answer leaves out the technique texts of the original exercises.
            if let index = data?.exercises.firstIndex(where: { $0.id == exercise.id }) {
                if saved.technique.isEmpty { saved.technique = exercise.technique }
                if saved.cues.isEmpty { saved.cues = exercise.cues }
                data?.exercises[index] = saved
            }
        }
        data?.exercises.sort { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        saveData()
    }

    /// Adds an exercise or a routine with its own id, or replaces the one with that id.
    func add(exercise: JSONValue) async throws {
        let saved = WorkoutExercise(try await request("POST", Self.api + "/exercises", exercise).exercise)
        data?.exercises.removeAll { $0.id == saved.id }
        data?.exercises.append(saved)
        data?.exercises.sort { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        saveData()
    }
    func add(routine: JSONValue) async throws {
        let saved = WorkoutRoutine(try await request("POST", Self.api + "/routines", routine).routine)
        data?.routines.removeAll { $0.id == saved.id }
        data?.routines.append(saved)
        saveData()
    }

    func share(kind: String, sourceID: String) async throws -> URL {
        let answer = try await request("POST", Self.api + "/shares", ["kind": .string(kind), "source_id": .string(sourceID)])
        var share = WorkoutShare(answer.share)
        share.createdAt = Date.now.formatted(.iso8601)
        data?.shares.insert(share, at: 0)
        saveData()
        return share.url
    }

    func revoke(_ share: WorkoutShare) async throws {
        _ = try await request("DELETE", Self.api + "/shares/" + share.token.pathEscaped, nil)
        data?.shares.removeAll { $0.token == share.token }
        saveData()
    }

    /// The last 100 completed workouts, and what came before those as far as this device has it. The start screen only gets the latest 30.
    private func loadHistory() async throws -> [WorkoutSession] {
        let sessions = try await request("GET", Self.api + "/sessions?status=completed&limit=100", nil).sessions.array.map(WorkoutSession.init)
        // The website gives no more than that. Without the older ones here, a year of training would disappear week by week.
        let known = Set(sessions.map(\.id)), oldest = sessions.map(\.dayDone).min() ?? "", older = sessions.count < 100 ? [] : archive.filter { !known.contains($0.id) && $0.dayDone <= oldest }
        return (sessions + older).filter(isKept)
    }
}

extension WorkoutData {
    /// Takes a deleted workout out of the lists.
    /// - Parameter counts: The totals of the website still contain it.
    nonisolated mutating func remove(_ session: WorkoutSession, counts: Bool) {
        history.removeAll { $0.id == session.id }
        for index in occurrences.indices where occurrences[index].status == .completed && (occurrences[index].sessionID == session.id || occurrences[index].id == session.occurrenceID) {
            // Done again since then, in another workout.
            guard occurrences[index].sessionID.isEmpty || occurrences[index].sessionID == session.id else { continue }
            occurrences[index].status = .planned
            occurrences[index].sessionID = ""
        }
        guard counts else { return }
        // The website looks at all workouts, so what it calls "last time" may be this one.
        for entry in session.exercises { previous[entry.exerciseID] = history.lazy.compactMap { $0.exercises.first { $0.exerciseID == entry.exerciseID && $0.sets.contains(where: \.completed) } }.first?.sets.filter(\.completed).map(WorkoutPastSet.init) }
        statistics.remove(session, warmups: profile.settings.warmupsInStatistics)
        let today = Format.dayKey(.now), due = occurrences.filter { !$0.optional && $0.date <= today }
        statistics.adherence = due.isEmpty ? 0 : Double(due.count { $0.status == .completed }) / Double(due.count) * 100
    }
    nonisolated mutating func setWeight(_ kg: Double, on day: String) {
        weights.removeAll { $0.date == day }
        weights.append(WorkoutWeight(date: day, kg: kg))
        weights.sort { $0.date < $1.date }
    }
}

extension APIError {
    /// Worth trying again later without a change.
    nonisolated var isConnectionProblem: Bool { ["offline", "network", "timeout"].contains(code) || status == 429 || (500...599).contains(status) }
}
