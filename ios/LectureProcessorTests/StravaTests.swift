import Foundation
import Testing
@testable import LectureProcessor

/// Strava in small: what it answers is set by each test.
@MainActor private final class FakeStrava {
    var requests: [URLRequest] = []
    var activities: [JSONValue] = []
    /// Answers for the next uploads. Without one an upload works out.
    var uploads: [(status: Int, body: JSONValue)] = []
    var isOnline = true
    /// The upload arrives, but its answer does not.
    var losesAnswer = false
    var goodToken = "access-1"
    var refreshes = true
    var neverReady = false
    var scope = "read activity:write activity:read"
    /// Strava knows an upload by its external id. After the activity was deleted, the same one only gives back the old upload.
    var remembersDeleted = false
    private var known: [String: Int] = [:]
    private var made = 0

    func count(_ method: String, _ end: String) -> Int { requests.count { $0.httpMethod == method && $0.url!.path.hasSuffix(end) } }
    var sent: [String] { requests.filter { $0.httpMethod == "POST" && $0.url!.path.hasSuffix("/uploads") }.map { String(decoding: $0.httpBody ?? Data(), as: UTF8.self) } }

    func answer(_ request: URLRequest) throws -> (Data, URLResponse) {
        guard isOnline else { throw URLError(.notConnectedToInternet) }
        requests.append(request)
        func reply(_ body: JSONValue, _ status: Int = 200) throws -> (Data, URLResponse) { (try JSONEncoder().encode(body), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!) }
        let path = request.url!.path, body = String(decoding: request.httpBody ?? Data(), as: UTF8.self)
        if path.hasSuffix("/oauth/revoke") { return try reply(.null) }
        if path.hasSuffix("/oauth/token") {
            guard body.contains("client_secret=secret"), refreshes || body.contains("authorization_code") else { return try reply(["message": "Bad Request"], 400) }
            goodToken = "access-\(requests.count)"
            return try reply(["access_token": .string(goodToken), "refresh_token": .string("refresh-\(requests.count)"), "expires_in": 21600, "scope": .string(scope), "athlete": ["firstname": "Sam", "lastname": "Example"]])
        }
        guard request.value(forHTTPHeaderField: "Authorization") == "Bearer " + goodToken else { return try reply(["message": "Authorization Error"], 401) }
        if path.hasSuffix("/athlete/activities") { return try reply(.array(activities)) }
        if request.httpMethod == "POST" {
            if !uploads.isEmpty { let next = uploads.removeFirst(); return try reply(next.body, next.status) }
            let name = body.firstMatch(of: /name="external_id"\r\n\r\n([^\r]+)/).map { String($0.1) } ?? ""
            if remembersDeleted, let old = known[name] { return try reply(state(old), 201) }
            made += 1
            known[name] = made
            activities.append(["id": JSONValue(700 + made), "external_id": .string(name + ".json"), "sport_type": "WeightTraining", "start_date": "2027-01-04T04:00:00Z", "elapsed_time": 3600])
            if losesAnswer { throw URLError(.networkConnectionLost) }
            return try reply(["id": JSONValue(made), "id_str": .string("\(made)"), "error": nil, "status": "Your activity is still being processed.", "activity_id": nil], 201)
        }
        return try reply(state(Int(path.split(separator: "/").last ?? "") ?? 0))
    }
    private func state(_ id: Int) -> JSONValue {
        let isThere = activities.contains { $0.id.int == 700 + id }
        if neverReady { return ["id": JSONValue(id), "error": nil, "status": "Your activity is still being processed.", "activity_id": nil] }
        return ["id": JSONValue(id), "error": nil, "status": isThere ? "Your activity is ready." : "The created activity has been deleted.", "activity_id": isThere ? JSONValue(700 + id) : nil]
    }
}

@MainActor private final class Box { var values: [String: Data] = [:] }

@MainActor struct StravaTests {
    private let strava = FakeStrava()
    private let box = Box()
    private let folder = FileManager.default.temporaryDirectory.appending(path: "strava-\(UUID().uuidString)")

