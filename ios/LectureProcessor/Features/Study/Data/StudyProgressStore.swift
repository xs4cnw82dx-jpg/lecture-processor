import Foundation
import Network
import Observation

/// Card progress, streak and study time of the signed-in account. Every change is
/// written to disk first and sent to the server later, so studying works offline.
/// Other devices write to the same data: states are always merged, never replaced.
@Observable
final class StudyProgressStore {
    static let shared = StudyProgressStore()
    /// Marker for changes that belong to no pack, such as the streak.
    private static let summaryMarker = "__summary__"
    private struct Summary: Codable {
        var streak: JSONValue
        var dailyGoal: Int
        var timezone: String
        var dirty: [String]
    }

    private var ledger = StudyLedger()
    private(set) var dailyGoal = DailyGoal.standard
    /// The time zone of the account decides when a new day starts, on every device.
    private(set) var timezone = ""
    private(set) var hasUnsyncedChanges = false

    /// Counts up with every change of card progress on this device, and which change was the last of each pack.
    @ObservationIgnored private(set) var clock = 0
    private(set) var changes: [String: Int] = [:]

    @ObservationIgnored private(set) var uid = ""
    @ObservationIgnored private(set) var files = StudyFiles(uid: "none", keep: true)
    @ObservationIgnored private(set) var cache = StudyFiles(uid: "none", keep: false)
    @ObservationIgnored let device: String
    @ObservationIgnored private var dirty: [String: Int] = [:] { didSet { updateUnsynced() } }
    @ObservationIgnored private var revision = 0
    /// What to do when a held answer becomes final.
    @ObservationIgnored private var commits: [Int: () -> Void] = [:]
    @ObservationIgnored private var activities: [String: StudyActivity] = [:]
    /// The day on which the website last told its streak.
    @ObservationIgnored private var streakHeardOn = ""
    @ObservationIgnored private var delay: Task<Void, Never>?
    @ObservationIgnored private var running: Task<Bool, Never>?
    @ObservationIgnored private let network = NWPathMonitor()

    var states: [String: [String: CardState]] { ledger.states }
    var streak: StreakData { ledger.streak }
    var today: String { StudyDay.today(in: timezone) }
    var answeredToday: Int { streak.count(on: today) }
    var currentStreak: Int { streak.streak(on: today) }

    private init() {
        device = StudyDevice.current()
        let center = NotificationCenter.default
        center.addObserver(forName: Platform.didBecomeActive, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { StudyProgressStore.shared.resume() }
        }
        center.addObserver(forName: Platform.didEnterBackground, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { StudyProgressStore.shared.syncInBackground() }
        }
        network.pathUpdateHandler = { path in
            guard path.status == .satisfied else { return }
            Task { @MainActor in StudyProgressStore.shared.resume() }
        }
        network.start(queue: .global(qos: .utility))
        followAccount()
    }
    /// Signing out has to end the reminders, also when no study screen is open.
    private func followAccount() {
        withObservationTracking { _ = AuthStore.shared.state } onChange: {
            Task { @MainActor in
                StudyProgressStore.shared.activate()
                StudyProgressStore.shared.followAccount()
            }
        }
    }

    // MARK: Account

    /// Loads the data of the signed-in account. Cheap when nothing changed.
    func activate() {
        let account = AuthStore.shared.isSignedIn ? AuthStore.shared.account?.uid ?? "" : ""
        guard account != uid else { return }
        delay?.cancel()
        running?.cancel()
        running = nil
        commits = [:]
        ledger = StudyLedger()
        changes = [:]
        streakHeardOn = ""
        uid = account
        files = StudyFiles(uid: account.isEmpty ? "none" : account, keep: true)
        cache = StudyFiles(uid: account.isEmpty ? "none" : account, keep: false)
        let summary = account.isEmpty ? nil : files.read("summary", as: Summary.self)
        ledger.streak = StreakData(summary?.streak ?? .null)
        dailyGoal = summary?.dailyGoal ?? DailyGoal.standard
        timezone = summary?.timezone ?? ""
        dirty = Dictionary((summary?.dirty ?? []).map { ($0, 0) }, uniquingKeysWith: { first, _ in first })
        activities = account.isEmpty ? [:] : files.read("activities", as: [String: StudyActivity].self) ?? [:]
        // The app was closed during these sessions.
        for id in activities.keys { activities[id]?.end() }
        activities = activities.filter { $0.value.isWorthSaving }
        // Answers that were never sent count in what is due, also after a restart without a connection.
        for packID in dirty.keys where packID != Self.summaryMarker { prepare(packID); touch(packID) }
        updateUnsynced()
        // Also sends what an earlier run of the app could not.
        if account.isEmpty { StudyReminders.cancelAll() } else { scheduleSync(after: 1) }
    }

