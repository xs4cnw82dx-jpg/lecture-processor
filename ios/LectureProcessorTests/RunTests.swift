import Foundation
import Testing
@testable import LectureProcessor

private let today = Format.day("2026-12-30")!.addingTimeInterval(12 * 3600)
private func run(_ daysAgo: Double, _ km: Double, pace: Double = 340, heartRate: Int? = 150, splits: [RunSplit] = [], kind: RunKind = .easy) -> RunLog {
    RunLog(date: today.addingTimeInterval(-daysAgo * 86_400), km: km, seconds: Int(km * pace), kind: kind, heartRate: heartRate, splits: splits)
}

struct RunCoachTests {
    @Test func addsUpWeeksFromMonday() {
        let weeks = RunCoach.weeks([run(0, 10), run(2, 5), run(3, 20), run(10, 8)], count: 3, today: today)
        // 30 December 2026 is a Wednesday, so three days ago was last week.
        #expect(weeks.map(\.km) == [8, 20, 15] && Format.dayKey(weeks[2].monday) == "2026-12-28")
    }

    @Test func comparesTheLoadWithTheWeeksBefore() throws {
        let load = try #require(RunCoach.load([run(1, 30), run(5, 15), run(10, 20), run(17, 20), run(24, 20), run(31, 20)], today: today))
        #expect(load.recent == 45 && load.usual == 20)
        // Too little history says nothing.
        #expect(RunCoach.load([run(1, 30), run(9, 40)], today: today) == nil)
    }

    @Test func seesHeartRateRunAwayFromPace() throws {
        let steady = run(1, 10, splits: (0..<10).map { _ in RunSplit(km: 1, seconds: 340, heartRate: 150) })
        #expect(abs(try #require(RunCoach.drift(steady))) < 0.01 && RunCoach.slowdown(steady) == 0)
        let tired = run(1, 10, splits: (0..<10).map { RunSplit(km: 1, seconds: 340 + $0 * 4, heartRate: 140 + $0 * 3) })
        #expect(try #require(RunCoach.drift(tired)) > 5 && (RunCoach.slowdown(tired) ?? 0) == 20)
        #expect(RunCoach.drift(run(1, 3, splits: (0..<3).map { _ in RunSplit(km: 1, seconds: 340, heartRate: 150) })) == nil)
    }

    @Test func estimatesARaceFromTheBestRecentRun() throws {
        let guess = try #require(RunCoach.prediction(21.1, from: [run(5, 10, pace: 300), run(12, 15, pace: 360), run(80, 21.1, pace: 240), run(3, 2, pace: 200)], today: today))
        #expect(guess.run.km == 10 && (6600...6650).contains(guess.seconds))
        #expect(RunCoach.prediction(42.2, from: [run(5, 5)], today: today) == nil)
    }

    @Test func countsEasyTimeFromTheSplits() {
        let mixed = run(1, 12, heartRate: 160, splits: [RunSplit(km: 9, seconds: 3000, heartRate: 150), RunSplit(km: 3, seconds: 1000, heartRate: 180)])
        #expect(RunCoach.easyShare([mixed], maxHeartRate: 200, today: today) == 0.75)
        #expect(RunCoach.easyShare([mixed], maxHeartRate: nil, today: today) == nil)
    }

    @Test func tellsWhatStandsOut() {
        let before = [10, 17, 24].map { run($0, 8, pace: 360, heartRate: 155) }
        let better = run(1, 12, pace: 330, heartRate: 150)
        let icons = RunCoach.insights(better, among: before + [better], maxHeartRate: 200).map(\.icon)
        #expect(icons == ["arrow.up.right", "flag.checkered"])
        #expect(RunCoach.insights(run(1, 5, heartRate: 175), among: [], maxHeartRate: 200).map(\.icon) == ["gauge.with.needle"])
    }
}

struct RunStoreTests {
    private func store() -> (RunStore, URL) {
        let folder = URL.temporaryDirectory.appending(path: "runs-\(UUID().uuidString)"), store = RunStore(folder: folder)
        store.load("test")
        return (store, folder)
    }

    /// Huawei Health and Strava measure the same run a little differently.
    @Test func theSameRunFromTwoAppsStaysOne() {
        let (store, folder) = store()
        var first = run(1, 10.4, splits: [RunSplit(km: 10.4, seconds: 3536)])
        first.cadence = 163
        store.save(first)
        var second = run(1, 10.2, heartRate: 151)
        second.date.addTimeInterval(120)
        let saved = store.save(second)
        #expect(store.runs.count == 1 && saved.id == first.id && saved.km == 10.2 && saved.cadence == 163 && saved.splits.count == 1)
        // Two runs on one day are two runs.
        store.save(run(1.3, 10.4))
        #expect(store.runs.count == 2 && store.runs[0].date > store.runs[1].date)
        store.maxHeartRate = 195
        store.flush()
        let again = RunStore(folder: folder)
        again.load("test")
        #expect(again.runs == store.runs && again.maxHeartRate == 195)
        again.load("other")
        #expect(again.runs.isEmpty && again.maxHeartRate == nil)
    }
}

