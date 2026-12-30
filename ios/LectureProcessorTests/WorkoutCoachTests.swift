import Foundation
import Testing
@testable import LectureProcessor

private let dumbbells: [Double] = [0, 2, 3, 5, 7, 8, 10, 12, 13, 15, 17, 18, 20]
private let today = Format.day("2026-12-30")!

/// One workout: weight, reps for each set, and optionally how hard it was and how long the rest took.
private func workout(_ daysAgo: Int, _ kg: Double, _ reps: [Int], rpe: Double = 8, rest: Int = 0, phase: String = "Build", tracking: String = "weight_reps", target: Int? = nil) -> WorkoutSession {
    let day = Format.dayKey(today.addingTimeInterval(Double(-daysAgo) * 86_400 + 3600)), start = Date(timeIntervalSince1970: 1_800_000_000)
    var moment = start
    let sets = reps.enumerated().map { index, count -> JSONValue in
        moment += Double(count * 4 + (index == 0 ? 0 : rest))
        return ["id": .string("set-\(index + 1)"), "type": "normal", "kg": .number(kg), "reps": JSONValue(count), "rpe": .number(rpe), "completed": true, "completed_at": .string(rest > 0 ? moment.formatted(.iso8601) : "")]
    }
    return WorkoutSession(["id": .string("s\(daysAgo)"), "date": .string(day), "phase": .string(phase), "bodyweight_kg": 80, "status": "completed", "exercises": [
        ["exercise_id": "press", "exercise_name": "Press", "tracking_type": .string(tracking), "target_sets": JSONValue(target ?? reps.count), "rep_min": 6, "rep_max": 20, "rest_seconds": 120, "sets": .array(sets)],
    ]])
}
private func tip(_ history: [WorkoutSession], sets: Int = 3, rules: WorkoutRules = .init(), loads: [Double] = dumbbells) -> WorkoutTip? {
    WorkoutCoach.tip(WorkoutCoach.results(history, exerciseID: "press"), sets: sets, loads: loads, range: 8...12, rules: rules, today: today)
}

struct WorkoutCoachTests {
    @Test func repsGoUpBeforeTheWeight() throws {
        let next = try #require(tip([workout(4, 12, [10, 9, 8])]))
        #expect(next.step == .addReps && next.goals == [.init(kg: 12, reps: 11), .init(kg: 12, reps: 10), .init(kg: 12, reps: 9)])
        // An easy set may take two; the top of the range is the end.
        #expect(tip([workout(4, 12, [12, 11, 9], rpe: 7)])?.goals.map(\.reps) == [12, 12, 11])
        // One set below the top keeps the weight.
        #expect(tip([workout(4, 12, [12, 12, 11])])?.goals == [.init(kg: 12, reps: 12), .init(kg: 12, reps: 12), .init(kg: 12, reps: 12)])
    }

    @Test func everySetAtTheTopMeansMoreWeight() throws {
        let next = try #require(tip([workout(4, 12, [12, 12, 12])]))
        #expect(next.step == .addWeight && next.goals.allSatisfy { $0 == .init(kg: 13, reps: 8) } && next.goals.count == 3)
        // More sets than last time.
        #expect(tip([workout(4, 12, [12, 12, 12])], sets: 4)?.goals.count == 4)
        // Nothing heavier at home.
        #expect(tip([workout(4, 20, [12, 12, 12])])?.step == .heaviest)
    }

    /// From 5 to 7 kg is 40% more: after 12 reps you would not get 8 there.
    @Test func aBigStepNeedsMoreRepsFirst() throws {
        let next = try #require(tip([workout(4, 5, [12, 12, 12])]))
        #expect(next.step == .addReps && next.ceiling == 22 && next.jump == 40 && next.goals.first == .init(kg: 5, reps: 13))
        let ready = try #require(tip([workout(4, 5, [22, 22, 22])]))
        #expect(ready.step == .addWeight && ready.goals.first == .init(kg: 7, reps: 8))
        var strict = WorkoutRules()
        strict.extends = false
        #expect(tip([workout(4, 5, [12, 12, 12])], rules: strict)?.step == .addWeight)
    }

    @Test func aNewWeightGetsTimeToSettle() {
        #expect(tip([workout(11, 12, [12, 12, 12]), workout(4, 13, [8, 7, 7])])?.step == .settle)
        // Far below the minimum was too much.
        let back = tip([workout(4, 15, [5, 4, 4])])
        #expect(back?.step == .lessWeight && (back?.kg ?? 99) < 15 && back?.goals.allSatisfy { (8...12).contains($0.reps) } == true)
    }

    @Test func aStandstillGetsAReasonFromTheData() {
        let short = [22, 15, 8, 3].map { workout($0, 12, [10, 9, 9], rest: 60) }
        #expect(tip(short)?.step == .restLonger && tip(short)?.rest == 60 && tip(short)?.stuckFor == 4)
        #expect(tip([22, 15, 8, 3].map { workout($0, 12, [10, 9, 9], rpe: 7, rest: 120) })?.step == .pushHarder)
        let hard = tip([22, 15, 8, 3].map { workout($0, 12, [10, 9, 9], rpe: 9.5, rest: 120) })
        #expect(hard?.step == .stepBack && hard?.kg == 10)
        // One more rep in total is not a standstill.
        #expect(tip([workout(15, 12, [10, 9, 9], rpe: 9), workout(8, 12, [10, 9, 9], rpe: 9), workout(3, 12, [10, 10, 9], rpe: 9)])?.isStuck == false)
    }

