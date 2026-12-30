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

    /// Last completed sets per exercise. Workouts come newest first.
    static func previousValues(_ sessions: [WorkoutSession], routineID: String, day: String, scope: String) -> [String: [WorkoutPastSet]] {
        var source = sessions
        if scope == "same_routine" {
            // The letter of an own plan only gives the order in the week, so it says nothing about the routine.
            if !routineID.isEmpty { source = source.filter { $0.sourceID == routineID } } else if !day.isEmpty { source = source.filter { $0.day == day && ($0.occurrenceID.isEmpty || $0.routineID.isEmpty) } }
        }
        var values: [String: [WorkoutPastSet]] = [:]
        for session in source {
            for entry in session.exercises where !entry.exerciseID.isEmpty && values[entry.exerciseID] == nil {
                values[entry.exerciseID] = entry.sets.filter(\.completed).map(WorkoutPastSet.init)
            }
        }
        return values
    }

    static func week(of start: String, weeks: Int, on date: Date = .now) -> Int {
        guard let monday = Format.day(start) else { return 0 }
        let days = Calendar(identifier: .gregorian).dateComponents([.day], from: monday, to: date).day ?? 0
        return min(max(Int((Double(days) / 7).rounded(.down)) + 1, 1), max(weeks, 1))
    }
    /// The server's name for a part of the plan.
    static func phase(_ name: String) -> String {
        switch name {
        case "Build": loc("Building up")
        case "Semi-deload": loc("Deload")
        case "Novelty": loc("Variation")
        default: name
        }
    }

    /// The first day of the week of a date.
    static func monday(_ date: Date) -> Date {
        var calendar = Calendar(identifier: .iso8601)
        calendar.timeZone = .current
        return calendar.dateInterval(of: .weekOfYear, for: date)?.start ?? date
    }
    /// The last day of a plan.
    static func end(of monday: Date, weeks: Int) -> Date { Calendar.current.date(byAdding: .day, value: weeks * 7 - 1, to: monday) ?? monday }
    /// 1 is Monday, as in a plan. In a sentence it is written as the language does, so without a capital in Dutch.
    static func weekday(_ number: Int, short: Bool = false, inSentence: Bool = false) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = AppLanguage.current
        let name = (short ? calendar.shortStandaloneWeekdaySymbols : calendar.standaloneWeekdaySymbols)[number % 7]
        return inSentence ? name : name.capitalized(with: AppLanguage.current)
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
    /// A date of a plan, which can be more than a year away.
    static func planDate(_ day: String, from today: Date = .now) -> String {
        let isFar = Format.day(String(day.prefix(10))).map { abs($0.timeIntervalSince(today)) > 300 * 86_400 } ?? false
        return isFar ? date(day, .dateTime.day().month(.abbreviated).year()) : date(day)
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