struct RunToolTests {
    private let good: JSONValue = ["date": "2026-12-20", "time": "07:15", "distance_km": 8.2, "duration_seconds": 2788, "average_heart_rate": 148, "kind": "easy",
                                   "splits": .array((0..<8).map { _ in ["km": 1, "seconds": 340, "heart_rate": 148] } + [["km": 0.2, "seconds": 68]])]

    @Test func readsARun() throws {
        let changes = try AssistantTools().runs(["runs": [good], "user_max_heart_rate": 195])
        guard case .run(let run) = changes[0].action, case .maxHeartRate(195) = changes[1].action else { Issue.record("no run"); return }
        #expect(run.km == 8.2 && RunFormat.pace(run.pace) == "5:40" && run.splits.count == 9 && Calendar.current.component(.hour, from: run.date) == 7)
    }

    /// A misread screenshot must not end up in the statistics.
    @Test(arguments: [
        ["duration_seconds": 59], ["distance_km": 82], ["average_heart_rate": 15], ["date": "20-12-2026"], ["date": "2031-01-01"], ["time": "25:00"], ["splits": [["km": 1, "seconds": 340]]], ["splits": [["km": 8, "seconds": 20]]],
    ] as [JSONValue]) func refusesImpossibleNumbers(_ change: JSONValue) {
        var value = good
        for (key, item) in change.object { value[key] = item }
        #expect(throws: APIError.self) { try AssistantTools().runs(["runs": [value]]) }
    }

    @Test func readsARaceAndAPastedAnswer() async throws {
        guard case .race(let race) = try AssistantTools().race(["name": "Halve marathon", "date": "2027-04-11", "distance_km": 21.1, "goal_seconds": 6300]).action else { Issue.record("no race"); return }
        #expect(race.goalSeconds == 6300 && race.daysLeft(from: today) == 102)
        #expect(throws: APIError.self) { try AssistantTools().race(["name": "X", "date": "2027-04-11", "distance_km": 21.1, "goal_seconds": 60]) }
        let text = String(decoding: try JSONEncoder().encode(["summary": "Een run", "runs": [good, ["date": "x"]]] as JSONValue), as: UTF8.self)
        let answer = try await AssistantHandoff.proposal(in: "Kijk:\n```json\n\(text)\n```")
        #expect(answer.changes.count == 1 && answer.leftOut == 1)
    }

    /// Taken from a real answer: the kilometres were numbered, and the last part had its pace as time.
    @Test func readsSplitsTheWayModelsWriteThem() throws {
        func splits(_ list: [(Double, Int)], key: String = "km") -> [RunSplit] { AssistantTools.splits(list.map { .object([key: .number($0.0), "seconds": JSONValue($0.1)]) }) }
        #expect(splits([(1, 352), (2, 344), (3, 341), (3.24, 312)]).map(\.km) == [1, 1, 1, 0.24])
        #expect(splits([(1, 352), (2, 344), (3, 341), (3.24, 312)]).last?.seconds == 75)
        #expect(splits([(1, 352), (1, 344), (0.24, 75)], key: "length_km").map(\.seconds) == [352, 344, 75])
        // Longer splits that are really lengths stay as they are.
        #expect(splits([(5, 1700), (5, 1650)]).map(\.km) == [5, 5] && splits([(1, 340)]).map(\.km) == [1])
        let run = try #require(try AssistantTools().runs(["runs": [["date": "2026-12-30", "time": "18:04", "distance_km": 3.24, "duration_seconds": 1112, "splits": [["km": 1, "seconds": 352], ["km": 2, "seconds": 344], ["km": 3, "seconds": 341]]]]]).first)
        guard case .run(let log) = run.action else { Issue.record("No run"); return }
        #expect(log.splits.count == 3)
    }

    @Test func oneWrongRunDoesNotCostThePlan() async throws {
        let day = Format.dayKey(Date.now.addingTimeInterval(5 * 86_400))
        let answer: JSONValue = ["summary": "Plan", "running_plan": [["date": "2020-01-01", "kind": "easy", "distance_km": 5], ["date": .string(day), "kind": "easy", "distance_km": 8]]]
        let found = try await AssistantHandoff.proposal(in: String(decoding: try JSONEncoder().encode(answer), as: UTF8.self))
        guard case .runPlan(let items) = found.changes.first?.action else { Issue.record("No plan"); return }
        #expect(items.count == 1 && found.leftOut == 1)
    }

