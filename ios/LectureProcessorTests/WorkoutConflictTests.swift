import Foundation
import Testing
@testable import LectureProcessor

/// The workout service in small (workout_service.py): one open workout at a time, and a new revision with every change.
@MainActor private final class Website {
    var sessions: [JSONValue] = []
    var profile: JSONValue = ["revision": 1, "bodyweight_kg": 70]
    var exercises: [JSONValue] = []
    var occurrences: [JSONValue] = []
    var requests: [(method: String, path: String, body: JSONValue)] = []
    var isOnline = true
    let routines: [JSONValue] = [
        ["id": "push", "name": "Push", "exercises": [["exercise_id": "bench", "sets": 3, "rep_min": 8, "rep_max": 12, "start_kg": 20, "rest_seconds": 90]]],
        ["id": "pull", "name": "Pull", "exercises": [["exercise_id": "row", "sets": 2, "rep_min": 8, "rep_max": 12, "start_kg": 30, "rest_seconds": 90]]],
    ]

    func session(_ id: String) -> JSONValue { sessions.first { $0.id.string == id } ?? .null }
    /// The reps of the sets that are done, for each exercise.
    func reps(_ id: String) -> [[Int]] { session(id).exercises.array.map { $0.sets.array.filter(\.completed.bool).map(\.reps.int) } }
    func status(_ id: String) -> String { session(id).status.string }
    func count(_ method: String, _ end: String) -> Int { requests.count { $0.method == method && $0.path.hasSuffix(end) } }
    /// Somebody does this on the website or on the other device.
    func change(_ id: String, _ change: (inout JSONValue) -> Void) {
        guard let index = sessions.firstIndex(where: { $0.id.string == id }) else { return }
        change(&sessions[index])
        sessions[index]["revision"] = JSONValue(sessions[index].revision.int + 1)
    }
    /// A workout that somebody started there, with this many sets done.
    @discardableResult
    func begin(_ routine: String, done: Int = 0) -> String {
        let id = create(["routine_id": .string(routine)]).id.string
        if done > 0 { change(id) { session in session["exercises"] = Self.exercises(session.exercises.array, done: done) } }
        return id
    }
    static func exercises(_ list: [JSONValue], done: Int) -> JSONValue {
        .array(list.map { entry in
            var entry = entry
            entry["sets"] = .array(entry.sets.array.enumerated().map { index, set in
                var set = set
                if index < done { (set["completed"], set["reps"], set["completed_at"]) = (true, 5, .string("2027-01-04T10:00:0\(index)Z")) }
                return set
            })
            return entry
        })
    }

    private var open: JSONValue? { sessions.last { ["active", "paused"].contains($0.status.string) } }
    private func create(_ body: JSONValue) -> JSONValue {
        let known = routines.first { $0.id == body.routine_id }, plan = known ?? body.routine
        let session: JSONValue = [
            "id": .string("s\(sessions.count + 1)"), "revision": 1, "status": "active", "name": plan.name, "routine_id": .string(known?.id.string ?? ""), "occurrence_id": body.occurrence_id, "date": "2027-01-04",
            "exercises": .array(plan.exercises.array.map { item in
                ["exercise_id": item.exercise_id, "exercise_name": item.exercise_id, "tracking_type": "weight_reps", "target_sets": item.sets, "rep_min": item.rep_min, "rep_max": item.rep_max, "rest_seconds": item.rest_seconds,
                 "sets": .array((0..<item.sets.int).map { ["id": .string("set-\($0 + 1)"), "type": "normal", "kg": item.start_kg, "reps": 0] })]
            }),
        ]
        sessions.append(session)
        return session
    }
    private static func refused(_ status: Int, _ message: String, current: JSONValue = .null) -> APIError { APIError(status: status, message: message, payload: current.isNull ? ["error": .string(message)] : ["error": .string(message), "current": current]) }
    private func save(_ index: Int, _ body: JSONValue) throws {
        if let base = body.base_revision.intOrNil, base != sessions[index].revision.int { throw Self.refused(409, "Revision conflict", current: sessions[index]) }
        for key in ["name", "notes", "elapsed_seconds", "status", "exercises"] where !body[key].isNull { sessions[index][key] = body[key] }
        sessions[index]["revision"] = JSONValue(sessions[index].revision.int + 1)
    }

