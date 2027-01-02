import Foundation
import Observation

/// The study plan of the account, with its last known version on this device for reading offline.
@Observable
final class PlanStore {
    static let shared = PlanStore()

    private(set) var goals: [PlanGoal] = []
    private(set) var sessions: [PlanSession] = []
    private(set) var packs: [PlanPack] = []
    private(set) var feeds: [PlanFeed] = []
    private(set) var preferences = PlanPreferences(.null)
    private(set) var progress = PlanProgress(.null)
    private(set) var hasPersonalPace = false
    private(set) var isLoaded = false
    private(set) var error: APIError?
    /// Sessions in progress on this device, by session.
    private(set) var runs: [String: PlannedRun] = [:]
    /// What was studied outside a session and is no longer part of it.
    private(set) var credits: [String: StudyToday.Credit] = [:]
    /// The last removed session, to put it back.
    private(set) var removed: PlanSession?
    /// First day of the week in the schedule.
    private(set) var weekStart = StudyDay.startOfWeek(StudyDay.today(in: ""))
    /// The day on which that week was chosen. The next day the schedule begins with the current week again.
    @ObservationIgnored private var weekChosenOn = StudyDay.today(in: "")

    @ObservationIgnored private var uid = ""
    @ObservationIgnored private var raw = JSONValue.null
    @ObservationIgnored private var loadNumber = 0
    @ObservationIgnored private var range = ("", "")
    @ObservationIgnored private var resetKey = ""
    /// Sessions that were changed somewhere else when they were saved here. The next try goes on from the version that was loaded then.
    @ObservationIgnored private var refused: Set<String> = []
    @ObservationIgnored private var loading: Task<Void, Never>?
    /// False while only the packs of the plan are known.
    @ObservationIgnored private(set) var hasAllPacks = false

    var timeZone: TimeZone { StudyDay.timeZone(preferences.timezone) }
    var today: String { StudyDay.today(in: preferences.timezone) }
    var now: String {
        let parts = Calendar(identifier: .gregorian).dateComponents(in: timeZone, from: .now)
        return String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
    }
    var activeGoals: [PlanGoal] { goals.filter(\.isActive).sorted { $0.examDate < $1.examDate } }
    var visibleSessions: [PlanSession] { sessions.filter { $0.status != .cancelled } }
    /// Nothing is planned. What was completed or skipped earlier can still be in the schedule.
    var isEmpty: Bool { !canReset }
    /// The first session after today. What there is today is in `HomeModel.today`.
    var upcoming: PlanSession? { let today = today; return sessions.first { $0.status == .planned && $0.date > today } }
    /// Packs of the active goals. The library, the study page and the plan mark the same packs.
    var packIDs: Set<String> { Set(goals.filter(\.isActive).flatMap(\.packIDs)) }
    /// Packs to suggest reviews for: those of a goal, and those with a session that is still planned. What someone studies
    /// without a plan is never asked again by itself.
    var suggestedIDs: Set<String> { let today = today; return packIDs.union(sessions.filter { $0.status == .planned && $0.date >= today && !$0.packID.isEmpty }.map(\.packID)) }
    /// Sessions that passed, or progress that changed the remaining work.
    var missed: [PlanSession] { let today = today; return sessions.filter { $0.status == .planned && $0.date < today && $0.isAutomatic } }
    var missedCount: Int { missed.count }
    /// The goal of the missed sessions, or else one whose remaining work changed. Nil when it cannot be planned any more.
    var catchUpGoal: PlanGoal? { Self.catchUpGoal(missed, restartable, changed: Set(progress.goals.filter(\.needsRebalance).map(\.id))) }
    static func catchUpGoal(_ missed: [PlanSession], _ goals: [PlanGoal], changed: Set<String>) -> PlanGoal? {
        missed.lazy.compactMap { session in goals.first { $0.id == session.goalID } }.first ?? goals.first { changed.contains($0.id) }
    }

