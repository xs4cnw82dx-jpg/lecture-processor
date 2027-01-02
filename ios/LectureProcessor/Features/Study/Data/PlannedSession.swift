import Foundation
import Observation

/// Runs one planned session: timer, answers and checkpoints. Port of static/js/planned-study.js.
/// The server applies the reviews of a planned session, so it keeps its own counters.
@Observable
final class PlannedSession {
    enum Status: Equatable { case saved, saving, onDevice, slotComplete, problem(String), conflict(String), unavailable, finished }
    /// The copy on this device.
    private nonisolated struct Stored: Codable, Sendable {
        var run: PlannedRun
        var session: JSONValue
        var pack: JSONValue
        var acknowledged: Int
        var needsSync: Bool { run.revision > acknowledged || !run.pendingReviews.isEmpty }

        /// Most of it is the pack, which has an open shape. Only the run itself needs the decoder.
        static func read(_ files: StudyFiles, _ name: String) -> Stored? {
            guard let value = files.read(name, as: JSONValue.self) else { return nil }
            guard let data = try? JSONEncoder().encode(value.run), let run = try? JSONDecoder().decode(PlannedRun.self, from: data), let acknowledged = value.acknowledged.intOrNil else { return files.read(name, as: Stored.self) }
            return Stored(run: run, session: value.session, pack: value.pack, acknowledged: acknowledged)
        }
    }

    private(set) var run: PlannedRun
    private(set) var session: PlanSession
    private(set) var pack: SessionPack
    private(set) var status = Status.saved
    /// The timer runs. It stops when the app leaves the screen.
    private(set) var isRunning = false
    /// Time counts as reading time while the notes are on screen.
    var isReadingNotes = false

    @ObservationIgnored private let store = StudyProgressStore.shared
    @ObservationIgnored private let files: StudyFiles
    @ObservationIgnored private let uid: String
    @ObservationIgnored private var packValue: JSONValue
    @ObservationIgnored private var acknowledged: Int
    /// Answers that can still be undone and are not sent yet.
    @ObservationIgnored private var held: [String] = []
    @ObservationIgnored private var sending: Task<Void, Error>?
    @ObservationIgnored private var timer: Task<Void, Never>?
    @ObservationIgnored private var lastTick = Date.now
    @ObservationIgnored private var lastCheckpoint = Date.now
    @ObservationIgnored private var isClosed = false
    /// When the app was left while the timer ran.
    @ObservationIgnored private var leftAt: Date?
    /// The focus period after which the break was skipped.
    private var skippedBreak: Int?
    @ObservationIgnored private var finishing: Task<Void, Error>?
    private(set) var isFinishing = false

    private static var openRuns: Set<String> = []
    static func isOpen(_ session: PlanSession) -> Bool { openRuns.contains(session.raw.active_run_id.string) }

    var isFinished: Bool { status == .finished }
    /// Answers are accepted: not during a break, and not when the session is gone.
    var acceptsAnswers: Bool { !isFinished && status != .unavailable && !isResting && !isConflict }
    /// On a break that was not skipped.
    var isResting: Bool { run.isOnBreak && skippedBreak != run.slotSeconds / 1800 }
    var isConflict: Bool { if case .conflict = status { true } else { false } }
    var isStarted: Bool { run.slotSeconds > 0 || !run.answers.isEmpty }

    // MARK: Opening

    static func open(_ sessionID: String) async throws -> PlannedSession {
        let store = StudyProgressStore.shared
        store.activate()
        let files = store.files, uid = store.uid
        do {
            let answer = try await APIClient.shared.json("POST", "/api/study-plan/items/\(sessionID.pathEscaped)/run", body: [:])
            guard store.uid == uid else { throw CancellationError() }
            let remote = PlannedRun(answer.run)
            let copy = Stored.read(files, "run-" + remote.id)
            var run = PlannedRun.merge(remote: remote, local: copy?.run)
            // The mode was changed on another device: answers from here still count once.
            if let local = copy?.run, local.isSameWork(as: remote) { run.replay(local.pendingReviews) }
            SessionPackLoader.keep(answer.pack, in: store.cache)
            return PlannedSession(run: run, session: answer.session, pack: answer.pack, acknowledged: remote.revision, files: files, uid: uid)
        } catch {
            let error = APIError.from(error)
            guard let copy = await stored(in: files).first(where: { $0.run.sessionID == sessionID }) else { throw error }
            if error.status == 404 { files.remove("run-" + copy.run.id) }
            guard error.status == 0, error.code != "cancelled" else { throw error }
            let planned = PlannedSession(run: copy.run, session: copy.session, pack: copy.pack, acknowledged: copy.acknowledged, files: files, uid: uid)
            planned.status = .onDevice
            return planned
        }
    }

    private init(run: PlannedRun, session: JSONValue, pack: JSONValue, acknowledged: Int, files: StudyFiles, uid: String) {
        self.run = run
        self.session = PlanSession(session)
        self.pack = SessionPack(pack)
        packValue = pack
        self.acknowledged = acknowledged
        self.files = files
        self.uid = uid
        Self.openRuns.insert(run.id)
        Self.conflicts.remove(run.id)
        PlanStore.shared.replace(PlanSession(session))
        PlanStore.shared.note(run)
    }

