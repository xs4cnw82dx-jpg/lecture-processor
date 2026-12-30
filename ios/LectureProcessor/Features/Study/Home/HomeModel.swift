import Foundation
import Observation

/// The dashboard: progress, due cards, upcoming sessions and recent packs. Shows the last known version while it loads.
@Observable
final class HomeModel {
    /// Today and Study show the same numbers.
    static let shared = HomeModel()

    struct DuePack: Identifiable, Hashable {
        var id: String, title: String, count: Int, fronts: [String]
    }
    private struct Stored: Codable { var summary: JSONValue; var due: JSONValue; var sessions: JSONValue; var packs: JSONValue }

    private(set) var due: [DuePack]?
    private(set) var sessions: [PlanSession]?
    private(set) var packs: [PlanPack]?
    private(set) var planPackIDs: Set<String> = []
    private(set) var error: APIError?
    private(set) var isLoaded = false
    private var serverStreak = 0
    private var serverAnswers = 0

    @ObservationIgnored private let store = StudyProgressStore.shared
    @ObservationIgnored private var uid = ""
    @ObservationIgnored private var stored = Stored(summary: .null, due: .null, sessions: .null, packs: .null)
    @ObservationIgnored private var number = 0

    // Answers from this device may not be on the server yet.
    var streak: Int { max(serverStreak, store.currentStreak) }
    var answeredToday: Int { max(serverAnswers, store.answeredToday) }
    var dailyGoal: Int { store.dailyGoal }
    var dueCount: Int { due?.reduce(0) { $0 + $1.count } ?? 0 }
    var dueReview: StudyRequest { StudyRequest(packIDs: due?.map(\.id) ?? [], mode: .flashcards, dueOnly: true) }
    var nextSession: PlanSession? { sessions?.first { $0.status == .planned } }
    /// A pack of the plan that can be studied when no session is planned.
    var planPack: PlanPack? { packs?.first { planPackIDs.contains($0.id) } }

    func load() async {
        store.activate()
        if uid != store.uid {
            uid = store.uid
            (due, sessions, packs, error, isLoaded) = (nil, nil, nil, nil, false)
            (serverStreak, serverAnswers, planPackIDs) = (0, 0, [])
            stored = store.cache.read("home") ?? Stored(summary: .null, due: .null, sessions: .null, packs: .null)
            show()
        }
        guard !uid.isEmpty else { return }
        number += 1
        let current = number, account = uid
        // The counts on the server should include what was just studied here.
        if store.hasUnsyncedChanges { await store.sync() }
        async let summary = fetch("/api/study-progress/summary", ["scope": "active_plan"])
        // Like the website, the dashboard counts the reviews of packs in the study plan.
        async let due = fetch("/api/study-progress/due", ["scope": "active_plan"])
        async let sessions = fetch("/api/planner/sessions", ["future_only": "1", "limit": "4", "scope": "active_plan"])
        async let packs = fetch("/api/study-packs", ["limit": "10"])
        let answers = await (summary, due, sessions, packs)
        guard current == number, uid == account, store.uid == account else { return }
        var failure: APIError?
        func take(_ result: Result<JSONValue, APIError>, _ field: WritableKeyPath<Stored, JSONValue>) {
            switch result {
            case .success(let value): stored[keyPath: field] = value
            case .failure(let error): failure = error
            }
        }
        take(answers.0, \.summary)
        take(answers.1, \.due)
        take(answers.2, \.sessions)
        take(answers.3, \.packs)
        guard failure?.code != "cancelled" else { return }
        error = failure
        isLoaded = true
        show()
        let copy = stored
        store.cache.write("home") { copy }
        // What is due or planned is studied next.
        let next = (self.sessions?.prefix(2).map(\.packID) ?? []) + (self.due?.map(\.id) ?? []) + (self.packs?.prefix(2).map(\.id) ?? [])
        Task { await SessionPackLoader.prepare(next.filter { !$0.isEmpty }) }
    }

    private func fetch(_ path: String, _ query: [String: String?] = [:]) async -> Result<JSONValue, APIError> {
        do { return .success(try await APIClient.shared.json("GET", path, query: query)) } catch { return .failure(.from(error)) }
    }

    private func show() {
        if !stored.summary.isNull {
            serverStreak = stored.summary.current_streak.int
            serverAnswers = isLoaded ? stored.summary.today_progress.int : 0
            planPackIDs = Set(stored.summary.active_plan_pack_ids.strings)
            if isLoaded { store.merge(["daily_goal": stored.summary.daily_goal]) }
        }
        if !stored.due.isNull {
            due = stored.due.packs.array.map { DuePack(id: $0.study_pack_id.string, title: $0.title.string, count: $0.due_count.int, fronts: $0.cards.array.prefix(3).map(\.front.string)) }
        }
        if !stored.sessions.isNull {
            // A copy from yesterday can contain sessions that are over.
            sessions = stored.sessions.sessions.array.map(PlanSession.init).filter { $0.date >= store.today }.sorted { $0.sortKey < $1.sortKey }
        }
        if !stored.packs.isNull { packs = stored.packs.study_packs.array.map(PlanPack.init).filter { $0.mode != "voice-note" } }
    }
}