    /// The day before the clock changes, or after: a run without a start time is at noon by the clock, which is how it is recognised.
    @Test(arguments: ["2025-03-30", "2025-10-26", "2025-06-01"]) func aRunWithoutATimeIsAtNoon(_ day: String) throws {
        var value = good
        (value["date"], value["time"]) = (.string(day), .null)
        guard case .run(let run) = try AssistantTools().runs(["runs": [value]])[0].action else { Issue.record("no run"); return }
        #expect(Calendar.current.component(.hour, from: run.date) == 12 && Format.dayKey(run.date) == day)
        let morning = RunLog(date: try #require(Calendar.current.date(bySettingHour: 8, minute: 30, second: 0, of: run.date)), km: 8.3, seconds: 2800)
        #expect(run.isSame(as: morning))
    }

    @Test func aRaceSaysHowLongItTakes() {
        func race(_ days: Int) -> RunRace { RunRace(name: "Marathon", date: Calendar.current.date(byAdding: .day, value: days, to: today)!, km: 42.2) }
        #expect(race(0).countdown(from: today) == loc("\("Marathon") today") && race(1).countdown(from: today) == loc("\("Marathon") tomorrow") && race(12).countdown(from: today) == loc("\("Marathon") in \(12) days"))
    }

    @Test func readsATypedTime() {
        #expect(RunForm.seconds("59:06") == 3546 && RunForm.seconds("1:02:30") == 3750 && RunForm.seconds("59") == 0 && RunForm.seconds("10:75") == 0)
    }
}

struct RunPlanTests {
    private let calendar: Calendar = { var calendar = Calendar(identifier: .iso8601); calendar.timeZone = .current; return calendar }()
    private let half = RunRace(name: "Halve marathon", date: Format.day("2027-03-14")!, km: 21.1, goalSeconds: 6300)
    private let history = [run(1, 10), run(4, 16), run(8, 9), run(11, 14), run(15, 10), run(18, 12), run(25, 12), run(29, 9)]
    private func weekday(_ date: Date) -> Int { (calendar.component(.weekday, from: date) + 5) % 7 + 1 }
    private func weeks(_ items: [RunPlanItem]) -> [[RunPlanItem]] { Dictionary(grouping: items) { calendar.dateInterval(of: .weekOfYear, for: $0.day)!.start }.sorted { $0.key < $1.key }.map(\.value) }

