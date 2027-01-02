import Foundation
import Testing
@testable import LectureProcessor

// Card progress is shared with the website. The expected values in `fixtures` are the output of
// static/js/study-progress-utils.js, study-session-utils.js and planned-study-utils.js in node, on the same input.

@Suite("Study rules")
struct StudyRulesTests {
    @Test func intervalsMatchTheWebsite() {
        for action in ReviewAction.allCases {
            for pair in fixtures.intervals[action.rawValue].array {
                #expect(action.interval(after: pair[0].int) == pair[1].int, "\(action) after \(pair[0].int) days")
            }
        }
    }

    @Test(arguments: fixtures.reviews.array) func reviewsMatchTheWebsite(_ item: JSONValue) {
        let days = ["2026-12-29", "2026-12-31", "2027-01-04", "2027-02-27", "2028-02-28"]
        var state = CardState(item.start)
        for (index, step) in item.steps.strings.enumerated() {
            let now = Date(timeIntervalSince1970: 1_798_540_000 + Double(index)), device = index.isMultiple(of: 2) ? "web_a" : "ios_b"
            switch step {
            case "flip": state.count(CardCounters(flips: 1), device: device)
            case "write": state.count(CardCounters(writes: 1), device: device)
            default: state = state.reviewed(ReviewAction(rawValue: step)!, today: days[index], device: device, now: now)
            }
        }
        #expect(state.json == item.result)
    }

    @Test(arguments: fixtures.merges.array) func mergesMatchTheWebsite(_ item: JSONValue) throws {
        let merged = try #require(CardState.merge(CardState(item.local), CardState(item.remote)))
        #expect(merged.json == item.result)
        // Merging again changes nothing, so a request can be repeated.
        #expect(CardState.merge(merged, CardState(item.remote))?.counters == merged.counters)
    }

    @Test func mergeKeepsCardsFromBothSides() {
        let card = CardState().reviewed(.good, today: "2026-12-29", device: "ios_b")
        let merged = CardState.merge(["fc_0": card], ["fc_1": card])
        #expect(merged.keys.sorted() == ["fc_0", "fc_1"])
        #expect(CardState.merge(card, nil) == card)
    }

    /// Only a rating decides when a card comes back. Looking at it on a device with an old copy still counts.
    @Test(arguments: [CardCounters(flips: 1), CardCounters(writes: 1)]) func anOldCopyKeepsTheNewerRating(_ change: CardCounters) throws {
        let old = CardState().reviewed(.good, today: "2026-12-29", device: "ios_phone", now: Date(timeIntervalSince1970: 1_000))
        let rated = old.reviewed(.easy, today: "2026-12-31", device: "web_laptop", now: Date(timeIntervalSince1970: 2_000))
        var turned = old
        turned.count(change, device: "ios_phone")
        for merged in [CardState.merge(turned, rated), CardState.merge(rated, turned)] {
            let merged = try #require(merged)
            #expect(merged.intervalDays == 5 && merged.nextReviewDate == "2027-01-05" && merged.lastAction == .easy)
            #expect(merged.counters == CardCounters(seen: 2, correct: 2) + change)
        }
        // The next rating on that device is the newest, so then that one decides.
        let again = turned.reviewed(.retry, today: "2027-01-01", device: "ios_phone", now: Date(timeIntervalSince1970: 3_000))
        #expect(CardState.merge(again, rated)?.lastAction == .retry && CardState.merge(rated, again)?.nextReviewDate == "2027-01-01")
    }
    /// A card that was only looked at has no schedule on either device, and is no longer new.
    @Test func lookingAtANewCardOnTwoDevicesAddsUp() throws {
        var phone = CardState(), laptop = CardState()
        phone.count(CardCounters(flips: 1), device: "ios_phone")
        laptop.count(CardCounters(flips: 2), device: "web_laptop")
        let merged = try #require(CardState.merge(phone, laptop))
        #expect(merged.counters.flips == 3 && merged.level == .familiar && merged.nextReviewDate.isEmpty && merged.lastAction == nil)
    }

    @Test(arguments: fixtures.streakAnswers.array) func streakGrowsAsOnTheWebsite(_ item: JSONValue) {
        var streak = StreakData(item.start)
        streak.recordAnswer(on: "2026-12-29", device: "ios_b")
        streak.recordAnswer(on: "2026-12-29", device: "ios_b")
        streak.recordAnswer(on: "2026-12-30", device: "ios_b")
        #expect(streak == StreakData(item.result))
    }
    /// Without the two of which the days touch: there the app knows better on purpose, see the next test.
    @Test(arguments: fixtures.streakMerges.array.filter { Set([$0.local.last_study_date.string, $0.remote.last_study_date.string]) != ["2026-12-28", "2026-12-29"] })
    func streaksMergeAsOnTheWebsite(_ item: JSONValue) {
        #expect(StreakData.merge(StreakData(item.local), StreakData(item.remote)) == StreakData(item.result))
    }
    /// The website keeps the streak with the newest day. A phone that was behind would then begin again at 1, although every day was studied
    /// on one device or the other. So the app joins days that touch or overlap before it sends its streak.
    @Test func daysOfTwoDevicesAreOneStreak() {
        func streak(_ day: String, _ count: Int, reset: Double = 0) -> StreakData { StreakData(["last_study_date": .string(day), "current_streak": JSONValue(count), "reset_at": .number(reset)]) }
        func joined(_ older: StreakData, _ newer: StreakData) -> [Int] { [StreakData.merge(older, newer).currentStreak, StreakData.merge(newer, older).currentStreak] }
        #expect(joined(streak("2026-12-31", 40), streak("2027-01-01", 1)) == [41, 41])
        #expect(joined(streak("2026-12-30", 40), streak("2027-01-01", 2)) == [42, 42])
        #expect(joined(streak("2026-12-28", 4), streak("2026-12-29", 2)) == [5, 5])
        // Inside each other, partly over each other, and up to the same day.
        #expect(joined(streak("2026-12-30", 3), streak("2027-01-04", 50)) == [50, 50])
        #expect(joined(streak("2026-12-30", 40), streak("2027-01-04", 8)) == [45, 45])
        #expect(joined(streak("2026-12-31", 40), streak("2026-12-31", 2)) == [40, 40])
        // A day without studying in between ends a streak, and one from before a reset does not come back.
        #expect(joined(streak("2026-12-30", 40), streak("2027-01-01", 1)) == [1, 1])
        #expect(joined(streak("2026-12-31", 40), streak("2027-01-01", 1, reset: 5)) == [1, 1])
    }
    @Test func aStreakThatWasBehindGoesOnUnderneathHeldAnswers() {
        var ledger = StudyLedger()
        ledger.streak = StreakData(["last_study_date": "2026-12-29", "current_streak": 38])
        _ = ledger.review("p", "fc_0", .good, today: "2027-01-01", device: "ios_b")
        #expect(ledger.streak.currentStreak == 1)
        _ = ledger.merge(cards: [:], streak: StreakData(["last_study_date": "2026-12-31", "current_streak": 40]))
        #expect(ledger.streak.currentStreak == 41 && ledger.finalStreak.currentStreak == 40)
        _ = ledger.release(all: true)
        #expect(ledger.finalStreak.currentStreak == 41)
    }
    @Test func streakEndsAfterAMissedDay() {
        let streak = StreakData(["last_study_date": "2026-12-27", "current_streak": 8])
        #expect(streak.streak(on: "2026-12-28") == 8)
        #expect(streak.streak(on: "2026-12-29") == 0)
    }

    @Test func daysCrossMonthsAndClockChanges() {
        #expect(StudyDay.adding(1, to: "2026-12-31") == "2027-01-01")
        #expect(StudyDay.adding(1, to: "2028-02-28") == "2028-02-29")
        #expect(StudyDay.adding(2, to: "2027-03-27") == "2027-03-29")
        #expect(StudyDay.days(from: "2027-03-27", to: "2027-03-29") == 2)
        #expect(StudyDay.weekday("2026-12-29") == 1)
        #expect(StudyDay.startOfWeek("2027-01-03") == "2026-12-28")
        // Just after midnight in Amsterdam it is still the day before in New York.
        let moment = Date(timeIntervalSince1970: 1_798_585_800)
        #expect(StudyDay.today(in: "Europe/Amsterdam", now: moment) == "2026-12-30")
        #expect(StudyDay.today(in: "America/New_York", now: moment) == "2026-12-29")
    }

    @Test(arguments: fixtures.targets.array) func examTargetsMatchTheWebsite(_ item: JSONValue) {
        let pace = ExamPace.dailyTarget(unmastered: item.unmastered.int, examDate: item.exam.string, today: "2026-12-29")
        #expect(pace?.cards == item.cards.intOrNil)
        if let pace { #expect(pace.daysLeft == item.days.int) }
    }
}

@Suite("Due cards")
struct DuePackTests {
    private let today = "2026-12-29"
    private func state(_ value: JSONValue) -> CardState { CardState(value) }
    private let server = [DuePack(id: "a", title: "A", cards: [.init(id: "fc_0", front: "One"), .init(id: "fc_3", front: "Four")]), DuePack(id: "b", title: "B", cards: [.init(id: "fc_1", front: "Two")])]

    @Test func withoutChangesTheServerCounts() {
        #expect(DuePack.merged(server, local: [:], on: today) { _ in nil } == server)
    }
    @Test func whatWasStudiedHereCountsAtOnce() {
        let local = ["a": ["fc_0": state(["seen": 1, "next_review_date": "2026-12-31"]), "fc_3": state(["seen": 1, "next_review_date": "2026-12-29"]), "fc_4": state(["flip_count": 1])]]
        let result = DuePack.merged(server, local: local, on: today) { $0 == "a" ? ("A", 5) : nil }
        #expect(result.map(\.id) == ["a", "b"])
        #expect(result[0].cards == [.init(id: "fc_3", front: "Four"), .init(id: "fc_4")])
        #expect(result[0].count == CardState.dueCount(local["a"]!, on: today))
    }
    @Test func packsComeAndGo() {
        let local = ["b": ["fc_1": state(["seen": 2, "next_review_date": "2027-01-04"])], "c": ["fc_2": state(["write_count": 1]), "q_1": state(["seen": 1]), "fc_7": state(["seen": 1]), "fc_1": state(["level": "familiar"])]]
        let result = DuePack.merged(server, local: local, on: today) { $0 == "c" ? ("C", 5) : nil }
        // Questions, cards that are no longer in the pack and cards that were never studied do not count.
        #expect(result.map(\.id) == ["a", "c"] && result[1] == DuePack(id: "c", title: "C", cards: [.init(id: "fc_2")]))
    }
    @Test func aPackPageCountsTheSame() {
        let states = ["fc_0": state(["flip_count": 1]), "fc_1": state(["seen": 3, "interval_days": 20, "level": "mastered", "next_review_date": "2027-01-10"]), "fc_2": state(["seen": 1, "interval_days": 2, "level": "familiar", "next_review_date": "2026-12-28"]), "fc_8": state(["seen": 1])]
        let stats = LibraryCardStats(states: states, total: 5, today: today)
        #expect((stats.due, stats.mastered, stats.familiar, stats.fresh) == (2, 1, 2, 2))
        #expect(stats.levels == ["familiar", "mastered", "familiar", "new", "new"])
        #expect(DuePack.merged([], local: ["p": states], on: today) { _ in ("P", 5) }.first?.count == stats.due)
    }
}

@Suite("Today's study work")
struct StudyTodayTests {
    private let today = "2026-12-30"
    private func session(_ id: String, _ pack: String, _ time: String, cards: Int = 0, questions: Int = 0, _ changes: JSONValue = [:]) -> PlanSession {
        let value: JSONValue = ["id": .string(id), "title": .string("Study " + pack), "date": .string(today), "time": .string(time), "duration": 30, "pack_id": .string(pack), "status": "planned", "origin": "automatic",
                                "planned_outcomes": ["flashcards": JSONValue(cards), "questions": JSONValue(questions)]]
        return PlanSession(.object(value.object.merging(changes.object) { $1 }))
    }
    private func due(_ id: String, _ cards: ClosedRange<Int>) -> DuePack { DuePack(id: id, title: id, cards: cards.map { .init(id: "fc_\($0)") }) }
    private func studied(_ cards: ClosedRange<Int>, on day: String = "2026-12-30", next: String = "2027-01-02") -> [String: CardState] {
        Dictionary(uniqueKeysWithValues: cards.map { ("fc_\($0)", CardState(["seen": 1, "correct": 1, "interval_days": 3, "last_review_date": .string(day), "next_review_date": .string(next)])) })
    }
    private func work(_ due: [DuePack], _ sessions: [PlanSession], runs: [String: PlannedRun] = [:], credits: [String: StudyToday.Credit] = [:], states: [String: CardState] = [:], cards: Int = 100) -> StudyToday {
        StudyToday(due: due, sessions: sessions, runs: runs, credits: credits, on: today) { _ in .init(cards: cards, questions: 20, states: states) }
    }

