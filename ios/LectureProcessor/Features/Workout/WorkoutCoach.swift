import Foundation

/// How reps and weight go up. Kept on this device, because the website has no such settings.
nonisolated struct WorkoutRules: Codable, Hashable {
    var repMin = 8
    var repMax = 12
    /// The range of the routine instead of the one above.
    var followsRoutine = false
    /// More reps first when the next weight you own is a big step.
    var extends = true
    /// Fills in the goal, instead of last time's result.
    var fillsIn = true
    /// Seconds after a warm-up set, 0 for as long as after the others. Optional, so rules saved by an earlier version can be read.
    var warmupRest: Int?

    /// A light set needs no full rest. Never longer than the exercise itself asks.
    func rest(after kind: WorkoutSetKind, usual: Int) -> Int {
        let own = warmupRest ?? Self.usualWarmupRest
        return kind == .warmup && own > 0 ? min(own, usual) : usual
    }
    static let usualWarmupRest = 60

    private static let key = "workoutRules"
    static var saved: WorkoutRules { UserDefaults.standard.data(forKey: key).flatMap { try? JSONDecoder().decode(WorkoutRules.self, from: $0) } ?? WorkoutRules() }
    func save() { UserDefaults.standard.set(try? JSONEncoder().encode(self), forKey: Self.key) }

    /// Without a weight to add, the range of the routine always counts.
    func range(_ tracking: WorkoutTracking, min: Int, max: Int) -> ClosedRange<Int> {
        if followsRoutine || tracking == .bodyweight || tracking == .duration, max > 1 { return Swift.max(min, 1)...Swift.max(max, min, 1) }
        return repMin...Swift.max(repMin, repMax)
    }
    func range(_ entry: WorkoutEntry) -> ClosedRange<Int> { range(entry.tracking, min: entry.repMin, max: entry.repMax) }
}

/// One workout of one exercise, as the coach and the graphs use it.
nonisolated struct WorkoutResult: Identifiable, Hashable {
    var id: String
    var day: String
    var date: Date
    var tracking: WorkoutTracking
    /// Completed sets without warm-ups and drop sets.
    var sets: [WorkoutSet]
    /// The weight of most sets.
    var kg: Double
    var targetSets: Int
    var planned: ClosedRange<Int>
    var isDeload: Bool
    var plannedRest: Int
    /// Measured seconds of rest between the sets.
    var rests: [Int]
    var bodyweight: Double
    var volume: Double

    init?(_ entry: WorkoutEntry, in session: WorkoutSession) {
        let work = entry.sets.filter { $0.completed && $0.kind != .warmup && $0.kind != .drop && ($0.reps > 0 || $0.seconds > 0) }
        let day = session.dayDone
        guard !work.isEmpty, let date = Format.day(day) else { return nil }
        id = session.id
        self.day = day
        self.date = date
        tracking = entry.tracking
        sets = work
        kg = Dictionary(grouping: work, by: \.kg).max { ($0.value.count, $0.key) < ($1.value.count, $1.key) }?.key ?? 0
        targetSets = max(entry.targetSets, 1)
        planned = max(entry.repMin, 1)...max(entry.repMax, entry.repMin, 1)
        isDeload = session.phase == "Semi-deload"
        plannedRest = entry.restSeconds
        rests = WorkoutCoach.rests(entry.sets).compactMap { $0 }
        bodyweight = session.bodyweightKg
        volume = WorkoutMath.volume(entry, bodyweight: session.bodyweightKg)
    }

    /// What is really lifted: with body weight, and without the help of a band or machine.
    func load(_ kg: Double) -> Double { Self.load(kg, tracking: tracking, bodyweight: bodyweight) }
    static func load(_ kg: Double, tracking: WorkoutTracking, bodyweight: Double) -> Double {
        let body = bodyweight > 0 ? bodyweight : 75
        return switch tracking {
        case .weightedBodyweight: body + kg
        case .assistedBodyweight: max(1, body - kg)
        case .bodyweight: body
        default: kg
        }
    }
    /// Estimated one-rep max of the best set.
    var strength: Double { sets.map { load($0.kg) * (1 + Double($0.reps) / 30) }.max() ?? 0 }
    var reps: [Int] { sets.map(\.reps) }
    var seconds: Int { sets.map(\.seconds).max() ?? 0 }
    /// Reps left in each set, as far as they are known.
    var left: [Int] { sets.compactMap { WorkoutEffort.left($0.rpe) } }
    var rest: Int? { rests.isEmpty ? nil : rests.reduce(0, +) / rests.count }

    /// How many reps this set would have been with another weight (Epley).
    func reps(of set: WorkoutSet, at kg: Double, offset: Double = 0) -> Int {
        guard abs(set.kg - kg) > 0.001, load(kg) > 0, load(set.kg) > 0 else { return set.reps }
        return Int((30 * (load(set.kg) * (1 + Double(set.reps) / 30) / load(kg) - 1) + offset + 0.001).rounded(.down))
    }
}

