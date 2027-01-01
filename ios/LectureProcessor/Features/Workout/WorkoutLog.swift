import CryptoKit
import Foundation

/// A workout on this device that the server does not know completely yet.
///
/// Every change is written to disk first and sent later, in order: start, then
/// updates, then finish or discard. `base_revision` is always the last revision
/// the server confirmed, so a queued change can never be refused because of an
/// earlier one from this device.
nonisolated struct WorkoutLog: Codable, Identifiable {
    enum Closing: String, Codable { case finish, discard }
    enum Conflict: Codable, Hashable {
        /// The same workout was changed on another device.
        case changed(WorkoutSession)
        /// Another workout is still open on the server.
        case otherOpen(WorkoutSession)
        /// The server no longer accepts changes: finished, discarded or removed elsewhere.
        case closed
    }

    var id = UUID()
    var session: WorkoutSession
    /// The request that creates this workout. Nil once the server has it.
    var start: JSONValue?
    var startSent = false
    var closing: Closing?
    var conflict: Conflict?
    /// Counts edits, so an answer to an older request does not mark newer edits as sent.
    var version = 0
    var sentVersion = 0
    /// Contents that were sent without an answer. When the server turns out to have one of them, it was ours.
    var unanswered: [String] = []
    /// Start of the current stretch of training; nil while paused.
    var runningSince: Date?

    init(session: WorkoutSession, start: JSONValue? = nil) {
        self.session = session
        self.start = start
        if session.status == .active { runningSince = .now }
    }

    var hasUnsentChanges: Bool { start != nil || version != sentVersion || closing != nil }
    /// The server knows this workout exactly as it is here.
    var isClean: Bool { !hasUnsentChanges && conflict == nil }

    func elapsed(at date: Date = .now) -> Int {
        let running = runningSince.map { max(0, date.timeIntervalSince($0)) } ?? 0
        return min(max(0, session.elapsedSeconds + Int(running)), 172_800)
    }

    mutating func setPaused(_ paused: Bool, at date: Date = .now) {
        session.elapsedSeconds = elapsed(at: date)
        runningSince = paused ? nil : date
        session.status = paused ? .paused : .active
    }

    var body: JSONValue {
        session.body(status: closing == .finish ? .completed : session.status, elapsed: elapsed())
    }

    /// Whether the open session that the server returned for our start request is this workout.
    func matches(_ server: WorkoutSession) -> Bool {
        guard let start, !server.hasLoggedSets else { return false }
        // A planned workout of an own plan also has the routine it came from.
        if let occurrence = start.occurrence_id.stringOrNil { return occurrence == server.occurrenceID }
        return server.occurrenceID.isEmpty && start.routine_id.string == server.routineID
    }

    /// Identifies the content of an update after the server's own clean-up of texts.
    static func fingerprint(_ body: JSONValue) -> String {
        var session = WorkoutSession(body)
        session.name = String(session.name.trimmed.prefix(100))
        session.notes = String(session.notes.trimmed.prefix(WorkoutLimits.notes))
        for index in session.exercises.indices {
            session.exercises[index].notes = String(session.exercises[index].notes.trimmed.prefix(WorkoutLimits.notes))
            session.exercises[index].cues = session.exercises[index].cues.trimmed
            session.exercises[index].technique = session.exercises[index].technique.trimmed
            session.exercises[index].name = session.exercises[index].name.trimmed
        }
        var value = session.body(status: session.status, elapsed: session.elapsedSeconds)
        if session.status == .completed { value["status"] = "active" }
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        let data = (try? encoder.encode(value)) ?? Data()
        return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    /// A start request for contents that no longer belong to a planned workout or routine.
    static func separateStart(_ session: WorkoutSession, exercises: [WorkoutPlanItem] = []) -> JSONValue {
        ["routine": ["id": "", "name": .string(session.title), "exercises": .array(exercises.map(\.json)), "week": JSONValue(session.week), "phase": .string(session.phase),
                     "day": .string(session.day), "date": .string(session.date), "optional": .bool(session.optional), "cycle_id": .string(session.cycleID)]]
    }
}

/// A body weight that was entered without a connection.
nonisolated struct WorkoutPendingWeight: Codable, Hashable {
    var date: String
    var kg: Double
}

/// A deleted workout. It is hidden here at once; the website deletes it when it can.
nonisolated struct WorkoutDeletion: Codable, Hashable {
    var session: WorkoutSession
    var isSent = false
}

/// The queue on disk.
nonisolated struct WorkoutQueue: Codable {
    var logs: [WorkoutLog] = []
    var weights: [WorkoutPendingWeight] = []
    var isEmpty: Bool { logs.isEmpty && weights.isEmpty }
}

/// One folder per account in Application Support.
nonisolated struct WorkoutDisk {
    var folder: URL
    private var dataURL: URL { folder.appending(path: "data.json") }
    private var queueURL: URL { folder.appending(path: "queue.json") }

    static var root: URL { URL.applicationSupportDirectory.appending(path: "Workout") }

    init(folder: URL) {
        self.folder = folder
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    /// The copies of the website are written away from the main thread and in order, because a full log takes a tenth of a second. Reading waits for that.
    /// The queue is not a copy: it is written at once.
    private static let copies = DispatchQueue(label: "workout-files", qos: .utility)
    private func write(_ value: some Encodable & Sendable, to url: URL) { Self.copies.async { Self.ahead = nil; try? JSONEncoder().encode(value).write(to: url, options: .atomic) } }

    /// What was read while the app was still making its first screen. Only used on `copies`, and only once.
    private nonisolated(unsafe) static var ahead: (folder: URL, data: WorkoutData?, archive: [WorkoutSession])?
    func readAhead() { Self.copies.async(qos: .userInitiated, flags: .enforceQoS) { Self.ahead = (folder, readData(), readArchive()) } }
    private func readData() -> WorkoutData? { (try? Data(contentsOf: dataURL)).flatMap { try? JSONDecoder().decode(WorkoutData.self, from: $0) } }
    private func readArchive() -> [WorkoutSession] { (try? Data(contentsOf: archiveURL)).flatMap { try? JSONDecoder().decode([WorkoutSession].self, from: $0) } ?? [] }

    func loadData() -> WorkoutData? { Self.copies.sync { Self.ahead?.folder == folder ? Self.ahead?.data : readData() } }
    func save(_ data: WorkoutData) { write(data, to: dataURL) }

    private var archiveURL: URL { folder.appending(path: "archive.json") }
    /// The last of the two that is read when the log opens.
    func loadArchive() -> [WorkoutSession] { Self.copies.sync { defer { Self.ahead = nil }; return Self.ahead?.folder == folder ? Self.ahead?.archive ?? [] : readArchive() } }
    func save(archive: [WorkoutSession]) { write(archive, to: archiveURL) }
    /// When the older workouts were written last.
    var archivedAt: Date? { Self.copies.sync { (try? FileManager.default.attributesOfItem(atPath: archiveURL.path))?[.modificationDate] as? Date } }

    private var deletionsURL: URL { folder.appending(path: "deleted.json") }
    func loadDeletions() -> [WorkoutDeletion] { (try? Data(contentsOf: deletionsURL)).flatMap { try? JSONDecoder().decode([WorkoutDeletion].self, from: $0) } ?? [] }
    func save(deletions: [WorkoutDeletion]) { try? JSONEncoder().encode(deletions).write(to: deletionsURL, options: .atomic) }

    func loadQueue() -> WorkoutQueue {
        guard let data = try? Data(contentsOf: queueURL) else { return WorkoutQueue() }
        if let queue = try? JSONDecoder().decode(WorkoutQueue.self, from: data) { return queue }
        // Keep a file that cannot be read: it may hold a workout.
        try? FileManager.default.moveItem(at: queueURL, to: folder.appending(path: "queue-\(Int(Date.now.timeIntervalSince1970)).json"))
        return WorkoutQueue()
    }
    func save(_ queue: WorkoutQueue) throws { try JSONEncoder().encode(queue).write(to: queueURL, options: .atomic) }

    /// Removes data of other accounts, except workouts and deletions that were never sent.
    static func removeOthers(keeping name: String) {
        for folder in (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? [] where folder.lastPathComponent != name {
            let disk = WorkoutDisk(folder: folder)
            if disk.loadQueue().isEmpty, disk.loadDeletions().allSatisfy(\.isSent) { try? FileManager.default.removeItem(at: folder) }
        }
    }
}