    @Test func aCardCountsOnce() {
        // The session of 26 takes the 6 due cards of its pack first. Only the other pack is left beside it.
        let result = work([due("a", 0...5), due("b", 0...9)], [session("s", "a", "17:00", cards: 26)], states: studied(0...5, on: "2026-12-28", next: today))
        #expect(result.items.map(\.work) == [StudyWork(reviews: 6, new: 20)])
        #expect(result.reviews.map(\.id) == ["b"] && result.reviewCount == 10)
        #expect(result.left == StudyWork(reviews: 16, new: 20) && result.left.cards == 36)
    }
    @Test func twoSessionsOfOnePackShareItsDueCards() {
        let result = work([due("a", 0...13)], [session("late", "a", "19:00", cards: 10), session("early", "a", "09:00", cards: 10)], states: studied(0...13, on: "2026-12-20", next: today))
        // In order of time, also when the first one has passed.
        #expect(result.items.map(\.id) == ["early", "late"])
        #expect(result.items.map(\.work) == [StudyWork(reviews: 10), StudyWork(reviews: 4, new: 6)])
        #expect(result.reviews.isEmpty && result.next?.id == "early")
    }
    @Test func reviewsThatDoNotFitStayBesideTheSession() {
        let result = work([due("a", 0...13)], [session("s", "a", "09:00", cards: 10)], states: studied(0...13, on: "2026-12-20", next: today))
        #expect(result.items[0].work == StudyWork(reviews: 10) && result.reviewCount == 4 && result.left.cards == 14)
        // Reviewing the pack asks all 14, so the row tells how many of them are in the session.
        #expect(result.reviews[0].taken == 10)
    }
    @Test func studyingElsewhereCountsForTheSession() {
        // Reviewed through "Due today": the session asks for what is left of its number.
        let some = work([], [session("s", "a", "17:00", cards: 26)], states: studied(0...5))
        #expect(some.items[0].work == StudyWork(new: 20) && some.items[0].credit.cards == 6 && !some.items[0].isDone)
        let all = work([], [session("s", "a", "17:00", cards: 26)], states: studied(0...25))
        #expect(all.items[0].isDone && all.items[0].isWaiting && all.left.isEmpty && all.next == nil)
        // The same cards do not count for a second session.
        let two = work([], [session("one", "a", "09:00", cards: 10), session("two", "a", "17:00", cards: 10)], states: studied(0...13))
        #expect(two.items.map(\.isDone) == [true, false] && two.items[1].work.cards == 6)
    }
    @Test func aWrongAnswerIsNotDone() {
        // "Again" keeps a card due today, so it stays a review.
        let states = studied(0...5).merging(studied(6...6, next: today)) { $1 }
        let result = work([due("a", 6...6)], [session("s", "a", "17:00", cards: 7)], states: states)
        #expect(result.items[0].work == StudyWork(reviews: 1) && !result.items[0].isDone)
    }
    @Test func aFinishedSessionKeepsItsOwnCards() {
        let done = session("done", "a", "09:00", cards: 10, ["status": "completed", "completion": ["source": "tracked"]])
        let result = work([], [done, session("next", "a", "17:00", cards: 10)], states: studied(0...9))
        #expect(result.items.map(\.isDone) == [true, false] && result.items[1].work.cards == 10)
        // Logged time says nothing about cards.
        let logged = session("done", "a", "09:00", cards: 10, ["status": "completed", "completion": ["source": "offline", "activity_id": "offline_x"]])
        #expect(work([], [logged, session("next", "a", "17:00", cards: 10)], states: studied(0...9)).items[1].isDone)
    }
    @Test func aFittedSessionDoesNotCountTheSameCardsAgain() {
        // 26 cards were planned, 6 were done before it started, and the plan now says 20.
        let result = work([], [session("s", "a", "17:00", cards: 20)], credits: ["s": .init(cards: 6, day: today)], states: studied(0...5))
        #expect(result.items[0].work.cards == 20)
    }
    @Test func cardsOfAStartedSessionDoNotCountForTheNextOne() {
        // 6 of its 10 cards were done before it started. They stay with this session when it is in progress, also without its list.
        let sessions = [session("s", "a", "09:00", cards: 4, ["active_run_id": "r"]), session("next", "a", "17:00", cards: 26)], credits = ["s": StudyToday.Credit(cards: 6, day: today)]
        var run = PlannedRun(["activity_id": "r", "pack_id": "a", "plan_item_id": "s", "duration_seconds": 900, "queue": .array((6...9).map { ["id": .string("fc_\($0)"), "type": "fc", "index": JSONValue($0), "reason": "New"] })])
        #expect(work([], sessions, runs: ["s": run], credits: credits, states: studied(0...5)).items.map(\.work.cards) == [4, 26])
        #expect(work([], sessions, credits: credits, states: studied(0...5)).items.map(\.work.cards) == [4, 26])
        for id in run.queue.map(\.id) { _ = run.record(id, .good) }
        #expect(work([], sessions, runs: ["s": run], credits: credits, states: studied(0...9)).items.map(\.work.cards) == [0, 26])
        // And when it is completed.
        let done = [session("s", "a", "09:00", cards: 4, ["status": "completed", "completion": ["source": "tracked"]]), sessions[1]]
        #expect(work([], done, credits: credits, states: studied(0...9)).items.map(\.work.cards) == [0, 26])
    }
    /// Two sessions of one pack on a day. The first is in progress on another device, so this one has its cards and not its list.
    @Test(arguments: [20, 26]) func cardsOfASessionOnAnotherDeviceStayWithIt(_ done: Int) {
        let result = work([], [session("s", "a", "17:00", cards: 26, ["active_run_id": "r"]), session("next", "a", "18:00", cards: 26)], states: studied(0...(done - 1)))
        #expect(result.items.map(\.work.cards) == [26 - done, 26])
        // The app completes what is waiting on the website.
        #expect(result.items.map(\.isWaiting) == [false, false])
    }
    @Test func aFinishedSessionWithoutNumbersKeepsItsCards() {
        let own = session("own", "a", "09:00", ["origin": "manual", "status": "completed", "completion": ["source": "tracked", "activity_id": "r"]])
        let result = work([], [own, session("next", "a", "17:00", cards: 26)], states: studied(0...29))
        #expect(result.items.map(\.isWaiting) == [false, false] && result.items[1].work.cards == 26)
    }
    @Test func skippedAndRemovedSessionsAreNoWork() {
        let result = work([due("a", 0...5)], [session("s", "a", "09:00", cards: 10, ["status": "skipped"]), session("c", "a", "10:00", cards: 10, ["status": "cancelled"])], states: studied(0...5, on: "2026-12-28", next: today))
        #expect(result.items.isEmpty && result.left == StudyWork(reviews: 6))
    }
    @Test func aSessionWithoutAPackStaysToDo() {
        let result = work([], [session("s", "", "21:00", ["origin": "manual"])])
        #expect(result.items[0].work == StudyWork(openMinutes: 30) && !result.items[0].isDone)
    }
    @Test func aPackThatIsUsedUpGivesWhatItHas() {
        // Everything was studied before: the session of 30 can only take the 12 cards there are.
        let result = work([due("a", 0...1)], [session("s", "a", "17:00", cards: 30)], states: studied(0...11, on: "2026-12-28", next: "2027-01-05").merging(studied(0...1, on: "2026-12-28", next: today)) { $1 }, cards: 12)
        #expect(result.items[0].work == StudyWork(reviews: 2, extra: 10))
    }
    @Test func aSessionInProgressTellsWhatItsListHasLeft() {
        var run = PlannedRun(["activity_id": "r", "pack_id": "a", "plan_item_id": "s", "duration_seconds": 1800, "queue": [
            ["id": "fc_0", "type": "fc", "index": 0, "reason": "Due today"], ["id": "fc_1", "type": "fc", "index": 1, "reason": "Due today"], ["id": "fc_9", "type": "fc", "index": 9, "reason": "New"], ["id": "q_0", "type": "q", "index": 0, "reason": "New"],
        ]])
        let sessions = [session("s", "a", "17:00", cards: 3, questions: 1, ["active_run_id": "r"])], states = studied(0...1, on: "2026-12-28", next: today)
        #expect(work([due("a", 0...1)], sessions, runs: ["s": run], states: states).left == StudyWork(reviews: 2, new: 1, questions: 1))
        _ = run.record("fc_0", .good)
        // Counted at once, before the server knows.
        #expect(work([due("a", 0...1)], sessions, runs: ["s": run], states: states).left == StudyWork(reviews: 1, new: 1, questions: 1))
        for id in ["fc_1", "fc_9", "q_0"] { _ = run.record(id, .good) }
        let done = work([due("a", 0...1)], sessions, runs: ["s": run], states: states)
        #expect(done.left.isEmpty && done.items[0].isDone)
    }
}

@Suite("Study ledger")
struct StudyLedgerTests {
    private let today = "2026-12-29"
    private func ledger(_ actions: ReviewAction...) -> StudyLedger {
        var ledger = StudyLedger()
        for (index, action) in actions.enumerated() { _ = ledger.review("p", "fc_\(index)", action, today: today, device: "ios_b") }
        return ledger
    }

    @Test func undoRestoresCardAndStreak() {
        var ledger = ledger(.good)
        let before = ledger
        _ = ledger.review("p", "fc_0", .retry, today: today, device: "ios_b")
        #expect(ledger.states["p"]?["fc_0"]?.lastAction == .retry)
        let undone = ledger.undo()
        #expect(undone?.cardID == "fc_0")
        #expect(ledger.states == before.states)
        #expect(ledger.streak == before.streak)
        _ = ledger.undo()
        #expect(ledger.states["p"]?.isEmpty == true)
        #expect(ledger.streak == StreakData())
        check(ledger.undo(), nil)
    }