/// What to do next time for one exercise, and why.
nonisolated struct WorkoutTip: Hashable {
    enum Step: Hashable {
        case addReps, addWeight
        /// The weight just went up: first bring every set to the minimum.
        case settle
        case lessWeight, repeatSets
        /// No gain for a while: three ways out, chosen from the data.
        case restLonger, pushHarder, stepBack
        case comeback, heaviest, harder, addTime
    }
    struct Goal: Hashable { var kg: Double; var reps: Int }

    var step: Step
    /// One for each set.
    var goals: [Goal]
    var usesWeight: Bool
    var range: ClosedRange<Int>
    /// Reps that every set needs before the weight goes up. Higher than the range when the next weight is a big step.
    var ceiling: Int
    var nextKg: Double?
    /// How much heavier the next weight is, in percent.
    var jump = 0
    /// 0 to 1: how far every set is on the way to the next weight.
    var progress = 0.0
    var workoutsLeft: Int?
    /// The weight goes up before every set is at the top, because the user had reps left.
    var wasEasy = false
    /// Workouts in a row without progress, or 0.
    var stuckFor = 0
    var rest: Int?
    var plannedRest = 0
    var daysAgo = 0
    var seconds = 0

    var kg: Double { goals.first?.kg ?? 0 }
    var isStuck: Bool { stuckFor > 0 }
}

