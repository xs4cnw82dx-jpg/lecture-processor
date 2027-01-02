import Foundation
import Testing
@testable import LectureProcessor

struct FocusRunTests {
    private let start = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func countsFromDatesAndNotFromTicks() {
        let run = FocusRun(mode: .pomodoro, phase: .focus, planned: 3_600, at: start)
        #expect(run.display(at: start) == 3_600)
        #expect(run.display(at: start.addingTimeInterval(0.4)) == 3_600)
        #expect(run.display(at: start.addingTimeInterval(1_500)) == 2_100)
        #expect(run.endsAt == start.addingTimeInterval(3_600))
        // The phone was locked long past the end.
        #expect(run.elapsed(at: start.addingTimeInterval(9_000)) == 3_600)
        #expect(run.display(at: start.addingTimeInterval(9_000)) == 0)
    }

    @Test func pausesDoNotCount() {
        var run = FocusRun(mode: .pomodoro, phase: .focus, planned: 1_500, at: start)
        run.pause(at: start.addingTimeInterval(600))
        #expect(run.isPaused && run.endsAt == nil)
        #expect(run.display(at: start.addingTimeInterval(5_000)) == 900)
        run.resume(at: start.addingTimeInterval(1_000))
        run.resume(at: start.addingTimeInterval(1_200)) // A second tap changes nothing.
        #expect(run.endsAt == start.addingTimeInterval(1_900))
        #expect(run.elapsed(at: start.addingTimeInterval(1_100)) == 700)
    }

    @Test func stopwatchCountsUpAndSurvivesSaving() throws {
        var run = FocusRun(mode: .stopwatch, phase: .focus, planned: 0, at: start)
        run.pause(at: start.addingTimeInterval(61.8))
        let copy = try JSONDecoder().decode(FocusRun.self, from: JSONEncoder().encode(run))
        #expect(copy == run)
        #expect(copy.display(at: start.addingTimeInterval(900)) == 61)
        #expect(copy.endsAt == nil && copy.progress(at: start) == 0)
    }