    @Test func breaksDeloadsAndMissingSets() {
        let back = tip([workout(35, 15, [12, 12, 12])])
        #expect(back?.step == .comeback && back?.kg == 13)
        // A deload week does not count as going backwards.
        #expect(tip([workout(11, 12, [12, 12, 12]), workout(4, 8, [8, 8], phase: "Semi-deload")])?.step == .addWeight)
        // It does count as training: this is not a comeback.
        #expect(tip([workout(25, 12, [10, 10, 10]), workout(18, 8, [8, 8], phase: "Semi-deload")])?.step == .addReps)
        #expect(tip([workout(4, 12, [12, 12], target: 3)])?.step == .repeatSets)
        #expect(tip([]) == nil)
    }

    @Test func bodyWeightCounts() {
        // 80 kg with 5 kg extra: the next step is small, so 12 reps are enough.
        let pull = tip([workout(4, 5, [12, 12, 12], tracking: "weighted_bodyweight")], loads: [0, 1, 2, 5, 6, 9])
        #expect(pull?.step == .addWeight && pull?.kg == 6 && pull?.ceiling == 12)
        // Half kilos in a backpack are taken together.
        #expect(tip([workout(4, 5, [12, 12, 12], tracking: "weighted_bodyweight")], loads: Array(stride(from: 0, through: 10, by: 0.5)))?.kg == 7)
        // With help, the next step is less help.
        #expect(tip([workout(4, 10, [12, 12, 12], tracking: "assisted_bodyweight")])?.kg == 8)
        #expect(tip([workout(4, 0, [12, 12, 12], tracking: "bodyweight")])?.step == .harder)
    }

    @Test func learnsFromEarlierSteps() {
        // This person gets fewer reps than the formula after each step, so the next step waits longer.
        let history = [workout(40, 10, [15, 15, 15]), workout(33, 12, [5, 5, 5]), workout(26, 12, [12, 12, 12]), workout(19, 13, [6, 6, 6]), workout(4, 13, [12, 12, 12])]
        #expect(WorkoutCoach.personalOffset(WorkoutCoach.results(history, exerciseID: "press")) < -1)
        #expect((tip(history)?.ceiling ?? 0) > (tip([workout(4, 13, [12, 12, 12])])?.ceiling ?? 99))
    }

    @Test func measuresRestFromTheCheckMarks() {
        let result = WorkoutCoach.results([workout(3, 12, [10, 9, 8], rest: 95)], exerciseID: "press")[0]
        #expect(result.rests == [95, 95] && result.rest == 95)
        // All sets checked off at once say nothing about rest.
        #expect(WorkoutCoach.results([workout(3, 12, [10, 9, 8])], exerciseID: "press")[0].rest == nil)
    }

    @Test func comparesLongAndShortRests() {
        let history = (0..<4).flatMap { [workout($0 * 7 + 1, 12, [12, 11, 11], rest: 150), workout($0 * 7 + 3, 12, [12, 9, 7], rest: 60)] }
        let effect = WorkoutCoach.restEffect(WorkoutCoach.results(history, exerciseID: "press"))
        #expect(effect?.seconds == 105 && (effect?.longer ?? 0) > (effect?.shorter ?? 0) + 5)
        #expect(WorkoutCoach.restEffect(WorkoutCoach.results([workout(3, 12, [12, 9, 7], rest: 60)], exerciseID: "press")) == nil)
    }

    @Test func theGoalFollowsTheWorkout() throws {
        var entry = workout(0, 12, [0, 0, 0]).exercises[0]
        for index in entry.sets.indices { entry.sets[index].completed = false }
        let next = try #require(tip([workout(4, 12, [11, 11, 11])]))
        #expect(WorkoutCoach.goal(next, for: 1, in: entry, bodyweight: 80) == .init(kg: 12, reps: 12))
        // The first set was two reps short: so is the next goal.
        entry.sets[0].completed = true
        entry.sets[0].reps = 10
        #expect(WorkoutCoach.goal(next, for: 1, in: entry, bodyweight: 80) == .init(kg: 12, reps: 10))
        // Another weight: go on with that.
        entry.sets[0].kg = 10
        #expect(WorkoutCoach.goal(next, for: 1, in: entry, bodyweight: 80) == .init(kg: 10, reps: 10))
    }

    @Test func strengthTrendNeedsTime() {
        let rising = [28, 21, 14, 7, 1].enumerated().map { workout($1, 12, [8 + $0, 8 + $0, 8 + $0]) }
        let trend = WorkoutCoach.trend(WorkoutCoach.results(rising, exerciseID: "press"), today: today)
        #expect((trend?.percent ?? 0) > 5 && trend?.weeks == 4)
        #expect(WorkoutCoach.trend(WorkoutCoach.results(Array(rising.suffix(2)), exerciseID: "press"), today: today) == nil)
    }
}