/// Decides on the next step from everything that was logged. Reps go up first; when every set is at the top, the weight goes up.
nonisolated enum WorkoutCoach {
    /// Oldest first.
    static func results(_ history: [WorkoutSession], exerciseID: String) -> [WorkoutResult] {
        history.compactMap { session in session.exercises.first { $0.exerciseID == exerciseID && $0.sets.contains(where: \.completed) }.flatMap { WorkoutResult($0, in: session) } }
            .sorted { ($0.day, $0.id) < ($1.day, $1.id) }
    }

    // MARK: Rest

    /// Seconds of rest before each set, from the moments the sets were checked off. Nil when that says nothing, for example when all sets were checked at once.
    static func rests(_ sets: [WorkoutSet]) -> [Int?] {
        return sets.indices.map { index in
            guard index > 0, sets[index].kind != .drop, sets[index].kind != .warmup, sets[index - 1].kind != .warmup, let start = sets[index - 1].doneAt, let end = sets[index].doneAt else { return nil }
            // A set itself takes about four seconds for each rep.
            let work = sets[index].seconds > 0 ? sets[index].seconds : sets[index].reps * 4
            let rest = Int(end.timeIntervalSince(start)) - work
            return (15...1200).contains(rest) ? rest : nil
        }
    }

    /// What a longer rest does for the next set.
    struct RestEffect: Hashable { var seconds: Int; var longer: Int; var shorter: Int }
    /// Compares the sets after a longer rest with those after a shorter rest. Nil without enough sets or a clear difference.
    static func restEffect(_ results: [WorkoutResult]) -> RestEffect? {
        var pairs: [(rest: Int, kept: Double)] = []
        for result in results {
            let rests = rests(result.sets)
            for index in result.sets.indices.dropFirst() {
                let before = result.sets[index - 1], set = result.sets[index]
                guard let rest = rests[index], abs(before.kg - set.kg) < 0.001, before.reps > 0 else { continue }
                pairs.append((rest, Double(set.reps) / Double(before.reps)))
            }
        }
        guard pairs.count >= 8 else { return nil }
        let sorted = pairs.map(\.rest).sorted(), middle = sorted[(sorted.count - 1) / 2], long = pairs.filter { $0.rest > middle }, short = pairs.filter { $0.rest <= middle }
        guard long.count >= 3, short.count >= 3, median(long.map(\.rest)) - median(short.map(\.rest)) >= 20 else { return nil }
        func average(_ list: [(rest: Int, kept: Double)]) -> Double { list.reduce(0) { $0 + $1.kept } / Double(list.count) }
        guard average(long) - average(short) >= 0.05 else { return nil }
        // Named halfway between both groups, in steps of five seconds.
        return RestEffect(seconds: (middle + (long.map(\.rest).min() ?? middle)) / 10 * 5, longer: Int((average(long) * 100).rounded()), shorter: Int((average(short) * 100).rounded()))
    }
    static func median(_ values: [Int]) -> Int { values.isEmpty ? 0 : values.sorted()[values.count / 2] }

    // MARK: Trend

    /// Change of the estimated strength over the last eight weeks, in percent, from a line through all workouts.
    static func trend(_ results: [WorkoutResult], today: Date = .now) -> (percent: Double, weeks: Int)? {
        let recent = results.filter { !$0.isDeload && $0.strength > 0 && today.timeIntervalSince($0.date) < 57 * 86_400 }
        guard recent.count >= 3, let first = recent.first, let last = recent.last else { return nil }
        let days = last.date.timeIntervalSince(first.date) / 86_400
        guard days >= 13 else { return nil }
        let x = recent.map { $0.date.timeIntervalSince(first.date) / 86_400 }, y = recent.map(\.strength)
        let mx = x.reduce(0, +) / Double(x.count), my = y.reduce(0, +) / Double(y.count)
        let slope = zip(x, y).reduce(0) { $0 + ($1.0 - mx) * ($1.1 - my) } / max(x.reduce(0) { $0 + ($1 - mx) * ($1 - mx) }, 0.001), start = my - slope * mx
        guard start > 0 else { return nil }
        return (slope * days / start * 100, max(2, Int((days / 7).rounded())))
    }

    /// Change of the estimated strength since the first time, in percent. The website's own numbers leave out body weight, count less help as
    /// less strength and take a deload week along.
    static func change(_ results: [WorkoutResult]) -> Double {
        let course = results.filter { !$0.isDeload && $0.tracking != .duration && $0.tracking != .bodyweight }
        guard course.count > 1, let first = course.first?.strength, let last = course.last?.strength, first > 0 else { return 0 }
        return (last - first) / first * 100
    }

    // MARK: Next step

    /// - Parameters:
    ///   - results: Oldest first.
    ///   - sets: How many sets are planned next time.
    static func tip(_ results: [WorkoutResult], sets count: Int, loads: [Double], range: ClosedRange<Int>, rules: WorkoutRules = .init(), today: Date = .now) -> WorkoutTip? {
        // A deload week says nothing about strength.
        let usable = results.filter { !$0.isDeload }
        guard let last = usable.last, count > 0 else { return nil }
        let days = max(0, Int((today.timeIntervalSince(results.last?.date ?? last.date) / 86_400).rounded(.down)))
        if last.tracking == .duration {
            guard last.seconds > 0 else { return nil }
            return WorkoutTip(step: .addTime, goals: [], usesWeight: false, range: range, ceiling: range.upperBound, daysAgo: days, seconds: last.seconds + (last.seconds < 60 ? 5 : 10))
        }

        let usesWeight = last.tracking != .bodyweight, helps = last.tracking == .assistedBodyweight
        // Less help is the next step for assisted exercises.
        // Steps of half a kilo in a backpack are too small to notice next to your body weight: take up to 2.5% at once.
        let small = usesWeight ? loads.filter { last.load($0) > last.load(last.kg) + 0.001 && last.load($0) <= last.load(last.kg) * 1.025 }.max { last.load($0) < last.load($1) } : nil
        let next = !usesWeight ? nil : small ?? (helps ? WorkoutMath.previousLoad(last.kg, in: loads) : WorkoutMath.nextLoad(last.kg, in: loads))
        let lighter = usesWeight ? loads.filter { last.load($0) < last.load(last.kg) - 0.001 && ($0 > 0 || last.tracking != .weightReps) }.sorted { last.load($0) > last.load($1) } : []
        let offset = personalOffset(usable)
        var tip = WorkoutTip(step: .addReps, goals: [], usesWeight: usesWeight, range: range, ceiling: range.upperBound, nextKg: next, plannedRest: last.plannedRest, daysAgo: days)
        if let next, last.load(last.kg) > 0 {
            tip.jump = Int(((last.load(next) / last.load(last.kg) - 1) * 100).rounded())
            // One rep below the minimum is fine for the first time with a new weight.
            let needed = (last.load(next) * (1 + (Double(range.lowerBound) - 1 - offset) / 30) / last.load(last.kg) - 1) * 30
            if rules.extends { tip.ceiling = max(range.upperBound, min(30, Int((needed - 0.01).rounded(.up)))) }
        }

        // Every set as if it was done with the weight of most sets.
        let done = Array(working(last, after: usable.dropLast().last).prefix(count)), reps = done.map { max(1, last.reps(of: $0, at: last.kg)) }
        let ceiling = tip.ceiling, minimum = range.lowerBound
        tip.progress = min(1, Double(reps.reduce(0) { $0 + min($1, ceiling) }) / Double(ceiling * max(count, done.count)))

        func fill(_ goals: [WorkoutTip.Goal]) -> [WorkoutTip.Goal] { (0..<count).map { $0 < goals.count ? goals[$0] : goals.last ?? .init(kg: last.kg, reps: minimum) } }
        /// The same strength with another weight, within the range.
        func at(_ kg: Double, less: Int = 0) -> [WorkoutTip.Goal] {
            fill(done.map { .init(kg: kg, reps: min(max(last.reps(of: $0, at: kg, offset: last.load(kg) > last.load(last.kg) ? offset : 0) - less, minimum), range.upperBound)) })
        }
        /// More reps with the weight of last time.
        func more(_ add: (Int, WorkoutSet) -> Int) -> [WorkoutTip.Goal] {
            fill(done.enumerated().map { index, set in .init(kg: set.kg, reps: max(set.reps, min(set.reps + add(index, set), ceiling))) })
        }
        func oneMore(_: Int, _ set: WorkoutSet) -> Int { (WorkoutEffort.left(set.rpe) ?? 0) >= 3 ? 2 : 1 }
        /// Reps that were possible on top of the two that may be left. Only an answer counts here, not an estimate.
        func spare(_ set: WorkoutSet) -> Int { set.isOwnEffort == true ? max(0, (WorkoutEffort.left(set.rpe) ?? 0) - 2) : 0 }
        let isAtTop = zip(reps, done).allSatisfy { $0 >= minimum && $0 + spare($1) >= ceiling }

        // The workouts in a row with this weight.
        let run = Array(usable.reversed().prefix { abs($0.kg - last.kg) < 0.001 }.reversed())
        let totals = run.map { result in result.sets.prefix(count).reduce(0) { $0 + result.reps(of: $1, at: last.kg) } }
        if run.count >= 3, let best = totals.dropLast(2).max(), totals.suffix(2).max() ?? 0 <= best { tip.stuckFor = totals.count - (totals.firstIndex(of: best) ?? 0) }

        if days >= 21 {
            tip.step = .comeback
            let kg = lighter.first { last.load($0) <= last.load(last.kg) * 0.93 && last.load($0) >= last.load(last.kg) * 0.7 }
            tip.goals = kg.map { at($0, less: 2) } ?? fill(done.map { .init(kg: $0.kg, reps: max(1, $0.reps - 2)) })
            tip.stuckFor = 0
        } else if last.sets.count < min(count, last.targetSets) {
            tip.step = .repeatSets
            tip.goals = fill(done.map { .init(kg: $0.kg, reps: $0.reps) })
        } else if isAtTop, next != nil || reps.allSatisfy({ $0 >= ceiling }) {
            tip.stuckFor = 0
            if let next {
                tip.step = .addWeight
                tip.wasEasy = reps.contains { $0 < ceiling }
                tip.goals = at(next)
            } else {
                tip.step = usesWeight ? .heaviest : .harder
                tip.goals = fill(done.map { .init(kg: $0.kg, reps: $0.reps + 1) })
            }
        } else if reps.min() ?? 0 < minimum {
            let top = reps.max() ?? 0
            if top <= minimum - 3 || (run.count >= 3 && top < minimum), let kg = lighter.first(where: { kg in (done.map { last.reps(of: $0, at: kg) }.max() ?? 0) > minimum }) ?? lighter.last {
                tip.step = .lessWeight
                tip.goals = at(kg)
            } else {
                tip.step = .settle
                tip.goals = more(oneMore)
            }
        } else if tip.isStuck {
            let measured = run.suffix(3).flatMap(\.rests), efforts = run.suffix(3).flatMap { $0.sets.map(\.rpe) }.filter { $0 > 0 }
            tip.rest = measured.isEmpty ? nil : median(measured)
            if let rest = tip.rest, last.plannedRest >= 45, Double(rest) < Double(last.plannedRest) * 0.75 {
                tip.step = .restLonger
                tip.goals = more(oneMore)
            } else if !efforts.isEmpty, efforts.reduce(0, +) / Double(efforts.count) < 8 {
                tip.step = .pushHarder
                tip.goals = more(oneMore)
            } else if let kg = lighter.first(where: { last.load($0) <= last.load(last.kg) * 0.95 }), last.load(kg) >= last.load(last.kg) * 0.7 {
                tip.step = .stepBack
                tip.goals = at(kg)
            } else {
                // Nothing lighter that makes sense: one rep more in the first set that has room.
                let open = reps.firstIndex { $0 < ceiling } ?? 0
                tip.goals = more { index, _ in index == open ? 1 : 0 }
            }
        } else { tip.goals = more(oneMore) }

        if [.addReps, .settle].contains(tip.step), !tip.isStuck, next != nil {
            let left = reps.reduce(0) { $0 + max(0, ceiling - $1) } + max(0, count - done.count) * (ceiling - minimum)
            // The pace so far with this weight, or one rep for each set.
            let pace = run.count > 1 ? Double((totals.last ?? 0) - (totals.first ?? 0)) / Double(run.count - 1) : Double(count)
            if pace >= 0.5 { tip.workoutsLeft = max(1, Int((Double(left) / pace).rounded(.up))) }
        }
        return tip
    }

    /// The sets to go on from. One with another weight was a try, or a slip, unless the workout before had the same weights in the same order.
    static func working(_ last: WorkoutResult, after before: WorkoutResult?) -> [WorkoutSet] {
        let main = last.sets.filter { abs($0.kg - last.kg) < 0.001 }
        return main.count < 2 || before?.sets.map(\.kg) == last.sets.map(\.kg) ? last.sets : main
    }

    /// How many reps more or fewer than the formula this person gets after the weight goes up.
    static func personalOffset(_ results: [WorkoutResult]) -> Double {
        let differences = zip(results, results.dropFirst()).compactMap { before, after -> Double? in
            guard after.load(after.kg) > before.load(before.kg) + 0.001, before.load(before.kg) > 0, after.date.timeIntervalSince(before.date) < 21 * 86_400, let first = after.sets.first(where: { abs($0.kg - after.kg) < 0.001 }) else { return nil }
            let expected = 30 * (before.strength / before.load(after.kg) - 1)
            return Double(first.reps) - expected
        }
        guard !differences.isEmpty else { return 0 }
        return min(max(differences.suffix(4).reduce(0, +) / Double(differences.suffix(4).count), -4), 4)
    }

    /// The goal for a set while training. A set that went worse than planned lowers the goals after it, and another weight changes the reps.
    static func goal(_ tip: WorkoutTip, for index: Int, in entry: WorkoutEntry, bodyweight: Double) -> WorkoutTip.Goal? {
        let work = entry.sets.indices.filter { entry.sets[$0].kind != .warmup && entry.sets[$0].kind != .drop }
        guard let position = work.firstIndex(of: index), let own = tip.goals.indices.contains(position) ? tip.goals[position] : tip.goals.last else { return nil }
        guard let before = work[..<position].last(where: { entry.sets[$0].completed }), let place = work.firstIndex(of: before) else { return own }
        let set = entry.sets[before], planned = tip.goals.indices.contains(place) ? tip.goals[place] : own
        // Another weight than planned was used: go on from what that set showed.
        if abs(set.kg - planned.kg) > 0.001 { return .init(kg: set.kg, reps: max(1, set.reps)) }
        return .init(kg: own.kg, reps: max(1, own.reps - max(0, planned.reps - set.reps)))
    }
}