    private func makeStore(uid: String = "me") -> StravaStore {
        let store = StravaStore(folder: folder, look: { [box] in box.values[$0].map(Keychain.Found.value) ?? .nothing }, write: { [box] in box.values[$1] = $0 })
        store.request = { [strava] in try strava.answer($0) }
        store.pause = { _ in }
        store.countsWarmups = { false }
        store.signIn = { url, scheme in
            let items = URLComponents(url: url, resolvingAgainstBaseURL: false)!.queryItems!
            func value(_ name: String) -> String { items.first { $0.name == name }!.value! }
            return URL(string: "\(value("redirect_uri"))?state=\(value("state"))&code=abc&scope=read,activity:write")!
        }
        store.open(uid: uid)
        return store
    }
    private func connected() async throws -> StravaStore {
        let store = makeStore()
        try await store.connect(clientID: " 123 ", secret: "secret\n")
        return store
    }
    private func set(_ kg: Double, _ reps: Int, _ kind: WorkoutSetKind = .normal, done: Bool = true) -> JSONValue {
        ["id": .string(UUID().uuidString), "type": .string(kind.rawValue), "kg": .number(kg), "reps": JSONValue(reps), "completed": .bool(done), "completed_at": "2027-01-04T04:20:00Z"]
    }
    private func exercise(_ name: String, _ group: String = "", _ load: String = "DB pair", tracking: String = "weight_reps", pair: Int = 1, sets: [JSONValue]) -> JSONValue {
        ["exercise_id": .string(name), "exercise_name": .string(name), "muscle_group": .string(group), "load_type": .string(load), "tracking_type": .string(tracking), "pair_multiplier": JSONValue(pair), "notes": "sore shoulder", "sets": .array(sets)]
    }
    private func workout(_ id: String = "s1", _ exercises: [JSONValue]? = nil) -> WorkoutSession {
        WorkoutSession(["id": .string(id), "name": "Full body A", "status": "completed", "started_at": "2027-01-04T04:00:00+00:00", "finished_at": "2027-01-04T05:00:00+00:00", "elapsed_seconds": 3600, "bodyweight_kg": 81.5, "notes": "slept badly",
                        "exercises": .array(exercises ?? [exercise("DB Floor Press", "Chest", pair: 2, sets: [set(10, 10, .warmup), set(24, 9), set(24, 8), set(24, 8, done: false)])])])
    }

    // MARK: The file

