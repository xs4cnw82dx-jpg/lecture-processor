import Foundation
import Observation

/// The dashboard: progress, due cards, upcoming sessions and recent packs. Shows the last known version while it loads.
@Observable
final class HomeModel {
    /// Today and Study show the same numbers.
    static let shared = HomeModel()

    typealias DuePack = LectureProcessor.DuePack
    private struct Stored: Codable { var summary: JSONValue; var due: JSONValue; var packs: JSONValue }

    /// What the server counted, and the moment on this device it belongs to.
    private var counted: (packs: [DuePack], moment: Int)?
    private(set) var packs: [PlanPack]?
    private(set) var error: APIError?
    private(set) var isLoaded = false
    private var serverStreak = 0
    private var serverAnswers = 0

    @ObservationIgnored private let store = StudyProgressStore.shared
    @ObservationIgnored private let plan = PlanStore.shared
    @ObservationIgnored private var uid = ""
    @ObservationIgnored private var stored = Stored(summary: .null, due: .null, packs: .null)
    @ObservationIgnored private var number = 0
    @ObservationIgnored private var dueMoment = 0
    @ObservationIgnored private var loadedAt = Date.distantPast

    // Answers from this device may not be on the server yet.
    var streak: Int { store.streakDays(server: serverStreak) }
    var answeredToday: Int { max(serverAnswers, store.answeredToday) }
    var dailyGoal: Int { store.dailyGoal }

    /// Packs of the study plan with cards that are due. Without a plan nothing is suggested.
    var due: [DuePack]? {
        guard let counted else { return nil }
        let local = store.states(changedAfter: counted.moment), planned = plan.suggestedIDs
        return (local.isEmpty ? counted.packs : DuePack.merged(counted.packs, local: local, on: store.today) { id in material(id).map { ($0.title, $0.cards) } })
            .filter { planned.contains($0.id) }
    }
    /// Everything there is to study today: the sessions of the plan and the due cards beside them. Every screen uses this.
    var today: StudyToday? {
        guard counted != nil || plan.isLoaded else { return nil }
        return StudyToday(due: due ?? [], sessions: plan.sessions(on: plan.today), runs: plan.runs, credits: plan.credits, on: store.today) { id in
            let known = material(id)
            return StudyToday.Pack(cards: known?.cards ?? 0, questions: known?.questions ?? 0, states: store.states[id] ?? [:])
        }
    }
    private func material(_ id: String) -> (title: String, cards: Int, questions: Int)? {
        LibraryStore.shared.pack(id).map { ($0.displayTitle, $0.cardCount, $0.questionCount) }
            ?? (plan.pack(id) ?? packs?.first { $0.id == id }).map { ($0.title, $0.cards, $0.questions) }
    }
    var dueCount: Int { due?.reduce(0) { $0 + $1.count } ?? 0 }
    var dueReview: StudyRequest { StudyRequest(packIDs: due?.map(\.id) ?? [], mode: .flashcards, dueOnly: true) }
    /// Due cards that no session of today takes, for a list that also shows those sessions.
    var otherReview: StudyRequest { StudyRequest(packIDs: today?.reviews.map(\.id) ?? [], mode: .flashcards, dueOnly: true) }
    /// A pack of the plan that can be studied when nothing is planned.
    var planPack: PlanPack? { packs?.first { plan.packIDs.contains($0.id) } }

    /// When the app comes back. Today and Study both ask, and a quick look at another app needs no new numbers.
    func returned() async {
        guard Date.now.timeIntervalSince(loadedAt) > 60 || !Calendar.current.isDateInToday(loadedAt) else { return }
        await load()
    }

    /// How many jobs had finished at the last load. Each of them can have made a pack.
    @ObservationIgnored private var finishedJobs = 0
    /// For a screen that opens. Going back and forth between screens does not ask for everything again.
    func open(finished: Int = 0) async {
        store.activate()
        let isFresh = uid == store.uid && isLoaded && finished == finishedJobs && Date.now.timeIntervalSince(loadedAt) < 90 && Calendar.current.isDateInToday(loadedAt)
        finishedJobs = finished
        if !isFresh { await load() }
    }

    func load() async {
        store.activate()
        if uid != store.uid {
            uid = store.uid
            (counted, packs, error, isLoaded) = (nil, nil, nil, false)
            (serverStreak, serverAnswers, dueMoment) = (0, 0, 0)
            stored = store.cache.read("home") ?? Stored(summary: .null, due: .null, packs: .null)
            show()
        }
        guard !uid.isEmpty else { return }
        loadedAt = .now
        number += 1
        let current = number, account = uid
        // The counts on the server should include what was just studied here.
        let isSynced = store.hasUnsyncedChanges ? await store.sync() : true, moment = isSynced ? store.clock : counted?.moment ?? 0
        async let summary = fetch("/api/study-progress/summary")
        async let due = fetch("/api/study-progress/due")
        async let packs = fetch("/api/study-packs", ["limit": "10"])
        async let sessions: Void = plan.refresh()
        let answers = await (summary, due, packs)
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
        take(answers.2, \.packs)
        guard failure?.code != "cancelled" else { return }
        // Without a connection the next return tries again.
        if failure != nil { loadedAt = .distantPast }
        error = failure
        isLoaded = true
        if case .success = answers.1 { dueMoment = moment }
        show()
        let copy = stored
        store.cache.write("home") { copy }
        LibraryStore.shared.expect(self.packs?.map(\.id) ?? [])
        await sessions
        // What was done today in the packs of today's sessions, also on other devices.
        let studied = Set(plan.sessions(on: plan.today).map(\.packID)).filter { !$0.isEmpty }
        await withTaskGroup(of: Void.self) { group in for id in studied { group.addTask { await self.store.refresh(id) } } }
        // The streak of other devices comes with the progress of a pack.
        if studied.isEmpty { await store.refreshStreak() }
        guard current == number, uid == account else { return }
        await plan.settle()
        // What is due or planned is studied next.
        let today = self.today
        let next = (today?.items.filter { !$0.isDone }.map(\.session.packID) ?? []) + (today?.reviews.map(\.id) ?? []) + (self.packs?.prefix(2).map(\.id) ?? [])
        Task { await SessionPackLoader.prepare(next.filter { !$0.isEmpty }) }
    }

    private func fetch(_ path: String, _ query: [String: String?] = [:]) async -> Result<JSONValue, APIError> {
        do { return .success(try await APIClient.shared.json("GET", path, query: query)) } catch { return .failure(.from(error)) }
    }

    private func show() {
        if !stored.summary.isNull {
            serverStreak = stored.summary.current_streak.int
            serverAnswers = isLoaded ? stored.summary.today_progress.int : 0
            if isLoaded { store.merge(["daily_goal": stored.summary.daily_goal]) }
        }
        if !stored.due.isNull {
            counted = (stored.due.packs.array.map { pack in
                DuePack(id: pack.study_pack_id.string, title: pack.title.string, cards: pack.cards.array.map { .init(id: $0.id.string, front: $0.front.string) })
            }, dueMoment)
        }
        if !stored.packs.isNull { packs = stored.packs.study_packs.array.map(PlanPack.init).filter { $0.mode != "voice-note" } }
    }
}