    /// Paused in the evening and picked up in the morning: the time belongs to the evening.
    @Test func aPauseKeepsItsMoment() throws {
        var run = FocusRun(mode: .stopwatch, phase: .focus, planned: 0, at: start)
        #expect(run.lastMoment(at: start.addingTimeInterval(600)) == start.addingTimeInterval(600))
        run.pause(at: start.addingTimeInterval(600))
        run.pause(at: start.addingTimeInterval(900)) // Pausing twice changes nothing.
        #expect(run.lastMoment(at: start.addingTimeInterval(40_000)) == start.addingTimeInterval(600))
        // A file of an earlier version does not know the moment.
        let old = try JSONDecoder().decode(FocusRun.self, from: Data(#"{"mode":"stopwatch","phase":"focus","planned":0,"startedAt":0,"accumulated":60}"#.utf8))
        #expect(old.isPaused && old.lastMoment(at: start) == start)
    }

    @Test func aClockThatMovesBackGivesNoNegativeTime() {
        let run = FocusRun(mode: .stopwatch, phase: .focus, planned: 0, at: start)
        #expect(run.elapsed(at: start.addingTimeInterval(-300)) == 0)
    }

    @Test func longBreakComesAfterTheSetNumberOfRounds() {
        var cycle = FocusCycle(), phases: [FocusPhase] = []
        for _ in 0..<8 {
            phases.append(cycle.next)
            cycle.finish(cycle.next, roundsBeforeLongBreak: 3)
        }
        #expect(phases == [.focus, .shortBreak, .focus, .shortBreak, .focus, .longBreak, .focus, .shortBreak])
        #expect(cycle.rounds == 1)
    }

    @Test func settingsReadOlderFiles() throws {
        let settings = try JSONDecoder().decode(FocusSettings.self, from: Data(#"{"focusMinutes":25,"roundsBeforeLongBreak":0,"unknown":1}"#.utf8))
        #expect(settings.focusMinutes == 25 && settings.shortBreakMinutes == 5 && settings.roundsBeforeLongBreak == 1)
    }

    /// The timer takes the appointment that is going on, with the time that is left.
    @Test func followsTheCalendar() throws {
        let list = PlannerList(id: "a", name: "Werk", account: "", hex: 0, isWritable: true), now = Date(timeIntervalSince1970: 1_798_600_000)
        func item(_ title: String, _ from: Double, _ to: Double, kind: PlannerItem.Kind = .event, hasTime: Bool = true) -> PlannerItem {
            PlannerItem(id: title, sourceID: title, kind: kind, title: title, start: now.addingTimeInterval(from * 60), end: now.addingTimeInterval(to * 60), hasTime: hasTime, list: list)
        }
        let work = item("Werkblok", -120, 60), chapter = item("Hoofdstuk 3", -30, 45), later = item("Overleg", 8, 60), sleep = item("Slapen", -60, 480), whole = item("Vakantie", -600, 800, hasTime: false)
        let link = try #require(FocusLink.current([sleep, whole, work, chapter, later], now: now))
        #expect(link.title == "Hoofdstuk 3" && link.seconds(at: now) == 45 * 60)
        #expect(FocusLink.current([sleep, whole, item("Taak", -5, 30, kind: .task)], now: now) == nil)
        // Something that starts in a few minutes counts too, with its own length.
        #expect(FocusLink.current([later], now: now)?.seconds(at: now) == 3_120.0)
        #expect(FocusLink.current([item("Straks", 20, 60)], now: now) == nil && FocusLink.current([item("Bijna klaar", -60, 2)], now: now) == nil)
    }

    @Test func clockText() {
        #expect(FocusText.clock(3_600, hours: false) == "60:00")
        #expect(FocusText.clock(5_400, hours: false) == "90:00")
        #expect(FocusText.clock(3_994, hours: true) == "1:06:34")
        #expect(FocusText.clock(-3, hours: true) == "00:00")
    }
}

struct FocusStatisticsTests {
    private var statistics: FocusStatistics {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Europe/Amsterdam")!
        return FocusStatistics(calendar: calendar)
    }
    private func date(_ day: Int, _ hour: Int, _ minute: Int = 0, month: Int = 12) -> Date {
        statistics.calendar.date(from: DateComponents(year: 2026, month: month, day: day, hour: hour, minute: minute))!
    }
    private func record(_ start: Date, minutes: Double, pause: Double = 0, label: String = "focus") -> FocusRecord {
        FocusRecord(start: start, end: start.addingTimeInterval((minutes + pause) * 60), seconds: minutes * 60, source: .pomodoro, labelID: label)
    }
    private func day(_ date: Date) -> DateInterval { statistics.calendar.dateInterval(of: .day, for: date)! }

    @Test func splitsTimeAtMidnight() {
        let late = record(date(28, 23, 30), minutes: 60)
        #expect(abs(statistics.seconds([late], in: day(date(28, 12))) - 1_800) < 1)
        #expect(abs(statistics.seconds([late], in: day(date(29, 12))) - 1_800) < 1)
        #expect(statistics.seconds([late], in: day(date(30, 12))) == 0)
    }

    @Test func totalsStayTheSameInEveryUnit() {
        let long = record(date(28, 22, 10), minutes: 200, pause: 40)
        for unit in [Calendar.Component.hour, .day, .month] {
            #expect(abs(statistics.portions(long, by: unit).reduce(0) { $0 + $1.seconds } - 12_000) < 0.01)
        }
    }

    @Test func theNightTheClockChanges() {
        // On 25 October 2026 the clock goes back: 02:00–03:00 comes twice.
        let night = record(date(25, 1, 30, month: 10), minutes: 180)
        #expect(abs(statistics.portions(night, by: .hour).reduce(0) { $0 + $1.seconds } - 10_800) < 0.01)
        #expect(abs(statistics.seconds([night], in: day(date(25, 12, month: 10))) - 10_800) < 1)
    }

    @Test func labelsAreSortedByTime() {
        let rows = statistics.byLabel([record(date(28, 9), minutes: 25, label: "a"), record(date(28, 10), minutes: 60, label: "b"), record(date(28, 12), minutes: 25, label: "a"), record(date(20, 12), minutes: 500, label: "a")], in: day(date(28, 12)))
        #expect(rows.map(\.labelID) == ["b", "a"])
        #expect(rows.map(\.seconds) == [3_600, 3_000])
    }

    @Test func averagesCountWholeDays() {
        let week = statistics.calendar.dateInterval(of: .weekOfYear, for: date(16, 12))!
        // A week that is over has seven days, also in the week in which the clock changes.
        #expect(statistics.days(in: week, since: date(1, 9), now: date(28, 12)) == 7)
        #expect(statistics.days(in: statistics.calendar.dateInterval(of: .weekOfYear, for: date(22, 12, month: 10))!, since: date(1, 9, month: 9), now: date(28, 12)) == 7)
        // Not the days before the first record, or the ones that are still to come.
        #expect(statistics.days(in: week, since: week.start.addingTimeInterval(2 * 86_400 + 3_600), now: date(28, 12)) == 5)
        #expect(statistics.days(in: week, since: date(1, 9), now: week.start.addingTimeInterval(86_400 + 3_600)) == 2)
        #expect(statistics.days(in: week, since: nil, now: week.start.addingTimeInterval(3_600)) == 1)
    }

    @Test func streakMayMissToday() {
        let records = [26, 27, 28].map { record(date($0, 9), minutes: 25) }
        #expect(statistics.streak(records, today: date(29, 8)) == 3)
        #expect(statistics.streak(records, today: date(28, 22)) == 3)
        #expect(statistics.streak(records, today: date(30, 8)) == 0)
    }
}

/// The timer itself, without an account, so nothing is written.
@MainActor @Suite(.serialized) struct FocusStoreTests {
    private let evening = Calendar.current.date(bySettingHour: 21, minute: 0, second: 0, of: Date.now.addingTimeInterval(-3 * 86_400))!
    private func store() -> FocusStore {
        // No question about notifications over the other tests.
        UserDefaults.standard.register(defaults: ["LPAutoSignIn": true])
        let store = FocusStore()
        store.settings.focusMinutes = 25
        store.settings.shortBreakMinutes = 5
        return store
    }

    @Test func theRoundsOfYesterdayAreOver() {
        let store = store()
        store.start(at: evening)
        store.settle(at: evening.addingTimeInterval(1_500))
        #expect(store.run == nil && store.rounds.done == 1 && store.nextPhase == .shortBreak)
        // A short while later the break is still to come. After more than half an hour it is over.
        store.settle(at: evening.addingTimeInterval(1_500 + 900))
        #expect(store.nextPhase == .shortBreak)
        store.settle(at: evening.addingTimeInterval(1_500 + 300 + 1_801))
        #expect(store.nextPhase == .focus && store.rounds.done == 1)
        store.settle(at: evening.addingTimeInterval(12 * 3_600))
        #expect(store.nextPhase == .focus && store.rounds.done == 0 && store.records.count == 1)
    }

    /// Working past midnight is one evening.
    @Test func midnightDoesNotEndTheRounds() {
        let store = store(), late = evening.addingTimeInterval(2.5 * 3_600)
        store.start(at: late)
        store.settle(at: late.addingTimeInterval(1_500))
        store.settle(at: late.addingTimeInterval(1_500 + 400))
        #expect(store.rounds.done == 1 && store.nextPhase == .shortBreak)
    }

    @Test func aPauseOvernightCountsForTheEvening() throws {
        let store = store(), morning = evening.addingTimeInterval(12 * 3_600)
        store.start(at: evening)
        store.pause(at: evening.addingTimeInterval(600))
        #expect(store.today(at: evening.addingTimeInterval(900)) == 600 && store.today(at: morning) == 0)
        #expect(store.stop(at: morning))
        #expect(store.records.first?.end == evening.addingTimeInterval(600) && store.today(at: morning) == 0)
    }

    private func item(_ title: String, from: Double, to: Double) -> PlannerItem {
        PlannerItem(id: title, sourceID: title, kind: .event, title: title, start: evening.addingTimeInterval(from * 60), end: evening.addingTimeInterval(to * 60), hasTime: true, list: PlannerList(id: "a", name: "Work", account: "", hex: 0, isWritable: true))
    }
    /// The user took the lecture of later, or one of two at the same time. The calendar does not change that, also with following off.
    @Test func whatWasChosenFromTheCalendarStays() {
        let store = store(), now = item("Now", from: -30, to: 60), later = item("Later", from: 120, to: 240)
        for follows in [true, false] {
            store.settings.followsCalendar = follows
            store.follow(FocusLink(later))
            store.followCalendar([now, later], now: evening)
            #expect(store.subject == "Later" && store.nextSeconds(at: evening) == 7_200)
            // When it is over the calendar goes on.
            store.followCalendar([now, later], now: evening.addingTimeInterval(250 * 60))
            #expect(store.link == nil)
        }
    }
    /// Every Start button takes the appointment of this moment, also one outside the screen of the timer.
    @Test func startingTakesTheAppointmentOfNow() {
        let store = store()
        store.startNow([item("Lecture", from: -30, to: 90)], at: evening)
        #expect(store.run?.planned == 5_400 && store.title == "Lecture")
    }

    /// Another length than the time that is left, for the same appointment.
    @Test func theUsualLengthDoesNotForgetWhenTheAppointmentEnds() throws {
        let store = store()
        let list = PlannerList(id: "a", name: "Work", account: "", hex: 0, isWritable: true)
        let item = PlannerItem(id: "x", sourceID: "x", kind: .event, title: "Chapter 3", start: evening, end: evening.addingTimeInterval(3_600), hasTime: true, list: list)
        store.followCalendar([item], now: evening)
        #expect(store.subject == "Chapter 3" && store.nextSeconds(at: evening) == 3_600)
        store.dropLinkTime()
        #expect(store.subject == "Chapter 3" && store.nextSeconds(at: evening) == 1_500)
        // It is over, so the timer lets go of it.
        store.followCalendar([], now: evening.addingTimeInterval(3_700))
        #expect(store.link == nil && store.subject.isEmpty)
    }
}