    @Test(arguments: [
        ("Weighted Pull-Up", "Back/Lats", "Backpack/BW", "PULL_UP_GENERIC"), ("Lean-Back Pull-Up", "Mid-Back", "Backpack/BW", "GIRONDA_STERNUM_PULL_UP"), ("Weighted Chin-Up", "Back/Lats", "Backpack/BW", "WEIGHTED_CHIN_UP"),
        ("Deficit Push-Up With Backpack", "Chest", "Backpack/BW", "PUSH_UP_GENERIC"), ("Feet-Elevated Push-Up", "Chest", "Backpack/BW", "DECLINE_PUSH_UP"), ("Close-Grip Push-Up Rest-Pause", "Triceps", "Backpack/BW", "DIAMOND_PUSH_UP"),
        ("Bulgarian Split Squat", "Quads/Glutes", "DB pair", "DUMBBELL_BULGARIAN_SPLIT_SQUATS"), ("Front-Foot-Elevated Split Squat", "Quads/Glutes", "DB pair", "DUMBBELL_SPLIT_SQUAT"), ("DB Reverse Lunge - Long Stride", "Quads/Glutes", "DB pair", "DUMBBELL_REVERSE_LUNGE"),
        ("1-Arm DB Row - Elbow-In", "Back/Lats", "Single DB", "DUMBBELL_ROW"), ("DB Row + Kelso Shrug", "Mid-Back", "Single DB", "DUMBBELL_ROW"), ("DB Pullover", "Back/Lats", "Single DB", "DUMBBELL_PULLOVER"),
        ("Bent-Over Reverse DB Flye", "Rear Delts", "DB pair", "DUMBBELL_REAR_DELT_FLY"), ("Rear Delt Mechanical Dropset", "Rear Delts", "DB pair", "DUMBBELL_REAR_DELT_FLY"), ("Seated DB Shoulder Press", "Shoulders", "DB pair", "SEATED_DUMBBELL_SHOULDER_PRESS"),
        ("Standing DB Arnold Press", "Shoulders", "DB pair", "ARNOLD_PRESS"), ("Seated DB French Press", "Triceps", "Single DB", "OVERHEAD_DUMBBELL_TRICEPS_EXTENSION"), ("DB Triceps Kickback", "Triceps", "DB pair", "DUMBBELL_KICKBACK"),
        ("Inverse DB Zottman Curl", "Biceps", "DB pair", "DUMBBELL_ZOTTMAN_CURL"), ("Cross-Body Hammer Curl", "Biceps", "DB pair", "CROSS_BODY_HAMMER_CURL"), ("Supinating DB Curl", "Biceps", "DB pair", "STANDING_DUMBBELL_BICEPS_CURL"),
        ("Paused DB RDL", "Hamstrings", "DB pair", "DUMBBELL_ROMANIAN_DEADLIFTS"), ("Hanging Leg Raise", "Abs", "Bodyweight", "HANGING_LEG_RAISE"), ("Connected-Bar Floor Press", "Chest", "DB pair", "DUMBBELL_FLOOR_PRESS"),
        // The same words with other equipment, and words that mean more than one thing.
        ("Bench press", "Chest", "Barbell", "BARBELL_BENCH_PRESS"), ("Incline press", "Chest", "Gym dumbbells", "INCLINE_DUMBBELL_BENCH_PRESS"), ("Incline DB Row", "Back", "DB pair", "DUMBBELL_ROW"), ("Incline curl", "Biceps", "Gym dumbbells", "INCLINE_DUMBBELL_BICEPS_CURL"),
        ("Leg press", "Legs", "Machine or cable", "MACHINE_LEG_PRESS"), ("Seated cable row", "Back", "Machine or cable", "SEATED_CABLE_ROW"), ("Squat", "Quads", "Barbell", "BARBELL_BACK_SQUAT"), ("Romanian deadlift", "Hamstrings", "Barbell", "BARBELL_ROMANIAN_DEADLIFT"),
        ("Triceps pushdown", "Triceps", "Machine or cable", "CABLE_TRICEPS_PUSHDOWN"), ("Lat pulldown", "Lats", "Machine or cable", "LAT_PULLDOWN"), ("Dips", "Chest", "Bodyweight", "CHEST_DIP"),
        // A name of your own: the muscle group decides.
        ("My favourite", "Biceps", "", "CURL_GENERIC"), ("Something else", "", "", "TOTAL_BODY_GENERIC"),
    ])
    func everyExerciseHasANameAtStrava(name: String, group: String, load: String, expected: String) {
        #expect(StravaExercise.type(name: name, group: group, load: load) == expected)
    }

