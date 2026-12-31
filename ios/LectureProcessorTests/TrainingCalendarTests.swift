import Foundation
import Testing
@testable import LectureProcessor

struct TrainingCalendarTests {
    private typealias Sync = TrainingCalendar
    private func entry(_ key: String, _ day: String, clock: Int? = 300, title: String = "Push A", calendar: String = "gym") -> Sync.Entry {
        Sync.Entry(key: key, day: day, clock: clock, minutes: 55, title: title, notes: "Bench Press 4 × 6–10", alert: 60, calendar: calendar)
    }
    private func links(_ entries: Sync.Entry...) -> [String: Sync.Link] { Dictionary(uniqueKeysWithValues: entries.map { ($0.key, Sync.Link(written: $0)) }) }
    private let today = "2027-01-04"

    @Test func addsWhatIsPlannedAndLeavesItAlone() {
        let a = entry("gym-1", "2027-01-04"), b = entry("run-1", "2027-01-05", clock: nil)
        #expect(Sync.steps([a, b], found: [], links: [:], today: today) == [.add(a), .add(b)])
        // Once it is there and nothing changed, nothing happens.
        let found: [Sync.Found] = [.init(key: "gym-1", id: "A", day: a.day), .init(key: "run-1", id: "B", day: b.day)]
        #expect(Sync.steps([a, b], found: found, links: links(a, b), today: today).isEmpty)
        // After installing again the appointments are recognised by their address, not added twice.
        #expect(Sync.steps([a, b], found: found, links: [:], today: today) == [.change(a, id: "A"), .change(b, id: "B")])
    }

    @Test func aChangeInThePlanGoesToTheCalendar() {
        let old = entry("gym-1", "2027-01-05"), moved = entry("gym-1", "2027-01-07"), renamed = entry("gym-1", "2027-01-05", title: "Push B"), found: [Sync.Found] = [.init(key: "gym-1", id: "A", day: old.day)]
        #expect(Sync.steps([moved], found: found, links: links(old), today: today) == [.change(moved, id: "A")])
        #expect(Sync.steps([renamed], found: found, links: links(old), today: today) == [.change(renamed, id: "A")])
        // A new plan: the old one goes out and the new one comes in.
        let new = entry("gym-2", "2027-01-05")
        #expect(Sync.steps([new], found: found, links: links(old), today: today) == [.add(new), .remove(id: "A")])
    }

    @Test func aChangeInTheCalendarGoesToThePlan() {
        let item = entry("gym-1", "2027-01-05"), known = links(item)
        #expect(Sync.steps([item], found: [.init(key: "gym-1", id: "A", day: "2027-01-06")], links: known, today: today) == [.follow(key: "gym-1", day: "2027-01-06")])
        // Not to a day that is over.
        #expect(Sync.steps([item], found: [.init(key: "gym-1", id: "A", day: "2027-01-02")], links: known, today: today).isEmpty)
        // Deleted there: it stays away.
        #expect(Sync.steps([item], found: [], links: known, today: today) == [.leaveOut(key: "gym-1")])
        #expect(Sync.steps([item], found: [], links: ["gym-1": .init(written: item, isLeftOut: true)], today: today).isEmpty)
        // The whole calendar is gone: then it comes back in another one.
        #expect(Sync.steps([item], found: [], links: known, today: today, hasCalendar: { _ in false }) == [.add(item)])
        // A copy that was made there does not confuse it.
        #expect(Sync.steps([item], found: [.init(key: "gym-1", id: "B", day: "2027-01-12"), .init(key: "gym-1", id: "A", day: "2027-01-05")], links: known, today: today).isEmpty)
    }

    @Test func whatIsDoneOrOverStays() {
        let found: [Sync.Found] = [.init(key: "gym-1", id: "A", day: "2027-01-02"), .init(key: "gym-2", id: "B", day: today), .init(key: "gym-3", id: "C", day: "2027-01-06")]
        #expect(Sync.steps([], found: found, links: [:], today: today, isKept: { $0.key == "gym-2" }) == [.remove(id: "C")])
        #expect(Sync.steps([], found: found, links: [:], today: today, isKept: { _ in true }).isEmpty)
    }

    @Test func choosesACalendarAndALength() throws {
        func list(_ name: String, isWritable: Bool = true) -> PlannerList { PlannerList(id: name, name: name, account: "", hex: 0, isWritable: isWritable) }
        let lists = [list("Work"), list("Gym"), list("Running club")]
        #expect(Sync.fitting(lists, .gym)?.name == "Gym" && Sync.fitting(lists, .runs)?.name == "Running club")
        #expect(Sync.fitting([list("Work"), list("Sport", isWritable: false)], .gym) == nil)
        // Five exercises of three sets with two minutes of rest take about 50 minutes.
        let item = WorkoutPlanItem(["exercise_id": "a", "sets": 3, "rest_seconds": 120])
        #expect(TrainingCalendar.minutes(Array(repeating: item, count: 5)) == 50)
        #expect(TrainingCalendar.minutes([]) == 15)
    }
}

/// A plan that begins next week, while one of its workouts was already done today.
@MainActor struct WorkoutBeforeThePlanTests {
    @Test func aWorkoutBeforeThePlanBeginsWasExtra() async throws {
        let monday = WorkoutMath.monday(Date.now.addingTimeInterval(7 * 86_400)), start = Format.dayKey(monday), today = Date.now.formatted(.iso8601)
        var sent: [(path: String, body: JSONValue)] = [], history: [JSONValue] = [
            ["id": "s1", "occurrence_id": "o1", "cycle_id": "c1", "week": 1, "day": "A", "routine_id": "r1", "date": .string(start), "status": "completed", "exercises": [["exercise_id": "a", "sets": [["kg": 20, "reps": 8, "completed": true, "completed_at": .string(today)]]]]],
        ]
        let store = WorkoutStore()
        store.request = { _, path, body in
            sent.append((path, body ?? .null))
            if path.hasSuffix("/bootstrap") {
                return ["active_cycle": ["id": "c1", "start_monday": .string(start), "end_date": "2099-01-01", "status": "active", "weeks": 4], "history": .array(history), "previous_values": [:],
                        "occurrences": [["id": "o1", "cycle_id": "c1", "week": 1, "day": "A", "date": .string(start), "name": "Push A", "status": "completed", "routine_id": "r1", "exercises": [["exercise_id": "a", "sets": 3]]]]]
            }
            return ["session": ["id": "s2", "revision": 1, "cycle_id": "c1", "week": 1, "day": "A", "exercises": []]]
        }
        await store.open(uid: "test", folder: URL.temporaryDirectory.appending(path: "before-\(UUID().uuidString)"))
        // The plan still asks for it on its own day.
        let item = try #require(store.occurrences.first)
        #expect(item.status == .planned)
        store.start(item)
        await store.flush()
        // The website has the first one with this place in the plan, so this is a workout next to it.
        let request = try #require(sent.first { $0.path.hasSuffix("/sessions") }?.body)
        #expect(request.occurrence_id.isNull && request.routine.cycle_id.string == "c1" && request.routine.week.int == 1)
        // Once it was done in the plan as well, it is done.
        history.insert(["id": "s2", "cycle_id": "c1", "week": 1, "day": "A", "date": .string(start), "status": "completed", "exercises": [["exercise_id": "a", "sets": [["kg": 20, "reps": 9, "completed": true, "completed_at": .string(start + "T05:00:00Z")]]]]], at: 0)
        store.discard()
        await store.flush()
        await store.refresh()
        #expect(store.occurrences.first?.status == .completed)
    }
}