    /// One line about the plan: what needs attention, and the exam it works towards.
    var outline: String? {
        guard isLoaded else { return nil }
        let today = today, missed = missedCount
        let goal = activeGoals.first { $0.examDate >= today }.map { "\($0.title) · \(PlanText.countdown($0.examDate, today: today))" }
        let next = upcoming.map { "\(PlanText.day($0.date, today: today)) \($0.time) · \($0.title)" }
        let parts = [missed > 0 ? loc("\(StudyText.sessions(missed)) missed") : nil, goal ?? next].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
    /// A session starts in the same mode from every screen.
    static func request(_ session: PlanSession) -> StudyRequest {
        StudyRequest(packIDs: [session.packID], mode: StudyRequest.Mode(rawValue: session.suggestedMode.rawValue) ?? .learn, sessionID: session.id)
    }
    static func start(_ session: PlanSession, _ router: Router) { router.open(.study(request(session))) }

    func sessions(on day: String) -> [PlanSession] { visibleSessions.filter { $0.date == day } }
    func pack(_ id: String) -> PlanPack? { packs.first { $0.id == id } }
    func goal(_ id: String) -> PlanGoal? { goals.first { $0.id == id } }

    // MARK: Loading

    /// Everything, with all packs to choose from.
    func load() async { await start { await self.fetch(full: true) } }
    /// Only the goals and sessions, for screens that show what there is to study. Shares a request that is already on its way.
    func refresh() async {
        activate()
        if let loading { return await loading.value }
        await start { await self.fetch(full: false) }
    }
    /// Everything the first time, because a session can have a pack that is in no goal. After that the short answer is enough.
    func update() async { if hasAllPacks { await refresh() } else { await load() } }
    @ObservationIgnored private var loadedAt = Date.distantPast
    /// For a screen that opens, and for coming back to the app. What changes here loads by itself.
    func open() async {
        activate()
        if weekChosenOn != today { choose(StudyDay.startOfWeek(today)) }
        guard !isLoaded || !hasAllPacks || error != nil || Date.now.timeIntervalSince(loadedAt) > 90 || !Calendar.current.isDateInToday(loadedAt) else { return }
        await update()
    }
    private func start(_ work: @escaping () async -> Void) async {
        activate()
        let task = Task { await work() }
        loading = task
        await task.value
        if loading == task { loading = nil }
    }

    private func fetch(full: Bool) async {
        guard !uid.isEmpty else { return }
        loadNumber += 1
        let number = loadNumber, account = uid
        // Today is always part of it, whichever week the schedule shows. The server gives at most 120 days.
        let first = StudyDay.adding(-7, to: StudyDay.startOfWeek(today)), last = StudyDay.adding(119, to: first), week = weekStart, weekEnd = StudyDay.adding(6, to: weekStart)
        do {
            var value = try await APIClient.shared.json("GET", "/api/study-plan", query: ["from": first, "to": last, "pack_limit": full ? nil : "1"])
            if week < first || weekEnd > last {
                let other = try await APIClient.shared.json("GET", "/api/study-plan", query: ["from": week, "to": weekEnd, "pack_limit": "1"])
                let known = Set(value.sessions.array.map(\.id.string))
                value["sessions"] = .array(value.sessions.array + other.sessions.array.filter { !known.contains($0.id.string) })
            }
            guard number == loadNumber, uid == account else { return }
            range = (min(first, week), max(last, weekEnd))
            error = nil
            loadedAt = .now
            defer { resumeRestart() }
            guard full else { return apply(withPacks(value)) }
            hasAllPacks = true
            apply(value)
            // Large libraries come in pages of a hundred packs.
            var cursor = value.next_pack_cursor.string, pages = 0
            while !cursor.isEmpty, pages < 10 {
                let page = try await APIClient.shared.json("GET", "/api/study-plan/library", query: ["limit": "100", "cursor": cursor])
                guard number == loadNumber, uid == account else { return }
                let known = Set(value.study_packs.array.map(\.study_pack_id.string))
                value["study_packs"] = .array(value.study_packs.array + page.study_packs.array.filter { !known.contains($0.study_pack_id.string) })
                cursor = page.next_cursor.string
                pages += 1
            }
            guard pages > 0 else { return }
            // Sessions can have changed here while the other pages came in.
            value["sessions"] = raw["sessions"]
            apply(value)
        } catch {
            let error = APIError.from(error)
            if number == loadNumber, error.code != "cancelled" { self.error = error }
        }
    }

    /// A short answer has only the packs of the plan. The others stay as they were.
    private func withPacks(_ value: JSONValue) -> JSONValue {
        guard !raw.study_packs.array.isEmpty else { return value }
        var value = value
        let known = Set(value.study_packs.array.map(\.study_pack_id.string))
        value["study_packs"] = .array(value.study_packs.array + raw.study_packs.array.filter { !known.contains($0.study_pack_id.string) })
        // This share is over all packs, which the short answer does not count.
        if hasAllPacks { value["progress"]["mastery_percent"] = raw.progress.mastery_percent }
        return value
    }

    private func activate() {
        let store = StudyProgressStore.shared
        store.activate()
        guard uid != store.uid else { return }
        uid = store.uid
        goals = []; sessions = []; packs = []; feeds = []
        (runs, credits) = ([:], uid.isEmpty ? [:] : store.files.read("plan-credits") ?? [:])
        removed = nil
        error = nil
        (isLoaded, hasAllPacks) = (false, false)
        loading = nil
        resetKey = ""
        refused = []
        choose(StudyDay.startOfWeek(StudyDay.today(in: "")))
        if !uid.isEmpty, let copy = store.cache.read("plan", as: JSONValue.self) { apply(copy, isCopy: true) }
    }

    private func apply(_ value: JSONValue, isCopy: Bool = false) {
        raw = value
        preferences = PlanPreferences(value.preferences)
        goals = value.goals.array.map(PlanGoal.init)
        sessions = value.sessions.array.map(PlanSession.init).sorted { $0.sortKey < $1.sortKey }
        let planned = packIDs
        packs = value.study_packs.array.map(PlanPack.init).filter { $0.mode != "voice-note" }.map { pack in var pack = pack; pack.isInPlan = planned.contains(pack.id); return pack }
        feeds = value.calendar_feeds.array.map(PlanFeed.init)
        progress = PlanProgress(value.progress)
        // The minute that `settle` had to log for a covered session is not time that someone studied or entered.
        let week = Format.day(StudyDay.startOfWeek(today), timeZone: timeZone)?.timeIntervalSince1970 ?? 0
        let covered = sessions.count { $0.isLogged && $0.raw.completion.completed_at.double >= week && StudyToday.isCovered($0) }
        progress.loggedMinutes = max(0, progress.loggedMinutes - covered)
        progress.completedMinutes = max(0, progress.completedMinutes - covered)
        hasPersonalPace = value.pace.personalized.bool
        isLoaded = true
        let progress = StudyProgressStore.shared, today = today
        runs = PlannedSession.savedRuns(progress.files, of: sessions.filter { $0.status == .planned && $0.hasRun })
        for session in sessions where session.date == today && !session.packID.isEmpty { progress.prepare(session.packID) }
        if !isCopy { keep() }
    }
    /// A session in progress changed on this device.
    func note(_ run: PlannedRun) { if runs[run.sessionID] != run { runs[run.sessionID] = run } }
    private func keep() {
        var value = raw
        value["sessions"] = .array(sessions.map(\.raw))
        raw = value
        let copy = value
        StudyProgressStore.shared.cache.write("plan") { copy }
        StudyReminders.update(sessions, timeZone: timeZone)
    }

    private func choose(_ start: String) { (weekStart, weekChosenOn) = (start, today) }
    func showWeek(_ start: String) async {
        choose(start)
        if start < range.0 || StudyDay.adding(6, to: start) > range.1 { await load() }
    }

    // MARK: Sessions

    func replace(_ session: PlanSession) {
        guard isLoaded, uid == StudyProgressStore.shared.uid else { return }
        if session.status != .planned || !session.hasRun { runs[session.id] = nil }
        sessions = (sessions.filter { $0.id != session.id } + [session]).sorted { $0.sortKey < $1.sortKey }
        keep()
    }

    private func put(_ id: String, _ body: JSONValue) async throws -> PlanSession {
        do {
            let session = PlanSession(try await APIClient.shared.json("PUT", "/api/study-plan/items/\(id.pathEscaped)", body: body).session)
            refused.remove(id)
            return session
        } catch {
            if APIError.from(error).isConflict { refused.insert(id); await load() }
            throw error
        }
    }
    /// The version that a change is made on. The sheet of a session keeps the one it was opened with, and the website refuses that one
    /// when the session was changed somewhere else. After that message, saving again is what somebody wants.
    private func revision(of session: PlanSession) -> JSONValue {
        JSONValue((refused.contains(session.id) ? sessions.first { $0.id == session.id } : nil)?.revision ?? session.revision)
    }

    struct Draft {
        var title = loc("Study session")
        var packID = ""
        var date = ""
        var time = "19:00"
        var duration = 45
        var isLocked = true
    }
    func save(_ draft: Draft, replacing existing: PlanSession?) async throws {
        var body: JSONValue = [
            "title": .string(draft.title.trimmed), "pack_id": .string(draft.packID), "pack_title": .string(pack(draft.packID)?.title ?? ""),
            "date": .string(draft.date), "time": .string(draft.time), "duration": JSONValue(draft.duration), "locked": .bool(draft.isLocked),
            "status": .string(existing?.status.rawValue ?? "planned"), "origin": .string(existing?.raw.origin.string ?? "manual"), "goal_id": .string(existing?.goalID ?? ""),
        ]
        if let existing { body["revision"] = revision(of: existing) }
        let id = existing?.id ?? "manual_\(Int(Date.now.timeIntervalSince1970 * 1000))_\(UUID().uuidString.lowercased().prefix(8))"
        replace(try await put(id, body))
        await load()
    }
    func setStatus(_ status: PlanSession.Status, of session: PlanSession) async throws {
        let updated = try await put(session.id, ["revision": revision(of: session), "status": .string(status.rawValue)])
        replace(updated)
        removed = status == .cancelled ? updated : nil
        // An answer that is on its way was made before this, and would bring the session back.
        if loading != nil { Task { await load() } }
    }
    func restoreRemoved() async throws {
        guard let session = removed else { return }
        try await setStatus(.planned, of: session)
    }
    func forgetRemoved() { removed = nil }

    /// Studied away from the app: the session is complete, card progress stays the same.
    func log(minutes: Int, for session: PlanSession, key: String) async throws {
        try await complete(session, ["action": "complete", "source": "offline", "minutes": JSONValue(minutes), "revision": revision(of: session), "idempotency_key": .string(key)])
    }
    func reopen(_ session: PlanSession) async throws {
        try await complete(session, ["action": "reopen", "revision": revision(of: session)])
    }
    private func complete(_ session: PlanSession, _ body: JSONValue) async throws {
        do {
            replace(PlanSession(try await APIClient.shared.json("POST", "/api/study-plan/items/\(session.id.pathEscaped)/completion", body: body).session))
            refused.remove(session.id)
        } catch {
            if APIError.from(error).isConflict { refused.insert(session.id); await load() }
            throw error
        }
        await load()
    }

    // MARK: Goals

    func preview(goal: JSONValue, preferences: JSONValue) async throws -> PlanProposal {
        PlanProposal(try await APIClient.shared.json("POST", "/api/study-plan/preview", body: ["goal": goal, "preferences": preferences], timeout: 90).proposal)
    }
    /// Saves a schedule. For a goal that has one already, `goalID` closes its missed sessions: their work is in the new schedule,
    /// and the server leaves everything before today as it was.
    func apply(_ proposal: PlanProposal, key: String, replacing goalID: String? = nil) async throws {
        _ = try await APIClient.shared.json("POST", "/api/study-plan/apply", body: ["proposal_id": .string(proposal.id), "idempotency_key": .string(key)], timeout: 90)
        await load()
        if let goalID { await closeMissed(of: goalID, as: .skipped) }
    }
    /// One that was started is skipped and never removed, so it can be planned again with the answers it has.
    private func closeMissed(of goalID: String, as status: PlanSession.Status) async {
        let sessions = missed.filter { $0.goalID == goalID }
        // Answers of a session can only be sent while it is planned.
        if sessions.contains(where: \.hasRun) { await StudyProgressStore.shared.sync() }
        for session in sessions {
            guard let updated = try? await put(session.id, ["revision": JSONValue(session.revision), "status": .string((session.hasRun ? .skipped : status).rawValue)]) else { continue }
            replace(updated)
        }
    }
    /// For missed sessions of a goal that cannot be planned any more.
    func skipMissed() async throws {
        await StudyProgressStore.shared.sync()
        for session in missed { try await setStatus(.skipped, of: session) }
    }
    func delete(_ goal: PlanGoal) async throws {
        do {
            _ = try await APIClient.shared.json("DELETE", "/api/study-plan/goals/\(goal.id.pathEscaped)", body: ["revision": JSONValue(goal.revision)])
        } catch {
            if APIError.from(error).isConflict { await load() }
            throw error
        }
        await load()
        // The server removes sessions from today on.
        await closeMissed(of: goal.id, as: .cancelled)
    }
    /// Takes a pack out of the plan. A goal with only this pack goes. Another goal gets a new schedule for the packs that are left.
    func remove(packID: String) async throws {
        await StudyProgressStore.shared.sync()
        await load()
        if let error { throw error }
        for goal in activeGoals where goal.packIDs.contains(packID) {
            let rest = goal.packIDs.filter { $0 != packID }
            if rest.isEmpty { try await delete(goal); continue }
            if goal.examDate <= today {
                // Nothing is left to schedule, but the other packs still belong to it.
                _ = try await APIClient.shared.json("PATCH", "/api/study-plan/goals/\(goal.id.pathEscaped)", body: ["revision": JSONValue(goal.revision), "pack_ids": JSONValue(rest)])
                await load()
                continue
            }
            let minutes = goal.raw.notes_minutes_by_pack.object.filter { $0.key != packID }
            let body: JSONValue = ["goal_id": .string(goal.id), "revision": JSONValue(goal.revision), "title": .string(goal.title), "exam_date": .string(goal.examDate), "pack_ids": JSONValue(rest), "notes_minutes_by_pack": .object(minutes)]
            let proposal = try await preview(goal: body, preferences: goal.raw.schedule_preferences.object.isEmpty ? raw.preferences : goal.raw.schedule_preferences)
            guard proposal.canApply else { throw APIError(message: loc("No new schedule can be made for the other packs of “\(goal.title)”. Take this pack out of that goal in the study plan first.")) }
            try await apply(proposal, key: "idem_" + UUID().uuidString.lowercased(), replacing: goal.id)
        }
        for session in sessions where session.packID == packID && session.status == .planned { try await setStatus(.cancelled, of: session) }
        removed = nil
    }
    /// Removes all goals and unfinished sessions, also missed ones. Returns how many sessions went. The key makes a repeated request harmless.
    @discardableResult
    func clear() async throws -> Int {
        // Answers of a session in progress can only be sent while that session exists.
        await StudyProgressStore.shared.sync()
        if resetKey.isEmpty { resetKey = "reset_" + UUID().uuidString.lowercased() }
        let answer = try await APIClient.shared.json("POST", "/api/study-plan/reset", body: ["confirm": "clear_study_plan", "idempotency_key": .string(resetKey)], timeout: 90)
        resetKey = ""
        removed = nil
        await load()
        return answer.sessions_cancelled.int
    }

    // MARK: Starting again

    /// The goals that still have to be planned again after the old plan was removed. It is on disk before the plan goes, so an
    /// interrupted restart can be finished later.
    private struct Restart: Codable {
        nonisolated struct Goal: Codable {
            var goal: JSONValue
            var preferences: JSONValue
            /// The accepted proposal. The same request again gives the same answer, so a goal is never made twice.
            var proposal = "", key = ""
        }
        var goals: [Goal]
        var isCleared = false
        /// A goal is known by what it was made of, because it gets a new id.
        nonisolated static func isSame(_ goal: PlanGoal, _ body: JSONValue) -> Bool { goal.title == body.title.string && goal.examDate == body.exam_date.string && Set(goal.packIDs) == Set(body.pack_ids.strings) }
    }
    private(set) var isRestarting = false
    @ObservationIgnored private var isSettling = false
    /// The old plan is gone and the new schedule is not saved yet.
    private(set) var hasUnfinishedRestart = false

    /// There is something to reset: a goal, or a planned session. Completed and skipped sessions stay, as on the server.
    var canReset: Bool { !activeGoals.isEmpty || sessions.contains { $0.status == .planned } }
    /// Goals whose exam is still to come. Only those can be planned from today.
    var restartable: [PlanGoal] { let today = today; return activeGoals.filter { $0.examDate > today } }

    /// Removes the plan and makes a new schedule from today, with the same exams, packs and study times.
    /// Returns the number of new sessions.
    func restart() async throws -> Int {
        guard !isRestarting else { return 0 }
        isRestarting = true
        defer { isRestarting = false }
        // Only one at a time: what an earlier restart still had to do goes first.
        if hasUnfinishedRestart { return try await continueRestart() }
        let files = StudyProgressStore.shared.files
        await StudyProgressStore.shared.sync()
        await load()
        if let error { throw error }
        var saved = Restart(goals: [])
        for goal in restartable {
            let preferences = goal.raw.schedule_preferences.object.isEmpty ? raw.preferences : goal.raw.schedule_preferences
            let body: JSONValue = ["title": .string(goal.title), "exam_date": .string(goal.examDate), "pack_ids": JSONValue(goal.packIDs), "notes_minutes_by_pack": goal.raw.notes_minutes_by_pack]
            // Tried on the plan as it is first: when no schedule can be made, nothing is removed.
            var trial = body
            trial["goal_id"] = .string(goal.id)
            trial["revision"] = JSONValue(goal.revision)
            let proposal = try await preview(goal: trial, preferences: preferences)
            // The old sessions still take their places here, so only other conflicts count.
            if let clash = proposal.conflicts.first(where: \.isClock) { throw APIError(message: loc("The clock changes on \(StudyDay.label(clash.date)) at \(clash.time). Choose another study time for “\(goal.title)” first.")) }
            if proposal.sessions.isEmpty, proposal.keptSessions.isEmpty, proposal.conflicts.isEmpty { continue }
            saved.goals.append(.init(goal: body, preferences: preferences))
        }
        guard !saved.goals.isEmpty else { throw APIError(message: loc("There is nothing left to plan: everything in these packs is mastered. You can remove the plan.")) }
        let first = saved
        files.write("plan-restart") { first }
        do { try await clear() } catch {
            // Nothing changed, unless the answer got lost. The next look at the plan tells.
            if APIError.from(error).status > 0 { files.remove("plan-restart") }
            throw error
        }
        saved.isCleared = true
        let cleared = saved
        files.write("plan-restart") { cleared }
        return try await continueRestart()
    }

    /// Makes the schedules that an interrupted restart still has to make.
    @discardableResult
    func finishRestart() async throws -> Int {
        guard !isRestarting else { return 0 }
        isRestarting = true
        defer { isRestarting = false }
        return try await continueRestart()
    }
    private func continueRestart() async throws -> Int {
        let files = StudyProgressStore.shared.files
        guard var saved: Restart = files.read("plan-restart"), !uid.isEmpty else { hasUnfinishedRestart = false; return 0 }
        // The answer to the reset got lost. When the goals are still there, nothing was removed.
        if !saved.isCleared {
            if !activeGoals.isEmpty { files.remove("plan-restart"); hasUnfinishedRestart = false; return 0 }
            saved.isCleared = true
        }
        // Goals that are there already do not come twice.
        saved.goals.removeAll { waiting in activeGoals.contains { Restart.isSame($0, waiting.goal) } }
        hasUnfinishedRestart = true
        while let goal = saved.goals.first {
            func accept(_ id: String, _ key: String) async throws {
                _ = try await APIClient.shared.json("POST", "/api/study-plan/apply", body: ["proposal_id": .string(id), "idempotency_key": .string(key)], timeout: 90)
            }
            do {
                guard !goal.proposal.isEmpty else { throw APIError(status: 409, message: "") }
                try await accept(goal.proposal, goal.key)
            } catch let error as APIError where error.isConflict {
                let proposal = try await preview(goal: goal.goal, preferences: goal.preferences)
                guard proposal.canApply else { throw APIError(message: loc("No schedule can be made for “\(goal.goal.title.string)”. Set it up again with other study times.")) }
                saved.goals[0].proposal = proposal.id
                saved.goals[0].key = "idem_" + UUID().uuidString.lowercased()
                let now = saved
                files.write("plan-restart") { now }
                try await accept(saved.goals[0].proposal, saved.goals[0].key)
            }
            saved.goals.removeFirst()
            let rest = saved
            files.write("plan-restart") { rest }
        }
        files.remove("plan-restart")
        hasUnfinishedRestart = false
        await load()
        return sessions.count { $0.status == .planned && $0.date >= today }
    }
    /// The app was closed or lost its connection halfway.
    private func resumeRestart() {
        guard !isRestarting, !hasUnfinishedRestart, (StudyProgressStore.shared.files.read("plan-restart") as Restart?) != nil else { return }
        hasUnfinishedRestart = true
        Task { _ = try? await finishRestart() }
    }
    /// Leaves the plan empty after an interrupted restart.
    func forgetRestart() {
        StudyProgressStore.shared.files.remove("plan-restart")
        hasUnfinishedRestart = false
    }

    // MARK: Work that was done outside a session

    /// Makes a session ask for what is left of it, just before it starts. The server builds its list from the numbers in the plan.
    func fit(_ sessionID: String) async {
        guard let item = HomeModel.shared.today?.item(sessionID), item.session.status == .planned, !item.session.hasRun, !item.isDone else { return }
        let session = item.session, known = credits[sessionID] ?? StudyToday.Credit()
        guard item.credit.cards > known.cards || item.credit.questions > known.questions else { return }
        var body: JSONValue = ["revision": JSONValue(session.revision), "planned_outcomes": ["flashcards": JSONValue(item.cardsLeft), "questions": JSONValue(item.questionsLeft), "notes_minutes": JSONValue(session.notesMinutes)]]
        if item.cardsLeft + item.questionsLeft + session.notesMinutes == 0 {
            // Without numbers the server fills the whole duration, so only the revision that is left remains.
            let minutes = max(5, item.work.openMinutes)
            for (key, value) in ["duration": JSONValue(minutes), "revision_minutes": JSONValue(minutes), "coverage_minutes": 0, "study_intent": "review"] { body[key] = value }
        }
        guard let updated = try? await put(sessionID, body) else { return }
        remember(item.credit, for: sessionID)
        replace(updated)
    }

    /// Completes sessions of today of which everything was studied: in the session, or in another way. Then no screen keeps asking for them.
    func settle() async {
        guard isLoaded, !isSettling, !StudyProgressStore.shared.hasUnsyncedChanges else { return }
        isSettling = true
        defer { isSettling = false }
        for item in HomeModel.shared.today?.items.filter(\.isWaiting) ?? [] where !PlannedSession.isOpen(item.session) {
            // Without a run the server only completes a session with logged time, of at least a minute.
            var body: JSONValue = ["action": "complete", "source": "tracked", "revision": JSONValue(item.session.revision)]
            if !item.session.hasRun {
                for (key, value) in ["source": "offline", "minutes": 1, "idempotency_key": .string(StudyToday.coveredKey(item.session))] as [String: JSONValue] { body[key] = value }
            }
            guard let answer = try? await APIClient.shared.json("POST", "/api/study-plan/items/\(item.id.pathEscaped)/completion", body: body), !answer.session.isNull else { continue }
            // What the numbers of the session do not say.
            if !item.session.hasRun { remember(.init(cards: item.credit.cards - item.session.cards, questions: item.credit.questions - item.session.questions), for: item.id) }
            replace(PlanSession(answer.session))
        }
    }

    private func remember(_ credit: StudyToday.Credit, for sessionID: String) {
        var credit = credit
        credit.day = today
        // Only today counts, so older ones can go.
        credits = credits.filter { $0.value.day == credit.day }
        credits[sessionID] = credit
        let copy = credits
        StudyProgressStore.shared.files.write("plan-credits") { copy }
    }

    // MARK: Calendar links

    /// Returns the address, which the server shows only once.
    func createFeed(name: String, provider: String, reminder: Int) async throws -> (feed: PlanFeed, url: URL) {
        let answer = try await APIClient.shared.json("POST", "/api/study-plan/calendar-feeds",
                                                     body: ["name": .string(name), "provider": .string(provider), "reminder_offset_minutes": JSONValue(reminder)])
        return try take(answer)
    }
    func replaceLink(of feed: PlanFeed) async throws -> (feed: PlanFeed, url: URL) {
        try take(await APIClient.shared.json("POST", "/api/study-plan/calendar-feeds/\(feed.id.pathEscaped)/rotate", body: [:]))
    }
    func disconnect(_ feed: PlanFeed) async throws {
        _ = try await APIClient.shared.json("DELETE", "/api/study-plan/calendar-feeds/\(feed.id.pathEscaped)")
        setFeeds(feeds.filter { $0.id != feed.id })
    }
    private func take(_ answer: JSONValue) throws -> (feed: PlanFeed, url: URL) {
        let feed = PlanFeed(answer.feed)
        setFeeds([feed] + feeds.filter { $0.id != feed.id }, adding: answer.feed)
        guard let url = URL(string: answer.subscription_url.string) else { throw APIError(message: loc("The server sent an invalid answer.")) }
        return (feed, url)
    }
    private func setFeeds(_ next: [PlanFeed], adding value: JSONValue? = nil) {
        feeds = next
        let known = raw.calendar_feeds.array.filter { item in item.feed_id != value?.feed_id && next.contains { $0.id == item.feed_id.string } }
        raw["calendar_feeds"] = .array((value.map { [$0] } ?? []) + known)
        keep()
    }
}
