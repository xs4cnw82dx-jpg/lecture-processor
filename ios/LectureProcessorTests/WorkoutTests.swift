import Foundation
import Testing
@testable import LectureProcessor

private func entry(_ id: String, sets: Int = 3, kg: Double = 20, superset: String = "", tracking: String = "weight_reps", previous: [JSONValue] = []) -> WorkoutEntry {
    WorkoutEntry([
        "exercise_id": .string(id), "exercise_name": .string(id), "tracking_type": .string(tracking), "rep_min": 8, "rep_max": 12, "rest_seconds": 90, "superset_id": .string(superset),
        "sets": .array((1...sets).map { ["id": .string("set-\($0)"), "type": "normal", "kg": .number(kg), "reps": 0] }), "previous_sets": .array(previous),
    ])
}
private func past(_ kg: Double, _ reps: Int, _ type: String = "normal") -> JSONValue { ["type": .string(type), "kg": .number(kg), "reps": JSONValue(reps), "rpe": 8] }
private func session(_ entries: WorkoutEntry...) -> WorkoutSession {
    var session = WorkoutSession(id: "one")
    session.exercises = entries
    return session
}

struct WorkoutFlowTests {
    /// The phone went in the bag after the last set and came out an hour later.
    @Test func aForgottenWorkoutEndsWithItsLastSet() throws {
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        func log(lastSet minutes: Double) -> WorkoutLog {
            var one = session(entry("a", sets: 2), entry("b", sets: 1))
            one.startedAt = start.formatted(.iso8601)
            for (exercise, set, minute) in [(0, 0, 3.0), (1, 0, minutes), (0, 1, 6)] {
                one.exercises[exercise].sets[set].completed = true
                one.exercises[exercise].sets[set].completedAt = start.addingTimeInterval(minute * 60).formatted(.iso8601)
            }
            var log = WorkoutLog(session: one)
            log.session.elapsedSeconds = 0
            log.runningSince = start
            return log
        }
        let later = start.addingTimeInterval(100 * 60), found = try #require(WorkoutFlow.untilLastSet(log(lastSet: 40), now: later))
        #expect(found.date == start.addingTimeInterval(40 * 60) && found.seconds == 2400)
        // Under ten minutes a workout is not saved.
        #expect(WorkoutFlow.untilLastSet(log(lastSet: 4), now: later) == nil)
        // Still at it, or only just done.
        #expect(WorkoutFlow.untilLastSet(log(lastSet: 95), now: later) == nil)
        #expect(WorkoutFlow.untilLastSet(WorkoutLog(session: session(entry("a"))), now: later) == nil)
        // A pause of twenty minutes on the way does not count.
        var paused = log(lastSet: 40)
        paused.setPaused(true, at: start.addingTimeInterval(10 * 60))
        paused.setPaused(false, at: start.addingTimeInterval(30 * 60))
        #expect(WorkoutFlow.untilLastSet(paused, now: later)?.seconds == 1200)
    }

    @Test func anOpenSetStartsWithLastTime() {
        var row = entry("Row", previous: [past(10, 10, "warmup"), past(22, 12), past(22, 11)])
        #expect(WorkoutFlow.filled(row, 0, planned: [20]).kg == 22)
        #expect(WorkoutFlow.filled(row, 0, planned: [20]).reps == 12)
        #expect(WorkoutFlow.filled(row, 1, planned: [20]).reps == 11)
        // More sets than last time: the last one counts.
        #expect(WorkoutFlow.filled(row, 2, planned: [20]).kg == 22)
        #expect(WorkoutFlow.filled(row, 2, planned: [20]).reps == 11)
        row.previous = []
        #expect(WorkoutFlow.filled(row, 0, planned: [20]).kg == 20)
        #expect(WorkoutFlow.filled(row, 0, planned: [20]).reps == 8)
    }

    @Test func aChosenWeightIsNeverReplaced() {
        var row = entry("Row", previous: [past(22, 12), past(22, 11), past(22, 10)])
        // Changed by hand, on this screen or on another device.
        #expect(WorkoutFlow.filled(row, 0, planned: [20], isEdited: true).kg == 20)
        row.sets[0].kg = 18
        #expect(WorkoutFlow.filled(row, 0, planned: [20]).kg == 18)
        // The plan asks for its own weight in a deload week.
        #expect(WorkoutFlow.filled(row, 1, planned: [20], isDeload: true).kg == 20)
        // After the first set the others keep their weight.
        row.sets[0].completed = true
        #expect(WorkoutFlow.filled(row, 1, planned: [20]).kg == 20)
        #expect(WorkoutFlow.filled(row, 0, planned: [20]).kg == 18)
    }

