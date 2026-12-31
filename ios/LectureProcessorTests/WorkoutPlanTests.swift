import Foundation
import Testing
@testable import LectureProcessor

private func routine(_ id: String, seeded: Bool = false, block: Int = 0, day: String = "", archived: Bool = false, sets: [String: Int] = ["chest": 3]) -> JSONValue {
    ["id": .string(id), "name": .string("Routine " + id), "seeded": .bool(seeded), "block": JSONValue(block), "day": .string(day), "archived": .bool(archived), "revision": 4,
     "exercises": .array(sets.sorted { $0.key < $1.key }.map { ["exercise_id": .string($0.key), "sets": JSONValue($0.value), "rep_min": 8, "rep_max": 12, "start_kg": 20] })]
}
private func session(_ id: String, _ date: String, week: Int = 0, day: String = "", routineID: String = "", occurrenceID: String = "", kg: Double = 20, reps: Int = 10, seconds: Int = 3000) -> JSONValue {
    ["id": .string(id), "date": .string(date), "name": "Workout", "week": JSONValue(week), "day": .string(day), "routine_id": .string(routineID), "occurrence_id": .string(occurrenceID), "status": "completed", "elapsed_seconds": JSONValue(seconds),
     "exercises": [["exercise_id": "chest", "exercise_name": "Bench", "muscle_group": "Chest", "tracking_type": "weight_reps", "sets": [["id": "set-1", "kg": .number(kg), "reps": JSONValue(reps), "completed": true], ["id": "set-2", "kg": .number(kg), "reps": JSONValue(reps), "completed": true]]]]]
}