    @Test func buildsUpToTheRace() throws {
        let items = RunPlanner.plan(race: half, runs: history, wishes: .init(weekdays: [2, 4, 7], longDay: 7), maxHeartRate: 195, today: today), weeks = weeks(items)
        #expect(items.last?.kind == .race && Format.dayKey(items.last!.day) == "2027-03-14" && items.allSatisfy { $0.day >= calendar.startOfDay(for: today) })
        #expect(items.dropLast().allSatisfy { [2, 4, 7].contains(weekday($0.day)) })
        let long = items.filter { $0.kind == .long }.map(\.km)
        #expect(try #require(long.max()) >= 15 && long.max()! < 21.1)
        // No jumps: a long run is never much longer than the longest before it, and the last week is light.
        for index in long.indices.dropFirst() { #expect(long[index] <= long[..<index].max()! * 1.15 + 0.5) }
        #expect(weeks.last!.filter { $0.kind != .race }.allSatisfy { $0.kind == .easy && $0.km <= 6 })
        // Most runs are easy: one hard run a week at most.
        #expect(weeks.allSatisfy { $0.count { [.tempo, .interval].contains($0.kind) } <= 1 })
        #expect(Set(items.map(\.id)).count == items.count)
    }

    /// A race on a Monday or Tuesday: the days before it are in the week before, and need rest just as well.
    @Test(arguments: ["2027-03-29", "2027-03-30", "2027-03-31", "2027-04-03", "2027-04-04"]) func theDaysBeforeARaceAreLight(_ key: String) throws {
        let day = try #require(Format.day(key))
        for km in [10, 21.1, 42.2] {
            let items = RunPlanner.plan(race: RunRace(name: "Race", date: day, km: km), runs: history, wishes: .init(weekdays: [1, 2, 3, 4, 5, 6, 7], longDay: 7, weeklyKm: 40), maxHeartRate: 195, today: today)
            func before(_ item: RunPlanItem) -> Int { calendar.dateComponents([.day], from: item.day, to: day).day! }
            #expect(items.last?.kind == .race && items.last?.day == day && !items.contains { before($0) == 1 })
            #expect(items.filter { (1...3).contains(before($0)) }.allSatisfy { $0.kind == .easy })
        }
    }

    /// A marathon next autumn is in the plan, and one that is further away is not passed over in silence.
    @Test func aPlanReachesARaceWithinAYear() {
        func race(_ key: String) -> RunRace { RunRace(name: "Marathon", date: Format.day(key)!, km: 42.2) }
        let near = RunPlanner.plan(race: race("2027-12-05"), runs: history, wishes: .init(), maxHeartRate: nil, today: today), far = RunPlanner.plan(race: race("2028-04-09"), runs: history, wishes: .init(), maxHeartRate: nil, today: today)
        #expect(near.last?.kind == .race && RunPlanner.remark(near, race: race("2027-12-05")) == nil)
        #expect(!far.contains { $0.kind == .race } && RunPlanner.remark(far, race: race("2028-04-09"))?.contains("21") == false)
    }

    @Test func hardRunsAvoidTheDayAfterLegs() {
        #expect(RunPlanner.hardDay([2, 4, 7], longDay: 7, legDays: [3]) == 2)
        #expect(RunPlanner.hardDay([2, 4, 7], longDay: 7, legDays: [1]) == 4)
        #expect(RunPlanner.hardDay([7], longDay: 7, legDays: []) == nil)
    }

    /// Someone who hardly runs starts without hard runs.
    @Test func startsGently() {
        let items = RunPlanner.plan(race: nil, runs: [], wishes: .init(), maxHeartRate: nil, today: today, weeks: 6)
        #expect(!items.isEmpty && items.allSatisfy { [.easy, .long].contains($0.kind) && $0.km <= 9 && $0.paceFrom != nil })
        #expect(RunPlanner.remark(items, race: half) != nil)
        #expect(RunPlanner.plan(race: RunRace(name: "x", date: today.addingTimeInterval(-9 * 86_400), km: 5), runs: [], wishes: .init(), maxHeartRate: nil, today: today).isEmpty)
    }

    @Test func aLoggedRunMarksThePlan() throws {
        let folder = URL.temporaryDirectory.appending(path: UUID().uuidString), store = RunStore(folder: folder)
        defer { try? FileManager.default.removeItem(at: folder) }
        let day = Calendar.current.startOfDay(for: .now), next = Calendar.current.date(byAdding: .day, value: 2, to: day)!
        store.setPlan([RunPlanItem(day: day, kind: .easy, km: 8), RunPlanItem(day: next, kind: .long, km: 14)], raceID: nil)
        #expect(store.next()?.km == 8 && store.coming.count == 2)
        let done = store.save(RunLog(date: day.addingTimeInterval(60), km: 8.2, seconds: 2800))
        #expect(store.planned.first?.runID == done.id && store.next()?.km == 14)
        // A new plan keeps what was done and gives today no second run.
        store.setPlan([RunPlanItem(day: day, kind: .easy, km: 5), RunPlanItem(day: next, kind: .long, km: 15)], raceID: nil)
        #expect(store.planned.map(\.km) == [8, 15])
        store.delete(done)
        #expect(store.next()?.km == 8)
        store.deletePlan()
        #expect(store.plan == nil && store.next() == nil)
    }

    private func empty() -> (store: RunStore, folder: URL) { let folder = URL.temporaryDirectory.appending(path: UUID().uuidString); return (RunStore(folder: folder), folder) }
    private func day(_ offset: Int) -> Date { Calendar.current.date(byAdding: .day, value: offset, to: Calendar.current.startOfDay(for: .now))! }

    @Test func aRunCanGoAsPlanned() throws {
        let store = empty().store, now = day(0).addingTimeInterval(18 * 3600)
        let item = RunPlanItem(day: day(0), kind: .tempo, km: 10, paceFrom: 300, paceTo: 310, clock: 450)
        store.setPlan([item, RunPlanItem(day: day(1), kind: .easy, km: 8)], raceID: nil)
        let run = try #require(store.asPlanned(item, now: now))
        #expect(run.km == 10 && run.seconds == 3050 && run.kind == .tempo && !run.isMeasured && run.date == day(0).addingTimeInterval(450 * 60))
        // Before that time today it has just ended.
        #expect(store.asPlanned(item, now: day(0).addingTimeInterval(6 * 3600))?.date == day(0).addingTimeInterval(6 * 3600 - 3050))
        store.save(run)
        #expect(store.planned[0].runID == run.id && !store.canLogAsPlanned(store.planned[0]) && !store.canLogAsPlanned(store.planned[1]))
        #expect(!store.canLogAsPlanned(RunPlanItem(day: day(-1), kind: .race, km: 10)) && store.canLogAsPlanned(RunPlanItem(day: day(-1), kind: .easy, km: 6)))
        // The screenshots come later and show a bit less.
        let measured = store.save(RunLog(date: day(0).addingTimeInterval(17 * 3600), km: 9.1, seconds: 2800, kind: .tempo, heartRate: 160))
        #expect(store.runs.count == 1 && store.runs[0].km == 9.1 && store.runs[0].seconds == 2800 && store.runs[0].isMeasured && store.planned[0].runID == measured.id)
    }

    /// Eight kilometres in the morning and again in the evening.
    @Test func twoPlannedRunsOnADayStayTwo() throws {
        let store = empty().store, now = day(0).addingTimeInterval(20 * 3600)
        let morning = RunPlanItem(day: day(0), kind: .easy, km: 8, paceFrom: 350, clock: 420), evening = RunPlanItem(day: day(0), kind: .easy, km: 8, paceFrom: 350, clock: 1080)
        store.setPlan([morning, evening], raceID: nil)
        let measured = store.save(RunLog(date: day(0).addingTimeInterval(7 * 3600), km: 8.2, seconds: 2700, kind: .easy, heartRate: 148))
        store.save(try #require(store.asPlanned(evening, now: now)))
        #expect(store.runs.count == 2 && store.run(measured.id)?.seconds == 2700 && store.run(measured.id)?.isMeasured == true && !store.planned.contains { $0.runID == nil })
        // The morning run comes in once more, from another app. The evening keeps the numbers of the plan.
        store.save(RunLog(date: day(0).addingTimeInterval(7 * 3600 + 60), km: 8.1, seconds: 2690, kind: .easy))
        #expect(store.runs.count == 2 && store.runs.contains { !$0.isMeasured } && store.run(measured.id)?.km == 8.1)
        // And then the evening run itself.
        store.save(RunLog(date: day(0).addingTimeInterval(18 * 3600 + 300), km: 7.6, seconds: 2650, kind: .easy))
        #expect(store.runs.count == 2 && store.runs.allSatisfy(\.isMeasured) && Set(store.runs.map(\.km)) == [8.1, 7.6])
    }

    /// A new plan with two runs on one day again. Each one that was there is used once, with its own time.
    @Test func aNewPlanKeepsTwoRunsOnADayApart() {
        let store = empty().store
        store.setPlan([RunPlanItem(id: "morning", day: day(2), kind: .easy, km: 8, clock: 420), RunPlanItem(id: "evening", day: day(2), kind: .easy, km: 5, clock: 1080)], raceID: nil)
        store.setPlan([RunPlanItem(day: day(2), kind: .easy, km: 5.5), RunPlanItem(day: day(2), kind: .easy, km: 9), RunPlanItem(day: day(2), kind: .easy, km: 3)], raceID: nil)
        func clock(_ km: Double) -> Int? { store.planned.first { $0.km == km }?.clock }
        #expect(store.planned.count == 3 && Set(store.planned.map(\.id)).count == 3 && Set(store.planned.map(\.id)).isSuperset(of: ["morning", "evening"]))
        #expect(clock(9) == 420 && clock(5.5) == 1080 && clock(3) == nil)
        // Taking one out leaves the other.
        store.remove(store.planned[0])
        #expect(store.planned.count == 2)
    }

    /// A file of before that was repaired: the second run gets an id of its own, once, and nothing else changes.
    @Test func twoRunsWithOneIDComeApart() throws {
        let (first, folder) = empty(), other = RunPlanItem(id: "b", day: day(3), kind: .long, km: 20, itemID: "event-b")
        defer { try? FileManager.default.removeItem(at: folder) }
        let twins = [RunPlanItem(id: "a", day: day(2), kind: .easy, km: 8, itemID: "event-a", clock: 420), RunPlanItem(id: "a", day: day(2), kind: .easy, km: 5, itemID: "event-a", clock: 1080)]
        first.load("me")
        first.setPlan([other], raceID: nil)
        first.flush()
        let file = folder.appending(path: "me.json")
        var saved = try #require(JSONValue(json: Data(contentsOf: file)))
        saved["plan"]["items"] = try #require(JSONValue(json: JSONEncoder().encode(twins + [other])))
        try JSONEncoder().encode(saved).write(to: file)
        func read() -> [RunPlanItem] { let store = RunStore(folder: folder); store.load("me"); store.flush(); return store.planned }
        let items = read()
        #expect(items.count == 3 && items[0].id == "a" && items[1].id != "a" && items[1].km == 5 && items[1].clock == 1080 && items[2].id == "b" && items[2].km == 20)
        // Only the first has the appointment. On a Mac nothing is linked at all.
        #expect(items[1].itemID == nil && (!TrainingCalendar.isHere || items[0].itemID == "event-a" && items[2].itemID == "event-b"))
        #expect(read() == items)
    }

    @Test func aRunThatWasTakenOutCanComeBack() {
        let store = empty().store, item = RunPlanItem(day: day(2), kind: .tempo, km: 10, clock: 600)
        store.setPlan([item, RunPlanItem(day: day(4), kind: .easy, km: 6)], raceID: nil)
        store.remove(item)
        #expect(store.planned.map(\.km) == [6])
        store.putBack(item)
        #expect(store.planned.map(\.km) == [10, 6] && store.planned[0] == item)
    }

    /// Numbers of a plan say nothing about how fast somebody is.
    @Test func aRunAsPlannedPredictsNothing() throws {
        let store = empty().store, item = RunPlanItem(day: day(-1), kind: .easy, km: 8)
        // Without a pace in the plan and without any run there is nothing to go by.
        #expect(store.asPlanned(item) == nil)
        store.save(RunLog(date: day(-5), km: 10, seconds: 3600))
        let run = try #require(store.asPlanned(item))
        #expect(run.seconds == 2880 && Calendar.current.isDate(run.date, inSameDayAs: day(-1)))
        let fast = RunLog(date: day(-1), km: 10, seconds: 2400, isAsPlanned: true)
        #expect(RunCoach.efficiency(RunLog(date: day(-1), km: 10, seconds: 2400, heartRate: 150, isAsPlanned: true)) == nil)
        #expect(RunCoach.prediction(21.1, from: [fast]) == nil && RunCoach.prediction(21.1, from: [RunLog(date: day(-1), km: 10, seconds: 2400)]) != nil)
    }

    /// Runs that were saved before there were runs as planned.
    @Test func readsRunsOfAnEarlierVersion() throws {
        var saved = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(RunLog(date: day(-1), km: 10, seconds: 3600, isAsPlanned: true))) as? [String: Any])
        saved["isAsPlanned"] = nil
        #expect(try JSONDecoder().decode(RunLog.self, from: JSONSerialization.data(withJSONObject: saved)).isMeasured)
    }