    /// A plan of your own halves the sets in a deload week, but it has no weight when none was ever filled in.
    @Test func aDeloadWithoutAWeightTakesLastTime() {
        let row = entry("Row", kg: 0, previous: [past(22, 12), past(20, 11)])
        #expect(WorkoutFlow.filled(row, 0, planned: [0], isDeload: true).kg == 22 && WorkoutFlow.filled(row, 1, planned: [0], isDeload: true).kg == 20)
        // Chosen by hand, and a pull-up without extra weight: 0 is meant.
        #expect(WorkoutFlow.filled(row, 0, planned: [0], isDeload: true, isEdited: true).kg == 0)
        #expect(WorkoutFlow.filled(entry("Pull-up", kg: 0, tracking: "weighted_bodyweight", previous: [past(10, 8)]), 0, planned: [0], isDeload: true).kg == 0)
    }

    @Test func oneExerciseIsNoSuperset() {
        #expect(WorkoutFlow.supersets(["a", "a", "", "b"]) == ["a", "a", "", ""])
        #expect(WorkoutFlow.supersets(["a", "b", "a", "b", "a"]) == ["a", "b", "a", "b", "a"] && WorkoutFlow.supersets([]).isEmpty)
    }

    @Test func laterSetsFollowAWeight() {
        var row = entry("Row", sets: 4)
        row.sets[2].kg = 16
        WorkoutFlow.setWeight(24, at: 0, in: &row)
        #expect(row.sets.map(\.kg) == [24, 24, 16, 24])
        row.sets[0].completed = true
        WorkoutFlow.setWeight(23, at: 0, in: &row)
        #expect(row.sets.map(\.kg) == [23, 24, 16, 24])
    }

    @Test func timedSetsRepeatTheSetBefore() {
        var plank = entry("Plank", tracking: "duration")
        #expect(WorkoutFlow.filled(plank, 0, planned: []).seconds == 0)
        plank.sets[0].seconds = 45
        plank.sets[0].completed = true
        #expect(WorkoutFlow.filled(plank, 1, planned: []).seconds == 45)
    }

    @Test func theNextSetFollowsTheWorkout() {
        var one = entry("A", sets: 2), two = entry("B", sets: 1)
        one.sets[0].completed = true
        var workout = session(one, two)
        let first = WorkoutSetRef(entry: one.id, set: "set-1"), last = WorkoutSetRef(entry: one.id, set: "set-2")
        #expect(WorkoutFlow.next(after: first, in: workout, alternates: true) == last)
        #expect(WorkoutFlow.rests(after: first, before: last, in: workout))
        workout.exercises[0].sets[1].completed = true
        #expect(WorkoutFlow.next(after: last, in: workout, alternates: true)?.entry == two.id)
        two.sets[0].completed = true
        workout.exercises[1] = two
        #expect(WorkoutFlow.next(after: last, in: workout, alternates: true) == nil)
        // A skipped set earlier in the workout still has to be done.
        workout.exercises[0].sets[0].completed = false
        #expect(WorkoutFlow.next(after: WorkoutSetRef(entry: two.id, set: "set-1"), in: workout, alternates: true) == first)
    }

    @Test func supersetsAlternateAndRestAfterTheRound() {
        var one = entry("A", sets: 2, superset: "s"), two = entry("B", sets: 2, superset: "s")
        one.sets[0].completed = true
        var workout = session(one, two)
        let a1 = WorkoutSetRef(entry: one.id, set: "set-1"), b1 = WorkoutSetRef(entry: two.id, set: "set-1"), a2 = WorkoutSetRef(entry: one.id, set: "set-2")
        #expect(WorkoutFlow.next(after: a1, in: workout, alternates: true) == b1)
        #expect(!WorkoutFlow.rests(after: a1, before: b1, in: workout))
        two.sets[0].completed = true
        workout.exercises[1] = two
        #expect(WorkoutFlow.next(after: b1, in: workout, alternates: true) == a2)
        #expect(WorkoutFlow.rests(after: b1, before: a2, in: workout))
        #expect(WorkoutFlow.next(after: a1, in: workout, alternates: false) == a2)
    }

    @Test func aDropSetFollowsWithoutRest() {
        var row = entry("Row", sets: 3)
        row.sets[1].kind = .drop
        let workout = session(row)
        let refs = row.sets.map { WorkoutSetRef(entry: row.id, set: $0.id) }
        #expect(!WorkoutFlow.rests(after: refs[0], before: refs[1], in: workout))
        #expect(WorkoutFlow.rests(after: refs[1], before: refs[2], in: workout))
    }
}

struct WorkoutWeekTests {
    private func planned(_ day: String, _ date: String, _ status: String = "planned") -> WorkoutOccurrence {
        WorkoutOccurrence(["id": .string(day + date), "day": .string(day), "date": .string(date), "status": .string(status), "name": .string("Day " + day)])
    }

    @Test func showsWhatWasDoneAndMissed() throws {
        let wednesday = try #require(Format.day("2026-12-30"))
        var free = WorkoutSession(id: "x")
        free.date = "2026-12-29"
        let days = WorkoutWeekDay.week(of: wednesday, occurrences: [planned("A", "2026-12-28"), planned("B", "2026-12-30"), planned("C", "2027-01-01", "skipped"), planned("A", "2027-01-04")], history: [free])
        #expect(days.map(\.key).first == "2026-12-28" && days.map(\.key).last == "2027-01-03")
        #expect(days.map(\.state) == [.missed, .done, .planned, .free, .skipped, .free, .free])
        #expect(days.filter(\.isToday).map(\.key) == ["2026-12-30"])
    }