    @Test func heldAnswersAreNotSent() {
        var ledger = ledger(.good, .easy)
        // The same card again: the state before the oldest held answer is what counts.
        _ = ledger.review("p", "fc_0", .hard, today: today, device: "ios_b")
        #expect(ledger.final("p").isEmpty)
        #expect(ledger.finalStreak == StreakData())
        let final = ledger.release(all: true)
        #expect(final.map(\.cardID) == ["fc_0", "fc_1", "fc_0"])
        #expect(ledger.final("p") == ledger.states["p"])
        #expect(ledger.finalStreak.count(on: today) == 3)
    }

    @Test func oldAnswersBecomeFinalByThemselves() {
        var ledger = ledger(.good, .good, .good, .good, .good, .good, .good)
        check(ledger.release(all: false).map(\.cardID), ["fc_0", "fc_1"])
        #expect(ledger.held.count == StudyLedger.undoLimit)
        #expect(ledger.final("p").keys.sorted() == ["fc_0", "fc_1"])
        #expect(ledger.finalStreak.count(on: today) == 2)
    }

    @Test func otherDevicesStayInPlaceAfterUndo() {
        var ledger = ledger(.good)
        let other = CardState().reviewed(.easy, today: today, device: "web_a")
        var streak = StreakData()
        streak.recordAnswer(on: today, device: "web_a")
        check(ledger.merge(cards: ["p": ["fc_0": other, "fc_9": other]], streak: streak), ["p"])
        #expect(ledger.states["p"]?["fc_0"]?.counters.seen == 2)
        #expect(ledger.streak.count(on: today) == 2)
        // Only the answer from this device goes away.
        _ = ledger.undo()
        #expect(ledger.states["p"]?["fc_0"] == other)
        #expect(ledger.states["p"]?["fc_9"] == other)
        #expect(ledger.streak.count(on: today) == 1)
        check(ledger.merge(cards: ["p": ["fc_0": other]], streak: streak), [])
    }
}

@Suite("Study files")
struct StudyFilesTests {
    @Test func namesAndValuesSurvive() {
        let files = StudyFiles(uid: "test/\(UUID().uuidString)", keep: true)
        #expect(files.names(prefix: "run-").isEmpty)
        files.write("run-a_1") { ["seen": 1] }
        files.write("run-b.2") { ["seen": 2] }
        files.write("cards-a b/c") { ["seen": 3] }
        #expect(files.names(prefix: "run-").sorted() == ["run-a_1", "run-b.2"])
        #expect(files.names(prefix: "cards-") == ["cards-a b/c"])
        #expect(files.read("cards-a b/c", as: [String: Int].self) == ["seen": 3])
        files.write("run-a_1") { ["seen": 4] }
        #expect(files.read("run-a_1", as: [String: Int].self) == ["seen": 4])
        for name in ["run-a_1", "run-b.2", "cards-a b/c"] { files.remove(name) }
        #expect(files.names(prefix: "").isEmpty)
    }
}

@Suite("Study queue")
struct StudyQueueTests {
    private let today = fixtures.cards.today.string
    private var states: [String: CardState] { CardState.map(fixtures.cards.state) }