    /// Excel and Numbers read a file by the way numbers are written in a country.
    @Test func runsGoToASpreadsheet() {
        let store = empty().store
        var run = RunLog(date: day(-1).addingTimeInterval(9.5 * 3600), km: 10.42, seconds: 3725, kind: .long, heartRate: 151)
        run.notes = "Wind; \"hard\""
        store.save(run)
        store.save(RunLog(date: day(-3), km: 5, seconds: 1500, isAsPlanned: true))
        let dutch = store.spreadsheet(locale: Locale(identifier: "nl_NL")).text(locale: Locale(identifier: "nl_NL")), english = store.spreadsheet(locale: Locale(identifier: "en_US")).text(locale: Locale(identifier: "en_US"))
        let lines = dutch.components(separatedBy: "\r\n")
        #expect(dutch.hasPrefix("\u{FEFF}\"") && lines.count == 4 && lines[1].hasPrefix("\"\(Format.dayKey(day(-3)))\";"))
        #expect(lines[2].hasPrefix("\"\(Format.dayKey(day(-1)))\";\"09:30\";\"\(RunKind.long.name)\";\"10,42\";\"1:02:05\";\"0:05:57\";\"151\";") && lines[2].hasSuffix("\"Wind; \"\"hard\"\"\""))
        #expect(english.contains("\"10.42\",\"1:02:05\""))
        #expect(lines[1].contains("\"\(loc("Yes"))\"") && !lines[2].contains("\"\(loc("Yes"))\""))
    }

