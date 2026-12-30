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
    /// The last removed session, to put it back.
    private(set) var removed: PlanSession?
    /// First day of the week in the schedule.
    private(set) var weekStart = StudyDay.startOfWeek(StudyDay.today(in: ""))

    @ObservationIgnored private var uid = ""
    @ObservationIgnored private var raw = JSONValue.null
    @ObservationIgnored private var loadNumber = 0
    @ObservationIgnored private var range = ("", "")
    @ObservationIgnored private var resetKey = ""

    var timeZone: TimeZone { StudyDay.timeZone(preferences.timezone) }
    var today: String { StudyDay.today(in: preferences.timezone) }
    var now: String {
        let parts = Calendar(identifier: .gregorian).dateComponents(in: timeZone, from: .now)
        return String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
    }
    var activeGoals: [PlanGoal] { goals.filter(\.isActive).sorted { $0.examDate < $1.examDate } }
    var visibleSessions: [PlanSession] { sessions.filter { $0.status != .cancelled } }
    var isEmpty: Bool { activeGoals.isEmpty && visibleSessions.isEmpty }
    var nextSession: PlanSession? {
        let today = today, now = now
        return sessions.first { $0.status == .planned && ($0.date > today || ($0.date == today && $0.time >= now)) }
    }
    /// Sessions that passed, or progress that changed the remaining work.
    var missedCount: Int { let today = today; return sessions.count { $0.status == .planned && $0.date < today && $0.isAutomatic } }
    var needsCatchUp: Bool { missedCount > 0 || progress.goals.contains(where: \.needsRebalance) }

    func sessions(on day: String) -> [PlanSession] { visibleSessions.filter { $0.date == day } }
    func pack(_ id: String) -> PlanPack? { packs.first { $0.id == id } }
    func goal(_ id: String) -> PlanGoal? { goals.first { $0.id == id } }

    // MARK: Loading

    func load() async {
        activate()
        guard !uid.isEmpty else { return }
        loadNumber += 1
        let number = loadNumber, account = uid
        let from = StudyDay.adding(-7, to: weekStart), to = StudyDay.adding(70, to: weekStart)
        do {
            var value = try await APIClient.shared.json("GET", "/api/study-plan", query: ["from": from, "to": to])
            guard number == loadNumber, uid == account else { return }
            range = (from, to)
            error = nil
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
            if pages > 0 { apply(value) }
        } catch {
            let error = APIError.from(error)
            if number == loadNumber, error.code != "cancelled" { self.error = error }
        }
    }

    private func activate() {
        let store = StudyProgressStore.shared
        store.activate()
        guard uid != store.uid else { return }
        uid = store.uid
        goals = []; sessions = []; packs = []; feeds = []
        removed = nil
        error = nil
        isLoaded = false
        resetKey = ""
        weekStart = StudyDay.startOfWeek(StudyDay.today(in: ""))
        if !uid.isEmpty, let copy = store.cache.read("plan", as: JSONValue.self) { apply(copy, isCopy: true) }
    }

    private func apply(_ value: JSONValue, isCopy: Bool = false) {
        raw = value
        preferences = PlanPreferences(value.preferences)
        goals = value.goals.array.map(PlanGoal.init)
        sessions = value.sessions.array.map(PlanSession.init).sorted { $0.sortKey < $1.sortKey }
        packs = value.study_packs.array.map(PlanPack.init).filter { $0.mode != "voice-note" }
        feeds = value.calendar_feeds.array.map(PlanFeed.init)
        progress = PlanProgress(value.progress)
        hasPersonalPace = value.pace.personalized.bool
        isLoaded = true
        if !isCopy { keep() }
    }
    private func keep() {
        var value = raw
        value["sessions"] = .array(sessions.map(\.raw))
        raw = value
        let copy = value
        StudyProgressStore.shared.cache.write("plan") { copy }
        StudyReminders.update(sessions, timeZone: timeZone)
    }

    func showWeek(_ start: String) async {
        weekStart = start
        if start < range.0 || StudyDay.adding(6, to: start) > range.1 { await load() }
    }

    // MARK: Sessions

    func replace(_ session: PlanSession) {
        guard isLoaded, uid == StudyProgressStore.shared.uid else { return }
        sessions = (sessions.filter { $0.id != session.id } + [session]).sorted { $0.sortKey < $1.sortKey }
        keep()
    }

    private func put(_ id: String, _ body: JSONValue) async throws -> PlanSession {
        do {
            return PlanSession(try await APIClient.shared.json("PUT", "/api/study-plan/items/\(id.pathEscaped)", body: body).session)
        } catch {
            if APIError.from(error).isConflict { await load() }
            throw error
        }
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
        if let existing { body["revision"] = JSONValue(existing.revision) }
        let id = existing?.id ?? "manual_\(Int(Date.now.timeIntervalSince1970 * 1000))_\(UUID().uuidString.lowercased().prefix(8))"
        replace(try await put(id, body))
        await load()
    }
    func setStatus(_ status: PlanSession.Status, of session: PlanSession) async throws {
        let updated = try await put(session.id, ["revision": JSONValue(session.revision), "status": .string(status.rawValue)])
        replace(updated)
        removed = status == .cancelled ? updated : nil
    }
    func restoreRemoved() async throws {
        guard let session = removed else { return }
        try await setStatus(.planned, of: session)
    }
    func forgetRemoved() { removed = nil }

    /// Studied away from the app: the session is complete, card progress stays the same.
    func log(minutes: Int, for session: PlanSession, key: String) async throws {
        try await complete(session, ["action": "complete", "source": "offline", "minutes": JSONValue(minutes), "revision": JSONValue(session.revision), "idempotency_key": .string(key)])
    }
    func reopen(_ session: PlanSession) async throws {
        try await complete(session, ["action": "reopen", "revision": JSONValue(session.revision)])
    }
    private func complete(_ session: PlanSession, _ body: JSONValue) async throws {
        do {
            replace(PlanSession(try await APIClient.shared.json("POST", "/api/study-plan/items/\(session.id.pathEscaped)/completion", body: body).session))
        } catch {
            if APIError.from(error).isConflict { await load() }
            throw error
        }
        await load()
    }

    // MARK: Goals

    func preview(goal: JSONValue, preferences: JSONValue) async throws -> PlanProposal {
        PlanProposal(try await APIClient.shared.json("POST", "/api/study-plan/preview", body: ["goal": goal, "preferences": preferences], timeout: 90).proposal)
    }
    func apply(_ proposal: PlanProposal, key: String) async throws {
        _ = try await APIClient.shared.json("POST", "/api/study-plan/apply", body: ["proposal_id": .string(proposal.id), "idempotency_key": .string(key)], timeout: 90)
        await load()
    }
    func delete(_ goal: PlanGoal) async throws {
        do {
            _ = try await APIClient.shared.json("DELETE", "/api/study-plan/goals/\(goal.id.pathEscaped)", body: ["revision": JSONValue(goal.revision)])
        } catch {
            if APIError.from(error).isConflict { await load() }
            throw error
        }
        await load()
    }
    /// Removes all goals and unfinished sessions. The key makes a repeated request harmless.
    func clear() async throws {
        if resetKey.isEmpty { resetKey = "reset_" + UUID().uuidString.lowercased() }
        _ = try await APIClient.shared.json("POST", "/api/study-plan/reset", body: ["confirm": "clear_study_plan", "idempotency_key": .string(resetKey)], timeout: 90)
        resetKey = ""
        removed = nil
        await load()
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