    @Test func statusAndDueCountMatchTheWebsite() {
        for (id, status) in fixtures.cards.statuses.object { #expect(CardStatus(states[id], today: today).rawValue == status.string, "\(id)") }
        #expect(CardState.dueCount(states, on: today) == fixtures.cards.due.int)
    }

    @Test(arguments: fixtures.cards.orders.array) func orderMatchesTheWebsite(_ item: JSONValue) {
        var seed = item.seed.int
        let random = { () -> Double in
            seed = seed * 16807 % 2_147_483_647
            return Double(seed) / 2_147_483_647
        }
        let slots = item.slots.strings.compactMap(ReviewSlot.init), states = states
        let order = StudyQueue.ordered(Array(0..<14), slots: slots, today: today, random: random) { states["fc_\($0)"] }
        #expect(order == item.order.array.map(\.int))
        if let preset = ReviewPreset(rawValue: item.name.string) { #expect(preset.slots == slots) }
    }

    @Test func cardsCanComeInTheOrderOfTheList() throws {
        let cards = Array(0..<8), known = CardState(["seen": 3, "correct": 3, "interval_days": 6, "next_review_date": .string(StudyDay.adding(5, to: today))])
        #expect(!known.isDue(on: today))
        #expect(StudyQueue.listed(cards, today: today) { $0 < 3 ? known : nil } == cards)
        // A short session goes on after what was learned, and fills up from the start when there is not enough left.
        #expect(StudyQueue.listed(cards, limit: 3, today: today) { _ in nil } == [0, 1, 2])
        #expect(StudyQueue.listed(cards, limit: 3, today: today) { $0 < 3 ? known : nil } == [3, 4, 5])
        #expect(StudyQueue.listed(cards, limit: 3, today: today) { $0 < 7 ? known : nil } == [0, 1, 7])
        // Settings that were saved before this choice existed stay.
        var saved = StudySettings()
        saved.limit = 20
        let old = try JSONDecoder().decode(StudySettings.self, from: try JSONEncoder().encode(saved))
        #expect(old == saved && !old.isListOrder)
    }

    @Test func typedAnswersAreGradedAsOnTheWebsite() {
        var options = [StudySettings](repeating: StudySettings(), count: 6)
        options[1].caseSensitive = true
        options[2].ignoreArticles = true
        options[3].ignoreBrackets = true
        options[4].ignoreDeterminers = true
        (options[5].ignoreArticles, options[5].ignoreBrackets, options[5].ignoreDeterminers) = (true, true, true)
        for item in fixtures.answers.array {
            let settings = options[item[2].int]
            #expect(StudyQueue.normalized(item[0].string, settings) == item[3].string)
            #expect(StudyQueue.isCorrect(item[0].string, expected: item[1].string, settings) == item[4].bool, "\(item[0].string) / \(item[1].string)")
        }
        #expect(StudyQueue.isCorrect("It’s", expected: "it's", StudySettings()))
    }

    @Test func masteryCountsLevels() {
        let overview = MasteryOverview((0..<14).map { states["fc_\($0)"] }, today: today)
        #expect(overview.total == 14)
        #expect(overview.seen == 12)
        #expect(overview.seen == overview.familiar + overview.mastered)
        #expect(overview.actions.values.reduce(0, +) == overview.seen)
    }
}

@Suite("Planned run")
struct PlannedRunTests {
    private func run(_ changes: JSONValue = [:]) -> PlannedRun {
        PlannedRun(.object(fixtures.baseRun.object.merging(changes.object) { $1 }))
    }

    @Test(arguments: fixtures.runs.array) func progressMatchesTheWebsite(_ item: JSONValue) {
        let run = run(item.run)
        #expect(run.isOnBreak == item.onBreak.bool)
        #expect(run.remainingSeconds == item.remaining.int)
        #expect(run.phaseSeconds == item.phase.int)
        #expect(run.pending.map { $0.id + ($0.isRetry ? ":retry" : "") } == item.pending.strings)
        #expect(run.canFinish == item.canFinish.bool)
    }
    @Test func focusTimeMatchesTheWebsite() {
        for item in fixtures.focus.array {
            #expect(PlannedRun.focusSeconds(item[1].int, StudyTimerMode(rawValue: item[0].string)!, duration: item[2].int) == item[3].int)
        }
    }
    @Test(arguments: fixtures.checkpoints.array) func localCopyIsUsedAsOnTheWebsite(_ item: JSONValue) {
        var local = run(item.local)
        local.pendingReviews = item.local.pending_reviews.array.map { .init(id: $0.id.string, action: .good, key: $0.key.string) }
        #expect((PlannedRun.merge(remote: run(), local: local).slotSeconds == 77) == item.usesLocal.bool)
    }

    @Test func everyItemTakesOneAnswerAndOneRetry() {
        var run = run()
        check(run.record("fc_0", .retry), "fc_0:first")
        check(run.record("fc_3", .good), "fc_3:first")
        check(run.record("fc_3", .good), nil)
        check(run.record("notes", .good), nil)
        check(run.record("unknown", .good), nil)
        #expect(run.pending.map(\.id) == ["q_1", "notes", "fc_0"])
        check(run.record("fc_0", .retry), "fc_0:retry")
        check(run.record("fc_0", .good), nil)
        #expect(run.pending.map(\.id) == ["q_1", "notes"])
        #expect(run.pendingReviews.map(\.key) == ["fc_0:first", "fc_3:first", "fc_0:retry"])
    }
    @Test func undoAndHeldAnswersStayOutOfTheCheckpoint() {
        var run = run()
        _ = run.record("fc_0", .retry)
        _ = run.record("fc_0", .good)
        _ = run.record("fc_3", .easy)
        let payload = run.payload(isActive: true, holding: ["fc_0:retry", "fc_3:first"])
        #expect(payload.answers.object.keys.sorted() == ["fc_0"])
        #expect(payload.retry_done.strings.isEmpty)
        #expect(payload.pending_reviews.array.map(\.key.string) == ["fc_0:first"])
        #expect(payload.study_mode == "review")
        run.remove("fc_3:first")
        run.remove("fc_0:retry")
        #expect(run.pending.map(\.id) == ["fc_3", "q_1", "notes", "fc_0"])
    }
    @Test func answersFromAnotherCopyCountOnce() {
        var local = run(), remote = run()
        _ = local.record("fc_0", .retry)
        _ = local.record("fc_3", .good)
        // The other device already answered fc_0. The local first answer must not become its retry.
        _ = remote.record("fc_0", .retry)
        remote.pendingReviews = []
        remote.replay(local.pendingReviews)
        #expect(remote.pendingReviews.map(\.key) == ["fc_3:first"])
        #expect(remote.retryDone.isEmpty)
    }
    @Test func timerCountsFocusAndReadingTime() {
        var run = run(["duration_seconds": 1800])
        check(run.advance(1490, readingNotes: true), false)
        check(run.advance(20, readingNotes: true), false)
        #expect(run.activeSeconds == 1500)
        #expect(run.notesSeconds == 1500)
        #expect(run.isOnBreak)
        check(run.advance(300, readingNotes: false), true)
        check(run.advance(5, readingNotes: false), false)
        #expect(run.activeSeconds == 1515)
    }
    /// Somebody puts the phone away for a break, or a Mac goes to sleep.
    @Test func aBreakGoesOnWhileTheAppIsAway() {
        var run = run(["duration_seconds": 3600, "timer_mode": "pomodoro", "slot_seconds": 1600, "active_seconds": 1500])
        check(run.advanceAway(120), false)
        #expect(run.slotSeconds == 1720 && run.isOnBreak)
        // No longer than the break, and none of it is study time.
        check(run.advanceAway(7200), false)
        #expect(run.slotSeconds == 1800 && run.activeSeconds == 1500 && !run.isOnBreak)
        // Away from the cards nothing goes on.
        check(run.advanceAway(600), false)
        #expect(run.slotSeconds == 1800)
        // A break at the end of the planned time ends it.
        var last = self.run(["duration_seconds": 1800, "timer_mode": "pomodoro", "slot_seconds": 1600, "active_seconds": 1500])
        check(last.advanceAway(7200), true)
    }
    @Test func timeWithoutAnyoneDoesNotCount() {
        #expect(StudyActivity.counted(40, in: .flashcards) == 40)
        #expect(StudyActivity.counted(8 * 3600, in: .flashcards) == 300)
        // Somebody can read for a long time without touching anything.
        #expect(StudyActivity.counted(1500, in: .notes) == 1500)
    }
    @Test func runSurvivesTheDisk() throws {
        var run = run()
        _ = run.record("fc_0", .hard)
        let copy = try JSONDecoder().decode(PlannedRun.self, from: JSONEncoder().encode(run))
        #expect(copy == run)
    }
}

@Suite("Study decks")
struct StudyDeckTests {
    @Test func flashcardsUndoAndMissed() {
        var deck = FlashcardDeck(order: ["a", "b", "c"])
        deck.rate(.retry)
        deck.move(by: 1)
        deck.rate(.good)
        #expect(deck.isFinished)
        #expect(deck.missed == ["a"])
        deck.undo()
        #expect(deck.current == "c")
        deck.undo()
        #expect(deck.current == "a")
        #expect(deck.missed.isEmpty)
        deck.move(by: -1)
        #expect(deck.index == 0)
    }
    @Test func testAnswersAreFinal() {
        var deck = TestDeck(order: ["a", "b"])
        check(deck.answer("x"), true)
        check(deck.answer("y"), false)
        deck.next()
        check(deck.answer("y"), true)
        deck.next()
        #expect(deck.isFinished)
        #expect(deck.answers == ["a": "x", "b": "y"])
    }
    @Test func writtenAnswerCanBeAccepted() {
        var deck = WriteDeck(order: ["a", "b"])
        deck.finish(.wrong)
        deck.finish(.correct)
        #expect(deck.missed == ["a"])
        deck.acceptAnswer()
        #expect(deck.missed.isEmpty)
        deck.next()
        deck.finish(.revealed)
        deck.next()
        #expect(deck.isFinished)
        #expect(deck.missed == ["b"])
    }
    @Test func matchBoardFindsPairs() {
        var board = MatchBoard(cards: (0..<9).map { "c\($0)" })
        #expect(board.cells.count == 12)
        let first = board.cells[0]
        let other = board.cells.first { $0.cardID != first.cardID }!
        check(board.tap(first.id), .selected)
        check(board.tap(first.id), .deselected)
        check(board.tap(first.id), .selected)
        check(board.tap(other.id), .wrong(first.id, other.id))
        for id in Set(board.cells.map(\.cardID)) {
            check(board.tap(id + "-front"), .selected)
            check(board.tap(id + "-back"), .matched(id))
            check(board.tap(id + "-back"), .ignored)
        }
        #expect(board.isFinished)
    }
    /// Tiles with the same text look the same, so either one is right, as on the website.
    @Test func matchBoardTakesEitherTileWithTheSameText() {
        let texts = ["a": ("Heart", "Pump"), "b": ("Bilge", "Pump "), "c": ("Pump", "Machine"), "d": ("Heart", "Muscle"), "e": ("Ion", "Na"), "f": ("Code", "NA")]
        func board() -> MatchBoard { MatchBoard(cards: texts.keys.sorted(), sides: { texts[$0].map { (front: $0.0, back: $0.1) } }) }
        var played = board()
        #expect(played.cells.count == 12)
        for (one, two, card) in [("a-front", "b-back", "a"), ("b-front", "c-front", "b"), ("a-back", "c-back", "c")] {
            check(played.tap(one), .selected)
            check(played.tap(two), .matched(card))
        }
        // Capitals count, and other texts do not belong together.
        for (one, two) in [("e-front", "f-back"), ("d-front", "e-back")] {
            check(played.tap(one), .selected)
            check(played.tap(two), .wrong(one, two))
        }
        // Who only reads the texts and takes any two that belong together can always finish, and finds each card once.
        for _ in 0..<50 {
            var board = board(), found: [String] = []
            for _ in texts {
                let tiles = board.cells.filter { !$0.isMatched }.shuffled()
                search: for one in tiles {
                    for two in tiles where one.id != two.id {
                        check(board.tap(one.id), .selected)
                        if case .matched(let card) = board.tap(two.id) { found.append(card); break search }
                    }
                }
            }
            #expect(board.isFinished && found.sorted() == texts.keys.sorted())
        }
    }
    @Test func daysAndDevicesAreCheckedExactly() {
        #expect(StudyDay.isValid("2026-12-31") && StudyDevice.isValid("ios-A_1") && StudyDevice.isValid(String(repeating: "x", count: 80)))
        for day in ["", "2026-12-3", "2026/12/31", "2026-12-31 ", "２026-12-31", "26-12-31-01", "2026-1a-31"] { #expect(!StudyDay.isValid(day)) }
        for id in ["", "a b", "é", String(repeating: "x", count: 81), "a/b"] { #expect(!StudyDevice.isValid(id)) }
    }
    @Test func learnRepeatsMistakesInTheSameRound() {
        var deck = LearnDeck(cards: (0..<8).map { "c\($0)" }, questions: ["q0", "q1"], canChoose: true)
        #expect(deck.steps.count == 18)
        #expect(deck.steps.prefix(6).allSatisfy { $0.task == .choose })
        #expect(deck.steps[12] == .init(id: "q0", task: .question, round: 0))
        // A wrong choice decides the review, and the recall step still follows.
        check(deck.answer(correct: false), true)
        for _ in 1..<6 { check(deck.answer(correct: true), false) }
        #expect(deck.current == .init(id: "c0", task: .recall, round: 0))
        check(deck.answer(correct: true), false)
        // A wrong recall comes back before the next round, and counts once.
        check(deck.answer(correct: false), true)
        #expect(deck.steps[13] == .init(id: "c1", task: .recall, round: 0, isRepeat: true))
        check(deck.answer(correct: true), true)
        while !deck.isFinished { _ = deck.answer(correct: true) }
        #expect(deck.completed.count == deck.itemCount)
        #expect(deck.missed == ["c0", "c1"])
    }
}

/// `#expect` cannot call mutating functions itself.
private func check<Value: Equatable>(_ value: Value, _ expected: Value, sourceLocation: SourceLocation = #_sourceLocation) {
    #expect(value == expected, sourceLocation: sourceLocation)
}

private nonisolated let fixtures = try! JSONDecoder().decode(JSONValue.self, from: Data(#"""
{
"intervals": {"retry":[[0,1],[1,1],[2,1],[3,1],[4,1],[5,1],[7,1],[9,1],[10,1],[14,1],[18,1],[30,1],[45,1],[60,1],[99,1],[119,1],[120,1]],"hard":[[0,1],[1,2],[2,3],[3,4],[4,5],[5,6],[7,9],[9,11],[10,13],[14,18],[18,23],[30,38],[45,56],[60,75],[99,120],[119,120],[120,120]],"good":[[0,2],[1,3],[2,4],[3,5],[4,7],[5,9],[7,13],[9,16],[10,18],[14,25],[18,32],[30,54],[45,81],[60,108],[99,120],[119,120],[120,120]],"easy":[[0,4],[1,4],[2,5],[3,7],[4,10],[5,12],[7,17],[9,22],[10,24],[14,34],[18,43],[30,72],[45,108],[60,120],[99,120],[119,120],[120,120]]},
"reviews": [
  {"start":{},"steps":["good","good","good","good","good"],"result":{"seen":5,"correct":5,"wrong":0,"level":"mastered","interval_days":23,"max_interval_days":23,"next_review_date":"2028-03-22","difficulty":"medium","last_review_date":"2028-02-28","last_action":"good","flip_count":0,"write_count":0,"device_counters":{"web_a":{"seen":3,"correct":3,"wrong":0,"flip_count":0,"write_count":0},"ios_b":{"seen":2,"correct":2,"wrong":0,"flip_count":0,"write_count":0}},"updated_at":1798540004000}},
  {"start":{},"steps":["flip","retry","good","hard","easy"],"result":{"seen":4,"correct":3,"wrong":1,"level":"familiar","interval_days":10,"max_interval_days":10,"next_review_date":"2028-03-09","difficulty":"easy","last_review_date":"2028-02-28","last_action":"easy","flip_count":1,"write_count":0,"device_counters":{"web_a":{"seen":2,"correct":2,"wrong":0,"flip_count":1,"write_count":0},"ios_b":{"seen":2,"correct":1,"wrong":1,"flip_count":0,"write_count":0}},"updated_at":1798540004000}},
  {"start":{},"steps":["write","easy","easy","easy","retry"],"result":{"seen":4,"correct":3,"wrong":1,"level":"familiar","interval_days":1,"max_interval_days":24,"next_review_date":"2028-02-28","difficulty":"medium","last_review_date":"2028-02-28","last_action":"retry","flip_count":0,"write_count":1,"device_counters":{"web_a":{"seen":2,"correct":1,"wrong":1,"flip_count":0,"write_count":1},"ios_b":{"seen":2,"correct":2,"wrong":0,"flip_count":0,"write_count":0}},"updated_at":1798540004000}},
  {"start":{"seen":3,"correct":2,"wrong":1,"level":"familiar","interval_days":3,"last_review_date":"2026-12-26","next_review_date":"2026-12-29"},"steps":["good","good","good","good","good"],"result":{"seen":8,"correct":7,"wrong":1,"level":"mastered","interval_days":52,"max_interval_days":52,"next_review_date":"2028-04-20","difficulty":"medium","last_review_date":"2028-02-28","last_action":"good","flip_count":0,"write_count":0,"device_counters":{"legacy":{"seen":3,"correct":2,"wrong":1,"flip_count":0,"write_count":0},"web_a":{"seen":3,"correct":3,"wrong":0,"flip_count":0,"write_count":0},"ios_b":{"seen":2,"correct":2,"wrong":0,"flip_count":0,"write_count":0}},"updated_at":1798540004000}},
  {"start":{"seen":3,"correct":2,"wrong":1,"level":"familiar","interval_days":3,"last_review_date":"2026-12-26","next_review_date":"2026-12-29"},"steps":["flip","retry","good","hard","easy"],"result":{"seen":7,"correct":5,"wrong":2,"level":"familiar","interval_days":10,"max_interval_days":10,"next_review_date":"2028-03-09","difficulty":"easy","last_review_date":"2028-02-28","last_action":"easy","flip_count":1,"write_count":0,"device_counters":{"legacy":{"seen":3,"correct":2,"wrong":1,"flip_count":0,"write_count":0},"web_a":{"seen":2,"correct":2,"wrong":0,"flip_count":1,"write_count":0},"ios_b":{"seen":2,"correct":1,"wrong":1,"flip_count":0,"write_count":0}},"updated_at":1798540004000}},
  {"start":{"seen":3,"correct":2,"wrong":1,"level":"familiar","interval_days":3,"last_review_date":"2026-12-26","next_review_date":"2026-12-29"},"steps":["write","easy","easy","easy","retry"],"result":{"seen":7,"correct":5,"wrong":2,"level":"familiar","interval_days":1,"max_interval_days":41,"next_review_date":"2028-02-28","difficulty":"medium","last_review_date":"2028-02-28","last_action":"retry","flip_count":0,"write_count":1,"device_counters":{"legacy":{"seen":3,"correct":2,"wrong":1,"flip_count":0,"write_count":0},"web_a":{"seen":2,"correct":1,"wrong":1,"flip_count":0,"write_count":1},"ios_b":{"seen":2,"correct":2,"wrong":0,"flip_count":0,"write_count":0}},"updated_at":1798540004000}},
  {"start":{"seen":9,"correct":9,"wrong":0,"level":"mastered","interval_days":70,"max_interval_days":90,"difficulty":"easy","last_action":"easy","flip_count":4,"write_count":2,"last_review_date":"2026-10-20","next_review_date":"2026-12-29","device_counters":{"web_a":{"seen":5,"correct":5,"wrong":0,"flip_count":4,"write_count":1}},"updated_at":1700000000000},"steps":["good","good","good","good","good"],"result":{"seen":14,"correct":14,"wrong":0,"level":"mastered","interval_days":120,"max_interval_days":120,"next_review_date":"2028-06-27","difficulty":"medium","last_review_date":"2028-02-28","last_action":"good","flip_count":4,"write_count":2,"device_counters":{"web_a":{"seen":8,"correct":8,"wrong":0,"flip_count":4,"write_count":1},"legacy":{"seen":4,"correct":4,"wrong":0,"flip_count":0,"write_count":1},"ios_b":{"seen":2,"correct":2,"wrong":0,"flip_count":0,"write_count":0}},"updated_at":1798540004000}},
  {"start":{"seen":9,"correct":9,"wrong":0,"level":"mastered","interval_days":70,"max_interval_days":90,"difficulty":"easy","last_action":"easy","flip_count":4,"write_count":2,"last_review_date":"2026-10-20","next_review_date":"2026-12-29","device_counters":{"web_a":{"seen":5,"correct":5,"wrong":0,"flip_count":4,"write_count":1}},"updated_at":1700000000000},"steps":["flip","retry","good","hard","easy"],"result":{"seen":13,"correct":12,"wrong":1,"level":"familiar","interval_days":10,"max_interval_days":90,"next_review_date":"2028-03-09","difficulty":"easy","last_review_date":"2028-02-28","last_action":"easy","flip_count":5,"write_count":2,"device_counters":{"web_a":{"seen":7,"correct":7,"wrong":0,"flip_count":5,"write_count":1},"legacy":{"seen":4,"correct":4,"wrong":0,"flip_count":0,"write_count":1},"ios_b":{"seen":2,"correct":1,"wrong":1,"flip_count":0,"write_count":0}},"updated_at":1798540004000}},
  {"start":{"seen":9,"correct":9,"wrong":0,"level":"mastered","interval_days":70,"max_interval_days":90,"difficulty":"easy","last_action":"easy","flip_count":4,"write_count":2,"last_review_date":"2026-10-20","next_review_date":"2026-12-29","device_counters":{"web_a":{"seen":5,"correct":5,"wrong":0,"flip_count":4,"write_count":1}},"updated_at":1700000000000},"steps":["write","easy","easy","easy","retry"],"result":{"seen":13,"correct":12,"wrong":1,"level":"familiar","interval_days":1,"max_interval_days":120,"next_review_date":"2028-02-28","difficulty":"medium","last_review_date":"2028-02-28","last_action":"retry","flip_count":4,"write_count":3,"device_counters":{"web_a":{"seen":7,"correct":6,"wrong":1,"flip_count":4,"write_count":2},"legacy":{"seen":4,"correct":4,"wrong":0,"flip_count":0,"write_count":1},"ios_b":{"seen":2,"correct":2,"wrong":0,"flip_count":0,"write_count":0}},"updated_at":1798540004000}}
],
"merges": [
  {"local":{"seen":7,"correct":6,"wrong":1,"flip_count":4,"write_count":2,"level":"familiar","interval_days":1,"max_interval_days":1,"next_review_date":"2027-01-08","last_review_date":"2026-12-28","difficulty":"easy","last_action":"easy","device_counters":{"ios_b":{"seen":1,"correct":1,"wrong":0,"flip_count":2,"write_count":1},"legacy":{"seen":4,"correct":3,"wrong":1,"flip_count":2,"write_count":1}},"updated_at":0},"remote":{"seen":8,"correct":7,"wrong":1,"flip_count":3,"write_count":2,"level":"familiar","interval_days":2,"max_interval_days":2,"next_review_date":"2026-12-30","last_review_date":"2026-12-28","difficulty":"easy","last_action":"","device_counters":{"web_a":{"seen":3,"correct":3,"wrong":0,"flip_count":1,"write_count":1},"ios_b":{"seen":3,"correct":2,"wrong":1,"flip_count":2,"write_count":1}},"updated_at":1798540000000},"result":{"seen":12,"correct":10,"wrong":2,"level":"familiar","interval_days":2,"max_interval_days":2,"next_review_date":"2026-12-30","difficulty":"easy","last_review_date":"2026-12-28","last_action":"","flip_count":5,"write_count":3,"device_counters":{"ios_b":{"seen":3,"correct":2,"wrong":1,"flip_count":2,"write_count":1},"legacy":{"seen":6,"correct":5,"wrong":1,"flip_count":2,"write_count":1},"web_a":{"seen":3,"correct":3,"wrong":0,"flip_count":1,"write_count":1}},"updated_at":1798540000000}},
  {"local":{"seen":6,"correct":6,"wrong":0,"flip_count":2,"write_count":1,"level":"mastered","interval_days":40,"max_interval_days":40,"next_review_date":"2026-12-28","last_review_date":"2026-12-28","difficulty":"easy","last_action":"hard","device_counters":{"web_a":{"seen":3,"correct":3,"wrong":0,"flip_count":0,"write_count":1},"ios_b":{"seen":1,"correct":1,"wrong":0,"flip_count":2,"write_count":0}},"updated_at":0},"remote":{"seen":9,"correct":7,"wrong":2,"flip_count":5,"write_count":1,"level":"familiar","interval_days":2,"max_interval_days":2,"next_review_date":"2026-12-30","last_review_date":"2026-12-28","difficulty":"hard","last_action":"retry","device_counters":{"ios_b":{"seen":2,"correct":2,"wrong":0,"flip_count":2,"write_count":0},"0_planned":{"seen":3,"correct":2,"wrong":1,"flip_count":1,"write_count":1},"legacy":{"seen":4,"correct":3,"wrong":1,"flip_count":2,"write_count":0}},"updated_at":1798540000500},"result":{"seen":12,"correct":10,"wrong":2,"level":"familiar","interval_days":2,"max_interval_days":40,"next_review_date":"2026-12-30","difficulty":"hard","last_review_date":"2026-12-28","last_action":"retry","flip_count":5,"write_count":2,"device_counters":{"web_a":{"seen":3,"correct":3,"wrong":0,"flip_count":0,"write_count":1},"ios_b":{"seen":2,"correct":2,"wrong":0,"flip_count":2,"write_count":0},"legacy":{"seen":4,"correct":3,"wrong":1,"flip_count":2,"write_count":0},"0_planned":{"seen":3,"correct":2,"wrong":1,"flip_count":1,"write_count":1}},"updated_at":1798540000500}},
  {"local":{"seen":2,"correct":2,"wrong":0,"flip_count":0,"write_count":0,"level":"familiar","interval_days":1,"max_interval_days":1,"next_review_date":"2026-12-28","last_review_date":"2026-12-28","difficulty":"medium","last_action":"retry","device_counters":{},"updated_at":1798540000500},"remote":{"seen":5,"correct":3,"wrong":2,"flip_count":2,"write_count":1,"level":"familiar","interval_days":0,"max_interval_days":0,"next_review_date":"2026-12-28","last_review_date":"2026-12-28","difficulty":"medium","last_action":"easy","device_counters":{"web_a":{"seen":5,"correct":3,"wrong":2,"flip_count":2,"write_count":1}},"updated_at":0},"result":{"seen":7,"correct":5,"wrong":2,"level":"familiar","interval_days":1,"max_interval_days":1,"next_review_date":"2026-12-28","difficulty":"medium","last_review_date":"2026-12-28","last_action":"retry","flip_count":2,"write_count":1,"device_counters":{"legacy":{"seen":2,"correct":2,"wrong":0,"flip_count":0,"write_count":0},"web_a":{"seen":5,"correct":3,"wrong":2,"flip_count":2,"write_count":1}},"updated_at":1798540000500}},
  {"local":{"seen":5,"correct":2,"wrong":3,"flip_count":2,"write_count":1,"level":"mastered","interval_days":40,"max_interval_days":40,"next_review_date":"2027-01-08","last_review_date":"2026-12-20","difficulty":"easy","last_action":"hard","device_counters":{"web_a":{"seen":1,"correct":0,"wrong":1,"flip_count":2,"write_count":0},"legacy":{"seen":4,"correct":2,"wrong":2,"flip_count":0,"write_count":1}},"updated_at":1798540000000},"remote":{"seen":8,"correct":4,"wrong":4,"flip_count":3,"write_count":0,"level":"mastered","interval_days":40,"max_interval_days":52,"next_review_date":"","last_review_date":"2026-12-28","difficulty":"medium","last_action":"hard","device_counters":{"ios_b":{"seen":4,"correct":2,"wrong":2,"flip_count":1,"write_count":0},"legacy":{"seen":2,"correct":0,"wrong":2,"flip_count":2,"write_count":0}},"updated_at":1798540000000},"result":{"seen":9,"correct":4,"wrong":5,"level":"mastered","interval_days":40,"max_interval_days":52,"next_review_date":"2027-01-08","difficulty":"medium","last_review_date":"2026-12-28","last_action":"hard","flip_count":5,"write_count":1,"device_counters":{"web_a":{"seen":1,"correct":0,"wrong":1,"flip_count":2,"write_count":0},"legacy":{"seen":4,"correct":2,"wrong":2,"flip_count":2,"write_count":1},"ios_b":{"seen":4,"correct":2,"wrong":2,"flip_count":1,"write_count":0}},"updated_at":1798540000000}},
  {"local":{"seen":10,"correct":7,"wrong":3,"flip_count":5,"write_count":2,"level":"familiar","interval_days":0,"max_interval_days":0,"next_review_date":"2027-01-08","last_review_date":"2026-12-28","difficulty":"hard","last_action":"good","device_counters":{"web_a":{"seen":1,"correct":1,"wrong":0,"flip_count":1,"write_count":1},"ios_b":{"seen":2,"correct":1,"wrong":1,"flip_count":2,"write_count":0},"0_planned":{"seen":1,"correct":1,"wrong":0,"flip_count":0,"write_count":1},"legacy":{"seen":4,"correct":2,"wrong":2,"flip_count":2,"write_count":0}},"updated_at":0},"remote":{"seen":5,"correct":4,"wrong":1,"flip_count":1,"write_count":1,"level":"familiar","interval_days":0,"max_interval_days":0,"next_review_date":"2027-01-08","last_review_date":"2026-12-20","difficulty":"hard","last_action":"hard","device_counters":{"0_planned":{"seen":3,"correct":2,"wrong":1,"flip_count":1,"write_count":1}},"updated_at":0},"result":{"seen":12,"correct":8,"wrong":4,"level":"familiar","interval_days":0,"max_interval_days":0,"next_review_date":"2027-01-08","difficulty":"hard","last_review_date":"2026-12-28","last_action":"good","flip_count":6,"write_count":2,"device_counters":{"web_a":{"seen":1,"correct":1,"wrong":0,"flip_count":1,"write_count":1},"ios_b":{"seen":2,"correct":1,"wrong":1,"flip_count":2,"write_count":0},"0_planned":{"seen":3,"correct":2,"wrong":1,"flip_count":1,"write_count":1},"legacy":{"seen":6,"correct":4,"wrong":2,"flip_count":2,"write_count":0}},"updated_at":0}},
  {"local":{"seen":10,"correct":6,"wrong":4,"flip_count":6,"write_count":1,"level":"familiar","interval_days":0,"max_interval_days":0,"next_review_date":"2026-12-28","last_review_date":"2026-12-28","difficulty":"hard","last_action":"retry","device_counters":{"web_a":{"seen":1,"correct":1,"wrong":0,"flip_count":2,"write_count":1},"ios_b":{"seen":5,"correct":3,"wrong":2,"flip_count":2,"write_count":0},"0_planned":{"seen":4,"correct":2,"wrong":2,"flip_count":2,"write_count":0}},"updated_at":0},"remote":{"seen":7,"correct":5,"wrong":2,"flip_count":3,"write_count":0,"level":"mastered","interval_days":40,"max_interval_days":40,"next_review_date":"","last_review_date":"2026-12-28","difficulty":"easy","last_action":"hard","device_counters":{"ios_b":{"seen":1,"correct":0,"wrong":1,"flip_count":2,"write_count":0},"0_planned":{"seen":4,"correct":3,"wrong":1,"flip_count":1,"write_count":0}},"updated_at":1798540000000},"result":{"seen":13,"correct":9,"wrong":4,"level":"mastered","interval_days":40,"max_interval_days":40,"next_review_date":"2026-12-28","difficulty":"easy","last_review_date":"2026-12-28","last_action":"hard","flip_count":6,"write_count":1,"device_counters":{"web_a":{"seen":1,"correct":1,"wrong":0,"flip_count":2,"write_count":1},"ios_b":{"seen":5,"correct":3,"wrong":2,"flip_count":2,"write_count":0},"0_planned":{"seen":4,"correct":3,"wrong":2,"flip_count":2,"write_count":0},"legacy":{"seen":2,"correct":2,"wrong":0,"flip_count":0,"write_count":0}},"updated_at":1798540000000}},
  {"local":{"seen":3,"correct":2,"wrong":1,"flip_count":2,"write_count":0,"level":"familiar","interval_days":2,"max_interval_days":2,"next_review_date":"2026-12-28","last_review_date":"2026-12-28","difficulty":"easy","last_action":"hard","device_counters":{"legacy":{"seen":3,"correct":2,"wrong":1,"flip_count":2,"write_count":0}},"updated_at":1798540000500},"remote":{"seen":7,"correct":5,"wrong":2,"flip_count":3,"write_count":1,"level":"mastered","interval_days":14,"max_interval_days":14,"next_review_date":"2027-01-08","last_review_date":"2026-12-28","difficulty":"hard","last_action":"","device_counters":{"web_a":{"seen":4,"correct":3,"wrong":1,"flip_count":2,"write_count":1},"ios_b":{"seen":3,"correct":2,"wrong":1,"flip_count":1,"write_count":0}},"updated_at":1798540000500},"result":{"seen":10,"correct":7,"wrong":3,"level":"mastered","interval_days":14,"max_interval_days":14,"next_review_date":"2027-01-08","difficulty":"hard","last_review_date":"2026-12-28","last_action":"","flip_count":5,"write_count":1,"device_counters":{"legacy":{"seen":3,"correct":2,"wrong":1,"flip_count":2,"write_count":0},"web_a":{"seen":4,"correct":3,"wrong":1,"flip_count":2,"write_count":1},"ios_b":{"seen":3,"correct":2,"wrong":1,"flip_count":1,"write_count":0}},"updated_at":1798540000500}},
  {"local":{"seen":8,"correct":5,"wrong":3,"flip_count":2,"write_count":1,"level":"familiar","interval_days":1,"max_interval_days":13,"next_review_date":"2026-12-28","last_review_date":"2026-12-28","difficulty":"hard","last_action":"easy","device_counters":{"0_planned":{"seen":4,"correct":3,"wrong":1,"flip_count":0,"write_count":0},"legacy":{"seen":4,"correct":2,"wrong":2,"flip_count":2,"write_count":1}},"updated_at":1798540000000},"remote":{"seen":7,"correct":4,"wrong":3,"flip_count":1,"write_count":2,"level":"mastered","interval_days":14,"max_interval_days":14,"next_review_date":"2027-01-08","last_review_date":"2026-12-28","difficulty":"easy","last_action":"hard","device_counters":{"web_a":{"seen":3,"correct":1,"wrong":2,"flip_count":1,"write_count":1},"0_planned":{"seen":2,"correct":1,"wrong":1,"flip_count":0,"write_count":1}},"updated_at":1798540000500},"result":{"seen":11,"correct":6,"wrong":5,"level":"mastered","interval_days":14,"max_interval_days":14,"next_review_date":"2027-01-08","difficulty":"easy","last_review_date":"2026-12-28","last_action":"hard","flip_count":3,"write_count":3,"device_counters":{"0_planned":{"seen":4,"correct":3,"wrong":1,"flip_count":0,"write_count":1},"legacy":{"seen":4,"correct":2,"wrong":2,"flip_count":2,"write_count":1},"web_a":{"seen":3,"correct":1,"wrong":2,"flip_count":1,"write_count":1}},"updated_at":1798540000500}},
  {"local":{"seen":2,"correct":2,"wrong":0,"flip_count":0,"write_count":0,"level":"mastered","interval_days":40,"max_interval_days":40,"next_review_date":"2026-12-28","last_review_date":"2026-12-28","difficulty":"hard","last_action":"retry","device_counters":{},"updated_at":0},"remote":{"seen":8,"correct":5,"wrong":3,"flip_count":2,"write_count":2,"level":"mastered","interval_days":14,"max_interval_days":14,"next_review_date":"2026-12-28","last_review_date":"2026-12-20","difficulty":"medium","last_action":"hard","device_counters":{"web_a":{"seen":2,"correct":0,"wrong":2,"flip_count":1,"write_count":1},"legacy":{"seen":4,"correct":3,"wrong":1,"flip_count":1,"write_count":1}},"updated_at":1798540000000},"result":{"seen":8,"correct":5,"wrong":3,"level":"mastered","interval_days":14,"max_interval_days":40,"next_review_date":"2026-12-28","difficulty":"medium","last_review_date":"2026-12-28","last_action":"hard","flip_count":2,"write_count":2,"device_counters":{"legacy":{"seen":6,"correct":5,"wrong":1,"flip_count":1,"write_count":1},"web_a":{"seen":2,"correct":0,"wrong":2,"flip_count":1,"write_count":1}},"updated_at":1798540000000}},
  {"local":{"seen":6,"correct":4,"wrong":2,"flip_count":0,"write_count":1,"level":"familiar","interval_days":2,"max_interval_days":14,"next_review_date":"2027-01-08","last_review_date":"2026-12-28","difficulty":"easy","last_action":"","device_counters":{"0_planned":{"seen":4,"correct":2,"wrong":2,"flip_count":0,"write_count":1}},"updated_at":1798540000000},"remote":{"seen":11,"correct":9,"wrong":2,"flip_count":4,"write_count":1,"level":"mastered","interval_days":40,"max_interval_days":52,"next_review_date":"2026-12-30","last_review_date":"2026-12-20","difficulty":"easy","last_action":"good","device_counters":{"web_a":{"seen":3,"correct":1,"wrong":2,"flip_count":2,"write_count":1},"ios_b":{"seen":3,"correct":3,"wrong":0,"flip_count":2,"write_count":0},"legacy":{"seen":3,"correct":3,"wrong":0,"flip_count":0,"write_count":0}},"updated_at":1798540000000},"result":{"seen":15,"correct":11,"wrong":4,"level":"familiar","interval_days":2,"max_interval_days":52,"next_review_date":"2027-01-08","difficulty":"easy","last_review_date":"2026-12-28","last_action":"","flip_count":4,"write_count":2,"device_counters":{"0_planned":{"seen":4,"correct":2,"wrong":2,"flip_count":0,"write_count":1},"legacy":{"seen":5,"correct":5,"wrong":0,"flip_count":0,"write_count":0},"web_a":{"seen":3,"correct":1,"wrong":2,"flip_count":2,"write_count":1},"ios_b":{"seen":3,"correct":3,"wrong":0,"flip_count":2,"write_count":0}},"updated_at":1798540000000}},
  {"local":{"seen":0,"correct":0,"wrong":0,"flip_count":0,"write_count":0,"level":"familiar","interval_days":0,"max_interval_days":0,"next_review_date":"2027-01-08","last_review_date":"2026-12-28","difficulty":"hard","last_action":"easy","device_counters":{},"updated_at":1798540000000},"remote":{"seen":8,"correct":5,"wrong":3,"flip_count":5,"write_count":1,"level":"familiar","interval_days":0,"max_interval_days":0,"next_review_date":"2026-12-28","last_review_date":"2026-12-28","difficulty":"medium","last_action":"hard","device_counters":{"web_a":{"seen":2,"correct":1,"wrong":1,"flip_count":2,"write_count":1},"ios_b":{"seen":3,"correct":2,"wrong":1,"flip_count":2,"write_count":0},"legacy":{"seen":3,"correct":2,"wrong":1,"flip_count":1,"write_count":0}},"updated_at":1798540000000},"result":{"seen":8,"correct":5,"wrong":3,"level":"familiar","interval_days":0,"max_interval_days":0,"next_review_date":"2026-12-28","difficulty":"medium","last_review_date":"2026-12-28","last_action":"hard","flip_count":5,"write_count":1,"device_counters":{"web_a":{"seen":2,"correct":1,"wrong":1,"flip_count":2,"write_count":1},"ios_b":{"seen":3,"correct":2,"wrong":1,"flip_count":2,"write_count":0},"legacy":{"seen":3,"correct":2,"wrong":1,"flip_count":1,"write_count":0}},"updated_at":1798540000000}},
  {"local":{"seen":3,"correct":3,"wrong":0,"flip_count":2,"write_count":0,"level":"mastered","interval_days":40,"max_interval_days":52,"next_review_date":"2026-12-28","last_review_date":"2026-12-28","difficulty":"easy","last_action":"easy","device_counters":{"legacy":{"seen":3,"correct":3,"wrong":0,"flip_count":2,"write_count":0}},"updated_at":0},"remote":{"seen":3,"correct":3,"wrong":0,"flip_count":2,"write_count":1,"level":"familiar","interval_days":2,"max_interval_days":2,"next_review_date":"","last_review_date":"2026-12-28","difficulty":"hard","last_action":"good","device_counters":{"0_planned":{"seen":3,"correct":3,"wrong":0,"flip_count":2,"write_count":1}},"updated_at":1798540000500},"result":{"seen":6,"correct":6,"wrong":0,"level":"familiar","interval_days":2,"max_interval_days":52,"next_review_date":"2026-12-28","difficulty":"hard","last_review_date":"2026-12-28","last_action":"good","flip_count":4,"write_count":1,"device_counters":{"legacy":{"seen":3,"correct":3,"wrong":0,"flip_count":2,"write_count":0},"0_planned":{"seen":3,"correct":3,"wrong":0,"flip_count":2,"write_count":1}},"updated_at":1798540000500}}
],
"streakAnswers": [
  {"start":{},"result":{"current_streak":2,"last_study_date":"2026-12-30","daily_progress_date":"2026-12-30","daily_progress_count":1,"daily_progress_by_device":{"2026-12-29":{"ios_b":2},"2026-12-30":{"ios_b":1}}}},
  {"start":{"last_study_date":"2026-12-28","current_streak":4,"daily_progress_date":"2026-12-28","daily_progress_count":9},"result":{"last_study_date":"2026-12-30","current_streak":6,"daily_progress_date":"2026-12-30","daily_progress_count":1,"daily_progress_by_device":{"2026-12-29":{"ios_b":2},"2026-12-30":{"ios_b":1}}}},
  {"start":{"last_study_date":"2026-12-29","current_streak":2,"daily_progress_date":"2026-12-29","daily_progress_count":5,"daily_progress_by_device":{"2026-12-29":{"web_a":3},"2026-12-27":{"web_a":8,"ios_b":1}}},"result":{"last_study_date":"2026-12-30","current_streak":3,"daily_progress_date":"2026-12-30","daily_progress_count":1,"daily_progress_by_device":{"2026-12-29":{"web_a":3,"legacy":2,"ios_b":2},"2026-12-27":{"web_a":8,"ios_b":1},"2026-12-30":{"ios_b":1}}}},
  {"start":{"last_study_date":"2026-12-20","current_streak":30,"daily_progress_date":"2026-12-20","daily_progress_count":2,"daily_progress_by_device":{"2026-12-20":{"ios_b":2}}},"result":{"last_study_date":"2026-12-30","current_streak":2,"daily_progress_date":"2026-12-30","daily_progress_count":1,"daily_progress_by_device":{"2026-12-20":{"ios_b":2},"2026-12-29":{"ios_b":2},"2026-12-30":{"ios_b":1}}}}
],
"streakMerges": [
  {"local":{},"remote":{"last_study_date":"2026-12-28","current_streak":4,"daily_progress_date":"2026-12-28","daily_progress_count":9},"result":{"last_study_date":"2026-12-28","current_streak":4,"daily_progress_date":"2026-12-28","daily_progress_count":9,"daily_progress_by_device":{"2026-12-28":{"legacy":9}}}},
  {"local":{},"remote":{"last_study_date":"2026-12-29","current_streak":2,"daily_progress_date":"2026-12-29","daily_progress_count":5,"daily_progress_by_device":{"2026-12-29":{"web_a":3},"2026-12-27":{"web_a":8,"ios_b":1}}},"result":{"last_study_date":"2026-12-29","current_streak":2,"daily_progress_date":"2026-12-29","daily_progress_count":5,"daily_progress_by_device":{"2026-12-29":{"web_a":3,"legacy":2},"2026-12-27":{"web_a":8,"ios_b":1}}}},
  {"local":{},"remote":{"last_study_date":"2026-12-20","current_streak":30,"daily_progress_date":"2026-12-20","daily_progress_count":2,"daily_progress_by_device":{"2026-12-20":{"ios_b":2}}},"result":{"last_study_date":"2026-12-20","current_streak":30,"daily_progress_date":"2026-12-20","daily_progress_count":2,"daily_progress_by_device":{"2026-12-20":{"ios_b":2}}}},
  {"local":{"last_study_date":"2026-12-28","current_streak":4,"daily_progress_date":"2026-12-28","daily_progress_count":9},"remote":{},"result":{"last_study_date":"2026-12-28","current_streak":4,"daily_progress_date":"2026-12-28","daily_progress_count":9,"daily_progress_by_device":{"2026-12-28":{"legacy":9}}}},
  {"local":{"last_study_date":"2026-12-28","current_streak":4,"daily_progress_date":"2026-12-28","daily_progress_count":9},"remote":{"last_study_date":"2026-12-29","current_streak":2,"daily_progress_date":"2026-12-29","daily_progress_count":5,"daily_progress_by_device":{"2026-12-29":{"web_a":3},"2026-12-27":{"web_a":8,"ios_b":1}}},"result":{"last_study_date":"2026-12-29","current_streak":2,"daily_progress_date":"2026-12-29","daily_progress_count":5,"daily_progress_by_device":{"2026-12-28":{"legacy":9},"2026-12-29":{"web_a":3,"legacy":2},"2026-12-27":{"web_a":8,"ios_b":1}}}},
  {"local":{"last_study_date":"2026-12-28","current_streak":4,"daily_progress_date":"2026-12-28","daily_progress_count":9},"remote":{"last_study_date":"2026-12-20","current_streak":30,"daily_progress_date":"2026-12-20","daily_progress_count":2,"daily_progress_by_device":{"2026-12-20":{"ios_b":2}}},"result":{"last_study_date":"2026-12-28","current_streak":4,"daily_progress_date":"2026-12-28","daily_progress_count":9,"daily_progress_by_device":{"2026-12-28":{"legacy":9},"2026-12-20":{"ios_b":2}}}},
  {"local":{"last_study_date":"2026-12-29","current_streak":2,"daily_progress_date":"2026-12-29","daily_progress_count":5,"daily_progress_by_device":{"2026-12-29":{"web_a":3},"2026-12-27":{"web_a":8,"ios_b":1}}},"remote":{},"result":{"last_study_date":"2026-12-29","current_streak":2,"daily_progress_date":"2026-12-29","daily_progress_count":5,"daily_progress_by_device":{"2026-12-29":{"web_a":3,"legacy":2},"2026-12-27":{"web_a":8,"ios_b":1}}}},
  {"local":{"last_study_date":"2026-12-29","current_streak":2,"daily_progress_date":"2026-12-29","daily_progress_count":5,"daily_progress_by_device":{"2026-12-29":{"web_a":3},"2026-12-27":{"web_a":8,"ios_b":1}}},"remote":{"last_study_date":"2026-12-28","current_streak":4,"daily_progress_date":"2026-12-28","daily_progress_count":9},"result":{"last_study_date":"2026-12-29","current_streak":2,"daily_progress_date":"2026-12-29","daily_progress_count":5,"daily_progress_by_device":{"2026-12-29":{"web_a":3,"legacy":2},"2026-12-27":{"web_a":8,"ios_b":1},"2026-12-28":{"legacy":9}}}},
  {"local":{"last_study_date":"2026-12-20","current_streak":30,"daily_progress_date":"2026-12-20","daily_progress_count":2,"daily_progress_by_device":{"2026-12-20":{"ios_b":2}}},"remote":{},"result":{"last_study_date":"2026-12-20","current_streak":30,"daily_progress_date":"2026-12-20","daily_progress_count":2,"daily_progress_by_device":{"2026-12-20":{"ios_b":2}}}},
  {"local":{"last_study_date":"2026-12-20","current_streak":30,"daily_progress_date":"2026-12-20","daily_progress_count":2,"daily_progress_by_device":{"2026-12-20":{"ios_b":2}}},"remote":{"last_study_date":"2026-12-28","current_streak":4,"daily_progress_date":"2026-12-28","daily_progress_count":9},"result":{"last_study_date":"2026-12-28","current_streak":4,"daily_progress_date":"2026-12-28","daily_progress_count":9,"daily_progress_by_device":{"2026-12-20":{"ios_b":2},"2026-12-28":{"legacy":9}}}}
],
"cards": {"today":"2026-12-29","state":{"fc_0":{"flip_count":2,"level":"familiar","next_review_date":"2027-01-08"},"fc_1":{"seen":6,"correct":6,"wrong":0,"level":"mastered","interval_days":30,"max_interval_days":30,"last_action":"good","next_review_date":"2027-01-20","last_review_date":"2026-12-21"},"fc_2":{"seen":3,"correct":2,"wrong":1,"flip_count":1,"write_count":0,"level":"familiar","interval_days":9,"max_interval_days":21,"next_review_date":"2027-01-08","last_review_date":"2026-12-28","difficulty":"medium","last_action":"hard","device_counters":{"ios_b":{"seen":3,"correct":2,"wrong":1,"flip_count":1,"write_count":0}},"updated_at":0},"fc_3":{"seen":0,"correct":0,"wrong":0,"flip_count":0,"write_count":0,"level":"familiar","interval_days":9,"max_interval_days":9,"next_review_date":"2026-12-30","last_review_date":"2026-12-20","difficulty":"hard","last_action":"hard","device_counters":{},"updated_at":0},"fc_5":{"seen":2,"correct":2,"wrong":0,"flip_count":0,"write_count":0,"level":"familiar","interval_days":9,"max_interval_days":21,"next_review_date":"","last_review_date":"2026-12-28","difficulty":"hard","last_action":"easy","device_counters":{},"updated_at":0},"fc_6":{"seen":9,"correct":6,"wrong":3,"flip_count":1,"write_count":3,"level":"familiar","interval_days":1,"max_interval_days":13,"next_review_date":"2027-01-08","last_review_date":"2026-12-28","difficulty":"hard","last_action":"hard","device_counters":{"web_a":{"seen":4,"correct":2,"wrong":2,"flip_count":1,"write_count":1},"0_planned":{"seen":0,"correct":0,"wrong":0,"flip_count":0,"write_count":1},"legacy":{"seen":3,"correct":2,"wrong":1,"flip_count":0,"write_count":1}},"updated_at":0},"fc_7":{"seen":10,"correct":7,"wrong":3,"flip_count":4,"write_count":2,"level":"familiar","interval_days":4,"max_interval_days":4,"next_review_date":"2026-12-28","last_review_date":"2026-12-28","difficulty":"medium","last_action":"","device_counters":{"web_a":{"seen":3,"correct":2,"wrong":1,"flip_count":2,"write_count":1},"0_planned":{"seen":5,"correct":3,"wrong":2,"flip_count":2,"write_count":1}},"updated_at":0},"fc_8":{"seen":4,"correct":3,"wrong":1,"flip_count":1,"write_count":0,"level":"familiar","interval_days":4,"max_interval_days":16,"next_review_date":"","last_review_date":"2026-12-20","difficulty":"easy","last_action":"easy","device_counters":{"web_a":{"seen":4,"correct":3,"wrong":1,"flip_count":1,"write_count":0}},"updated_at":0},"fc_10":{"seen":0,"correct":0,"wrong":0,"flip_count":0,"write_count":0,"level":"familiar","interval_days":9,"max_interval_days":9,"next_review_date":"2027-01-08","last_review_date":"2026-12-28","difficulty":"medium","last_action":"","device_counters":{},"updated_at":1798540000500},"fc_11":{"seen":4,"correct":3,"wrong":1,"flip_count":1,"write_count":1,"level":"mastered","interval_days":14,"max_interval_days":14,"next_review_date":"2026-12-28","last_review_date":"2026-12-28","difficulty":"easy","last_action":"hard","device_counters":{"ios_b":{"seen":4,"correct":3,"wrong":1,"flip_count":1,"write_count":1}},"updated_at":0},"fc_12":{"seen":9,"correct":6,"wrong":3,"flip_count":4,"write_count":0,"level":"familiar","interval_days":4,"max_interval_days":4,"next_review_date":"2027-01-08","last_review_date":"2026-12-28","difficulty":"hard","last_action":"easy","device_counters":{"web_a":{"seen":2,"correct":1,"wrong":1,"flip_count":2,"write_count":0},"ios_b":{"seen":5,"correct":3,"wrong":2,"flip_count":2,"write_count":0}},"updated_at":0},"fc_13":{"seen":9,"correct":6,"wrong":3,"flip_count":0,"write_count":2,"level":"familiar","interval_days":2,"max_interval_days":14,"next_review_date":"2026-12-30","last_review_date":"2026-12-28","difficulty":"hard","last_action":"good","device_counters":{"ios_b":{"seen":2,"correct":2,"wrong":0,"flip_count":0,"write_count":0},"0_planned":{"seen":3,"correct":2,"wrong":1,"flip_count":0,"write_count":1},"legacy":{"seen":4,"correct":2,"wrong":2,"flip_count":0,"write_count":1}},"updated_at":1798540000000},"q_0":{"seen":2,"correct":2,"wrong":0,"flip_count":1,"write_count":2,"level":"mastered","interval_days":14,"max_interval_days":14,"next_review_date":"2026-12-28","last_review_date":"2026-12-20","difficulty":"medium","last_action":"good","device_counters":{"web_a":{"seen":0,"correct":0,"wrong":0,"flip_count":0,"write_count":1},"0_planned":{"seen":2,"correct":2,"wrong":0,"flip_count":1,"write_count":1}},"updated_at":0}},"due":4,"statuses":{"fc_0":"viewed","fc_1":"mastered","fc_2":"remaster","fc_3":"hard","fc_4":"new","fc_5":"remaster","fc_6":"hard","fc_7":"familiar","fc_8":"remaster","fc_9":"new","fc_10":"familiar","fc_11":"remaster","fc_12":"hard","fc_13":"remaster"},"orders":[{"name":"balanced","slots":["new","familiar","retry","hard","remaster"],"seed":3,"order":[9,7,3,2,4,6,8,5,11,13,12,10,0,1]},{"name":"random","slots":["random","random","random","random","random"],"seed":4,"order":[8,12,11,2,3,4,5,10,7,1,9,13,6,0]},{"name":"lastMinute","slots":["remaster","hard","familiar","retry","familiar"],"seed":5,"order":[8,13,7,5,6,2,11,12,3,9,4,10,0,1]},{"name":"fixMistakes","slots":["retry","hard","retry","remaster","familiar"],"seed":6,"order":[13,5,7,6,2,12,8,11,3,9,4,10,0,1]},{"name":"hardFirst","slots":["hard","retry","hard","remaster","familiar"],"seed":7,"order":[2,5,8,7,12,11,13,3,6,9,4,0,10,1]},{"name":"custom","slots":["new","random","retry","random","hard"],"seed":8,"order":[9,7,12,11,4,6,2,3,13,5,8,1,0,10]}]},
"answers": [["The dorsal horn","dorsal horn",0,"the dorsal horn",false],["The dorsal horn","dorsal horn",1,"The dorsal horn",false],["The dorsal horn","dorsal horn",2,"dorsal horn",true],["The dorsal horn","dorsal horn",3,"the dorsal horn",false],["The dorsal horn","dorsal horn",4,"the dorsal horn",false],["The dorsal horn","dorsal horn",5,"dorsal horn",true],["  Dorsal   Horn ","dorsal horn",0,"dorsal horn",true],["  Dorsal   Horn ","dorsal horn",1,"Dorsal Horn",false],["  Dorsal   Horn ","dorsal horn",2,"dorsal horn",true],["  Dorsal   Horn ","dorsal horn",3,"dorsal horn",true],["  Dorsal   Horn ","dorsal horn",4,"dorsal horn",true],["  Dorsal   Horn ","dorsal horn",5,"dorsal horn",true],["A-delta fibres (fast)","a-delta fibres",0,"a-delta fibres (fast)",false],["A-delta fibres (fast)","a-delta fibres",1,"A-delta fibres (fast)",false],["A-delta fibres (fast)","a-delta fibres",2,"-delta fibres (fast)",false],["A-delta fibres (fast)","a-delta fibres",3,"a-delta fibres",true],["A-delta fibres (fast)","a-delta fibres",4,"a-delta fibres (fast)",false],["A-delta fibres (fast)","a-delta fibres",5,"-delta fibres",true],["brain; spinal cord","brain spinal cord",0,"brain; spinal cord",false],["brain; spinal cord","brain spinal cord",1,"brain; spinal cord",false],["brain; spinal cord","brain spinal cord",2,"brain; spinal cord",false],["brain; spinal cord","brain spinal cord",3,"brain; spinal cord",false],["brain; spinal cord","brain spinal cord",4,"brain spinal cord",true],["brain; spinal cord","brain spinal cord",5,"brain spinal cord",true],["Theory of an answer","theory of answer",0,"theory of an answer",false],["Theory of an answer","theory of answer",1,"Theory of an answer",false],["Theory of an answer","theory of answer",2,"theory of answer",true],["Theory of an answer","theory of answer",3,"theory of an answer",false],["Theory of an answer","theory of answer",4,"theory of an answer",false],["Theory of an answer","theory of answer",5,"theory of answer",true],["C [slow]","c",0,"c [slow]",false],["C [slow]","c",1,"C [slow]",false],["C [slow]","c",2,"c [slow]",false],["C [slow]","c",3,"c",true],["C [slow]","c",4,"c [slow]",false],["C [slow]","c",5,"c",true],["pain","Pain.",0,"pain",false],["pain","Pain.",1,"pain",false],["pain","Pain.",2,"pain",false],["pain","Pain.",3,"pain",false],["pain","Pain.",4,"pain",false],["pain","Pain.",5,"pain",false],["and/or","andor",0,"and/or",false],["and/or","andor",1,"and/or",false],["and/or","andor",2,"and/or",false],["and/or","andor",3,"and/or",false],["and/or","andor",4,"andor",true],["and/or","andor",5,"andor",true],["","(empty)",0,"",false],["","(empty)",1,"",false],["","(empty)",2,"",false],["","(empty)",3,"",true],["","(empty)",4,"",false],["","(empty)",5,"",true]],
"runs": [
  {"run":{},"onBreak":false,"remaining":2700,"phase":1500,"pending":["fc_0","fc_3","q_1","notes"],"canFinish":false},
  {"run":{"slot_seconds":1400,"active_seconds":1400,"answers":{"fc_0":{"type":"fc","correct":true}}},"onBreak":false,"remaining":1300,"phase":100,"pending":["fc_3","q_1","notes"],"canFinish":false},
  {"run":{"slot_seconds":1600,"active_seconds":1500,"notes_seconds":60},"onBreak":true,"remaining":1100,"phase":200,"pending":["fc_0","fc_3","q_1","notes"],"canFinish":false},
  {"run":{"slot_seconds":1900,"active_seconds":1600,"answers":{"fc_0":{"type":"fc","correct":false},"fc_3":{"type":"fc","correct":true},"q_1":{"type":"q","correct":false}},"retry_done":["q_1"],"notes_seconds":300},"onBreak":false,"remaining":800,"phase":800,"pending":["fc_0:retry"],"canFinish":false},
  {"run":{"slot_seconds":2700,"active_seconds":2400,"answers":{"fc_0":{"type":"fc","correct":false}}},"onBreak":false,"remaining":0,"phase":0,"pending":["fc_3","q_1","notes","fc_0:retry"],"canFinish":true},
  {"run":{"slot_seconds":2700,"active_seconds":2300,"answers":{"fc_0":{"type":"fc","correct":false}}},"onBreak":false,"remaining":0,"phase":0,"pending":["fc_3","q_1","notes","fc_0:retry"],"canFinish":false},
  {"run":{"slot_seconds":3000,"active_seconds":2700,"timer_mode":"countdown"},"onBreak":false,"remaining":0,"phase":0,"pending":["fc_0","fc_3","q_1","notes"],"canFinish":false},
  {"run":{"slot_seconds":300,"active_seconds":300,"retired_answers":[{"type":"fc","correct":true}],"queue":[{"id":"notes","type":"notes","index":0,"seconds":300}],"notes_seconds":300},"onBreak":false,"remaining":2400,"phase":1200,"pending":[],"canFinish":true}
],
"focus": [["countdown",0,2700,0],["countdown",1499,2700,1499],["countdown",1500,2700,1500],["countdown",1799,2700,1799],["countdown",1800,2700,1800],["countdown",1801,2700,1801],["countdown",2699,2700,2699],["countdown",2700,2700,2700],["countdown",3200,2700,3200],["countdown",5400,2700,5400],["pomodoro",0,2700,0],["pomodoro",1499,2700,1499],["pomodoro",1500,2700,1500],["pomodoro",1799,2700,1500],["pomodoro",1800,2700,1500],["pomodoro",1801,2700,1501],["pomodoro",2699,2700,2399],["pomodoro",2700,2700,2400],["pomodoro",3200,2700,2900],["pomodoro",5400,2700,5100]],
"checkpoints": [
  {"local":{"slot_seconds":77,"checkpoint_revision":3},"usesLocal":true},
  {"local":{"slot_seconds":77,"checkpoint_revision":1},"usesLocal":false},
  {"local":{"slot_seconds":77},"usesLocal":false},
  {"local":{"slot_seconds":77,"pending_reviews":[{"id":"fc_0","action":"good","key":"fc_0:first"}]},"usesLocal":true},
  {"local":{"generation":1,"slot_seconds":77,"checkpoint_revision":5},"usesLocal":false},
  {"local":{"mode_generation":0,"slot_seconds":77,"checkpoint_revision":5},"usesLocal":false},
  {"local":{"study_mode":"test","slot_seconds":77,"checkpoint_revision":5},"usesLocal":false},
  {"local":{"content_fingerprint":"y","slot_seconds":77,"checkpoint_revision":5},"usesLocal":false}
],
"baseRun": {"activity_id":"run_1","pack_id":"p","plan_item_id":"s","generation":0,"mode_generation":1,"study_mode":"review","content_fingerprint":"x","queue":[{"id":"fc_0","type":"fc","index":0},{"id":"fc_3","type":"fc","index":3},{"id":"q_1","type":"q","index":1},{"id":"notes","type":"notes","index":0,"seconds":300}],"duration_seconds":2700,"timer_mode":"pomodoro","retry_done":[],"answers":{},"active_seconds":0,"slot_seconds":0,"notes_seconds":0,"checkpoint_revision":2},
"targets": [
  {"unmastered":10,"exam":"2027-01-19","days":21,"cards":1},
  {"unmastered":0,"exam":"2027-01-19","days":21,"cards":0},
  {"unmastered":38,"exam":"2027-01-02","days":4,"cards":10},
  {"unmastered":12,"exam":"2026-12-29","days":0,"cards":12},
  {"unmastered":12,"exam":"2026-12-01","days":-28,"cards":null}
]
}
"""#.utf8))
