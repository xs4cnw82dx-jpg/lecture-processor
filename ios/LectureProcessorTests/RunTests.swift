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

    @Test func readsATypedTime() {
        #expect(RunForm.seconds("59:06") == 3546 && RunForm.seconds("1:02:30") == 3750 && RunForm.seconds("59") == 0 && RunForm.seconds("10:75") == 0)
    }
}
