import CryptoKit
import Foundation

/// An amount of study work, split into what is asked again and what is new.
nonisolated struct StudyWork: Hashable, Codable, Sendable {
    /// Cards that are due.
    var reviews = 0
    /// Cards that were never studied.
    var new = 0
    /// Cards that were studied before and are not due yet. A session takes them when the pack has nothing else left.
    var extra = 0
    var questions = 0
    var notesMinutes = 0
    /// Planned time without a number of cards, for revision or a session that only has a duration.
    var openMinutes = 0

    var cards: Int { reviews + new + extra }
    var isEmpty: Bool { self == StudyWork() }
    static func + (left: StudyWork, right: StudyWork) -> StudyWork {
        StudyWork(reviews: left.reviews + right.reviews, new: left.new + right.new, extra: left.extra + right.extra, questions: left.questions + right.questions,
                  notesMinutes: left.notesMinutes + right.notesMinutes, openMinutes: left.openMinutes + right.openMinutes)
    }
}

/// The one definition of today's work, for every screen.
///
/// Work comes from two sides: cards that are due, in all packs, and the sessions of the plan. A session takes the due cards of
/// its pack first and then new ones (`build_queue` in study_run_service.py), so its reviews are not extra work. Here every card
/// has one place: the session that takes it, or the reviews beside the sessions. What was already studied today outside the
/// session counts for it too, because a session asks for a number of cards of a pack, not for certain cards.
nonisolated struct StudyToday: Hashable, Sendable {
    /// Cards and questions of a session that were studied outside of it.
    nonisolated struct Credit: Hashable, Codable, Sendable { var cards = 0, questions = 0, day = "" }
    nonisolated struct Item: Identifiable, Hashable, Sendable {
        var session: PlanSession
        /// What is left.
        var work = StudyWork()
        var credit = Credit()
        /// The numbers of the plan that are left, without what fills the open time.
        var cardsLeft = 0, questionsLeft = 0
        /// Finished, or everything it asks for was studied today.
        var isDone = false
        var id: String { session.id }
        /// All of it was studied, and the plan does not know yet.
        var isWaiting: Bool { isDone && session.status == .planned }
    }
    /// What is known about a pack that has a session today.
    nonisolated struct Pack: Sendable { var cards = 0, questions = 0; var states: [String: CardState] = [:] }

    /// The sessions of today in order of time. Skipped and removed ones are not work.
    private(set) var items: [Item] = []
    /// Due cards that no session of today takes.
    private(set) var reviews: [DuePack] = []

    var left: StudyWork { items.reduce(StudyWork(reviews: reviewCount)) { $0 + $1.work } }
    var reviewCount: Int { reviews.reduce(0) { $0 + $1.count } }
    /// The first session that still has work.
    var next: Item? { items.first { !$0.isDone } }
    func item(_ sessionID: String) -> Item? { items.first { $0.id == sessionID } }

    init() {}
    /// `runs` are sessions in progress that this device knows, by session.
    init(due: [DuePack], sessions: [PlanSession], runs: [String: PlannedRun] = [:], credits: [String: Credit] = [:], on today: String, pack: (String) -> Pack?) {
        var due = due
        var left: [String: Left] = [:]
        let sessions = sessions.filter { $0.status == .planned || $0.status == .completed }.sorted { $0.sortKey < $1.sortKey }
        for id in Set(sessions.map(\.packID)) where !id.isEmpty { left[id] = Left(pack(id) ?? Pack(), due: due.first { $0.id == id }?.cards.map(\.id) ?? [], on: today) }
        // Answers of finished sessions and of sessions in progress belong to those sessions.
        for session in sessions {
            if session.status == .completed { left[session.packID]?.spend(session, credits[session.id]) }
            else if session.hasRun { left[session.packID]?.spend(session, runs[session.id], credits[session.id]) }
        }
        for session in sessions {
            guard session.status == .planned else { items.append(Item(session: session, isDone: true)); continue }
            var rest = left[session.packID] ?? Left(Pack(), due: [], on: today)
            items.append(rest.take(session, run: runs[session.id], credit: credits[session.id]))
            if left[session.packID] != nil { left[session.packID] = rest }
        }
        for index in due.indices {
            guard let rest = left[due[index].id] else { continue }
            let kept = Set(rest.due), all = due[index].count
            due[index].cards.removeAll { !kept.contains($0.id) }
            due[index].taken = all - due[index].count
        }
        reviews = due.filter { !$0.cards.isEmpty }
    }

    /// What is still free in a pack while the sessions of the day take their part.
    private struct Left {
        var pack: Pack
        /// Due cards in the order in which a session asks them.
        var due: [String]
        var untouched: Int
        var seenBefore: Int
        /// Studied today and not due again.
        var doneCards: Set<String> = []
        var doneQuestions: Set<String> = []
        /// What was studied today in sessions in progress of which the list is on another device.
        var elsewhere: [String: Credit] = [:]

        init(_ pack: Pack, due: [String], on today: String) {
            self.pack = pack
            self.due = due
            let known = pack.states.filter { $0.key.hasPrefix("fc_") && !$0.value.counters.isEmpty && (Int($0.key.dropFirst(3)) ?? .max) < pack.cards }
            // Of a pack that is not known here every card may be new.
            untouched = pack.cards == 0 ? .max / 2 : max(0, pack.cards - known.count)
            seenBefore = max(0, pack.cards - untouched - due.count)
            for (id, state) in pack.states where state.lastReviewDate == today && !state.isDue(on: today) {
                if id.hasPrefix("fc_") { doneCards.insert(id) } else if id.hasPrefix("q_") { doneQuestions.insert(id) }
            }
        }

        mutating func spend(_ session: PlanSession, _ credit: Credit?) {
            // Time that was logged by hand says nothing about cards, unless the app logged it for covered work.
            let own = !session.isLogged || StudyToday.isCovered(session)
            // What fills the open time of a session that was studied in the app belongs to it as well.
            let open = session.isLogged ? 0 : openMinutes(session)
            remove((own ? session.cards + open : 0) + (credit?.cards ?? 0), (own ? session.questions : 0) + (credit?.questions ?? 0))
        }
        mutating func spend(_ session: PlanSession, _ run: PlannedRun?, _ credit: Credit?) {
            if let run {
                doneCards.subtract(run.answers.keys)
                doneQuestions.subtract(run.answers.keys)
            }
            remove(credit?.cards ?? 0, credit?.questions ?? 0)
            guard run == nil else { return }
            // Most likely studied in that session. Another session of this pack may not be completed with it.
            let own = Credit(cards: min(doneCards.count, session.cards + openMinutes(session)), questions: min(doneQuestions.count, session.questions))
            remove(own.cards, own.questions)
            elsewhere[session.id] = own
        }
        /// Planned time without a number of cards. A card is planned as a minute.
        private func openMinutes(_ session: PlanSession) -> Int { session.cards + session.questions + session.notesMinutes > 0 ? session.revisionMinutes : session.duration }
        private mutating func remove(_ cards: Int, _ questions: Int) {
            doneCards = Set(doneCards.sorted().dropFirst(cards))
            doneQuestions = Set(doneQuestions.sorted().dropFirst(questions))
        }

        mutating func take(_ session: PlanSession, run: PlannedRun?, credit known: Credit?) -> Item {
            var item = Item(session: session)
            if session.hasRun { return takeRun(session, run) }
            // Opened again on purpose: what was done before does not count for it.
            let counts = session.raw.completion_generation.int == 0
            let cards = min(session.cards + (known?.cards ?? 0), pack.cards == 0 ? .max : pack.cards), questions = min(session.questions + (known?.questions ?? 0), pack.questions == 0 ? .max : pack.questions)
            item.credit = Credit(cards: counts ? min(doneCards.count, cards) : 0, questions: counts ? min(doneQuestions.count, questions) : 0)
            remove(counts ? item.credit.cards : cards, counts ? item.credit.questions : questions)
            (item.cardsLeft, item.questionsLeft) = (cards - item.credit.cards, questions - item.credit.questions)
            fill(&item.work, cards: item.cardsLeft)
            item.work.questions = item.questionsLeft
            item.work.notesMinutes = session.notesMinutes
            var open = openMinutes(session)
            // Only revision that the plan made itself ends with cards from elsewhere.
            if session.isAutomatic, counts, open > 0 {
                let more = min(doneCards.count, open)
                remove(more, 0)
                item.credit.cards += more
                open -= more
            }
            item.work.reviews += takeDue(open)
            item.work.openMinutes = open
            item.isDone = item.work.isEmpty && !session.packID.isEmpty
            return item
        }

        /// A session in progress has a fixed list. Without that list, on another device, its targets are the best guess.
        private mutating func takeRun(_ session: PlanSession, _ run: PlannedRun?) -> Item {
            var item = Item(session: session)
            guard let run else {
                let done = elsewhere[session.id] ?? Credit()
                fill(&item.work, cards: max(0, session.cards - done.cards))
                item.work.questions = session.questions - done.questions
                item.work.notesMinutes = session.notesMinutes
                item.work.openMinutes = openMinutes(session) - max(0, done.cards - session.cards)
                return item
            }
            // Right answers that the server does not have yet are no longer due.
            let waiting = Dictionary(run.pendingReviews.map { ($0.id, $0.action) }, uniquingKeysWith: { $1 })
            due.removeAll { waiting[$0]?.isCorrect == true }
            item.isDone = run.pending.isEmpty && run.canFinish
            for part in run.pending {
                switch part.kind {
                case .question: item.work.questions += 1
                case .notes: item.work.notesMinutes = max(1, (part.seconds - run.notesSeconds + 59) / 60)
                case .card:
                    if let index = due.firstIndex(of: part.id) { due.remove(at: index); item.work.reviews += 1 }
                    else if part.isRetry { item.work.reviews += 1 }
                    else if part.reason == "New" { item.work.new += 1; untouched = max(0, untouched - 1) }
                    else { item.work.extra += 1; seenBefore = max(0, seenBefore - 1) }
                }
            }
            return item
        }

        private mutating func fill(_ work: inout StudyWork, cards: Int) {
            work.reviews += takeDue(cards)
            let new = min(cards - work.reviews, untouched)
            untouched -= new
            work.new += new
            let extra = min(cards - work.reviews - new, seenBefore)
            seenBefore -= extra
            work.extra += extra
        }
        private mutating func takeDue(_ count: Int) -> Int {
            let taken = min(max(0, count), due.count)
            due.removeFirst(taken)
            return taken
        }
    }

    // MARK: Sessions that were studied in another way

    /// The same for every device, so a session is completed once.
    static func coveredKey(_ session: PlanSession) -> String { "covered_\(session.id.prefix(100))" }
    /// Completed by the app because its cards were studied outside the session.
    static func isCovered(_ session: PlanSession) -> Bool {
        let digest = SHA256.hash(data: Data("\(session.id):\(coveredKey(session))".utf8)).map { String(format: "%02x", $0) }.joined()
        return session.raw.completion.activity_id.string == "offline_" + digest.prefix(32)
    }
}
