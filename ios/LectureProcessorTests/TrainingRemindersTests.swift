import Foundation
import Testing
@testable import LectureProcessor

struct TrainingRemindersTests {
    /// Monday 4 January 2027 at noon.
    private let now = Calendar.current.date(from: DateComponents(year: 2027, month: 1, day: 4, hour: 12))!
    private func workout(_ date: String, status: String = "planned") -> WorkoutOccurrence { WorkoutOccurrence(["id": .string(date), "date": .string(date), "name": "Push A", "status": .string(status), "exercises": [["exercise_id": "a", "exercise_name": "Bench Press"]]]) }
    private func run(_ date: String, _ kind: RunKind, itemID: String? = nil) -> RunPlanItem { RunPlanItem(id: date, day: Format.day(date)!, kind: kind, km: 10, detail: "Rustig", paceFrom: 340, itemID: itemID) }
    private func times(_ items: [TrainingReminders.Item]) -> [String] { items.map { item in let parts = Calendar.current.dateComponents([.day, .hour, .minute], from: item.date); return "\(item.id.prefix(3)) \(parts.day!) \(String(format: "%02d:%02d", parts.hour!, parts.minute!))" } }

    @Test func warnsBeforeWorkoutsAndRuns() {
        var settings = TrainingReminders.Settings()
        settings.isOn = true
        let workouts = [workout("2027-01-04"), workout("2027-01-05", status: "completed"), workout("2027-01-09")], runs = [run("2027-01-05", .easy), run("2027-01-06", .tempo), run("2027-01-10", .long, itemID: "x")]
        // The run of Sunday is in the calendar, which warns by itself. The evening before stays.
        #expect(times(TrainingReminders.items(settings, workouts: workouts, runs: runs, now: now)) == ["gym 4 16:30", "run 5 07:00", "eve 5 20:30", "run 6 07:00", "eve 8 20:30", "gym 9 09:00", "eve 9 20:30"])
        // The same for a workout that is in the calendar.
        #expect(times(TrainingReminders.items(settings, workouts: workouts, runs: [], now: now, isInCalendar: { $0 == "gym-2027-01-09" })) == ["gym 4 16:30", "eve 8 20:30"])
        settings.forGym = false
        settings.eveningBefore = false
        settings.lead = 15
        #expect(times(TrainingReminders.items(settings, workouts: workouts, runs: runs, now: now)) == ["run 5 07:45", "run 6 07:45"])
    }

    /// The gym at five and a run at six in the evening: one notification the evening before says both.
    @Test func everyKindHasItsOwnTime() {
        let reminders = TrainingReminders()
        let before = reminders.settings
        defer { reminders.settings = before }
        RunImport.take(times: ["gym": "05:00", "gym_weekend": "05:00", "run": "18:00", "run_weekend": "18:00", "gym_lead": 30], into: reminders)
        let settings = reminders.settings
        #expect(settings.gym == 300 && settings.gymWeekend == 300 && settings.run == 1080 && settings.runWeekend == 1080 && settings.gymLead == 30 && settings.lead == 60 && reminders.knowsTimes)
        let items = TrainingReminders.items(settings, workouts: [workout("2027-01-06"), workout("2027-01-09")], runs: [run("2027-01-06", .tempo)], now: now)
        #expect(times(items) == ["eve 5 20:30", "gym 6 04:30", "run 6 17:00", "eve 8 20:30", "gym 9 04:30"])
        #expect(items[0].title.contains("Push A") && items[0].title.contains("05:00") && items[0].title.contains("18:00"))
        RunImport.take(times: ["gym": "soon", "run": "25:00"], into: reminders)
        #expect(reminders.settings == settings)
    }
    /// The workout was moved to seven in the evening in the calendar.
    @Test func theEveningBeforeNamesTheTimeOfTheCalendar() throws {
        var settings = TrainingReminders.Settings()
        settings.isOn = true
        let items = TrainingReminders.items(settings, workouts: [workout("2027-01-06")], runs: [], now: now, isInCalendar: { _ in true }, clock: { $0 == "gym-2027-01-06" ? 19 * 60 : nil })
        #expect(items.count == 1 && items.first?.title.contains("19:00") == true)
    }
    /// Nobody knows when a race starts until it is filled in, and it is not at the usual time.
    @Test func aRaceHasItsOwnTime() {
        var settings = TrainingReminders.Settings(), race = run("2027-01-10", .race)
        settings.forGym = false
        #expect(times(TrainingReminders.items(settings, workouts: [], runs: [race], now: now)) == ["eve 9 20:30"])
        race.clock = 600
        #expect(times(TrainingReminders.items(settings, workouts: [], runs: [race], now: now)) == ["eve 9 20:30", "run 10 09:00"])
    }
    @Test func settingsOfAnEarlierVersionStayReadable() throws {
        let old = try JSONDecoder().decode(TrainingReminders.Settings.self, from: Data(#"{"isOn":true,"forGym":true,"forRuns":false,"gym":400,"gymWeekend":500,"run":600,"runWeekend":700,"lead":15,"eveningBefore":false,"evening":1200}"#.utf8))
        #expect(old.isOn && !old.forRuns && old.gym == 400 && old.gymLead == 15 && old.gymEvening && !old.eveningBefore)
    }

    /// A barbell and a machine go on where the dumbbells at home stop.
    @Test func gymWeightsGoUpInSmallSteps() {
        #expect(WorkoutMath.nextLoad(60, in: WorkoutGymLoad.barbell.loads) == 62.5 && WorkoutMath.nextLoad(20, in: WorkoutGymLoad.dumbbells.loads) == 22 && WorkoutMath.nextLoad(45, in: WorkoutGymLoad.machine.loads) == 47.5)
        for load in WorkoutGymLoad.allCases { #expect(load.loads == load.loads.sorted() && Set(load.loads).count == load.loads.count) }
    }

    @Test func refusesAPlanThatDoesNotFit() {
        let good: JSONValue = ["start_monday": "2027-01-04", "exercises": [["id": "a", "name": "Bench Press"]], "routines": [["id": "r", "name": "Push", "exercises": [["exercise_id": "a"]]]], "plan": ["name": "Gym", "weeks": 13, "days": [["weekday": 1, "routine_id": "r"]]]]
        #expect(WorkoutPlanImport.isUsable(good) && WorkoutPlan(good.plan).days.count == 1)
        for (key, value) in ["plan": ["days": [["weekday": 1, "routine_id": "x"]]], "exercises": [], "start_monday": "soon"] as [String: JSONValue] {
            var bad = good
            bad[key] = value
            #expect(!WorkoutPlanImport.isUsable(bad))
        }
    }
}