    /// Yesterday's run was logged with the date of today by mistake.
    @Test func aCorrectedDateMarksTheRightRun() {
        let store = empty().store
        store.setPlan([RunPlanItem(day: day(0), kind: .easy, km: 8)], raceID: nil)
        store.put(RunPlanItem(day: day(-1), kind: .tempo, km: 10))
        var run = store.save(RunLog(date: day(0).addingTimeInterval(60), km: 10, seconds: 3000))
        #expect(store.planned.map(\.runID) == [nil, run.id])
        run.date = day(-1).addingTimeInterval(64_800)
        store.save(run)
        #expect(store.planned.map(\.runID) == [run.id, nil])
    }

    @Test func deletingARaceKeepsTheTraining() {
        let store = empty().store, half = RunRace(name: "Half", date: day(30), km: 21.1), marathon = RunRace(name: "Marathon", date: day(90), km: 42.2)
        store.save(half); store.save(marathon)
        let items = [RunPlanItem(day: day(3), kind: .long, km: 20), RunPlanItem(day: day(30), kind: .race, km: 21.1), RunPlanItem(day: day(90), kind: .race, km: 42.2)]
        // The plan is for the last race. The first is on the way.
        #expect(store.goal(of: items)?.id == marathon.id)
        store.setPlan(items, raceID: marathon.id)
        #expect(store.goal(of: items)?.id == marathon.id)
        store.delete(half)
        #expect(store.planned.map(\.km) == [20, 42.2] && store.planRace?.id == marathon.id)
        store.delete(marathon)
        #expect(store.planned.map(\.km) == [20] && store.plan?.raceID == nil)
        store.save(marathon)
        store.setPlan(items, raceID: marathon.id)
        store.delete(marathon, withPlan: true)
        #expect(store.plan == nil)
    }

    @Test func aRaceAndItsPlaceInThePlanMoveTogether() {
        let store = empty().store
        var race = RunRace(name: "Half", date: day(30), km: 21.1)
        store.save(race)
        store.setPlan([RunPlanItem(day: day(3), kind: .easy, km: 8), RunPlanItem(day: day(30), kind: .race, km: 21.1)], raceID: race.id)
        race.date = day(37)
        store.save(race)
        #expect(store.planned.last?.day == day(37))
        // Moved in the calendar.
        store.move(store.planned.last!.id, to: day(31))
        #expect(Calendar.current.isDate(store.races[0].date, inSameDayAs: day(31)) && store.planned.last?.day == day(31))
    }

    /// What was chosen for a run survives a new plan: its place in the calendar and its start time.
    @Test func aNewPlanKeepsWhatIsTheSame() {
        let store = empty().store, race = RunPlanItem(day: day(30), kind: .race, km: 21.1, clock: 630)
        store.setPlan([RunPlanItem(day: day(3), kind: .easy, km: 8), race], raceID: nil)
        store.setPlan([RunPlanItem(day: day(4), kind: .easy, km: 8), RunPlanItem(day: day(30), kind: .race, km: 21.1)], raceID: nil)
        #expect(store.planned.last?.id == race.id && store.planned.last?.clock == 630 && store.planned.count == 2)
    }

    /// A half marathon ten weeks before the marathon stays in the plan, with rest around it.
    @Test func aRaceOnTheWayStaysInThePlan() throws {
        func date(_ key: String) -> Date { Format.day(key)! }
        let half = RunRace(name: "Half", date: date("2030-03-10"), km: 21.1, goalSeconds: 7200), marathon = RunRace(name: "Marathon", date: date("2030-05-19"), km: 42.2, goalSeconds: 15_300)
        let items = RunPlanner.plan(race: marathon, others: [half, marathon], runs: [], wishes: .init(weekdays: [2, 4, 6, 7], longDay: 7, weeklyKm: 40), maxHeartRate: 190, today: date("2030-01-31"), start: date("2030-02-04"))
        let near = items.filter { abs($0.day.timeIntervalSince(half.date)) < 3.5 * 86_400 }
        #expect(items.filter { $0.kind == .race }.map { Format.dayKey($0.day) } == ["2030-03-10", "2030-05-19"])
        #expect(near.allSatisfy { $0.kind == .race || $0.kind == .easy && $0.km <= 8 } && !near.contains { Format.dayKey($0.day) == "2030-03-09" || Format.dayKey($0.day) == "2030-03-11" })
        #expect(Set(items.map(\.day)).count == items.count && items.map(\.day) == items.map(\.day).sorted())
    }

