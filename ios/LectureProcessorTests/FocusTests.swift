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

    @Test func streakMayMissToday() {
        let records = [26, 27, 28].map { record(date($0, 9), minutes: 25) }
        #expect(statistics.streak(records, today: date(29, 8)) == 3)
        #expect(statistics.streak(records, today: date(28, 22)) == 3)
        #expect(statistics.streak(records, today: date(30, 8)) == 0)
    }
}