    @Test func theFileHasTheSetsThatWereDoneAndNothingPrivate() throws {
        let zone = TimeZone(identifier: "Europe/Amsterdam")!, settings = StravaSettings()
        let session = workout("s1", [
            exercise("DB Floor Press", "Chest", pair: 2, sets: [set(10, 10, .warmup), set(24, 9), set(22.5, 8), set(24, 8, done: false)]),
            exercise("Plank", "Abs", "Bodyweight", tracking: "duration", sets: [["id": "p", "type": "normal", "duration_seconds": 75, "completed": true]]),
            exercise("Assisted Pull-Up", "Lats", "Machine or cable", tracking: "assisted_bodyweight", sets: [set(20, 6)]),
            exercise("Push-Up", "Chest", "Bodyweight", tracking: "bodyweight", sets: [set(0, 15)]),
        ])
        let file = try #require(StravaWorkout.file(session, settings: settings, warmups: false, timeZone: zone))
        #expect(file.start_time.string == "2027-01-04T04:00:00Z" && file.utc_offset.int == 3600 && file.elapsed_time.int == 3600 && file.version.string == "1.0")
        #expect(file.sets.array == [
            ["exercise_type": "DUMBBELL_FLOOR_PRESS", "repetitions": 9, "weight": 24], ["exercise_type": "DUMBBELL_FLOOR_PRESS", "repetitions": 8, "weight": 22.5],
            ["exercise_type": "PLANK_GENERIC", "duration": 75], ["exercise_type": "MACHINE_ASSISTED_PULL_UP", "repetitions": 6], ["exercise_type": "PUSH_UP_GENERIC", "repetitions": 15],
        ])
        let text = String(decoding: try JSONEncoder().encode(file), as: UTF8.self) + StravaWorkout.text(session, warmups: true)
        #expect(!text.contains("sore") && !text.contains("slept") && !text.contains("81.5"))

        let both = try #require(StravaWorkout.file(session, settings: StravaSettings(addsPairs: true), warmups: true, timeZone: zone))
        #expect(both.sets.array.prefix(3).map(\.weight.double) == [20, 48, 45])
    }

    /// The format that was asked for: each exercise with its equipment and sets, and the muscles at the end.
    @Test func theDescriptionHasTheSetsAndThenTheMuscles() {
        let session = workout("s1", [
            exercise("Bench Press", "Chest", "Barbell", sets: [set(20, 12, .warmup), set(50, 10), set(52.5, 9), set(50, 8, done: false)]),
            exercise("DB Biceps Curl", "Biceps", "Gym dumbbells", pair: 2, sets: [set(16, 8)]),
            exercise("Seated Cable Row, V-Grip", "Upper back", "Machine or cable", sets: [set(59, 8)]),
            exercise("Weighted Pull-Up", "Lats", "Backpack/BW", tracking: "weighted_bodyweight", sets: [set(5, 7), set(0, 9)]),
            exercise("Assisted Dip", "Triceps", "Machine or cable", tracking: "assisted_bodyweight", sets: [set(20, 6)]),
            exercise("Side Plank", "Abs", "Custom", tracking: "duration", sets: [["id": "p", "type": "normal", "duration_seconds": 75, "completed": true]]),
            exercise("Leg Press", "Legs", "Machine or cable", sets: [set(100, 10, done: false)]),
        ])
        let parts = StravaWorkout.text(session, warmups: false).components(separatedBy: "\n\n")
        func sets(_ results: String...) -> String { results.enumerated().map { loc("Set \($0.offset + 1): \($0.element)") }.joined(separator: "\n") }
        #expect(parts.dropLast() == [
            "Bench Press (\(loc("Barbell")))\n" + sets("50kg x 10", "\(WorkoutFormat.number(52.5))kg x 9"), "DB Biceps Curl (\(loc("Dumbbell")))\n" + sets("16kg x 8"), "Seated Cable Row, V-Grip (\(loc("Machine")))\n" + sets("59kg x 8"),
            "Weighted Pull-Up (\(loc("Bodyweight")))\n" + sets("+5kg x 7", loc("\(9) reps")), "Assisted Dip (\(loc("Machine")))\n" + sets("-20kg x 6"), "Side Plank (\(loc("Bodyweight")))\n" + sets("1:15"),
        ])
        let last = (parts.last ?? "").components(separatedBy: "\n")
        #expect(last.count == 2 && last[0].contains(Muscle.chest.name) && last[1].contains(Muscle.forearms.name))
        #expect(StravaWorkout.text(session, warmups: true).contains("20kg x 12"))
    }

    /// The list of what was sent is in the same file, so it may never become unreadable.
    @Test func aFileOfTheFirstVersionStaysReadable() throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try Data(#"{"settings":{"isAutomatic":true,"visibility":"only_me","namesMuscles":false,"addsPairs":true},"posts":{"s1":{"state":"done","activityID":"42"}}}"#.utf8).write(to: folder.appending(path: "me.json"))
        let store = makeStore()
        #expect(store.post(workout())?.activityID == "42" && store.settings.addsPairs && !store.settings.describes && store.settings.visibility == .onlyMe)
    }

    @Test func aWorkoutThatWasDeletedAtStravaCanGoAgain() async throws {
        let store = try await connected()
        store.add(workout())
        await store.finish()
        // Still there: nothing is doubled.
        store.send(workout())
        await store.finish()
        #expect(strava.sent.count == 1 && store.post(workout())?.activityID == "701")
        strava.activities = []
        strava.remembersDeleted = true
        store.send(workout())
        await store.finish()
        // The first try only gets the old answer back; the second one goes as a new workout.
        #expect(strava.sent.count == 3 && strava.activities.count == 1 && store.post(workout())?.activityID == "702")
    }

    /// What the first version left behind: an upload that Strava answers with "deleted" for ever.
    @Test func aWorkoutThatGotStuckGoesAfterAnUpdate() async throws {
        let store = try await connected()
        store.add(workout())
        await store.finish()
        strava.activities = []
        strava.remembersDeleted = true
        let session = String(decoding: try JSONEncoder().encode(workout()), as: UTF8.self)
        try Data(#"{"settings":{"isAutomatic":true,"visibility":"usual","namesMuscles":true,"addsPairs":true},"posts":{"s1":{"state":"processing","uploadID":"1","session":\#(session)}}}"#.utf8).write(to: folder.appending(path: "me.json"))
        let later = makeStore()
        later.run()
        await later.finish()
        #expect(later.post(workout())?.state == .done && later.post(workout())?.activityID == "702" && strava.sent.count == 2)
        #expect(strava.sent.last?.contains("management-s1-again-1") == true && strava.sent.last?.contains("04:00:01Z") == true)
    }

    /// Strava can also say nothing at all. Then the user can send it again after a while, and it does not stand there twice.
    @Test func aWorkoutThatStravaNeverFinishesCanGoAgain() async throws {
        let store = try await connected()
        strava.neverReady = true
        store.add(workout())
        await store.finish()
        let post = try #require(store.post(workout()))
        #expect(post.state == .processing && !post.isLate() && post.isLate(at: .now.addingTimeInterval(180)))
        (strava.neverReady, strava.activities) = (false, [])
        store.send(workout())
        await store.finish()
        #expect(store.post(workout())?.activityID == "702" && strava.sent.last?.contains("management-s1-again-1") == true)
        // The new one is recognised as well, for example on the other device.
        store.send(workout())
        await store.finish()
        #expect(strava.sent.count == 2 && store.post(workout())?.activityID == "702")
    }

    /// It never goes round in circles.
    @Test func aStravaThatKeepsSayingDeletedIsAskedFourTimes() async throws {
        let store = try await connected()
        strava.uploads = (1...9).map { (201, ["id": JSONValue($0), "error": nil, "status": "The created activity has been deleted.", "activity_id": nil]) }
        store.add(workout())
        await store.finish()
        #expect(store.post(workout())?.state == .failed && strava.sent.count == 4)
    }

    @Test func aWorkoutWithOnlyWarmupsIsNotEmpty() {
        #expect(StravaWorkout.file(workout("s", [exercise("Push-Up", sets: [set(0, 10, .warmup)])]), settings: .init(), warmups: false)?.sets.array.count == 1)
        #expect(StravaWorkout.file(workout("s", [exercise("Push-Up", sets: [set(0, 10, done: false)])]), settings: .init(), warmups: true) == nil)
    }

    @Test func aWorkoutNeverEndsAfterItWasSaved() {
        var session = workout()
        session.elapsedSeconds = 5400
        #expect(StravaWorkout.start(session) == (try? Date("2027-01-04T03:30:00Z", strategy: .iso8601)))
        // With a pause in it, it began when it began.
        session.elapsedSeconds = 1800
        #expect(StravaWorkout.start(session) == (try? Date("2027-01-04T04:00:00Z", strategy: .iso8601)))
    }

    // MARK: Connecting

    @Test func theKeysAreKeptInTheKeychainAndNotInTheFile() async throws {
        let store = try await connected()
        #expect(store.account?.name == "Sam Example" && store.account?.clientID == "123")
        store.settings.visibility = .onlyMe
        #expect(!(try String(contentsOf: folder.appending(path: "me.json"), encoding: .utf8)).contains("secret"))
        let later = makeStore()
        #expect(later.account == store.account && later.settings.visibility == .onlyMe)
        // Another account in this app sees nothing of it.
        #expect(!makeStore(uid: "other").isConnected)
    }

    @Test func connectingSaysWhatIsWrong() async {
        let store = makeStore()
        func message(_ id: String = "123", _ secret: String = "secret") async -> String { do { try await store.connect(clientID: id, secret: secret); return "" } catch { return APIError.from(error).message } }
        #expect(await message("my app").contains("Client ID"))
        #expect(await message("123", "wrong").contains("Client Secret"))
        strava.scope = "read"
        #expect(await message().contains(loc("Strava does not let this app add workouts yet. Connect again and leave every box checked.")))
        store.signIn = { _, _ in URL(string: "lectureprocessor://localhost/strava?state=another&code=abc")! }
        #expect(await message() == loc("Connecting to Strava did not finish. Please try again."))
        store.signIn = { _, _ in URL(string: "lectureprocessor://localhost/strava?error=access_denied")! }
        #expect(await message() == loc("You did not give this app access at Strava."))
        #expect(!store.isConnected && box.values.isEmpty)
    }

    @Test func disconnectingForgetsTheKeys() async throws {
        let store = try await connected()
        await store.disconnect()
        #expect(!store.isConnected && box.values.isEmpty && strava.count("POST", "/oauth/revoke") == 1)
        store.add(workout())
        await store.finish()
        #expect(strava.sent.isEmpty && store.post(workout()) == nil)
    }

    // MARK: Sending

    @Test func aSavedWorkoutGoesOnce() async throws {
        let store = try await connected()
        store.settings.visibility = .followers
        store.add(workout())
        await store.finish()
        #expect(store.post(workout())?.state == .done && store.post(workout())?.activityID == "701")
        store.add(workout())
        store.run()
        await store.finish()
        #expect(strava.sent.count == 1)
        let sent = try #require(strava.sent.first)
        for part in ["Full body A", "WeightTraining", "followers_only", "management-s1", "DUMBBELL_FLOOR_PRESS"] { #expect(sent.contains(part)) }
        // Only what is still on its way keeps a copy of the workout.
        #expect(store.open.isEmpty)
    }

    @Test func nothingGoesByItselfWhenThatIsOff() async throws {
        let store = try await connected()
        store.settings.isAutomatic = false
        store.add(workout())
        await store.finish()
        #expect(strava.sent.isEmpty)
        store.send(workout())
        await store.finish()
        #expect(strava.sent.count == 1)
    }

    @Test func aLostAnswerDoesNotMakeASecondActivity() async throws {
        let store = try await connected()
        strava.losesAnswer = true
        store.add(workout())
        await store.finish()
        #expect(store.post(workout())?.state == .waiting)
        strava.losesAnswer = false
        store.run()
        await store.finish()
        #expect(store.post(workout())?.activityID == "701" && strava.sent.count == 1)
    }

    @Test(arguments: ["management-s1.json duplicate of activity 555", "management-s1.json duplicate of <a href='/activities/555' target='_blank'>Full body A</a>"])
    func aWorkoutThatStravaKnowsCountsAsSent(message: String) async throws {
        let store = try await connected()
        strava.uploads = [(201, ["id": 1, "error": .string(message), "activity_id": nil])]
        store.add(workout())
        await store.finish()
        #expect(store.post(workout())?.state == .done && store.post(workout())?.activityID == "555")
    }

    @Test func aWorkoutFromAWatchIsNotDoubled() async throws {
        let store = try await connected()
        // A run on the same morning and a workout of the day before do not count.
        strava.activities = [["id": 1, "sport_type": "Run", "start_date": "2027-01-04T04:10:00Z", "elapsed_time": 1800], ["id": 2, "sport_type": "WeightTraining", "start_date": "2027-01-03T04:00:00Z", "elapsed_time": 3600]]
        store.add(workout("a"))
        await store.finish()
        #expect(store.post(workout("a"))?.state == .done)
        strava.activities = [["id": 3, "sport_type": "WeightTraining", "start_date": "2027-01-04T04:10:00Z", "elapsed_time": 3000]]
        store.add(workout("b"))
        await store.finish()
        #expect(store.post(workout("b"))?.state == .other && store.post(workout("b"))?.activityID == "3" && strava.sent.count == 1)
        store.send(workout("b"), isWanted: true)
        await store.finish()
        #expect(store.post(workout("b"))?.state == .done && strava.sent.count == 2)
    }

    @Test func withoutAConnectionItWaits() async throws {
        let store = try await connected()
        strava.isOnline = false
        store.add(workout())
        await store.finish()
        #expect(store.post(workout())?.state == .waiting && store.open.count == 1)
        // Also after the app was closed.
        strava.isOnline = true
        let later = makeStore()
        later.run()
        await later.finish()
        #expect(later.post(workout())?.state == .done)
    }

    @Test(arguments: [429, 503]) func aBusyStravaIsAskedAgain(status: Int) async throws {
        let store = try await connected()
        strava.uploads = [(status, ["message": "Rate Limit Exceeded"])]
        store.add(workout())
        await store.finish()
        #expect(store.post(workout())?.state == .waiting)
        store.run()
        await store.finish()
        #expect(store.post(workout())?.state == .done)
    }

    @Test func aRefusedWorkoutSaysWhyAndDoesNotStopTheNext() async throws {
        let store = try await connected()
        strava.uploads = [(400, ["id": nil, "error": "sets <b>must</b> contain at least one set"])]
        store.add(workout("a"))
        var later = workout("b")
        later.startedAt = "2027-01-05T04:00:00Z"
        store.add(later)
        await store.finish()
        #expect(store.post(workout("a"))?.state == .failed && store.post(workout("a"))?.message?.contains("sets must contain at least one set") == true)
        #expect(store.post(later)?.state == .done)
    }

    @Test func oldAccessIsRenewedAndTheNewKeyIsKept() async throws {
        let store = try await connected(), first = store.account?.refreshToken
        // Strava took the access back before its time.
        strava.goodToken = "something else"
        store.add(workout())
        await store.finish()
        #expect(store.post(workout())?.state == .done && store.account?.refreshToken != first)
        #expect(makeStore().account?.refreshToken == store.account?.refreshToken)
    }

    @Test func aWorkoutWaitsUntilTheUserConnectsAgain() async throws {
        let store = try await connected()
        (strava.goodToken, strava.refreshes) = ("something else", false)
        store.add(workout())
        await store.finish()
        #expect(store.needsConnection && store.post(workout())?.state == .waiting && strava.sent.isEmpty)
        try await store.connect(clientID: "123", secret: "secret")
        await store.finish()
        #expect(!store.needsConnection && store.post(workout())?.state == .done)
    }

    @Test func aDeletedWorkoutNoLongerGoes() async throws {
        let store = try await connected()
        strava.isOnline = false
        store.add(workout())
        await store.finish()
        store.forget(workout())
        strava.isOnline = true
        store.run()
        await store.finish()
        #expect(strava.sent.isEmpty && store.open.isEmpty)
    }

    // MARK: The picture

    @Test func thePictureIsLargeEnoughForAPost() throws {
        let url = try WorkoutMusclePicture.file(workout(), .light)
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        let image = try #require(PlatformImage(contentsOfFile: url.path))
        #expect(image.pixels == CGSize(width: 1080, height: 1350))
    }
}