    @Test func knowsTheSameRunFromAnotherScreenshot() {
        func run(_ hour: Double, _ km: Double, _ seconds: Int) -> RunLog { RunLog(date: day(0).addingTimeInterval(hour * 3600), km: km, seconds: seconds) }
        // Without a start time a run gets twelve o'clock.
        let evening = run(18.07, 10.24, 3480), unknown = run(12, 10.2, 3475)
        #expect(unknown.isSame(as: evening) && evening.isSame(as: unknown) && !run(12, 10.2, 4200).isSame(as: evening))
        #expect(unknown.filled(from: evening).date == evening.date)
        // A warm-up and a cool-down are two runs.
        #expect(!run(18, 2, 720).isSame(as: run(18.7, 2.1, 760)) && run(18, 10, 3400).isSame(as: run(18.1, 10.1, 3410)))
    }

    @Test func readsAGoalTimeForTheDistance() {
        #expect(RunRaceEditor.goal("3:55", km: 42.2) == 14_100 && RunRaceEditor.goal("3:29:30", km: 42.2) == 12_570 && RunRaceEditor.goal("19:30", km: 5) == 1170)
        #expect(RunRaceEditor.goal("3:55", km: 1) == 235 && RunRaceEditor.goal("0:10", km: 42.2) == nil && RunRaceEditor.goal("", km: 10) == nil)
    }

    /// A day is kept as the moment it starts. In London that is still the evening before.
    @Test func daysStayTheSameInAnotherTimeZone() throws {
        let (store, folder) = empty(), amsterdam = TimeZone(identifier: "Europe/Amsterdam")!, london = TimeZone(identifier: "Europe/London")!
        defer { try? FileManager.default.removeItem(at: folder) }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let start = Format.day("2030-05-19", timeZone: amsterdam)!
        let file: JSONValue = ["runs": [], "races": [["id": "r", "name": "Marathon", "date": JSONValue(start.timeIntervalSinceReferenceDate), "km": 42.2, "notes": ""]], "timeZone": "Europe/Amsterdam",
                               "plan": ["raceID": "r", "hour": 18, "minute": 0, "items": [["id": "i", "day": JSONValue(start.timeIntervalSinceReferenceDate), "kind": "race", "km": 42.2, "detail": ""]]]]
        try JSONEncoder().encode(file).write(to: folder.appending(path: "me.json"))
        store.load("me")
        store.moveTimeZone(to: london)
        #expect(Format.dayKey(store.planned[0].day, timeZone: london) == "2030-05-19" && Format.dayKey(store.race("r")!.date, timeZone: london) == "2030-05-19")
        store.moveTimeZone(to: amsterdam)
        #expect(store.planned[0].day == start)
        store.flush()
    }

    @Test func splitsSinceTheStartBecomeSplits() throws {
        let day = Format.dayKey(.now)
        func run(_ seconds: [Int], total: Int) throws -> RunLog? {
            let change = try AssistantTools().runs(["runs": [["date": .string(day), "time": "00:10", "distance_km": 4, "duration_seconds": JSONValue(total), "splits": .array(seconds.map { ["length_km": 1, "seconds": JSONValue($0)] })]]]).first
            guard case .run(let run) = change?.action else { return nil }
            return run
        }
        #expect(try run([300, 610, 915, 1200], total: 1200)?.splits.map(\.seconds) == [300, 310, 305, 285])
        #expect(try run([300, 310, 305, 285], total: 1200)?.splits.map(\.seconds) == [300, 310, 305, 285])
        #expect(throws: APIError.self) { try run([600, 610, 605, 685], total: 1200) }
    }

    @Test func readsAPlanFromAnAnswer() async throws {
        let day = Format.dayKey(Calendar.current.date(byAdding: .day, value: 3, to: .now)!)
        let good: JSONValue = ["date": .string(day), "kind": "tempo", "distance_km": 8, "what_to_do": "2 km rustig", "pace_from": "5:00"]
        guard case .runPlan(let items) = try AssistantTools().runPlan(["runs": [good]]).action else { Issue.record("no plan"); return }
        #expect(items.first?.paceFrom == 300 && items.first?.kind == .tempo && Format.dayKey(items[0].day) == day)
        for (key, value) in ["date": "2020-01-01", "distance_km": 900, "pace_from": "snel"] as [String: JSONValue] {
            var bad = good
            bad[key] = value
            #expect(throws: APIError.self) { try AssistantTools().runPlan(["runs": [bad]]) }
        }
        let text = String(decoding: try JSONEncoder().encode(["summary": "Schema", "running_plan": [good]] as JSONValue), as: UTF8.self)
        #expect(try await AssistantHandoff.proposal(in: "```json\n\(text)\n```").changes.count == 1)
    }