// MARK: Words

extension WorkoutTip.Step {
    nonisolated var name: String {
        switch self {
        case .addReps: loc("More reps")
        case .addWeight: loc("More weight")
        case .settle: loc("Settle at this weight")
        case .lessWeight: loc("Less weight")
        case .repeatSets: loc("Do all sets")
        case .restLonger: loc("Rest longer")
        case .pushHarder: loc("More effort")
        case .stepBack: loc("One step back")
        case .comeback: loc("Start lighter")
        case .heaviest: loc("Heaviest weight reached")
        case .harder: loc("Harder variation")
        case .addTime: loc("Longer")
        }
    }
    nonisolated var icon: String {
        switch self {
        case .addReps, .settle: "plus.circle.fill"
        case .addWeight: "arrow.up.circle.fill"
        case .lessWeight, .stepBack, .comeback: "arrow.down.circle.fill"
        case .repeatSets: "circle.dashed"
        case .restLonger, .addTime: "timer"
        case .pushHarder, .harder: "flame.fill"
        case .heaviest: "trophy.fill"
        }
    }
    var tone: Tone {
        switch self {
        case .addWeight, .heaviest, .harder: .success
        case .lessWeight, .stepBack, .restLonger, .pushHarder, .comeback: .warning
        default: .brand
        }
    }
}