    private func resume() {
        activate()
        guard !uid.isEmpty, !Platform.isInBackground else { return }
        Task { await sync() }
    }

    // MARK: Reading

    /// Loads the progress of a pack from disk. Call before a view shows it.
    func prepare(_ packID: String) {
        activate()
        guard !packID.isEmpty, ledger.states[packID] == nil, !uid.isEmpty else { return }
        ledger.states[packID] = CardState.map(files.read("cards-" + packID) ?? .null)
    }
    func state(_ packID: String, _ cardID: String) -> CardState? { states[packID]?[cardID] }

    /// Merges what other devices did. Returns false when the server could not be reached.
    @discardableResult
    func refresh(_ packID: String) async -> Bool {
        prepare(packID)
        return await refresh(path: "/api/study-progress/packs/\(packID.pathEscaped)")
    }
    @discardableResult
    func refreshAll() async -> Bool {
        activate()
        return await refresh(path: "/api/study-progress")
    }
    /// The streak and the answers per day. The answer about any pack has them too, and it is a hundredth of that about all packs.
    @discardableResult
    func refreshStreak() async -> Bool {
        activate()
        // That pack can be gone by now.
        if let pack = PlanStore.shared.packs.first?.id ?? states.keys.first, await refresh(pack) { return true }
        return await refreshAll()
    }
    private func refresh(path: String) async -> Bool {
        let account = uid
        guard let remote = try? await APIClient.shared.json("GET", path), uid == account, !account.isEmpty else { return false }
        merge(remote)
        return true
    }

    /// Takes over `card_states`, `streak_data`, `daily_goal` and `timezone` of an answer.
    func merge(_ remote: JSONValue) {
        if let name = remote.timezone.stringOrNil, TimeZone(identifier: name) != nil { timezone = name }
        if let goal = remote.daily_goal.intOrNil { dailyGoal = DailyGoal.clamped(goal, fallback: dailyGoal) }
        if !remote.streak_data.object.isEmpty { streakHeardOn = today }
        let cards = remote.card_states.object.filter { !$0.key.isEmpty }.mapValues(CardState.map)
        // Screens draw again after every change of the ledger.
        guard !cards.isEmpty || !remote.streak_data.object.isEmpty else { return saveSummary() }
        cards.keys.forEach(prepare)
        ledger.merge(cards: cards, streak: remote.streak_data.object.isEmpty ? nil : StreakData(remote.streak_data)).forEach(save)
        saveSummary()
    }

    // MARK: Studying

    /// Rates a card or question. `commit` runs when the answer can no longer be undone.
    func review(_ packID: String, _ cardID: String, _ action: ReviewAction, commit: @escaping () -> Void = {}) {
        prepare(packID)
        commits[ledger.review(packID, cardID, action, today: today, device: device)] = commit
        save(packID)
        finish(ledger.release(all: false))
        saveSummary()
    }

    var canUndo: Bool { !ledger.held.isEmpty }
    /// Takes back the last answer as if it was never given.
    func undo() {
        guard let answer = ledger.undo() else { return }
        commits[answer.number] = nil
        save(answer.packID)
        saveSummary()
    }

    /// Counts that the answer was looked at (`flips`) or typed (`writes`).
    func count(_ change: CardCounters, _ packID: String, _ cardID: String) {
        prepare(packID)
        ledger.states[packID, default: [:]][cardID, default: CardState()].count(change, device: device)
        mark(packID)
        save(packID)
        saveSummary()
    }

    /// A session of at least a minute counts for the streak, also without answers.
    func recordStudyDay() {
        activate()
        guard streak.lastStudyDate != today else { return }
        ledger.streak.recordDay(today)
        mark(Self.summaryMarker)
        saveSummary()
    }