    /// Without a race everything moves along on the same weekdays; a race stays where it is.
    @Test func aPlanCanStartOnAnotherDay() {
        func date(_ key: String) -> Date { Calendar.current.startOfDay(for: Format.day(key)!) }
        func run(_ key: String, _ kind: RunKind = .easy) -> RunPlanItem { RunPlanItem(day: date(key), kind: kind, km: 8) }
        let plan = [run("2027-01-05"), run("2027-01-10", .long), run("2027-01-12")]
        #expect(RunStore.moved(plan, to: date("2027-01-18"), race: nil).items.map { Format.dayKey($0.day) } == ["2027-01-19", "2027-01-24", "2027-01-26"])
        #expect(RunStore.moved(plan, to: date("2027-01-06"), race: nil).items.map { Format.dayKey($0.day) } == ["2027-01-12", "2027-01-17", "2027-01-19"])
        #expect(RunStore.moved(plan, to: date("2027-01-04"), race: nil).items.map(\.day) == plan.map(\.day))
        #expect(RunStore.moved(plan, to: date("2026-12-28"), race: nil).items.map { Format.dayKey($0.day) } == ["2026-12-29", "2027-01-03", "2027-01-05"])
        let tied = RunStore.moved(plan + [run("2027-04-11", .race)], to: date("2027-01-11"), race: date("2027-04-11"))
        #expect(tied.items.map { Format.dayKey($0.day) } == ["2027-01-12", "2027-04-11"] && tied.leftOut.count == 2)
    }
    @Test func aNewPlanBeginsOnTheChosenDay() {
        let today = Format.day("2026-12-30")!, race = RunRace(name: "Race", date: Format.day("2027-04-11")!, km: 42.195, goalSeconds: 14_100)
        let items = RunPlanner.plan(race: race, runs: [], wishes: .init(weekdays: [2, 3, 5, 7]), maxHeartRate: nil, today: today, start: Format.day("2027-01-04"))
        #expect(items.first.map { Format.dayKey($0.day) } == "2027-01-05" && items.last?.kind == .race && items.last.map { Format.dayKey($0.day) } == "2027-04-11")
        // Never before today.
        #expect(RunPlanner.plan(race: nil, runs: [], wishes: .init(), maxHeartRate: nil, today: today, start: Format.day("2026-12-01")).allSatisfy { $0.day >= Calendar.current.startOfDay(for: today) })
    }

    /// A file from the Mac: runs that are known are completed, wrong ones are left out, and it is read once.
    @Test func takesOverAFile() throws {
        let folder = URL.temporaryDirectory.appending(path: UUID().uuidString), store = RunStore(folder: folder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        func day(_ offset: Int) -> JSONValue { .string(Format.dayKey(Calendar.current.date(byAdding: .day, value: offset, to: .now)!)) }
        store.load("test")
        let race = RunRace(name: "Marathon", date: Calendar.current.date(byAdding: .day, value: 103, to: .now)!, km: 42.2)
        store.save(race)
        let value: JSONValue = ["race": ["name": "Spring Marathon", "date": day(102), "distance_km": 42.195, "goal_seconds": 14_100], "races": [["name": "Half", "date": day(39), "distance_km": 21.0975]], "user_max_heart_rate": 192,
                                "runs": [["date": day(-3), "time": "09:00", "distance_km": 12, "duration_seconds": 4000], ["date": day(-2), "distance_km": 12, "duration_seconds": 5]],
                                "running_plan": [["date": day(2), "kind": "easy", "distance_km": 8, "pace_from": "5:40", "pace_to": "6:05"], ["date": day(102), "kind": "race", "distance_km": 42.195, "pace_from": "4:57", "time": "10:00"]]]
        let file = folder.appending(path: "incoming.json")
        try JSONEncoder().encode(value).write(to: file)
        // Before the account is known the file waits.
        #expect(RunImport.take(from: file, into: RunStore(folder: folder)) == nil)
        let found = try #require(RunImport.take(from: file, into: store))
        #expect(found == (1, 2, 1) && store.runs.count == 1 && store.maxHeartRate == 192)
        #expect(store.races.map(\.name) == ["Half", "Spring Marathon"] && store.races[1].id == race.id && store.races[1].goalSeconds == 14_100 && store.planRace?.id == race.id)
        #expect(store.coming.map(\.clock) == [nil, 600])
        #expect(store.next()?.km == 8 && RunImport.take(from: file, into: store) == nil)
        // The same race with another date, filled in by hand. The one of the plan stays, with the plan.
        store.save(RunRace(name: "spring marathon ", date: Calendar.current.date(byAdding: .day, value: 90, to: .now)!, km: 42.2, goalSeconds: 15_000))
        try JSONEncoder().encode(["race": value.race] as JSONValue).write(to: file)
        #expect(try #require(RunImport.take(from: file, into: store)) == (0, 0, 0))
        #expect(store.races.map(\.name) == ["Half", "Spring Marathon"] && store.planRace?.id == race.id && store.coming.count == 2)
        // It is still there after a restart.
        store.flush()
        let again = RunStore(folder: folder)
        again.load("test")
        #expect(again.runs.count == 1 && again.coming.count == 2 && again.races.count == 2)
    }
}
