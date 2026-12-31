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
