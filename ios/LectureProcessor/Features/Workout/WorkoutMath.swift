import Foundation

/// The calculations of the server (domains/workout/models.py), so results show at once and without a connection.
nonisolated enum WorkoutMath {
    static func volume(_ set: WorkoutSet, in entry: WorkoutEntry, bodyweight: Double, warmups: Bool = false) -> Double {
        guard set.completed, warmups || set.kind != .warmup else { return 0 }
        let reps = Double(max(set.reps, 0)), kg = max(set.kg, 0)
        switch entry.tracking {
        case .duration: return 0
        case .bodyweight: return bodyweight * reps
        case .weightedBodyweight where entry.bodyweightContributes: return (bodyweight + kg) * reps
        case .assistedBodyweight: return max(0, bodyweight - kg) * reps
        default: return kg * Double(entry.pairMultiplier) * reps
        }
    }
    static func volume(_ entry: WorkoutEntry, bodyweight: Double, warmups: Bool = false) -> Double {
        entry.sets.reduce(0) { $0 + volume($1, in: entry, bodyweight: bodyweight, warmups: warmups) }
    }
    static func volume(_ session: WorkoutSession, warmups: Bool = false) -> Double {
        session.exercises.reduce(0) { $0 + volume($1, bodyweight: session.bodyweightKg, warmups: warmups) }
    }
    static func completedSets(_ session: WorkoutSession, warmups: Bool = false) -> Int {
        session.exercises.reduce(0) { total, entry in total + entry.sets.count { $0.completed && (warmups || $0.kind != .warmup) } }
    }
    static func plannedSets(_ session: WorkoutSession, warmups: Bool = false) -> Int {
        session.exercises.reduce(0) { total, entry in total + entry.sets.count { warmups || $0.kind != .warmup } }
    }

    /// Estimated one-rep max, Epley formula.
    static func oneRepMax(kg: Double, reps: Int) -> Double {
        reps <= 0 ? 0 : reps == 1 ? kg : kg * (1 + Double(reps) / 30)
    }

    static func nextLoad(_ kg: Double, in loads: [Double]) -> Double? { loads.first { $0 > kg + 0.001 } }
    static func previousLoad(_ kg: Double, in loads: [Double]) -> Double? { loads.last { $0 < kg - 0.001 } }
    /// One step up or down on the − and + buttons: the next weight you own, or a small jump beyond that range.
    static func step(_ kg: Double, up: Bool, loads: [Double]) -> Double {
        if up { return min(nextLoad(kg, in: loads) ?? kg + 2.5, 500) }
        if let top = loads.last, kg > top + 0.001 { return max(kg - 2.5, top) }
        return previousLoad(kg, in: loads) ?? max(0, kg - 1)
    }

    static func warmups(target: Double, loads: [Double], steps: [WorkoutWarmupStep]) -> [(kg: Double, reps: Int)] {
        steps.prefix(6).map { step in
            let wanted = max(0, target) * Double(min(max(step.percent, 1), 100)) / 100
            return (loads.last { $0 <= wanted + 0.0001 } ?? 0, max(1, step.reps))
        }
    }

    static func advice(_ entry: WorkoutEntry, phase: String) -> WorkoutAdvice {
        let done = entry.sets.filter { $0.completed && $0.kind != .warmup }
        guard let last = done.isEmpty ? nil : done[min(done.count, max(1, entry.targetSets)) - 1] else { return .open }
        let fewest = done.map(\.reps).min() ?? 0
        if phase == "Semi-deload" { return .deload }
        if done.count < max(1, entry.targetSets) { return .setsMissing }
        if fewest >= max(entry.repMax, entry.repMin) { return last.rpe >= entry.lastRPE - 0.5 && last.rpe <= 10 ? .moreWeight : .moreEffort }
        return fewest < entry.repMin ? .lessWeight : .moreReps
    }
    /// The weight for next time, or nil without completed sets.
    static func suggestedKg(_ entry: WorkoutEntry, phase: String, loads: [Double]) -> Double? {
        guard entry.usesWeight, let best = entry.sets.filter({ $0.completed && $0.kind != .warmup }).map(\.kg).max() else { return nil }
        return advice(entry, phase: phase) == .moreWeight ? nextLoad(best, in: loads) ?? best : best
    }

    /// Last completed sets per exercise. Workouts come newest first.
    static func previousValues(_ sessions: [WorkoutSession], routineID: String, day: String, scope: String) -> [String: [WorkoutPastSet]] {
        var source = sessions
        if scope == "same_routine" {
            if !routineID.isEmpty { source = source.filter { $0.routineID == routineID } } else if !day.isEmpty { source = source.filter { $0.day == day } }
        }
        var values: [String: [WorkoutPastSet]] = [:]
        for session in source {
            for entry in session.exercises where !entry.exerciseID.isEmpty && values[entry.exerciseID] == nil {
                values[entry.exerciseID] = entry.sets.filter(\.completed).map(WorkoutPastSet.init)
            }
        }
        return values
    }

    static func week(of start: String, on date: Date = .now) -> Int {
        guard let monday = Format.day(start) else { return 0 }
        let days = Calendar(identifier: .gregorian).dateComponents([.day], from: monday, to: date).day ?? 0
        return min(max(Int((Double(days) / 7).rounded(.down)) + 1, 1), 10)
    }
    static func phase(week: Int) -> String { week <= 4 ? loc("Build") : week == 5 ? loc("Semi-deload") : loc("Novelty") }
}