    func answer(_ method: String, _ path: String, _ body: JSONValue) throws -> JSONValue {
        guard isOnline else { throw APIError.offline }
        requests.append((method, path, body))
        let parts = path.split(separator: "?")[0].split(separator: "/").map(String.init).dropFirst(3)
        switch (method, parts.first ?? "", parts.count) {
        case ("GET", "bootstrap", _):
            let done = sessions.filter { $0.status.string == "completed" }
            return ["features": ["delete_session", "custom_plan"], "profile": profile, "routines": .array(routines), "exercises": .array(exercises), "occurrences": .array(occurrences), "history": .array(done.reversed()), "active_session": open ?? .null,
                    "active_cycle": occurrences.isEmpty ? .null : ["id": "c", "start_monday": "2027-01-04"]]
        case ("GET", "sessions", _): return ["sessions": .array(sessions.filter { $0.status.string == "completed" }.reversed())]
        case ("POST", "sessions", 1):
            if let open { return ["resumed": true, "session": open] }
            return ["resumed": false, "session": create(body)]
        case ("PATCH", "routines", _): throw Self.refused(409, "Revision conflict", current: ["id": "push", "name": "Push B", "revision": 7, "seeded": true, "exercises": routines[0].exercises])
        case ("PUT", "bodyweight", _):
            profile["bodyweight_kg"] = body.weight_kg
            profile["revision"] = JSONValue(profile.revision.int + 1)
            return ["profile": profile]
        case ("PUT", _, _):
            guard body.base_revision == profile.revision else { throw Self.refused(409, "Revision conflict", current: profile) }
            if parts.first == "start-tests" { profile["start_tests"] = body.tests } else { for (key, value) in body.object where key != "base_revision" { profile[key] = value } }
            profile["revision"] = JSONValue(profile.revision.int + 1)
            return ["profile": profile]
        case ("PATCH", "exercises", _):
            guard let index = exercises.firstIndex(where: { $0.id.string == parts.last }) else { throw Self.refused(404, "Exercise not found") }
            guard body.base_revision == exercises[index].revision else { throw Self.refused(409, "Revision conflict", current: exercises[index]) }
            for (key, value) in body.object where key != "base_revision" { exercises[index][key] = value }
            exercises[index]["revision"] = JSONValue(exercises[index].revision.int + 1)
            return ["exercise": exercises[index]]
        case ("PATCH", "occurrences", _): throw Self.refused(404, "Workout occurrence not found")
        default: break
        }
        guard parts.first == "sessions", parts.count > 1, let index = sessions.firstIndex(where: { $0.id.string == parts.dropFirst().first }) else { throw Self.refused(404, "Workout session not found") }
        let status = sessions[index].status.string
        switch (method, parts.last ?? "") {
        case ("POST", "finish"):
            if status == "completed" { return ["session": sessions[index]] }
            try save(index, body)
            sessions[index]["status"] = "completed"
        case ("POST", "discard"):
            if status == "completed" { throw Self.refused(409, "Completed workouts cannot be discarded.") }
            sessions[index]["status"] = "discarded"
        case ("DELETE", _): return ["ok": true, "session": sessions.remove(at: index)]
        default:
            if ["completed", "discarded"].contains(status) { throw Self.refused(409, "Completed or discarded workouts are immutable.") }
            try save(index, body)
        }
        return ["session": sessions[index]]
    }
}

/// Two versions of one workout, or two workouts where one can be open. Every choice keeps the sets that it says it keeps.
@MainActor @Suite(.serialized) struct WorkoutConflictTests {
    private func open(_ website: Website) async -> WorkoutStore {
        let store = WorkoutStore()
        store.request = { try website.answer($0, $1, $2 ?? .null) }
        await store.open(uid: "test", folder: URL.temporaryDirectory.appending(path: "workout-\(UUID().uuidString)"))
        return store
    }
    /// Checks off sets of the first exercise with these reps.
    private func log(_ store: WorkoutStore, _ reps: [Int]) {
        store.edit { session in
            for (index, count) in reps.enumerated() {
                session.exercises[0].sets[index].completed = true
                session.exercises[0].sets[index].reps = count
                session.exercises[0].sets[index].completedAt = "2027-01-04T11:00:0\(index)Z"
            }
        }
    }
    private func reps(_ session: WorkoutSession?) -> [Int] { session?.exercises.first?.sets.filter(\.completed).map(\.reps) ?? [] }