    /// Ends the time in which answers can be undone.
    func releaseHeld() {
        guard canUndo else { return }
        finish(ledger.release(all: true))
        saveSummary()
    }
    private func finish(_ answers: [StudyLedger.Held]) {
        for answer in answers {
            mark(answer.packID)
            touch(answer.packID)
            mark(Self.summaryMarker)
            commits.removeValue(forKey: answer.number)?()
        }
    }

    func setDailyGoal(_ goal: Int) async throws {
        try await APIClient.shared.send("PUT", "/api/study-progress", body: ["daily_goal": JSONValue(goal)])
        dailyGoal = DailyGoal.clamped(goal)
        saveSummary()
    }

    // MARK: Study time

    func save(_ activity: StudyActivity) {
        activate()
        if activity.isEnded, !activity.isWorthSaving { activities[activity.id] = nil } else {
            var activity = activity
            activity.revision = (activities[activity.id]?.revision ?? 0) + 1
            activities[activity.id] = activity
        }
        saveActivities()
        updateUnsynced()
        scheduleSync()
    }
    private func saveActivities() {
        let activities = activities
        files.write("activities") { activities }
    }

    // MARK: Sending

    private func mark(_ marker: String) {
        revision += 1
        dirty[marker] = revision
        scheduleSync()
    }
    private func save(_ packID: String) {
        guard !uid.isEmpty, let states = states[packID] else { return }
        touch(packID)
        files.write("cards-" + packID) { CardState.json(states) }
    }
    private func touch(_ packID: String) {
        clock += 1
        changes[packID] = clock
    }
    private func saveSummary() {
        guard !uid.isEmpty else { return }
        // Answers that can still be undone have to be sent when the app is closed now.
        let markers = Set(dirty.keys).union(ledger.held.map(\.packID)).union(canUndo ? [Self.summaryMarker] : [])
        let summary = Summary(streak: streak.json, dailyGoal: dailyGoal, timezone: timezone, dirty: Array(markers))
        files.write("summary") { summary }
    }
    private func updateUnsynced() {
        let value = !dirty.isEmpty || activities.values.contains(where: \.needsSync)
        if value != hasUnsyncedChanges { hasUnsyncedChanges = value }
    }

    private func scheduleSync(after seconds: Double = 2) {
        delay?.cancel()
        delay = Task {
            try? await Task.sleep(for: .seconds(seconds))
            if !Task.isCancelled { await sync() }
        }
    }

    /// Sends everything that is waiting. Returns true when the server has it all.
    @discardableResult
    func sync() async -> Bool {
        activate()
        guard !uid.isEmpty else { return false }
        if let running { _ = await running.value }
        // Another caller may have started while this one waited.
        if let running { return await running.value }
        let task = Task { await push() }
        running = task
        let result = await task.value
        if running == task { running = nil }
        return result
    }

    private func push() async -> Bool {
        let account = uid
        let progressSaved = await pushProgress(account)
        guard uid == account, !Task.isCancelled else { return false }
        let activitiesSaved = await pushActivities(account)
        guard uid == account, !Task.isCancelled else { return false }
        await PlannedSession.syncWaiting(files: files)
        guard uid == account else { return false }
        if !progressSaved || !activitiesSaved { scheduleSync(after: 45) } else if !dirty.isEmpty { scheduleSync() }
        return progressSaved && activitiesSaved && dirty.isEmpty
    }

    private func pushProgress(_ account: String) async -> Bool {
        guard !dirty.isEmpty else { return true }
        let sent = dirty, packs = sent.keys.filter { $0 != Self.summaryMarker }.sorted()
        // First hear the streak of the website, and then send the one of this device. A device that was behind would begin again at 1,
        // and the website keeps the streak with the newest day.
        let hasStreak = sent[Self.summaryMarker] != nil, sendsStreak = hasStreak ? (streakHeardOn == today ? true : await refreshStreak()) : false
        guard uid == account, sendsStreak || !packs.isEmpty else { return false }
        do { try await send(packs: packs, streak: sendsStreak, account: account) } catch { return false }
        guard uid == account else { return false }
        for (marker, value) in sent where dirty[marker] == value && (sendsStreak || marker != Self.summaryMarker) { dirty[marker] = nil }
        saveSummary()
        return sendsStreak || !hasStreak
    }