    /// The workout of Wednesday was done on Tuesday. Wednesday had no training, so nothing says that today is done.
    @Test func aWorkoutIsDoneOnOneDay() throws {
        let wednesday = try #require(Format.day("2026-12-30"))
        var session = WorkoutSession(id: "x")
        session.date = "2026-12-29"
        let days = WorkoutWeekDay.week(of: wednesday, occurrences: [planned("B", "2026-12-30", "completed")], history: [session])
        #expect(days.filter(\.hasTrained).map(\.key) == ["2026-12-29"] && days.first { $0.isToday }?.state == .elsewhere)
        // Something else was done on Wednesday as well.
        var other = session
        other.date = "2026-12-30"
        #expect(WorkoutWeekDay.week(of: wednesday, occurrences: [planned("B", "2026-12-30", "completed")], history: [session, other]).first { $0.isToday }?.state == .done)
    }

    @Test func nextIsTodayOrLater() throws {
        let wednesday = try #require(Format.day("2026-12-30"))
        let missed = planned("A", "2026-12-28"), today = planned("B", "2026-12-30"), later = planned("A", "2027-01-04")
        #expect(WorkoutStore.next(in: [later, missed, today], on: wednesday) == today)
        #expect(WorkoutStore.next(in: [later, missed, planned("B", "2026-12-30", "completed")], on: wednesday) == later)
        // Nothing follows: what was missed this week can still be done.
        #expect(WorkoutStore.next(in: [planned("C", "2026-11-02"), missed], on: wednesday) == missed)
        #expect(WorkoutStore.next(in: [planned("C", "2026-11-02")], on: wednesday) == nil)
    }

    @Test func countsWorkoutsPerWeek() throws {
        let day = try #require(Format.day("2027-01-03"))
        let history = ["2026-12-28", "2027-01-03", "2026-12-27", "2026-09-01"].map { date in var session = WorkoutSession(id: date); session.date = date; return session }
        #expect(WorkoutWeekTotal.all(history, [], [], warmups: false, today: day).map(\.workouts) == [1, 2])
    }
}

/// The logging screen on a real store, with a server that only records what it gets.
@MainActor @Suite(.serialized) struct WorkoutLoggerTests {
    final class Server {
        var requests: [(method: String, path: String, body: JSONValue)] = []
        var isOnline = true
        var last: JSONValue { requests.last { $0.method == "PATCH" || $0.path.hasSuffix("/finish") }?.body ?? .null }
    }

    /// - Parameter goals: Whether the coach fills in its goals. Without, sets start with last time's result.
    private func start(_ exercises: [JSONValue], goals: Bool = false) async -> (WorkoutStore, Server, URL) {
        let store = WorkoutStore(), server = Server(), lastTime = Format.dayKey(Date.now.addingTimeInterval(-5 * 86_400))
        store.rules = WorkoutRules()
        store.rules.fillsIn = goals
        let folder = URL.temporaryDirectory.appending(path: "workout-\(UUID().uuidString)")
        store.request = { method, path, body in
            if !server.isOnline { throw APIError.offline }
            server.requests.append((method, path, body ?? .null))
            if path.hasSuffix("/bootstrap") {
                return ["routines": [["id": "r1", "name": "Push", "exercises": .array(exercises)]], "exercises": [["id": "new", "name": "New one", "tracking_type": "weight_reps"]],
                        "seed": ["available_loads": ["dumbbell_per_hand_kg": [18, 20, 22, 24]], "warmup_defaults": [["percent": 50, "reps": 5]]],
                        "history": [["id": "old", "routine_id": "r1", "date": .string(lastTime), "exercises": [["exercise_id": "a", "sets": [["kg": 22, "reps": 11, "completed": true], ["kg": 22, "reps": 9, "completed": true]]]]]],
                        "previous_values": [:]]
            }
            if path.hasSuffix("/sessions") { return ["resumed": false, "session": ["id": "s1", "revision": 1, "routine_id": "r1", "exercises": .array(exercises.map { item in
                ["exercise_id": item.exercise_id, "exercise_name": item.exercise_id, "tracking_type": "weight_reps", "rep_min": 8, "rep_max": 12, "rest_seconds": item.rest_seconds, "target_sets": item.sets,
                 "sets": .array((1...item.sets.int).map { ["id": .string("set-\($0)"), "type": "normal", "kg": item.start_kg, "reps": 0] })]
            })]] }
            var answer = body ?? .null
            answer["id"] = "s1"
            answer["revision"] = 2
            return ["session": answer]
        }
        await store.open(uid: "test", folder: folder)
        store.start(store.routines[0])
        WorkoutRestTimer.shared.stop()
        WorkoutLogger.lastCompletion = .distantPast
        return (store, server, folder)
    }
    private static let plan: [JSONValue] = [["exercise_id": "a", "sets": 2, "rep_min": 8, "rep_max": 12, "start_kg": 20, "rest_seconds": 90], ["exercise_id": "b", "sets": 1, "rep_min": 8, "rep_max": 12, "start_kg": 18, "rest_seconds": 60]]