    /// Push is open here with two sets, and on the other device somebody did one of five reps.
    private func changedElsewhere() async throws -> (WorkoutStore, Website, WorkoutLog) {
        let website = Website(), store = await open(website)
        store.start(store.routines[0])
        await store.flush()
        website.change("s1") { $0["exercises"] = Website.exercises($0.exercises.array, done: 1) }
        log(store, [10, 9])
        await store.flush()
        let conflict = try #require(store.conflicted)
        guard case .changed(let other) = conflict.conflict else { Issue.record("Not seen as changed"); throw APIError.offline }
        #expect(store.sync == .conflict && reps(other) == [5] && reps(conflict.session) == [10, 9])
        // Nothing of either side was written over while nobody chose.
        #expect(website.reps("s1") == [[5]])
        return (store, website, conflict)
    }

    @Test func keepingMineSendsMySets() async throws {
        let (store, website, log) = try await changedElsewhere()
        await store.keepMine(log)
        #expect(website.reps("s1") == [[10, 9]] && store.conflicted == nil && store.sync == .done && store.active?.isClean == true)
        // And the workout goes on.
        self.log(store, [10, 9, 8])
        store.finish(elapsed: 1800)
        await store.flush()
        #expect(website.reps("s1") == [[10, 9, 8]] && website.status("s1") == "completed" && store.queue.isEmpty)
    }

    @Test func theOtherVersionTakesTheirSets() async throws {
        let (store, website, log) = try await changedElsewhere()
        await store.useTheirs(log)
        #expect(reps(store.active?.session) == [5] && store.conflicted == nil && store.active?.isClean == true)
        self.log(store, [5, 7])
        await store.flush()
        #expect(website.reps("s1") == [[5, 7]] && store.sync == .done)
    }