struct WorkoutPlanTests {
    @Test func runsStandBetweenTheWorkoutsOfTheirWeek() throws {
        func run(_ day: String, _ km: Double) throws -> RunPlanItem { RunPlanItem(id: day, day: try #require(Format.day(day)), kind: .easy, km: km) }
        func workout(_ day: String, _ week: Int) -> WorkoutOccurrence { WorkoutOccurrence(["id": .string(day), "date": .string(day), "week": JSONValue(week), "status": "planned"]) }
        let weeks = WorkoutPlanView.weeks([workout("2027-01-04", 1), workout("2027-01-06", 1)], [try run("2027-01-02", 5), try run("2027-01-05", 8), try run("2027-01-11", 9)], start: "2027-01-04")
        #expect(weeks.map(\.week) == [0, 1, 2])
        #expect(weeks[1].items.map(\.day) == ["2027-01-04", "2027-01-05", "2027-01-06"])
        #expect(weeks[1].items.map(\.id) == ["2027-01-04", "run-2027-01-05", "2027-01-06"])
    }

    @Test func daysFollowTheWeek() {
        var plan = WorkoutPlan(name: "Mine", weeks: 12)
        plan.add("legs", on: 5)
        plan.add("push", on: 1)
        plan.add("core", on: 5)
        #expect(plan.days.map(\.routineID) == ["push", "legs", "core"])
        plan.move(plan.days[1].id, to: 7)
        plan.duplicate(plan.days[0].id, to: 3)
        #expect(plan.days.map(\.weekday) == [1, 3, 5, 7] && plan.days.map(\.routineID) == ["push", "push", "core", "legs"])
        plan.change(plan.days[3].id, routineID: "arms", optional: true)
        plan.remove(plan.days[1].id)
        #expect(plan.json.days.array.map { [$0.weekday.string, $0.routine_id.string, $0.optional.string] } == [["1", "push", "false"], ["5", "core", "false"], ["7", "arms", "true"]])
        #expect(plan.json.weeks.int == 12 && plan.json.deload_weeks.array.isEmpty)
        // The ids on this device do not make another plan.
        #expect(WorkoutPlan(plan.json).matches(plan) && WorkoutPlan(plan.json) != plan)
    }

    @Test func aWeekHasFourteenWorkouts() {
        var plan = WorkoutPlan()
        for index in 0..<20 { plan.add("r", on: index % 7 + 1) }
        #expect(plan.isFull && plan.days.count == 14)
        plan.duplicate(plan.days[0].id, to: 1)
        #expect(plan.days.count == 14)
    }

    @Test func deloadWeeksFollowTheRuleAndTheLength() {
        var plan = WorkoutPlan(weeks: 12)
        plan.setDeload(.every(4))
        #expect(plan.deloadWeeks == [4, 8, 12] && plan.deload == .every(4))
        plan.setWeeks(9, rule: .every(4))
        #expect(plan.deloadWeeks == [4, 8])
        plan.toggleDeload(6)
        #expect(plan.deloadWeeks == [4, 6, 8] && plan.deload == .chosen)
        // Weeks chosen by hand stay as they are, except those past the end.
        plan.setWeeks(7, rule: .chosen)
        #expect(plan.deloadWeeks == [4, 6])
        plan.setWeeks(80, rule: .chosen)
        #expect(plan.weeks == 52)
        plan.setWeeks(3, rule: .every(4))
        #expect(plan.deloadWeeks.isEmpty)
    }

    @Test func countsSetsForEachMuscle() {
        let routines = [routine("a", sets: ["chest": 4, "row": 3]), routine("b", sets: ["chest": 2])].map(WorkoutRoutine.init)
        let exercises = [["id": "chest", "muscle_group": "Chest"], ["id": "row", "muscle_group": "Back"]].map(WorkoutExercise.init)
        var plan = WorkoutPlan(name: "x", days: [.init(weekday: 1, routineID: "a"), .init(weekday: 3, routineID: "a"), .init(weekday: 5, routineID: "b", optional: true)])
        #expect(plan.muscles(routines, exercises) == [.init(name: "Chest", sets: 8, optional: 2), .init(name: "Back", sets: 6, optional: 0)])
        #expect(plan.problem(routines) == nil)
        #expect(plan.problem([routines[0]]) != nil)
        plan.name = "  "
        #expect(plan.problem(routines) != nil)
        #expect(WorkoutPlan(name: "x").problem(routines) != nil)
    }

    @Test func theBuiltInPlanIsATemplate() throws {
        let routines = [routine("baseline-b1-a", seeded: true, block: 1, day: "A"), routine("baseline-b1-b", seeded: true, block: 1, day: "B"), routine("baseline-b2-a", seeded: true, block: 2, day: "A"), routine("mine")].map(WorkoutRoutine.init)
        #expect(WorkoutPlan.builtIn(routines, days: ["B": 4]).days.map { "\($0.weekday)\($0.routineID)" } == ["1baseline-b1-a", "4baseline-b1-b"])
        // The running plan as it is this week, with a workout that was moved to Saturday.
        let cycle = WorkoutCycle(["id": "c", "start_monday": "2026-11-23", "status": "active"])
        let week6 = [["id": "1", "week": 6, "day": "A", "date": "2026-12-28", "phase": "Novelty", "block": 2], ["id": "2", "week": 5, "day": "A", "date": "2026-12-26", "phase": "Semi-deload"]].map(WorkoutOccurrence.init)
        let plan = WorkoutPlan.current(cycle, week6, week: 6)
        #expect(plan.weeks == 10 && plan.deloadWeeks == [5] && plan.days.map { "\($0.weekday)\($0.routineID)" } == ["1baseline-b2-a"])
        #expect(WorkoutPlan.current(cycle, week6, week: 5).days.map(\.weekday) == [6])
    }

    @Test func weeksCountToTheEndOfThePlan() throws {
        let day = try #require(Format.day("2027-06-30"))
        #expect(WorkoutMath.week(of: "2026-12-28", weeks: 52, on: day) == 27)
        #expect(WorkoutMath.week(of: "2026-12-28", weeks: 10, on: day) == 10)
        #expect(WorkoutMath.week(of: "2027-07-05", weeks: 10, on: day) == 1)
        #expect(Format.dayKey(WorkoutMath.end(of: try #require(Format.day("2026-12-28")), weeks: 12)) == "2027-03-21")
        let cycle = WorkoutCycle(["start_monday": "2027-01-04", "end_date": "2027-03-14", "weeks": 10])
        #expect(["2027-01-03", "2027-01-04", "2027-03-14", "2027-03-15"].compactMap { Format.day($0) }.map { cycle.phase(on: $0) } == [.upcoming, .running, .running, .finished])
        #expect(WorkoutCycle(["weeks": 20]).weekCount == 20 && WorkoutCycle(["id": "old"]).weekCount == 10)
    }

    @Test func shortAndEmptyWorkoutsAreNotSaved() {
        #expect(WorkoutFlow.finish(sets: 12, minutes: 10) == .save)
        #expect(WorkoutFlow.finish(sets: 12, minutes: 9) == .tooShort)
        #expect(WorkoutFlow.finish(sets: 0, minutes: 45) == .noSets)
        #expect(WorkoutFlow.finish(sets: 0, minutes: 1) == .noSetsAndShort)
    }

    @Test func knowsTheRoutineBehindAWorkout() {
        #expect(WorkoutSession(session("1", "2026-12-28", week: 3, day: "B", occurrenceID: "o")).sourceID == "baseline-b1-b")
        #expect(WorkoutSession(session("1", "2026-12-28", week: 7, day: "B", occurrenceID: "o")).sourceID == "baseline-b2-b")
        #expect(WorkoutSession(session("1", "2026-12-28", week: 30, day: "B", routineID: "mine", occurrenceID: "o")).sourceID == "mine")
        #expect(WorkoutSession(session("1", "2026-12-28")).sourceID.isEmpty)
        // "Last time" in the same routine, also when that was in the built-in plan. The letter of an own plan says nothing.
        let history = [session("own", "2026-12-28", day: "A", routineID: "mine", occurrenceID: "o2", kg: 40), session("plan", "2026-12-21", week: 2, day: "A", occurrenceID: "o1", kg: 30)].map(WorkoutSession.init)
        func last(_ id: String, _ day: String) -> Double? { WorkoutMath.previousValues(history, routineID: id, day: day, scope: "same_routine")["chest"]?.first?.kg }
        #expect(last("", "A") == 30 && last("mine", "A") == 40 && last("baseline-b1-a", "") == 30)
    }
}

/// Deleting and replacing, on a real store with a server that remembers what it gets.
@MainActor @Suite(.serialized) struct WorkoutDeletingTests {
    final class Server {
        var requests: [(method: String, path: String, body: JSONValue)] = []
        var features: [String]? = nil
        var history: [JSONValue] = []
        var occurrences: [JSONValue] = []
        var routines: [JSONValue] = []
        /// The answer to a deletion.
        var deletion: () throws -> JSONValue = { ["ok": true, "occurrence": nil] }
        func sent(_ method: String) -> [String] { requests.filter { $0.method == method }.map(\.path) }
    }

    private func open(_ server: Server, folder: URL = URL.temporaryDirectory.appending(path: "workout-\(UUID().uuidString)")) async -> (WorkoutStore, URL) {
        let store = WorkoutStore()
        store.request = { method, path, body in
            server.requests.append((method, path, body ?? .null))
            if path.hasSuffix("/bootstrap") {
                let count = server.history.count
                let summary: JSONValue = ["completed_workouts": JSONValue(count), "total_volume_kg": .number(server.history.reduce(0) { $0 + $1.exercises[0].sets[0].kg.double * 20 }), "total_duration_seconds": JSONValue(3000 * count)]
                let points = server.history.map { item -> JSONValue in
                    let set = item.exercises[0].sets[0]
                    return ["date": item["date"], "name": "Bench", "best_weight": set.kg, "best_reps": set.reps, "estimated_1rm": set.kg]
                }
                let week: JSONValue = ["target_sets": 20, "completed_sets": 2, "volume_kg": 400, "duration_seconds": 3000, "muscles": ["Chest": 2]]
                let best: JSONValue = ["name": "Bench", "heaviest_kg": 50, "most_reps": 10, "estimated_1rm": 50]
                var answer: JSONValue = ["history": .array(server.history), "routines": .array(server.routines), "occurrences": .array(server.occurrences)]
                answer["statistics"] = ["summary": summary, "weekly": ["2": week], "exercise_history": ["chest": .array(points)], "records": ["chest": best]]
                if !server.occurrences.isEmpty { answer["active_cycle"] = ["id": "c", "start_monday": "2026-12-14"] }
                if let features = server.features { answer["features"] = JSONValue(features) }
                return answer
            }
            if path.contains("/sessions?") { return ["sessions": .array(server.history)] }
            if method == "DELETE", path.contains("/sessions/") { return try server.deletion() }
            if method == "PATCH", path.contains("/routines/") { var saved = body ?? .null; saved["id"] = .string(String(path.split(separator: "/").last ?? "")); saved["revision"] = 9; saved["seeded"] = true; return ["routine": saved] }
            if path.hasSuffix("/sessions") { return ["session": ["id": .string("server-\(server.requests.count)"), "revision": 1, "routine_id": body?.routine_id ?? "", "exercises": []]] }
            return ["ok": true]
        }
        await store.open(uid: "test", folder: folder)
        return (store, folder)
    }

    @Test func aDeletedWorkoutDisappearsAtOnceAndStaysAway() async throws {
        let server = Server()
        server.history = [session("new", "2026-12-23", week: 2, day: "B", occurrenceID: "o-b", kg: 50), session("old", "2026-12-14", kg: 20)]
        server.occurrences = [["id": "o-b", "week": 2, "day": "B", "date": "2026-12-23", "status": "completed", "session_id": "new"]]
        let (store, folder) = await open(server)
        #expect(store.history.count == 2 && store.results(for: "chest").count == 2)
        store.delete(try #require(store.history.first))
        func check(_ store: WorkoutStore) throws {
            #expect(store.history.map(\.id) == ["old"] && store.fullHistory.map(\.id) == ["old"])
            #expect(store.results(for: "chest").map(\.kg) == [20])
            #expect(store.occurrences.map(\.status) == [.planned])
            #expect(WorkoutWeekDay.week(of: try #require(Format.day("2026-12-23")), occurrences: store.occurrences, history: store.history).map(\.state).contains(.done) == false)
            let total = try #require(store.data?.statistics)
            #expect(total.completedWorkouts == 1 && total.volumeKg == 400 && total.seconds == 3000)
            #expect(total.weekly["2"]?.done == 0 && total.weekly["2"]?.muscles["Chest"] == 0)
            #expect(total.records["chest"]?.heaviestKg == 20 && total.history["chest"]?.count == 1)
        }
        try check(store)
        // This website cannot delete yet, and still sends the workout.
        await store.refresh()
        try check(store)
        #expect(server.sent("DELETE").isEmpty)
        let (again, _) = await open(server, folder: folder)
        try check(again)
        // After its update the workout is deleted there too, once.
        server.features = ["delete_session"]
        server.deletion = { server.history.removeFirst(); return ["ok": true, "occurrence": ["id": "o-b", "week": 2, "day": "B", "date": "2026-12-23", "status": "planned"]] }
        await again.refresh()
        await again.refresh()
        #expect(server.sent("DELETE") == ["/api/admin/workout/sessions/new"])
        #expect(again.data?.statistics.completedWorkouts == 1 && again.deletions.allSatisfy(\.isSent))
    }

    /// Opening the app asks from several places at once. That is one request, but a change needs an answer from after it.
    @Test func screensShareOneAnswer() async throws {
        let server = Server(), (store, folder) = await open(server), answer = store.request
        var asked = 0, holds = true
        store.request = { method, path, body in
            if path.hasSuffix("/bootstrap") { asked += 1; while holds { try await Task.sleep(for: .milliseconds(5)) } }
            return try await answer(method, path, body)
        }
        let first = Task { await store.refresh(joins: true) }
        while asked == 0 { try await Task.sleep(for: .milliseconds(5)) }
        let others = (0..<3).map { _ in Task { await store.refresh(joins: true) } }
        try await Task.sleep(for: .milliseconds(50))
        holds = false
        for task in [first] + others { await task.value }
        #expect(asked == 1)
        // A workout is deleted while the answer is on its way.
        holds = true
        let second = Task { await store.refresh(joins: true) }
        while asked == 1 { try await Task.sleep(for: .milliseconds(5)) }
        let changed = Task { await store.refresh() }
        try await Task.sleep(for: .milliseconds(50))
        holds = false
        await second.value
        await changed.value
        #expect(asked == 3)
        // The older workouts were just fetched, and a restart remembers that.
        func fetched() -> Int { server.requests.count { $0.path.contains("/sessions?") } }
        #expect(fetched() == 1)
        _ = await open(server, folder: folder)
        #expect(fetched() == 1)
    }

    /// A workout is moved while an answer from before that is on its way.
    @Test func anOlderAnswerDoesNotUndoAChange() async throws {
        let server = Server()
        func planned(_ date: String, _ revision: Int) -> JSONValue { ["id": "o", "week": 1, "day": "A", "date": .string(date), "status": "planned", "revision": JSONValue(revision)] }
        server.occurrences = [planned("2027-01-04", 1)]
        let (store, _) = await open(server), answer = store.request
        var asked = 0, holds = true
        store.request = { method, path, body in
            if path.contains("/occurrences/") { server.occurrences = [planned("2027-01-06", 2)]; return ["occurrence": server.occurrences[0]] }
            guard path.hasSuffix("/bootstrap") else { return try await answer(method, path, body) }
            asked += 1
            let value = try await answer(method, path, body)
            while holds { try await Task.sleep(for: .milliseconds(5)) }
            return value
        }
        let refresh = Task { await store.refresh() }
        while asked == 0 { try await Task.sleep(for: .milliseconds(5)) }
        try await store.update(try #require(store.occurrences.first), date: "2027-01-06")
        holds = false
        await refresh.value
        #expect(store.occurrences.map(\.date) == ["2027-01-06"] && asked == 2)
    }

    /// The website gives the last hundred workouts. The ones before that stay on this device.
    @Test func oldWorkoutsStay() async throws {
        let server = Server(), first = Date(timeIntervalSince1970: 1_798_000_000)
        func workout(_ number: Int) -> JSONValue { session("w\(number)", Format.dayKey(first.addingTimeInterval(-Double(number) * 86_400))) }
        server.history = (0..<100).map(workout)
        let (store, _) = await open(server)
        #expect(store.fullHistory.count == 100)
        server.history = [workout(-1)] + server.history.dropLast()
        await store.refresh()
        await store.loadArchive(isAsked: true)
        #expect(store.fullHistory.count == 101 && store.fullHistory.contains { $0.id == "w99" } && store.results(for: "chest").count == 101)
        // One that is missing between the others was deleted on the website.
        server.history.removeAll { $0.id.string == "w50" }
        server.history.append(workout(99))
        await store.refresh()
        await store.loadArchive(isAsked: true)
        #expect(store.fullHistory.count == 100 && !store.fullHistory.contains { $0.id == "w50" })
    }

    /// Two machines with steps of their own do not mix.
    @Test func everyMachineHasItsOwnWeights() async throws {
        let server = Server()
        server.history = [(1, 39.0, 41.0), (2, 45, 48), (3, 52, 55), (4, 59, 62), (5, 66, 69)].map { number, down, row in
            func entry(_ id: String, _ kg: Double) -> JSONValue { ["exercise_id": .string(id), "load_type": "Machine or cable", "sets": [["kg": .number(kg), "reps": 10, "completed": true]]] }
            return ["id": .string("m\(number)"), "date": .string("2026-12-0\(number)"), "status": "completed", "exercises": [entry("down", down), entry("row", row)]]
        }
        let (store, _) = await open(server)
        func next(_ kg: Double, _ exercise: String) -> Double? { WorkoutMath.nextLoad(kg, in: store.loads(for: "Machine or cable", exerciseID: exercise)) }
        #expect(next(52, "down") == 59 && next(55, "row") == 62)
        // Nothing is known yet about the steps of a new one.
        #expect(next(50, "curl") == 52.5)
    }

    @Test func onlyAnAnswerAboutTheWorkoutCounts() async throws {
        let server = Server()
        server.features = ["delete_session"]
        server.history = [session("one", "2026-12-23")]
        // A page that does not exist has no reason in JSON.
        server.deletion = { throw APIError(status: 404, message: "Not found") }
        let (store, _) = await open(server)
        store.delete(try #require(store.history.first))
        await store.refresh()
        #expect(store.history.isEmpty && store.deletions.map(\.isSent) == [false])
        server.deletion = { throw APIError(status: 404, message: "Workout session not found", payload: ["error": "Workout session not found"]) }
        await store.refresh()
        #expect(store.deletions.map(\.isSent) == [true])
    }

    @Test func aPlannedWorkoutCanBeDoneAgainAfterDeleting() async throws {
        let server = Server()
        server.history = [session("new", "2026-12-23", week: 2, day: "B", occurrenceID: "o-b")]
        server.occurrences = [["id": "o-b", "week": 2, "day": "B", "date": "2026-12-23", "status": "completed", "session_id": "new", "exercises": [["exercise_id": "chest", "sets": 3]]]]
        let (store, _) = await open(server)
        store.delete(try #require(store.history.first))
        store.start(try #require(store.occurrences.first))
        #expect(store.occurrences.first?.status == .active)
        await store.flush()
        // The website would refuse the planned workout, because it still calls it completed.
        let start = try #require(server.requests.last { $0.method == "POST" }?.body)
        #expect(start.occurrence_id.isNull && start.routine.exercises.array.count == 1 && start.routine.day.string == "B")
    }

    @Test func builtInRoutinesArePutAwayAndComeBack() async throws {
        let server = Server()
        server.routines = [routine("baseline-b1-a", seeded: true, block: 1, day: "A"), routine("mine")]
        let (store, _) = await open(server)
        let builtIn = try #require(store.routines.first { $0.seeded }), own = try #require(store.routines.first { !$0.seeded })
        try await store.delete(builtIn)
        let archive = try #require(server.requests.last)
        #expect(archive.method == "PATCH" && archive.body.archived.bool && archive.body.base_revision.int == 4 && archive.body.exercises.array.count == 1)
        // Without a block the website leaves the planned workouts alone.
        #expect(archive.body.block.int == 0)
        #expect(store.routines.map(\.id) == ["mine"])
        try await store.restore(builtIn)
        let restore = try #require(server.requests.last)
        #expect(!restore.body.archived.bool && restore.body.base_revision.int == 9 && restore.body.block.int == 1 && restore.body.day.string == "A")
        #expect(store.routines.contains { $0.id == builtIn.id })
        try await store.delete(own)
        #expect(server.sent("DELETE") == ["/api/admin/workout/routines/mine"] && !store.routines.contains { $0.id == "mine" })
        try await store.restore(own)
        #expect(server.requests.last?.body.base_revision.int == 5)
        // A copy is a routine of your own, not a second day A of the built-in plan.
        try await store.duplicate(builtIn)
        #expect(server.requests.last?.path == "/api/admin/workout/routines" && server.requests.last?.body.day.isNull == true)
    }

    @Test func theActiveRoutineIsKnownAndCanBeReplaced() async throws {
        let server = Server()
        server.routines = [routine("one"), routine("two"), routine("baseline-b1-b", seeded: true, block: 1, day: "B")]
        server.occurrences = [["id": "o-b", "week": 2, "day": "B", "date": "2026-12-23", "status": "planned", "exercises": [["exercise_id": "chest", "sets": 3]]]]
        let (store, _) = await open(server)
        #expect(store.activeRoutineID == nil)
        store.start(store.routines[0])
        #expect(store.activeRoutineID == "one")
        await store.flush()
        store.replaceOpen { store.start(store.routines[1]) }
        #expect(store.activeRoutineID == "two" && store.showsLogger)
        await store.flush()
        // The old one is closed on the website before the new one starts.
        #expect(server.sent("POST").map { $0.hasSuffix("/discard") } == [false, true, false])
        store.replaceOpen { store.start(store.occurrences[0]) }
        #expect(store.activeRoutineID == "baseline-b1-b" && store.occurrences[0].status == .active)
        store.replaceOpen { store.startEmpty() }
        #expect(store.active != nil && store.activeRoutineID == nil)
    }

    @Test func aPlanGoesToTheWebsiteAsAWhole() async throws {
        let server = Server()
        let (store, _) = await open(server)
        #expect(!store.can("custom_plan"))
        let plan = WorkoutPlan(name: "Mine", weeks: 6, days: [.init(weekday: 2, routineID: "one")], deloadWeeks: [6])
        try await store.start(plan, monday: "2027-01-04")
        let created = try #require(server.requests.last { $0.method == "POST" })
        #expect(created.path.hasSuffix("/cycles") && created.body.plan == plan.json && created.body.start_monday.string == "2027-01-04")
        try await store.change(WorkoutCycle(["id": "c 1", "revision": 3]), to: plan)
        let changed = try #require(server.requests.last { $0.method == "PATCH" })
        #expect(changed.path.hasSuffix("/cycles/c%201") && changed.body.base_revision.int == 3 && changed.body.plan == plan.json)
        try await store.stop(WorkoutCycle(["id": "c"]))
        #expect(server.sent("DELETE") == ["/api/admin/workout/cycles/c"] && store.cycle == nil)
    }
}
