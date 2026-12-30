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
    var pace: Double { Double(seconds) / max(km, 0.001) }

    /// The same run from another app: about the same start and distance. GPS differs a little between apps.
    func isSame(as other: RunLog) -> Bool {
        id == other.id || (Calendar.current.isDate(date, inSameDayAs: other.date) && abs(date.timeIntervalSince(other.date)) < 45 * 60 && abs(km - other.km) <= max(0.3, km * 0.05))
    }
    /// Adds what the other one knows and this one does not.
    func filled(from other: RunLog) -> RunLog {
        var run = self
        run.id = other.id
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
    func daysLeft(from today: Date = .now) -> Int { Calendar.current.dateComponents([.day], from: Calendar.current.startOfDay(for: today), to: Calendar.current.startOfDay(for: date)).day ?? 0 }
}

nonisolated enum RunFormat {
    /// "5:40"
    static func pace(_ seconds: Double) -> String { let value = Int(seconds.rounded()); return "\(value / 60):" + String(format: "%02d", value % 60) }
    static func km(_ value: Double, digits: Int = 2) -> String { "\(value.formatted(.number.precision(.fractionLength(0...digits)).locale(AppLanguage.current))) km" }
    static func day(_ date: Date) -> String { date.formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated).locale(AppLanguage.current)) }
}