    private func send(packs: [String], streak: Bool, account: String) async throws {
        do {
            for group in stride(from: 0, to: max(1, packs.count), by: 25) {
                guard uid == account, AuthStore.shared.account?.uid == account else { throw CancellationError() }
                let part = Array(packs[min(group, packs.count)..<min(group + 25, packs.count)])
                try await APIClient.shared.send("PUT", "/api/study-progress", body: payload(packs: part, streak: streak))
            }
        } catch let error as APIError where [403, 404].contains(error.status) && !packs.isEmpty && uid == account && AuthStore.shared.account?.uid == account {
            // One pack was deleted. The server then rejects the whole request, so find it and send the rest.
            if packs.count > 1 {
                for packID in packs { try await send(packs: [packID], streak: streak, account: account) }
            } else {
                // Only when the rest is accepted, the problem is this pack and not the account.
                try await send(packs: [], streak: streak, account: account)
                forget(packs[0])
            }
        }
    }

    private func payload(packs: [String], streak: Bool) -> JSONValue {
        packs.forEach(prepare)
        let cards = Dictionary(uniqueKeysWithValues: packs.map { ($0, CardState.json(ledger.final($0))) })
        var value: JSONValue = ["timezone": .string(timezone.isEmpty ? TimeZone.current.identifier : timezone), "device_id": .string(device), "card_states": .object(cards)]
        if streak { value["streak_data"] = ledger.finalStreak.json }
        return value
    }

    private func pushActivities(_ account: String) async -> Bool {
        var isDone = true
        for activity in activities.values.filter(\.needsSync).sorted(by: { $0.startedAt < $1.startedAt }) {
            do {
                try await send(activity)
                guard uid == account else { return false }
                if activities[activity.id]?.revision == activity.revision { confirm(activity) }
            } catch {
                guard uid == account else { return false }
                // The server will never accept this one, for example because its pack is gone.
                if [400, 404, 409].contains(APIError.from(error).status) { activities[activity.id] = nil } else { isDone = false }
            }
        }
        saveActivities()
        updateUnsynced()
        return isDone
    }
    /// The website does not find an archived pack here. What was studied still counts, without the name of the pack.
    private func send(_ activity: StudyActivity) async throws {
        let path = "/api/study-activity/sessions/\(activity.id)"
        do { try await APIClient.shared.send("PUT", path, body: activity.payload) } catch let error as APIError where error.status == 400 && !activity.packID.isEmpty {
            var activity = activity
            activity.packID = ""
            try await APIClient.shared.send("PUT", path, body: activity.payload)
        }
    }
    private func confirm(_ activity: StudyActivity) {
        if activity.isEnded { activities[activity.id] = nil } else { activities[activity.id]?.sentRevision = activity.revision }
    }

    /// The progress of packs that changed here after a moment, by pack.
    func states(changedAfter moment: Int) -> [String: [String: CardState]] {
        let held = Set(ledger.held.map(\.packID))
        return ledger.states.filter { (changes[$0.key] ?? 0) > moment || held.contains($0.key) }
    }

    /// Makes every card and question of a pack new again. The moment goes along to the website, so progress that another device
    /// still has does not come back.
    func reset(_ packID: String) async throws {
        activate()
        let account = uid
        guard !account.isEmpty, !packID.isEmpty else { return }
        releaseHeld()
        delay?.cancel()
        // What other devices did has to be known first, or it would stay.
        guard await refresh(packID) else { throw APIError(message: loc("The website could not be reached, so nothing was reset. Try again in a moment.")) }
        guard uid == account else { throw CancellationError() }
        let now = Date.now
        ledger.states[packID] = (ledger.states[packID] ?? [:]).mapValues { _ in CardState(resetAt: now) }
        // Rounds that were left halfway, and the best times of the match game.
        for mode in StudyMode.allCases { files.remove("place-\(packID)-\(mode.rawValue)") }
        files.remove("match-" + packID)
        mark(packID)
        touch(packID)
        save(packID)
        saveSummary()
        await sync()
    }