    /// Chooses the mode and starts the timer. Without a connection the session continues in any mode and is saved later.
    func start(_ mode: StudyMode, timer: StudyTimerMode) async throws {
        guard !isFinished, status != .unavailable else { return }
        if mode != run.studyMode || (timer != run.timerMode && run.slotSeconds == 0) {
            do {
                try await checkpoint()
                let answer = try await APIClient.shared.json("POST", "/api/study-plan/items/\(session.id.pathEscaped)/run",
                                                             body: ["study_mode": .string(mode.serverName), "timer_mode": .string(timer.rawValue)])
                guard isCurrent else { return }
                let pending = run.pendingReviews
                run = PlannedRun(answer.run)
                run.replay(pending)
                session = PlanSession(answer.session)
                acknowledged = run.revision
            } catch {
                let error = APIError.from(error)
                if noteUnavailable(error) || error.status != 0 { throw error }
                // Offline: the queue holds the targets of every mode, so the choice can stay on this device.
                if run.slotSeconds == 0 { run.timerMode = timer }
            }
        }
        resume()
    }

    // MARK: Timer

    func resume() {
        guard acceptsAnswers || run.isOnBreak, !isClosed else { return }
        leftAt = nil
        lastTick = .now
        if status == .slotComplete { status = .saved }
        isRunning = true
        timer?.cancel()
        timer = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard let self, !Task.isCancelled else { return }
                self.tick()
            }
        }
    }
    func pause() {
        guard isRunning else { return }
        tick()
        stopTimer()
        save()
    }
    /// The app leaves the screen: the last answers are final and everything is sent.
    func suspend() {
        guard !isClosed, !isFinished else { return }
        tick()
        if isRunning { leftAt = .now }
        stopTimer()
        // On a Mac this is every step to another window. The last answers can still be taken back then; they are on the disk already.
        if !Platform.isMac { held = [] }
        save()
    }
    /// Back in the app: a break went on in the meantime, and the timer goes on where it was.
    func comeBack() {
        guard let leftAt else { return }
        self.leftAt = nil
        guard !isClosed, !isFinished, !isConflict, status != .unavailable, !passAway(Date.now.timeIntervalSince(leftAt)) else { return }
        resume()
    }
    /// Time in which nobody was here. Returns true when the planned time ended with it.
    private func passAway(_ seconds: TimeInterval) -> Bool {
        guard run.advanceAway(Int(seconds)) else { return false }
        endSlot()
        return true
    }
    private func endSlot() {
        stopTimer()
        save()
        status = .slotComplete
    }
    /// The cards come back at once. The timer stays on the break, so the website counts no study time for it.
    func skipBreak() {
        skippedBreak = run.slotSeconds / 1800
        if !isRunning { resume() }
    }
    private func stopTimer() {
        isRunning = false
        timer?.cancel()
        timer = nil
    }
    private func tick() {
        guard isRunning else { return }
        let seconds = Int(Date.now.timeIntervalSince(lastTick))
        guard seconds > 0 else { return }
        lastTick = lastTick.addingTimeInterval(Double(seconds))
        // It ticks every second, so after a longer gap the Mac was asleep.
        if seconds > 60 { _ = passAway(Double(seconds)) } else if run.advance(seconds, readingNotes: isReadingNotes) { endSlot() } else if Date.now.timeIntervalSince(lastCheckpoint) >= 15 { save() }
    }

    // MARK: Answers

    /// Returns false when this item does not accept another answer.
    func record(_ cardID: String, _ action: ReviewAction) -> Bool {
        guard acceptsAnswers else { return false }
        if !isRunning { resume() }
        tick()
        guard let key = run.record(cardID, action) else { return false }
        held.append(key)
        if held.count > StudyLedger.undoLimit { held.removeFirst() }
        save()
        return true
    }
    var canUndo: Bool { !held.isEmpty && acceptsAnswers }
    /// Takes back the last answer and returns it.
    func undo() -> PlannedRun.Review? {
        guard let key = held.popLast(), let review = run.pendingReviews.last(where: { $0.key == key }) else { return nil }
        run.remove(key)
        save()
        return review
    }

    // MARK: Saving

    private var isCurrent: Bool { !isClosed && store.uid == uid && !uid.isEmpty }

    /// Saves on the device now and on the server when it can be reached.
    private func save() {
        Task { try? await checkpoint() }
    }

    private func persist() {
        let stored = Stored(run: run, session: session.raw, pack: packValue, acknowledged: acknowledged)
        files.write("run-" + run.id) { stored }
        PlanStore.shared.note(run)
    }

    private func checkpoint() async throws {
        guard isCurrent, !isFinished, status != .unavailable else { return }
        run.revision += 1
        persist()
        lastCheckpoint = .now
        while let sending { _ = await sending.result }
        guard isCurrent, run.revision > acknowledged else { return }
        let task = Task { try await send() }
        sending = task
        defer { sending = nil }
        try await task.value
    }

    private func send() async throws {
        let payload = run.payload(isActive: isRunning, holding: held), sentRevision = run.revision
        let sentKeys = Set(payload.pending_reviews.array.map(\.key.string))
        if status != .slotComplete { status = .saving }
        do {
            let answer = try await APIClient.shared.json("PUT", "/api/study-plan/runs/\(run.id.pathEscaped)", body: payload)
            guard isCurrent, !isFinished else { return }
            if answer.run.checkpoint_revision.int > run.revision { throw APIError(status: 409, message: loc("Another device updated this session.")) }
            run.pendingReviews.removeAll { sentKeys.contains($0.key) }
            acknowledged = max(acknowledged, sentRevision)
            store.merge(answer)
            persist()
            if status == .saving { status = .saved }
        } catch {
            let error = APIError.from(error)
            guard isCurrent, !isFinished, !noteUnavailable(error) else { throw error }
            if error.isConflict {
                stopTimer()
                status = .conflict(error.message)
            } else if error.status == 0 || error.status >= 500 { status = .onDevice } else { status = .problem(error.message) }
            throw error
        }
    }

    private func noteUnavailable(_ error: APIError) -> Bool {
        guard error.status == 404 else { return false }
        stopTimer()
        status = .unavailable
        files.remove("run-" + run.id)
        return true
    }

    // MARK: Ending

    /// The app finishes by itself after the last answer. A tap on the button in the meantime waits for that.
    func finish() async throws {
        if let finishing { return try await finishing.value }
        guard run.canFinish, isCurrent, !isFinished else { return }
        let task = Task { try await complete() }
        (finishing, isFinishing) = (task, true)
        defer { (finishing, isFinishing) = (nil, false) }
        try await task.value
    }
    private func complete() async throws {
        tick()
        stopTimer()
        held = []
        try await checkpoint()
        await store.sync()
        do {
            let answer = try await APIClient.shared.json("POST", "/api/study-plan/items/\(session.id.pathEscaped)/completion",
                                                         body: ["action": "complete", "source": "tracked", "revision": JSONValue(session.revision)])
            session = PlanSession(answer.session)
            status = .finished
            files.remove("run-" + run.id)
            PlanStore.shared.replace(session)
        } catch {
            let error = APIError.from(error)
            if !noteUnavailable(error) { throw error }
        }
    }

    /// Pauses and saves. The session can be continued later, also on the website.
    func close() async {
        guard !isClosed else { return }
        tick()
        stopTimer()
        held = []
        if !isFinished { try? await checkpoint() }
        isClosed = true
        Self.openRuns.remove(run.id)
    }

    // MARK: Later

    /// The copies on this device of sessions in progress, by session.
    static func savedRuns(_ files: StudyFiles, of sessions: [PlanSession]) -> [String: PlannedRun] {
        Dictionary(sessions.compactMap { session in Stored.read(files, "run-" + session.raw.active_run_id.string).map { (session.id, $0.run) } }, uniquingKeysWith: { first, _ in first })
    }

    /// Each copy holds a whole pack, so this reads them outside the main thread, and only those that are needed.
    @concurrent private nonisolated static func stored(in files: StudyFiles, without skipped: Set<String> = []) async -> [Stored] {
        files.names(prefix: "run-").filter { !skipped.contains(String($0.dropFirst(4))) }.compactMap { Stored.read(files, $0) }
    }

    /// Runs that changed on another device. They are merged when the session is opened again.
    private static var conflicts: Set<String> = []

    /// Sends answers of sessions that were closed without a connection.
    static func syncWaiting(files: StudyFiles) async {
        let store = StudyProgressStore.shared, uid = store.uid
        for var copy in await stored(in: files, without: openRuns.union(conflicts)) where copy.needsSync && store.uid == uid && !openRuns.contains(copy.run.id) && !conflicts.contains(copy.run.id) {
            // The server ignores a revision that it already has, also when this one holds more answers.
            copy.run.revision += 1
            do {
                let answer = try await APIClient.shared.json("PUT", "/api/study-plan/runs/\(copy.run.id.pathEscaped)", body: copy.run.payload(isActive: false, holding: []))
                guard store.uid == uid, !openRuns.contains(copy.run.id) else { return }
                store.merge(answer)
                copy.run.pendingReviews = []
                copy.acknowledged = copy.run.revision
                let saved = copy
                files.write("run-" + saved.run.id) { saved }
            } catch {
                let error = APIError.from(error)
                if error.status == 404 { files.remove("run-" + copy.run.id) } else if [400, 409].contains(error.status) { conflicts.insert(copy.run.id) }
            }
        }
    }
}

extension PlannedRun {
    /// Adds answers that another copy of this run does not have yet.
    nonisolated mutating func replay(_ reviews: [Review]) {
        for review in reviews {
            let isRetry = answers[review.id] != nil
            guard review.key == review.id + (isRetry ? ":retry" : ":first") else { continue }
            _ = record(review.id, review.action)
        }
    }
}