extension WorkoutTip {
    /// "15 kg × 9, 8, 8"
    nonisolated var goalText: String {
        if step == .addTime { return Format.duration(Double(seconds)) }
        guard let first = goals.first else { return "" }
        let isEven = goals.allSatisfy { $0 == first }
        if !usesWeight { return isEven ? "\(goals.count) × \(first.reps)" : loc("\(goals.map { "\($0.reps)" }.joined(separator: ", ")) reps") }
        if isEven, goals.count > 1 { return "\(WorkoutFormat.kg(first.kg, digits: 2)) × \(first.reps) (\(goals.count)×)" }
        // Sets with different weights are grouped: "12 kg × 12, 10 · 13 kg × 9".
        var groups: [(kg: Double, reps: [String])] = []
        for goal in goals { if let last = groups.last, last.kg == goal.kg { groups[groups.count - 1].reps.append("\(goal.reps)") } else { groups.append((goal.kg, ["\(goal.reps)"])) } }
        return groups.map { "\(WorkoutFormat.kg($0.kg, digits: 2)) × \($0.reps.joined(separator: ", "))" }.joined(separator: " · ")
    }

    nonisolated var reason: String {
        let next = nextKg.map { WorkoutFormat.kg($0, digits: 2) } ?? ""
        switch step {
        case .addReps:
            if isStuck { return loc("No progress in \(stuckFor) workouts. One rep more in one set is enough.") }
            if nextKg == nil { return usesWeight ? loc("This is your heaviest weight. Add reps.") : loc("Up to \(ceiling) reps in every set, then a harder variation.") }
            if ceiling > range.upperBound { return loc("\(next) is \(jump)% heavier. Go on to \(ceiling) reps first, then you get about \(range.lowerBound) there.") }
            if let workoutsLeft, workoutsLeft <= 8 { return workoutsLeft == 1 ? loc("One good workout away from \(next).") : loc("About \(workoutsLeft) workouts until \(next).") }
            return loc("Every set to \(ceiling), then \(next).")
        case .addWeight: return wasEasy ? loc("You had reps left in every set. Time for \(next).") : loc("All sets reached \(ceiling). Time for \(next).")
        case .settle: return loc("First bring every set to \(range.lowerBound), then build up to \(ceiling).")
        case .lessWeight: return loc("Too heavy to reach \(range.lowerBound). Build up again from here.")
        case .repeatSets: return loc("Some sets were left out last time. First do them all.")
        case .restLonger: return loc("No progress in \(stuckFor) workouts. You rest about \(WorkoutFormat.rest(rest ?? 0)) and the plan says \(WorkoutFormat.rest(plannedRest)).")
        case .pushHarder: return loc("No progress in \(stuckFor) workouts, with effort to spare. Stop one or two reps before you cannot go on.")
        case .stepBack: return loc("No progress in \(stuckFor) workouts. Go a little lighter and build up again.")
        case .comeback: return loc("Last time was \(daysAgo) days ago. Start a little lighter.")
        case .heaviest: return loc("You have no heavier weight. Add reps or lower the weight more slowly.")
        case .harder: return loc("All sets reached \(ceiling). Choose a harder variation or add weight.")
        case .addTime: return loc("A little longer than last time.")
        }
    }
}