    /// Writes other states for some cards and questions of a pack, because they have another place now (`PackMove`).
    func replace(_ packID: String, with next: [String: CardState]) {
        prepare(packID)
        guard !uid.isEmpty, !next.isEmpty else { return }
        // Answers that can still be taken back name the old place, so they become final first.
        releaseHeld()
        ledger.states[packID, default: [:]].merge(next) { $1 }
        mark(packID)
        save(packID)
        saveSummary()
    }

    /// Sets the streak back to zero, here and on the website.
    func resetStreak() async {
        activate()
        releaseHeld()
        ledger.streak.reset()
        mark(Self.summaryMarker)
        saveSummary()
        await sync()
    }
    /// The streak in days. The server can know more than this device, but not after a reset that it has not heard of.
    func streakDays(server: Int) -> Int { streak.resetAt > 0 ? currentStreak : max(server, currentStreak) }

    /// Removes the local progress of a pack that no longer exists.
    func forget(_ packID: String) {
        ledger.forget(packID)
        changes[packID] = nil
        dirty[packID] = nil
        files.remove("cards-" + packID)
        cache.remove("pack-" + packID)
        saveSummary()
    }

    /// The app stops: what could still be taken back is final now, and everything is on the disk.
    func finishForQuit() {
        guard !uid.isEmpty else { return }
        releaseHeld()
        StudyFiles.finishWriting()
    }

    private func syncInBackground() {
        guard !uid.isEmpty else { return }
        // On a Mac this is every step to another window. The last ratings can still be taken back then; they are on the disk already.
        if !Platform.isMac { releaseHeld() }
        delay?.cancel()
        if !Platform.isMac { StudyFiles.finishWriting() }
        guard hasUnsyncedChanges else { return }
        let time = BackgroundTime("study-progress")
        Task {
            await sync()
            time.end()
        }
    }
}

/// Study time and answers of one session, for the weekly progress in the plan.
nonisolated struct StudyActivity: Codable, Hashable, Sendable {
    var id = "activity_\(Int(Date.now.timeIntervalSince1970 * 1000))_\(UUID().uuidString.lowercased().prefix(8))"
    var packID: String
    var mode: StudyMode
    var startedAt = Date.now.timeIntervalSince1970
    var updatedAt = Date.now.timeIntervalSince1970
    var endedAt: Double?
    /// Only the time that the session was on screen.
    var activeSeconds = 0.0
    var cards = 0, questions = 0, correct = 0, incorrect = 0
    var revision = 0
    var sentRevision = 0

    var isEnded: Bool { endedAt != nil }
    var isWorthSaving: Bool { cards + questions > 0 || activeSeconds >= 30 }
    /// Without answers there is nothing to report before the end.
    var needsSync: Bool { isWorthSaving && revision != sentRevision && (isEnded || cards + questions > 0) }
    var minutes: Int { isWorthSaving ? max(1, Int((activeSeconds / 60).rounded())) : 0 }
    /// What counts of the time since the last answer. Nobody looks at one card for longer than five minutes, and a Mac with a session in
    /// front can have been asleep or alone for hours. Reading takes longer.
    static func counted(_ seconds: Double, in mode: StudyMode) -> Double { min(max(0, seconds), mode == .notes ? 3600 : 300) }

    mutating func record(_ cardID: String, correct isCorrect: Bool) {
        if cardID.hasPrefix("q_") { questions += 1 } else { cards += 1 }
        if isCorrect { correct += 1 } else { incorrect += 1 }
    }
    mutating func end() { endedAt = endedAt ?? max(startedAt, updatedAt) }

    var payload: JSONValue {
        var value: JSONValue = [
            "pack_id": .string(packID), "plan_item_id": "", "mode": .string(mode == .learn ? "study" : mode.rawValue), "started_at": .number(startedAt),
            "metrics": ["minutes": JSONValue(minutes), "cards_reviewed": JSONValue(cards), "questions_answered": JSONValue(questions),
                        "correct": JSONValue(correct), "incorrect": JSONValue(incorrect)],
        ]
        if let endedAt { value["ended_at"] = .number(endedAt) }
        return value
    }
}
