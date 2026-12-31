import Foundation
import SwiftUI
import Testing
@testable import LectureProcessor

private func done(_ name: String, _ group: String, _ sets: Int, at moment: String, warmups: Int = 0) -> JSONValue {
    ["exercise_id": .string(name), "exercise_name": .string(name), "muscle_group": .string(group), "tracking_type": "weight_reps", "rep_min": 8, "rep_max": 12, "sets": .array((0..<(sets + warmups)).map { index in
        ["id": .string("set-\(index)"), "type": index < warmups ? "warmup" : "normal", "kg": 50, "reps": 8, "completed": true, "completed_at": .string(moment)]
    })]
}
private func workout(_ id: String, day: String, week: Int = 0, _ exercises: [JSONValue]) -> WorkoutSession {
    WorkoutSession(["id": .string(id), "date": .string(day), "week": JSONValue(week), "status": "completed", "elapsed_seconds": 3000, "exercises": .array(exercises)])
}

struct WorkoutMuscleTests {
    private func muscles(_ name: String, _ group: String = "") -> WorkoutMuscles { WorkoutMuscles(name: name, group: group) }

    @Test func knowsWhatAnExerciseTrains() {
        #expect(muscles("Bench Press", "Chest") == muscles("Bench Press"))
        #expect(muscles("Bench Press", "Chest").main == [.chest] && muscles("Bench Press", "Chest").also == [.triceps, .frontDelts])
        #expect(muscles("Lat Pulldown, Wide Grip", "Back/Lats").main == [.lats] && muscles("Lat Pulldown, Wide Grip", "Back/Lats").also.contains(.biceps))
        #expect(muscles("Seated Cable Row, V-Grip", "Mid-Back").main == [.upperBack])
        #expect(muscles("Rear Delt Fly", "Rear Delts").main == [.rearDelts] && muscles("Cable Chest Fly", "Chest").main == [.chest])
        #expect(muscles("Leg Curl", "Hamstrings").main == [.hamstrings] && muscles("DB Hammer Curl", "Biceps").main == [.biceps])
        #expect(muscles("Leg Press", "Quads/Glutes").main == [.quads, .glutes])
        #expect(muscles("Side Plank", "Abs").main == [.obliques])
        // The group of the user goes before the name.
        #expect(muscles("Incline DB Curl", "Biceps").main == [.biceps])
        #expect(muscles("1-Arm DB Row - Elbow-In", "Back/Lats").main == [.lats] && muscles("1-Arm DB Row - Elbow-In", "Back/Lats").also.contains(.upperBack))
        // A name that says nothing still has its group, and without both there is nothing to color.
        #expect(muscles("Machine 7", "Calves").main == [.calves] && muscles("Machine 7").main.isEmpty)
    }

    @Test func countsMainAndHelpingSets() {
        let load = MuscleLoad([workout("a", day: "2026-12-31", [done("Bench Press", "Chest", 4, at: ""), done("Triceps Pushdown", "Triceps", 3, at: "", warmups: 2)])])
        #expect(load.main(.chest) == 4 && load.also(.chest) == 0)
        #expect(load.main(.triceps) == 3 && load.also(.triceps) == 4)
        #expect(load.parts[.triceps]?.map(\.name) == ["Triceps Pushdown", "Bench Press"])
        #expect(load.mains == [.chest, .triceps] && load.helpers == [.frontDelts])
    }