    /// The workout was finished here before the change was seen.
    @Test func aFinishedWorkoutCanStillBeKept() async throws {
        let website = Website(), store = await open(website)
        store.start(store.routines[0])
        await store.flush()
        website.change("s1") { $0["notes"] = "From the website" }
        log(store, [10, 9, 8])
        store.finish(elapsed: 1800)
        await store.flush()
        #expect(website.status("s1") == "active" && store.unsentWorkouts.count == 1)
        await store.keepMine(try #require(store.conflicted))
        #expect(website.status("s1") == "completed" && website.reps("s1") == [[10, 9, 8]] && store.queue.isEmpty)
    }

    /// Pull is open on the website with a set done, and Push was done here without a connection.
    private func otherOpen() async throws -> (WorkoutStore, Website, WorkoutLog) {
        let website = Website(), store = await open(website)
        website.isOnline = false
        store.start(store.routines[0])
        log(store, [10, 9, 8])
        store.finish(elapsed: 1800)
        await store.flush()
        website.begin("pull", done: 1)
        website.isOnline = true
        await store.flush()
        let conflict = try #require(store.conflicted)
        guard case .otherOpen(let other) = conflict.conflict else { Issue.record("Not seen as another workout"); throw APIError.offline }
        #expect(other.id == "s1" && reps(other) == [5] && reps(conflict.session) == [10, 9, 8] && website.sessions.count == 1)
        return (store, website, conflict)
    }

    @Test(arguments: [true, false]) func closingTheOtherWorkoutSendsThisOne(finish: Bool) async throws {
        let (store, website, log) = try await otherOpen()
        try await store.closeOther(log, finish: finish)
        #expect(website.status("s1") == (finish ? "completed" : "discarded") && website.reps("s1") == [[5]])
        #expect(website.status("s2") == "completed" && website.reps("s2") == [[10, 9, 8]] && store.queue.isEmpty && store.sync == .done)
    }

    /// On the other device that workout was finished and deleted before the question was answered here.
    @Test(arguments: [true, false]) func aWorkoutThatIsGoneIsNotInTheWay(finish: Bool) async throws {
        let (store, website, log) = try await otherOpen()
        website.sessions.removeAll()
        try await store.closeOther(log, finish: finish)
        #expect(website.sessions.count == 1 && website.status("s1") == "completed" && website.reps("s1") == [[10, 9, 8]] && store.conflicted == nil && store.queue.isEmpty)
    }

    @Test func givingUpThisWorkoutTakesTheOtherOne() async throws {
        let (store, website, log) = try await otherOpen()
        await store.useTheirs(log)
        #expect(store.active?.session.id == "s1" && reps(store.active?.session) == [5] && store.unsentWorkouts.isEmpty)
        #expect(website.sessions.count == 1 && website.status("s1") == "active")
    }

    /// Somebody finished the workout on the website while sets were logged here.
    @Test func aClosedWorkoutCanBeSavedNextToIt() async throws {
        let website = Website(), store = await open(website)
        store.start(store.routines[0])
        await store.flush()
        website.change("s1") { $0["status"] = "completed" }
        log(store, [10, 9])
        await store.flush()
        let closed = try #require(store.conflicted)
        #expect(closed.conflict == .closed && website.reps("s1") == [[]])
        await store.saveSeparately(closed)
        #expect(website.reps("s2") == [[10, 9]] && website.reps("s1") == [[]] && store.conflicted == nil && store.sync == .done)
        store.finish(elapsed: 1800)
        await store.flush()
        #expect(website.status("s2") == "completed" && website.reps("s2") == [[10, 9]] && store.queue.isEmpty)
    }

    @Test func aClosedWorkoutCanBeDropped() async throws {
        let website = Website(), store = await open(website)
        store.start(store.routines[0])
        await store.flush()
        website.change("s1") { $0["status"] = "discarded" }
        log(store, [10])
        await store.flush()
        await store.useTheirs(try #require(store.conflicted))
        #expect(store.active == nil && store.queue.isEmpty && store.sync == .done)
    }

    /// The website made the workout, but its answer got lost. Starting once more gives the same one, with the sets from here.
    @Test func aLostStartIsNotAnotherWorkout() async throws {
        let website = Website(), store = await open(website)
        var loses = true
        store.request = { method, path, body in
            let answer = try website.answer(method, path, body ?? .null)
            if loses, method == "POST", path.hasSuffix("/sessions") { loses = false; throw APIError.offline }
            return answer
        }
        store.start(store.routines[0])
        await store.flush()
        #expect(store.sync == .waiting && website.sessions.count == 1)
        log(store, [10, 9])
        await store.flush()
        #expect(store.conflicted == nil && store.active?.session.id == "s1" && website.sessions.count == 1 && website.reps("s1") == [[10, 9]])
    }

    @Test func aWeightWithoutAConnectionIsSentLater() async throws {
        let website = Website(), store = await open(website)
        website.isOnline = false
        store.logWeight(71.5, on: "2027-01-04")
        store.logWeight(72, on: "2027-01-04")
        await store.flush()
        #expect(store.data?.weights.map(\.kg) == [72] && store.queue.weights.count == 1)
        website.isOnline = true
        await store.flush()
        #expect(website.count("PUT", "/bodyweight") == 1 && website.profile.bodyweight_kg.double == 72 && store.queue.isEmpty)
        // The settings were changed elsewhere after that. Saving twice keeps the values on screen.
        website.profile["revision"] = 9
        await #expect(throws: APIError.self) { try await store.saveProfile(["optional_day_enabled": false]) }
        try await store.saveProfile(["optional_day_enabled": false])
        #expect(website.profile.revision.int == 10 && store.data?.profile.optionalDay == false)
    }

    /// Something was changed on the other device. Saving again works, and says so in words that somebody understands.
    @Test func savingAgainWorksAfterAChangeElsewhere() async throws {
        let website = Website()
        website.exercises = [["id": "bench", "name": "Bench", "tracking_type": "weight_reps", "revision": 1]]
        let store = await open(website)
        (website.profile["revision"], website.exercises[0]["revision"]) = (5, 5)
        let test = WorkoutStartTest(["exercise_id": "bench", "test_kg": 40, "test_reps": 9])
        let first = await #expect(throws: APIError.self) { try await store.saveStartTests([test]) }
        #expect(first?.message != "Revision conflict")
        try await store.saveStartTests([test])
        #expect(website.profile.start_tests[0].test_kg.double == 40)
        var bench = try #require(store.exercises.first)
        bench.name = "Bench press"
        await #expect(throws: APIError.self) { try await store.save(bench) }
        bench.revision = try #require(store.exercises.first?.revision)
        try await store.save(bench)
        #expect(website.exercises[0].name.string == "Bench press" && store.exercises.first?.name == "Bench press")
        // A routine is taken over as it is now, so putting it away does not write older exercises over the newer ones.
        await #expect(throws: APIError.self) { try await store.delete(WorkoutRoutine(["id": "push", "name": "Push", "seeded": true])) }
        #expect(store.routines.first { $0.id == "push" }.map { [$0.name, "\($0.revision)"] } == ["Push B", "7"])
    }

    /// The plan was replaced on the other device, so this planned workout does not exist any more.
    @Test func aWorkoutThatIsNoLongerPlannedLeavesTheList() async throws {
        let website = Website()
        website.occurrences = [["id": "o1", "cycle_id": "c", "week": 1, "day": "A", "date": "2027-01-06", "status": "planned", "revision": 1, "routine_id": "push"]]
        let store = await open(website), item = try #require(store.occurrences.first)
        website.occurrences = []
        await #expect(throws: APIError.self) { try await store.update(item, date: "2027-01-07") }
        #expect(store.occurrences.isEmpty)
    }

    private func done(_ number: Int) -> JSONValue {
        let moment = Date(timeIntervalSince1970: 1_790_000_000 + Double(number) * 86_400).formatted(.iso8601)
        return ["id": .string("w\(number)"), "status": "completed", "name": .string("Workout \(number)"), "occurrence_id": .string("o\(number)"), "routine_id": .string(number == 1 ? "pull" : "push"), "date": .string(String(moment.prefix(10))), "finished_at": .string(moment),
                "exercises": [["exercise_id": .string(number == 1 ? "row" : "bench"), "tracking_type": "weight_reps", "sets": [["id": "set-1", "kg": 30, "reps": 8, "completed": true, "completed_at": .string(moment)]]]]]
    }

    /// The website sends the latest thirty. What was deleted on the other device leaves this one with the next answer, and what is older stays.
    @Test func aWorkoutDeletedElsewhereGoesHereToo() async throws {
        let website = Website()
        website.sessions = (1...40).map(done)
        let store = await open(website)
        store.request = { method, path, body in
            var answer = try website.answer(method, path, body ?? .null)
            if path.hasSuffix("/bootstrap") { answer["history"] = .array(Array(answer.history.array.prefix(30))) }
            return answer
        }
        await store.loadArchive(isAsked: true)
        #expect(store.fullHistory.count == 40)
        website.sessions.removeAll { ["w35", "w2"].contains($0.id.string) }
        await store.refresh()
        // Number 2 is older than the thirty, so that one waits for the next time the older ones are asked for.
        #expect(store.fullHistory.count == 39 && !store.fullHistory.contains { $0.id == "w35" } && store.results(for: "bench").count == 38)
        website.sessions.removeAll { $0.id.string != "w40" }
        await store.refresh()
        #expect(store.fullHistory.map(\.id) == ["w40"])
    }

    /// More than thirty workouts ago is not never.
    @Test func whatWasDoneLongAgoIsStillLastTime() async throws {
        let website = Website()
        website.sessions = (1...40).map(done)
        let store = await open(website), answer = store.request
        store.request = { method, path, body in
            var value = try await answer(method, path, body)
            if path.hasSuffix("/bootstrap") { value["history"] = .array(Array(value.history.array.prefix(30))) }
            return value
        }
        await store.refresh()
        #expect(store.history.count == 30 && store.previousSession(with: "row")?.session.id == "w1")
        website.isOnline = false
        store.start(try #require(store.routines.first { $0.id == "pull" }))
        #expect(store.active?.session.exercises.first?.previous.map(\.kg) == [30])
    }

    /// The warning stays while it is true, also when the workout is sent in the meantime.
    /// What goes on to Strava: once for every workout that is saved, and only when the website has it.
    @Test func aSavedWorkoutIsPassedOnOnce() async throws {
        let website = Website(), store = await open(website)
        var passed: [(id: String, reps: [Int])] = []
        store.onFinished = { passed.append(($0.id, self.reps($0))) }
        let routine = try #require(store.routines.first)
        website.isOnline = false
        store.start(routine)
        log(store, [9, 8])
        store.finish(elapsed: 1800)
        await store.flush()
        #expect(passed.isEmpty)
        website.isOnline = true
        await store.flush()
        await store.refresh()
        #expect(passed.map(\.id) == ["s1"] && passed.first?.reps == [9, 8])

        store.start(routine)
        log(store, [5])
        store.discard()
        await store.flush()
        #expect(passed.count == 1)
    }

    @Test func aFullDeviceKeepsItsWarning() async throws {
        let website = Website(), store = WorkoutStore(), folder = URL.temporaryDirectory.appending(path: "workout-\(UUID().uuidString)")
        store.request = { try website.answer($0, $1, $2 ?? .null) }
        await store.open(uid: "test", folder: folder)
        store.start(store.routines[0])
        #expect(!store.cannotSave)
        // Nothing can be written over a folder with the name of the file.
        let file = folder.appending(path: "queue.json")
        try FileManager.default.removeItem(at: file)
        try FileManager.default.createDirectory(at: file, withIntermediateDirectories: false)
        log(store, [10])
        await store.flush()
        #expect(store.cannotSave && store.sync == .done && website.reps("s1") == [[10]])
        try FileManager.default.removeItem(at: file)
        log(store, [10, 9])
        #expect(!store.cannotSave && WorkoutDisk(folder: folder).loadQueue().logs.first.map { reps($0.session) } == [10, 9])
    }
}