/// What to do next time. The server sends these as Dutch sentences.
nonisolated enum WorkoutAdvice: Hashable {
    case open, setsMissing, deload, moreWeight, moreEffort, lessWeight, moreReps
    var text: String {
        switch self {
        case .open: loc("Still to complete")
        case .setsMissing: loc("Sets missing")
        case .deload: loc("Deload: technique and recovery")
        case .moreWeight: loc("Increase the weight next time")
        case .moreEffort: loc("Increase effort, tempo or weight")
        case .lessWeight: loc("Too heavy: lower the weight or aim for the minimum reps")
        case .moreReps: loc("Same weight: add reps")
        }
    }
    var icon: String {
        switch self {
        case .open, .setsMissing: "circle.dashed"
        case .deload: "leaf.fill"
        case .moreWeight: "arrow.up.circle.fill"
        case .moreEffort: "flame.fill"
        case .lessWeight: "arrow.down.circle.fill"
        case .moreReps: "plus.circle.fill"
        }
    }
}

nonisolated enum WorkoutFormat {
    static func number(_ value: Double, digits: Int = 1) -> String { value.formatted(.number.precision(.fractionLength(0...digits)).locale(AppLanguage.current)) }
    static func kg(_ value: Double, digits: Int = 1) -> String { "\(number(value, digits: digits)) kg" }
    static func rest(_ seconds: Int) -> String { seconds > 0 ? Format.duration(Double(seconds)) : loc("Off") }
    static func hours(_ seconds: Int) -> String {
        let units: Set<Duration.UnitsFormatStyle.Unit> = seconds < 60 ? [.seconds] : [.hours, .minutes]
        return Duration.seconds(seconds).formatted(.units(allowed: units, width: .narrow).locale(AppLanguage.current))
    }
    static func date(_ day: String, _ style: Date.FormatStyle = .dateTime.weekday(.abbreviated).day().month(.abbreviated)) -> String {
        Format.day(String(day.prefix(10)))?.formatted(style.locale(AppLanguage.current)) ?? ""
    }
    /// The weight, reps and effort of one set in one line.
    static func result(kg: Double, reps: Int, rpe: Double, seconds: Int = 0, tracking: WorkoutTracking, showRPE: Bool) -> String {
        if tracking == .duration { return Format.duration(Double(seconds)) }
        var text = tracking == .bodyweight ? loc("\(reps) reps") : "\(self.kg(kg)) × \(reps)"
        if showRPE, rpe > 0 { text += " · RPE \(number(rpe))" }
        return text
    }
    static func parse(_ text: String) -> Double? { Double(text.trimmed.replacingOccurrences(of: ",", with: ".")) }
}
