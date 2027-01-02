import Foundation

// Port of static/js/planned-study-utils.js and the run rules in lecture_processor/services/study_run_service.py.

/// What a session practises. `learn` is the planned mix ("review" on the server) or the app's own mix of a pack.
nonisolated enum StudyMode: String, Codable, CaseIterable, Identifiable, Sendable {
    case flashcards, test, learn, write, match, notes
    var id: String { rawValue }
    init(_ mode: StudyRequest.Mode) { self = StudyMode(rawValue: mode.rawValue) ?? .flashcards }
    var serverName: String { self == .learn ? "review" : rawValue }
    init(serverName: String) { self = serverName == "review" ? .learn : StudyMode(rawValue: serverName) ?? .learn }
}

nonisolated enum StudyTimerMode: String, Codable, CaseIterable, Sendable { case countdown, pomodoro }

/// A planned session in progress. The server owns the queue; answers and time are reported in checkpoints.
nonisolated struct PlannedRun: Codable, Hashable, Sendable {
    nonisolated enum Kind: String, Codable, Sendable { case card = "fc", question = "q", notes }
    nonisolated struct Item: Codable, Hashable, Identifiable, Sendable {
        var id: String
        var kind: Kind
        var index: Int
        var reason: String
        /// Reading time that the notes need.
        var seconds: Int
        /// A second chance for an item that was answered wrong.
        var isRetry = false
    }
    nonisolated struct Answer: Codable, Hashable, Sendable { var kind: Kind; var correct: Bool }
    nonisolated struct Review: Codable, Hashable, Sendable { var id: String; var action: ReviewAction; var key: String }

    var id: String
    var packID: String
    var sessionID: String
    var generation: Int
    var modeGeneration: Int
    var fingerprint: String
    var queue: [Item]
    var answers: [String: Answer]
    /// Answers about material that was removed from the pack since.
    var retiredAnswers: Int
    var retryDone: [String]
    var pendingReviews: [Review] = []
    var activeSeconds: Int
    var slotSeconds: Int
    var notesSeconds: Int
    var durationSeconds: Int
    var timerMode: StudyTimerMode
    var studyMode: StudyMode
    var revision: Int

    init(_ value: JSONValue) {
        id = value.activity_id.string
        packID = value.pack_id.string
        sessionID = value.plan_item_id.string
        generation = value.generation.int
        modeGeneration = value.mode_generation.int
        fingerprint = value.content_fingerprint.string
        queue = value.queue.array.compactMap { item in
            Kind(rawValue: item.type.string).map { Item(id: item.id.string, kind: $0, index: item.index.int, reason: item.reason.string, seconds: item.seconds.int) }
        }
        answers = value.answers.object.compactMapValues { answer in Kind(rawValue: answer.type.string).map { Answer(kind: $0, correct: answer.correct.bool) } }
        retiredAnswers = value.retired_answers.array.count
        retryDone = value.retry_done.strings
        activeSeconds = value.active_seconds.int
        slotSeconds = value.slot_seconds.int
        notesSeconds = value.notes_seconds.int
        durationSeconds = value.duration_seconds.int
        timerMode = StudyTimerMode(rawValue: value.timer_mode.string) ?? .countdown
        studyMode = StudyMode(serverName: value.study_mode.string)
        revision = value.checkpoint_revision.int
    }

    // MARK: Time

    /// Study time within a slot: a pomodoro counts 25 of every 30 minutes until the planned slot is over.
    static func focusSeconds(_ slot: Int, _ mode: StudyTimerMode, duration: Int) -> Int {
        let elapsed = max(0, slot)
        guard mode == .pomodoro else { return elapsed }
        let bounded = min(elapsed, duration)
        return bounded / 1800 * 1500 + min(bounded % 1800, 1500) + max(0, elapsed - duration)
    }
    var remainingSeconds: Int { max(0, durationSeconds - slotSeconds) }
    var isOnBreak: Bool { timerMode == .pomodoro && slotSeconds < durationSeconds && slotSeconds % 1800 >= 1500 }
    /// Until the next break, the end of the break or the end of the slot.
    var phaseSeconds: Int {
        guard timerMode == .pomodoro, remainingSeconds > 0 else { return remainingSeconds }
        return min(remainingSeconds, (isOnBreak ? 1800 : 1500) - slotSeconds % 1800)
    }
    /// Adds elapsed time. Returns true at the moment the planned slot is complete.
    mutating func advance(_ seconds: Int, readingNotes: Bool) -> Bool {
        let before = slotSeconds
        slotSeconds += seconds
        let focus = Self.focusSeconds(slotSeconds, timerMode, duration: durationSeconds) - Self.focusSeconds(before, timerMode, duration: durationSeconds)
        activeSeconds += focus
        if readingNotes { notesSeconds += focus }
        return before < durationSeconds && slotSeconds >= durationSeconds
    }
    /// Time in which nobody looked at the session: only a break goes on then, up to its end. Returns true when that ends the planned slot.
    mutating func advanceAway(_ seconds: Int) -> Bool {
        guard isOnBreak, seconds > 0 else { return false }
        return advance(min(seconds, phaseSeconds), readingNotes: false)
    }

    // MARK: Work

    var targetCount: Int { queue.count { $0.kind != .notes } }
    var pending: [Item] {
        let first = queue.filter { $0.kind == .notes ? notesSeconds < $0.seconds : answers[$0.id] == nil }
        let retries = queue.filter { answers[$0.id]?.correct == false && !retryDone.contains($0.id) }
        return first + retries.map { var item = $0; item.isRetry = true; return item }
    }
    var canFinish: Bool {
        let hasNotes = queue.contains { $0.kind == .notes }
        let meaningful = !answers.isEmpty || retiredAnswers > 0 || (hasNotes && notesSeconds >= 60)
        let timeMet = slotSeconds >= durationSeconds && activeSeconds >= Self.focusSeconds(durationSeconds, timerMode, duration: durationSeconds)
        return meaningful && (pending.isEmpty || timeMet)
    }

    /// Stores an answer. Returns its key, or nil when the item does not accept another answer.
    mutating func record(_ id: String, _ action: ReviewAction) -> String? {
        guard let item = queue.first(where: { $0.id == id }), item.kind != .notes else { return nil }
        let key: String
        if let answer = answers[id] {
            guard !answer.correct, !retryDone.contains(id) else { return nil }
            retryDone.append(id)
            key = id + ":retry"
        } else {
            answers[id] = Answer(kind: item.kind, correct: action.isCorrect)
            key = id + ":first"
        }
        pendingReviews.append(Review(id: id, action: action, key: key))
        return key
    }
    /// Takes back an answer that was not sent yet.
    mutating func remove(_ key: String) {
        guard let index = pendingReviews.lastIndex(where: { $0.key == key }) else { return }
        let review = pendingReviews.remove(at: index)
        if key.hasSuffix(":retry") { retryDone.removeAll { $0 == review.id } } else { answers[review.id] = nil }
    }

    /// The checkpoint without answers that can still be undone.
    func payload(isActive: Bool, holding held: [String]) -> JSONValue {
        var run = self
        for key in held.reversed() { run.remove(key) }
        return [
            "activity_id": .string(id), "generation": JSONValue(generation), "mode_generation": JSONValue(modeGeneration),
            "content_fingerprint": .string(fingerprint), "study_mode": .string(studyMode.serverName), "timer_mode": .string(timerMode.rawValue),
            "answers": .object(run.answers.mapValues { ["type": .string($0.kind.rawValue), "correct": .bool($0.correct)] }),
            "retry_done": JSONValue(run.retryDone),
            "pending_reviews": .array(run.pendingReviews.map { ["id": .string($0.id), "action": .string($0.action.rawValue), "key": .string($0.key)] }),
            "active_seconds": JSONValue(activeSeconds), "slot_seconds": JSONValue(slotSeconds), "notes_seconds": JSONValue(notesSeconds),
            "run_status": isActive ? "active" : "paused", "checkpoint_revision": JSONValue(revision),
        ]
    }

    /// Continues with the copy on this device when it has answers or time that the server does not know yet.
    static func merge(remote: PlannedRun, local: PlannedRun?) -> PlannedRun {
        guard let local, local.isSameWork(as: remote), local.modeGeneration == remote.modeGeneration, local.studyMode == remote.studyMode else { return remote }
        if local.revision < remote.revision || (local.revision == remote.revision && local.pendingReviews.isEmpty) { return remote }
        var merged = local
        merged.queue = remote.queue
        merged.durationSeconds = remote.durationSeconds
        merged.retiredAnswers = remote.retiredAnswers
        return merged
    }
    func isSameWork(as other: PlannedRun) -> Bool { id == other.id && fingerprint == other.fingerprint && generation == other.generation }
}
