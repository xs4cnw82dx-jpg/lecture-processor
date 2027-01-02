import Foundation

nonisolated enum RunKind: String, Codable, CaseIterable, Identifiable {
    case easy, long, tempo, interval, race, other
    var id: String { rawValue }
    var name: String {
        switch self {
        case .easy: loc("Easy run")
        case .long: loc("Long run")
        case .tempo: loc("Tempo run")
        case .interval: loc("Intervals")
        case .race: loc("Race")
        case .other: loc("Run")
        }
    }
}

/// One kilometre, or what was left at the end.
nonisolated struct RunSplit: Codable, Hashable {
    var km: Double
    var seconds: Int
    var heartRate: Int?
    var cadence: Int?
    /// Seconds for each kilometre.
    var pace: Double { Double(seconds) / max(km, 0.001) }
}

nonisolated struct RunLog: Codable, Hashable, Identifiable {
    var id = UUID().uuidString
    var date: Date
    var km: Double
    var seconds: Int
    var kind = RunKind.easy
    var heartRate: Int?
    var maxHeartRate: Int?
    var cadence: Int?
    var ascent: Int?
    var calories: Int?
    var vo2max: Int?
    var recoveryHours: Int?
    var splits: [RunSplit] = []
    var notes = ""
    /// Logged with the numbers of the plan. Nothing was measured, so it says nothing about how fast someone is.
    var isAsPlanned: Bool?
    var isMeasured: Bool { isAsPlanned != true }
    var pace: Double { Double(seconds) / max(km, 0.001) }

    /// A run without a start time gets twelve o'clock exactly.
    private var hasStart: Bool { Calendar.current.dateComponents([.hour, .minute, .second, .nanosecond], from: date) != DateComponents(hour: 12, minute: 0, second: 0, nanosecond: 0) }
    /// The same run from another app: about the same start and distance. GPS differs a little between apps.
    func isSame(as other: RunLog) -> Bool {
        guard id != other.id else { return true }
        // What was really run on that day takes the place of the numbers from the plan, also when it became a bit longer or shorter.
        if isMeasured != other.isMeasured { return Calendar.current.isDate(date, inSameDayAs: other.date) && abs(km - other.km) <= max(2, other.km * 0.3) }
        guard Calendar.current.isDate(date, inSameDayAs: other.date), abs(km - other.km) <= max(0.3, km * 0.05) else { return false }
        // Not every screenshot shows when a run began. Then the time it took has to be about the same.
        guard hasStart, other.hasStart else { return abs(seconds - other.seconds) <= max(90, seconds / 20) }
        // A warm-up and a cool-down are about as long, but the second begins after the first has ended.
        return abs(date.timeIntervalSince(other.date)) < min(45 * 60, Double(max(seconds, other.seconds)))
    }
    /// Adds what the other one knows and this one does not.
    func filled(from other: RunLog) -> RunLog {
        var run = self
        run.id = other.id
        if !hasStart { run.date = other.date }
        run.heartRate = heartRate ?? other.heartRate
        run.maxHeartRate = maxHeartRate ?? other.maxHeartRate
        run.cadence = cadence ?? other.cadence
        run.ascent = ascent ?? other.ascent
        run.calories = calories ?? other.calories
        run.vo2max = vo2max ?? other.vo2max
        run.recoveryHours = recoveryHours ?? other.recoveryHours
        if splits.isEmpty { run.splits = other.splits }
        if notes.trimmed.isEmpty { run.notes = other.notes }
        return run
    }
}

/// A race to train for.
nonisolated struct RunRace: Codable, Hashable, Identifiable {
    var id = UUID().uuidString
    var name: String
    var date: Date
    var km: Double
    /// The time to aim for. Nil: just finish.
    var goalSeconds: Int?
    var notes = ""
    /// "over 12 dagen", "morgen" or "vandaag".
    func countdown(from today: Date = .now) -> String {
        switch daysLeft(from: today) {
        case 0: loc("\(name) today")
        case 1: loc("\(name) tomorrow")
        case let days: loc("\(name) in \(days) days")
        }
    }
    func daysLeft(from today: Date = .now) -> Int { Calendar.current.dateComponents([.day], from: Calendar.current.startOfDay(for: today), to: Calendar.current.startOfDay(for: date)).day ?? 0 }
}

nonisolated enum RunFormat {
    /// "5:40"
    static func pace(_ seconds: Double) -> String { let value = Int(seconds.rounded()); return "\(value / 60):" + String(format: "%02d", value % 60) }
    static func km(_ value: Double, digits: Int = 2) -> String { "\(value.formatted(.number.precision(.fractionLength(0...digits)).locale(AppLanguage.current))) km" }
    /// With the year when it is almost a year away or longer.
    static func day(_ date: Date) -> String {
        let style = Date.FormatStyle.dateTime.weekday(.abbreviated).day().month(.abbreviated).locale(AppLanguage.current)
        return date.formatted(abs(date.timeIntervalSinceNow) > 300 * 86_400 ? style.year() : style)
    }
}