    /// Two workouts on one day: one from the plan, done days early, and one straight from the routines. Both count in the week they were done.
    @Test func aWorkoutCountsOnTheDayItWasDone() throws {
        let today = try #require(Format.day("2026-12-31"))
        let fromPlan = workout("plan", day: "2027-01-04", week: 1, [done("Bench Press", "Chest", 4, at: "2026-12-31T10:00:00Z")])
        let fromRoutine = workout("routine", day: "2026-12-31", [done("Lat Pulldown", "Back/Lats", 3, at: "2026-12-31T12:00:00.250000Z")])
        #expect(fromPlan.dayDone == "2026-12-31" && fromRoutine.dayDone == "2026-12-31")
        let planned = WorkoutOccurrence(["id": "o", "week": 1, "date": "2027-01-04", "status": "completed", "exercises": [["exercise_id": "Bench Press", "muscle_group": "Chest", "sets": 4]]])
        let weeks = WorkoutWeekTotal.all([fromPlan, fromRoutine], [planned], [], warmups: false, today: today)
        #expect(weeks.map { Format.dayKey($0.monday) } == ["2026-12-28", "2027-01-04"])
        #expect(weeks[0].sets == 7 && weeks[0].workouts == 2 && weeks[0].seconds == 6000 && weeks[0].muscles == ["Chest": 4, "Back/Lats": 3])
        #expect(weeks[1].sets == 0 && weeks[1].planned == 4 && weeks[1].plannedMuscles == ["Chest": 4])
        // The coach and the week strip use the real day as well.
        #expect(WorkoutCoach.results([fromPlan], exerciseID: "Bench Press").first?.day == "2026-12-31")
        #expect(WorkoutWeekDay.week(of: today, occurrences: [], history: [fromPlan]).first { $0.key == "2026-12-31" }?.state == .done)
    }

    @Test func theFigureHasEveryMuscleAndFindsATap() {
        let all = Set(BodyShape.frontPaths.map(\.muscle)).union(BodyShape.backPaths.map(\.muscle))
        #expect(all == Set(Muscle.allCases))
        let bounds = BodyShape.body.boundingRect
        #expect(bounds.minX >= 0 && bounds.maxX <= BodyShape.size.width && bounds.minY >= 0 && bounds.maxY <= BodyShape.size.height)
        for (muscle, path) in BodyShape.frontPaths + BodyShape.backPaths { #expect(!path.isEmpty && bounds.insetBy(dx: -1, dy: -1).contains(path.boundingRect), "\(muscle)") }
        // Left and right are the same muscle, and next to the arm still counts as the arm.
        #expect([75.0, 125].allSatisfy { BodyFigure.muscle(at: CGPoint(x: $0, y: 100), in: BodyShape.frontPaths) == .chest })
        #expect(BodyFigure.muscle(at: CGPoint(x: 125, y: 205), in: BodyShape.backPaths) == .glutes)
        #expect(BodyFigure.muscle(at: CGPoint(x: 100, y: 25), in: BodyShape.frontPaths) == nil)
    }

    @Test func estimatesRepsLeftFromTheSetBefore() {
        func entry(_ sets: [(kg: Double, reps: Int, rpe: Double)]) -> WorkoutEntry {
            WorkoutEntry(["exercise_id": "x", "tracking_type": "weight_reps", "rep_min": 6, "rep_max": 10, "early_rpe": 8, "last_rpe": 9, "sets": .array(sets.enumerated().map { index, set in
                ["id": .string("\(index)"), "type": "normal", "kg": .number(set.kg), "reps": JSONValue(set.reps), "rpe": .number(set.rpe), "completed": true]
            })])
        }
        func left(_ sets: [(kg: Double, reps: Int, rpe: Double)], history: [WorkoutResult] = []) -> [Int?] {
            var value = entry(sets)
            WorkoutEffort.fill(&value, results: history, bodyweight: 0, minimum: 6)
            return value.sets.map { WorkoutEffort.left($0.rpe) }
        }
        // Nothing to compare the first set with. Heavier for the same reps leaves nothing, and clearly fewer reps means close to the limit.
        #expect(left([(60, 8, 0), (65, 8, 0), (65, 6, 0), (65, 4, 0)]) == [nil, 0, 1, 1])
        // Much lighter: a lot left.
        #expect(left([(60, 8, 0), (42.5, 8, 0)]) == [nil, 4])
        // With earlier workouts the first set has an estimate too.
        let before = WorkoutCoach.results([workout("a", day: Format.dayKey(.now), [done("x", "", 3, at: "")])], exerciseID: "x")
        #expect(left([(50, 6, 0)], history: before) == [3] && left([(50, 9, 0)], history: before) == [0])
    }
}