    @Test func oneTapLogsLastTimeAndMovesOn() async throws {
        let (store, server, _) = await start(Self.plan)
        let logger = WorkoutLogger(store: store)
        #expect(logger.focus == store.active?.session.exercises[0].id)
        logger.completeSelected()
        // A second tap right after the first is ignored.
        logger.completeSelected()
        #expect(logger.completions == 1)
        #expect(WorkoutRestTimer.shared.isRunning)
        let sets = try #require(store.active?.session.exercises[0].sets)
        #expect(sets[0].completed && sets[0].kg == 22 && sets[0].reps == 11)
        // The next set has the same weight, but no reps until it is done.
        #expect(!sets[1].completed && sets[1].kg == 22 && sets[1].reps == 0)
        logger.complete(try #require(logger.selected))
        #expect(logger.focus == store.active?.session.exercises[1].id)
        logger.complete(try #require(logger.selected))
        #expect(logger.selected == nil && logger.upcoming == nil)
        #expect(!WorkoutRestTimer.shared.isRunning)
        store.finish(elapsed: 600)
        await store.flush()
        #expect(server.requests.last { $0.path.hasSuffix("/finish") }?.body.exercises.array.map { $0.sets.array.map(\.kg.double) } == [[22, 22], [18]])
        #expect(server.requests.last { $0.path.hasSuffix("/finish") }?.body.exercises.array.map { $0.sets.array.map(\.reps.int) } == [[11, 9], [8]])
        #expect(store.queue.isEmpty)
    }

    @Test func theGoalOfTheCoachIsFilledIn() async throws {
        let (store, _, _) = await start(Self.plan, goals: true)
        let logger = WorkoutLogger(store: store), entry = try #require(logger.entry(logger.focus))
        // Last time 22 kg with 11 and 9 reps: one more in each set.
        #expect([0, 1].map { logger.filled(entry, $0) }.map { [$0.kg, Double($0.reps)] } == [[22, 12], [22, 10]])
        // Another weight asks for other reps.
        logger.setKg(18, try #require(logger.selected))
        #expect(logger.filled(try #require(logger.entry(logger.focus)), 0).reps > 12)
        logger.setKg(22, try #require(logger.selected))
        // Two reps short: the next goal goes down with it.
        logger.setReps(10, try #require(logger.selected))
        logger.completeSelected()
        #expect(logger.filled(try #require(logger.entry(logger.focus)), 1).reps == 8)
        // An exercise without history follows the plan.
        #expect(logger.filled(try #require(store.active?.session.exercises[1]), 0).kg == 18)
    }

    @Test func undoTakesBackTheLastSets() async throws {
        let (store, _, _) = await start(Self.plan)
        let logger = WorkoutLogger(store: store)
        let first = try #require(logger.selected)
        logger.complete(first)
        logger.complete(try #require(logger.selected))
        #expect(logger.canUndo && logger.focus != first.entry)
        logger.undo()
        #expect(!WorkoutRestTimer.shared.isRunning)
        #expect(logger.focus == first.entry && logger.selected?.set == "set-2")
        #expect(store.active?.session.exercises[0].sets.map(\.completed) == [true, false])
        logger.undo()
        #expect(logger.selected == first && !logger.canUndo)
        #expect(store.active?.session.hasLoggedSets == false)
    }

    @Test func theNotificationNamesTheSetInHand() async throws {
        let (store, _, _) = await start(Self.plan)
        let logger = WorkoutLogger(store: store), second = try #require(store.active?.session.exercises[1].id)
        logger.takeOver()
        logger.completeSelected()
        #expect(WorkoutRestTimer.shared.isRunning)
        #expect(WorkoutLogger.inHandText == loc("\("a"), set \(2)") + ": 22 kg × 9")
        // During the rest another exercise comes on the screen, by a swipe or a tap on the bar.
        logger.show(second)
        #expect(WorkoutLogger.inHandText == loc("\("b"), set \(1)") + ": 18 kg × 8")
        // A weight that is changed during the rest counts too, and one that still has to be chosen is left out.
        logger.setKg(24, try #require(logger.selected))
        #expect(WorkoutLogger.inHandText.hasSuffix(": 24 kg × 8"))
        logger.setKg(0, try #require(logger.selected))
        #expect(WorkoutLogger.inHandText.hasSuffix(": " + loc("\(8) reps")))
        WorkoutRestTimer.shared.stop()
    }

    @Test func asksHowManyRepsWereLeft() async throws {
        let (store, server, _) = await start(Self.plan)
        let logger = WorkoutLogger(store: store), first = try #require(logger.selected)
        #expect(logger.asked == nil)
        logger.complete(first)
        // Last time 22 kg went 11 times, so this set of 11 was close to the limit.
        #expect(logger.asked?.ref == first)
        func set(_ index: Int) -> WorkoutSet? { store.active?.session.exercises[0].sets[index] }
        #expect(set(0)?.isOwnEffort == nil && (WorkoutEffort.left(set(0)?.rpe ?? 0) ?? 9) <= 1)
        logger.setLeft(3, first)
        #expect(set(0)?.rpe == 7 && set(0)?.isOwnEffort == true)
        // The answer counts for the estimate of the next set: 14 were possible, minus some tiredness, and 9 are done.
        logger.complete(try #require(logger.selected))
        #expect(set(1)?.isOwnEffort == nil)
        #expect(WorkoutEffort.left(set(1)?.rpe ?? 0) == 1)
        // Now the first set of the next exercise is in hand, and the question is about the last one.
        #expect(logger.asked?.index == 1 && logger.focus != first.entry)
        logger.setLeft(4, try #require(logger.asked?.ref))
        #expect(set(1)?.rpe == 6)
        // The same answer again takes it back.
        logger.setLeft(4, try #require(logger.asked?.ref))
        #expect(set(1)?.isOwnEffort == nil && set(1)?.rpe == 9)
        await store.flush()
        #expect(server.last.exercises.array[0].sets.array.map(\.rpe.double) == [7, 9])
        // Back from the website: it only keeps the number, but this device knows what was an answer.
        let again = WorkoutEntry(try #require(store.active?.session.exercises[0].json))
        #expect(again.sets.map(\.isOwnEffort) == [true, nil])
        WorkoutRestTimer.shared.stop()
    }

    /// A set that is done is corrected in the app, and the phone goes back in the pocket. The lock screen goes on with the next set.
    @Test func aCorrectionDoesNotStopTheLockScreen() async throws {
        let (store, _, _) = await start([["exercise_id": "a", "sets": 3, "rep_min": 8, "rep_max": 12, "start_kg": 20, "rest_seconds": 90]])
        let logger = WorkoutLogger(store: store), first = try #require(logger.selected)
        logger.takeOver()
        logger.complete(first)
        logger.select(first)
        logger.setReps(7, first)
        #expect(logger.inHand?.index == 1 && WorkoutLogger.inHandText.hasPrefix(loc("\("a"), set \(2)")))
        // On the logging screen the set that is corrected asks for itself, but the lock screen does not show that one.
        #expect(logger.asked == nil && logger.askedOutside?.ref == first)
        WorkoutRestTimer.shared.stop()
    }

    /// Minus and plus begin at the number that is shown, and count for the set they were next to.
    @Test func theLockScreenChangesTheReps() async throws {
        let (store, _, _) = await start(Self.plan)
        let logger = WorkoutLogger(store: store), first = try #require(logger.selected)
        logger.takeOver()
        for _ in 0..<2 { logger.changeReps(by: -1, first) }
        #expect(logger.filled(try #require(logger.entry(first.entry)), 0).reps == 9 && store.active?.session.hasLoggedSets == false)
        logger.complete(first)
        #expect(store.active?.session.exercises[0].sets.map(\.reps) == [9, 0])
        // This tap was delivered after the check mark.
        logger.changeReps(by: 1, first)
        #expect(store.active?.session.exercises[0].sets.map(\.reps) == [10, 0])
        WorkoutRestTimer.shared.stop()
    }

    /// The rest is over before the phone is in hand. The app needs the room for the next set, the lock screen still asks.
    @Test func theLockScreenAsksUntilTheNextSet() async throws {
        let (store, _, _) = await start(Self.plan)
        let logger = WorkoutLogger(store: store), first = try #require(logger.selected)
        logger.takeOver()
        logger.complete(first)
        #expect(logger.asked?.ref == first && logger.askedOutside?.ref == first)
        WorkoutRestTimer.shared.stop()
        #expect(logger.asked == nil && logger.askedOutside?.ref == first)
        let second = try #require(logger.selected)
        logger.complete(second)
        #expect(logger.askedOutside?.ref == second)
        WorkoutRestTimer.shared.stop()
    }

    @Test func aWarmUpNeedsLessRest() async throws {
        let (store, _, _) = await start(Self.plan)
        let logger = WorkoutLogger(store: store), id = try #require(logger.focus)
        logger.addWarmups(id)
        logger.complete(try #require(logger.selected))
        #expect(WorkoutRestTimer.shared.total == 60)
        logger.complete(try #require(logger.selected))
        #expect(WorkoutRestTimer.shared.total == 90)
        WorkoutRestTimer.shared.stop()
    }

    /// Warm-ups have their own numbers, and the plan does not ask for the last hard set right after them.
    @Test func warmUpsAreCountedApart() async throws {
        let (store, _, _) = await start(Self.plan)
        let logger = WorkoutLogger(store: store), id = try #require(logger.focus)
        logger.takeOver()
        logger.addWarmups(id)
        let entry = try #require(logger.entry(id))
        #expect(entry.sets.map(\.kind) == [.warmup, .normal, .normal] && entry.plannedRPE(1) == entry.earlyRPE && entry.plannedRPE(2) == entry.lastRPE)
        #expect(WorkoutLogger.inHandText.hasPrefix("a, " + WorkoutFlow.title(entry, 0).lowercasedFirst))
        logger.complete(try #require(logger.selected))
        #expect(WorkoutLogger.inHandText.hasPrefix(loc("\("a"), set \(1)")))
        WorkoutRestTimer.shared.stop()
    }

    /// The weight of the plan is a choice too, also after the logging screen was closed and iOS ended the app.
    @Test func aChosenWeightOutlivesTheScreen() async throws {
        let (store, _, folder) = await start(Self.plan)
        let ref = try #require(WorkoutLogger(store: store).selected)
        func shown() throws -> Double { let logger = WorkoutLogger(store: store); return logger.filled(try #require(logger.entry(ref.entry)), 0).kg }
        #expect(try shown() == 22)
        WorkoutLogger(store: store).setKg(20, ref)
        #expect(try shown() == 20)
        #expect(WorkoutDisk(folder: folder).loadQueue().logs.first?.session.exercises[0].isWeightChosen == true)
    }

    /// The app reads the log while it makes its first screen. What was written since then counts.
    @Test func theLogThatWasReadAheadIsTheLogOnTheDisk() async throws {
        let (_, _, folder) = await start(Self.plan)
        let disk = WorkoutDisk(folder: folder), sessions = try #require(disk.loadData()).history
        #expect(!sessions.isEmpty)
        disk.save(archive: sessions)
        disk.readAhead()
        #expect(disk.loadData()?.history.map(\.id) == sessions.map(\.id))
        #expect(disk.loadArchive().map(\.id) == sessions.map(\.id))
        disk.readAhead()
        disk.save(archive: [])
        #expect(disk.loadArchive().isEmpty)
        let other = WorkoutDisk(folder: URL.temporaryDirectory.appending(path: "workout-\(UUID().uuidString)"))
        disk.readAhead()
        #expect(other.loadData() == nil)
    }

    /// The website has a change, but its answer got lost and the connection stays away for a while. That is not a change of somebody else.
    @Test func aLostAnswerIsNoConflict() async throws {
        let (store, _, _) = await start(Self.plan)
        await store.flush()
        let answer = store.request
        var received: JSONValue?, attempts = 0
        store.request = { method, path, body in
            guard method == "PATCH", var saved = body else { return try await answer(method, path, body) }
            attempts += 1
            if attempts == 1 { received = saved }
            if attempts < 9 { throw APIError.offline }
            saved["id"] = "s1"
            if saved.base_revision.int == 1, var current = received {
                (current["id"], current["revision"]) = ("s1", 2)
                throw APIError(status: 409, message: "Conflict", payload: ["current": current])
            }
            saved["revision"] = 3
            return ["session": saved]
        }
        for _ in 0..<9 { store.edit { $0.notes += "." }; await store.flush() }
        await store.flush()
        #expect(attempts >= 9)
        #expect(store.conflicted == nil && store.sync == .done && store.active?.isClean == true)
    }

    /// Somebody ended the workout on the website after one set. The sets that were logged here may not disappear.
    @Test func aWorkoutFinishedElsewhereKeepsWhatWasDoneHere() async throws {
        let (store, _, _) = await start(Self.plan)
        await store.flush()
        let answer = store.request, logger = WorkoutLogger(store: store)
        logger.complete(try #require(logger.selected))
        logger.complete(try #require(logger.selected))
        WorkoutRestTimer.shared.stop()
        store.request = { method, path, body in
            guard path.hasSuffix("/finish"), var saved = body else { return try await answer(method, path, body) }
            (saved["id"], saved["revision"], saved["status"], saved["exercises"]) = ("s1", 9, "completed", [])
            return ["session": saved]
        }
        store.finish(elapsed: 1_800)
        await store.flush()
        #expect(store.conflicted?.conflict == .closed && store.unsentWorkouts.first.map { WorkoutMath.completedSets($0) } == 2)
    }

    /// The answer to finishing got lost, and then the workout is deleted here. The website has it as a finished one.
    @Test func deletingAfterALostAnswerDeletesItThereToo() async throws {
        let (store, _, _) = await start(Self.plan)
        await store.flush()
        let answer = store.request, logger = WorkoutLogger(store: store)
        logger.complete(try #require(logger.selected))
        WorkoutRestTimer.shared.stop()
        store.request = { method, path, body in
            if path.hasSuffix("/finish") { throw APIError.offline }
            if path.hasSuffix("/discard") { throw APIError(status: 409, message: "Completed workouts cannot be discarded.", payload: ["error": "Completed workouts cannot be discarded."]) }
            return try await answer(method, path, body)
        }
        store.finish(elapsed: 1_800)
        await store.flush()
        store.delete(try #require(store.unsentWorkouts.first))
        await store.flush()
        #expect(store.unsentWorkouts.isEmpty && store.deletions.map(\.session.id) == ["s1"])
    }

    /// A note goes to the website when the typing stops, not with every letter.
    @Test func typingIsSentOnce() async throws {
        let (store, server, _) = await start(Self.plan)
        await store.flush()
        func sent() -> Int { server.requests.count { $0.method == "PATCH" } }
        let before = sent()
        for letter in "Elbows in" { store.edit { $0.notes.append(letter) }; try await Task.sleep(for: .milliseconds(20)) }
        try await Task.sleep(for: .seconds(1.2))
        #expect(sent() == before + 1 && server.last.notes.string == "Elbows in")
    }

    /// On the lock screen the answer can arrive after the rest was skipped. It says itself which set it is about.
    @Test func aLateAnswerStillFindsItsSet() async throws {
        let (store, _, _) = await start(Self.plan)
        let logger = WorkoutLogger(store: store), first = try #require(logger.selected)
        logger.complete(first)
        let text = try #require(logger.asked?.ref.text)
        WorkoutRestTimer.shared.stop()
        #expect(logger.asked == nil)
        logger.setLeft(1, try #require(WorkoutSetRef(text: text)))
        #expect(store.active?.session.exercises[0].sets[0].isOwnEffort == true && WorkoutEffort.left(store.active?.session.exercises[0].sets[0].rpe ?? 0) == 1)
        #expect(WorkoutSetRef(text: "") == nil && WorkoutSetRef(text: "x/set-1") == nil && WorkoutSetRef(text: first.entry.uuidString + "/a/b")?.set == "a/b")
    }

    @Test func aChangedWeightStays() async throws {
        let (store, _, _) = await start(Self.plan)
        let logger = WorkoutLogger(store: store)
        let ref = try #require(logger.selected)
        logger.stepKg(up: true, ref)
        #expect(store.active?.session.exercises[0].sets.map(\.kg) == [24, 24])
        // Down to the weight of the plan is a choice too.
        logger.setKg(20, ref)
        #expect(logger.filled(try #require(logger.entry(ref.entry)), 0).kg == 20)
        logger.setReps(13, ref)
        logger.complete(ref)
        #expect(store.active?.session.exercises[0].sets.map(\.kg) == [20, 20])
        #expect(store.active?.session.exercises[0].sets[0].reps == 13)
    }

    /// On its way to 10.5 the weight is 10 for a moment, and the third set has 10 of its own.
    @Test func typingAWeightOnlyChangesTheSetsThatFollow() async throws {
        let (store, _, _) = await start([["exercise_id": "b", "sets": 3, "rep_min": 8, "rep_max": 12, "start_kg": 12, "rest_seconds": 90]])
        let logger = WorkoutLogger(store: store), entry = try #require(logger.entry(logger.focus)), refs = entry.sets.map { WorkoutSetRef(entry: entry.id, set: $0.id) }
        func weights() -> [Double]? { store.active?.session.exercises[0].sets.map(\.kg) }
        logger.setKg(10, refs[2])
        logger.select(refs[0])
        for kg in [1, 10, 10.5] { logger.setKg(kg, refs[0], isTyped: true) }
        #expect(weights() == [10.5, 10.5, 10])
        // The next time it starts again with what is the same then.
        logger.select(refs[1])
        for kg in [1.0, 10] { logger.setKg(kg, refs[1], isTyped: true) }
        #expect(weights() == [10.5, 10, 10])
        logger.select(refs[0])
        logger.select(refs[1])
        logger.setKg(12, refs[1], isTyped: true)
        #expect(weights() == [10.5, 12, 12])
    }

    /// Return on a Mac can reach the field and the button, and a key that is held repeats itself.
    @Test func oneKeyPressIsOneSet() async throws {
        let (store, _, _) = await start(Self.plan)
        let logger = WorkoutLogger(store: store), now = Date.now.addingTimeInterval(3_600)
        for step in 0..<30 {
            logger.press(at: now.addingTimeInterval(Double(step) * 0.08))
            WorkoutLogger.lastCompletion = .distantPast
        }
        #expect(logger.completions == 1 && store.active != nil)
        logger.press(at: now.addingTimeInterval(4))
        #expect(logger.completions == 2)
        WorkoutRestTimer.shared.stop()
    }

    /// A plank begins with the stopwatch, and the echo of the same key press does not end it again.
    @Test func aPressStartsTheStopwatchOnce() async throws {
        let (store, _, _) = await start([])
        let logger = WorkoutLogger(store: store)
        logger.add([WorkoutExercise(["id": "plank", "name": "Plank", "tracking_type": "duration"])])
        let now = Date.now.addingTimeInterval(7_200)
        logger.press(at: now)
        logger.press(at: now.addingTimeInterval(0.01))
        #expect(logger.stopwatch != nil && logger.completions == 0)
        logger.cancelStopwatch()
    }

    @Test func aRemovedSetCanComeBack() async throws {
        let (store, _, _) = await start(Self.plan)
        let logger = WorkoutLogger(store: store), first = try #require(logger.selected)
        logger.complete(first)
        let done = try #require(store.active?.session.exercises[0].sets[0])
        logger.removeSet(first)
        #expect(store.active?.session.exercises[0].sets.count == 1)
        try #require(Toasts.shared.action).perform()
        #expect(store.active?.session.exercises[0].sets.count == 2 && store.active?.session.exercises[0].sets[0] == done)
        // Once is enough.
        Toasts.shared.action?.perform()
        #expect(store.active?.session.exercises[0].sets.count == 2)
        WorkoutRestTimer.shared.stop()
    }

    /// An exercise that is not in the plan starts with its goal too, and a weight that was chosen stays.
    @Test func anAddedExerciseStartsWithItsGoal() async throws {
        let (store, _, _) = await start([Self.plan[1]], goals: true)
        let logger = WorkoutLogger(store: store)
        // Last time 22 kg with 11 and 9 reps. From here on every set is at the top then, so the next weight is the goal.
        store.rules.repMin = 5
        store.rules.repMax = 9
        logger.add([WorkoutExercise(["id": "a", "name": "A", "tracking_type": "weight_reps"])])
        let id = try #require(store.active?.session.exercises.last?.id)
        #expect(logger.goal(try #require(logger.entry(id)), 0)?.kg == 24)
        #expect(logger.filled(try #require(logger.entry(id))).map(\.kg) == [24, 24, 24])
        logger.show(id)
        logger.setKg(22, try #require(logger.selected))
        #expect(logger.filled(try #require(logger.entry(id)), 0).kg == 22)
    }

    @Test func nothingIsLostWithoutAConnection() async throws {
        let (store, server, folder) = await start(Self.plan)
        await store.flush()
        server.isOnline = false
        let logger = WorkoutLogger(store: store)
        logger.complete(try #require(logger.selected))
        await store.flush()
        #expect(store.sync == .waiting)
        // The app was closed: the queue on disk has the set.
        #expect(WorkoutDisk(folder: folder).loadQueue().logs.first?.session.exercises[0].sets[0].completed == true)
        let again = WorkoutLogger(store: store)
        #expect(again.selected?.set == "set-2")
        server.isOnline = true
        await store.flush()
        #expect(server.last.exercises.array[0].sets.array[0].completed.bool)
    }

    @Test func theLockScreenActsOnTheSameSet() async throws {
        let (store, _, _) = await start(Self.plan)
        var screen: WorkoutLogger? = WorkoutLogger(store: store)
        screen?.takeOver()
        #expect(WorkoutLogger.current === screen)
        // Another one that SwiftUI makes and drops does not take its place.
        _ = WorkoutLogger(store: store)
        #expect(WorkoutLogger.current === screen)
        let second = try #require(store.active?.session.exercises[1].id)
        screen?.show(second)
        screen = nil
        #expect(WorkoutLogger.current == nil)
        // The screen is closed: go on at the exercise that was in view.
        let button = WorkoutLogger(store: store)
        #expect(button.focus == second)
        button.completeSelected()
        #expect(store.active?.session.exercises[1].sets[0].completed == true)
        let rest = WorkoutRestTimer.shared
        #expect(rest.isRunning && rest.total == 60)
        rest.adjust(30)
        let start = try #require(rest.endsAt).addingTimeInterval(-rest.total)
        #expect(abs(start.timeIntervalSinceNow) < 2)
        rest.stop()
        // A double tap also counts once when the screen opens in between.
        WorkoutLogger(store: store).completeSelected()
        #expect(store.active?.session.exercises[0].sets.contains(where: \.completed) == false)
    }

    @Test func exercisesCanChangeWhileTraining() async throws {
        let (store, _, _) = await start(Self.plan)
        let logger = WorkoutLogger(store: store), new = store.exercises[0]
        let ids = try #require(store.active?.session.exercises.map(\.id))
        logger.pairWithNext(ids[0])
        #expect(store.active?.session.exercises.allSatisfy { !$0.supersetID.isEmpty } == true)
        logger.add([new])
        #expect(store.active?.session.exercises.count == 3 && logger.focus == ids[0])
        logger.move(from: IndexSet(integer: 2), to: 0)
        #expect(store.active?.session.exercises.map(\.exerciseID) == ["new", "a", "b"] && logger.focus == ids[0])
        logger.replace(ids[1], with: new)
        #expect(store.active?.session.exercises[2].exerciseID == "new")
        // The paired exercise is gone, so the superset is too.
        logger.remove(ids[0])
        #expect(store.active?.session.exercises.count == 2)
        #expect(store.active?.session.exercises.allSatisfy { $0.supersetID.isEmpty } == true)
        #expect(logger.entry(logger.focus) != nil)
        logger.addWarmups(ids[1])
        #expect(store.active?.session.exercises[1].sets.map(\.kind) == [.warmup, .normal])
    }
}
