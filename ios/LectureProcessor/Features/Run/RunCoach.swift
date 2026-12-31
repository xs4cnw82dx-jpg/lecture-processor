import Foundation

/// What the numbers of runs say. No state, so every screen and the assistant get the same answers.
nonisolated enum RunCoach {
    struct Week: Identifiable, Hashable { var monday: Date; var km: Double; var seconds: Int; var id: Date { monday } }

    private static func calendar() -> Calendar { var calendar = Calendar(identifier: .iso8601); calendar.timeZone = .current; return calendar }

    /// The last weeks with their distance, oldest first and the current week last.
    static func weeks(_ runs: [RunLog], count: Int = 10, today: Date = .now) -> [Week] {
        let calendar = calendar()
        guard let current = calendar.dateInterval(of: .weekOfYear, for: today)?.start else { return [] }
        return (0..<count).reversed().compactMap { back in
            guard let monday = calendar.date(byAdding: .weekOfYear, value: -back, to: current), let end = calendar.date(byAdding: .weekOfYear, value: 1, to: monday) else { return nil }
            let list = runs.filter { $0.date >= monday && $0.date < end }
            return Week(monday: monday, km: list.reduce(0) { $0 + $1.km }, seconds: list.reduce(0) { $0 + $1.seconds })
        }
    }

    /// The last seven days next to the average week of the four weeks before. Nil without enough history.
    static func load(_ runs: [RunLog], today: Date = .now) -> (recent: Double, usual: Double)? {
        func km(_ from: Double, _ to: Double) -> Double { runs.filter { let days = today.timeIntervalSince($0.date) / 86_400; return days >= from && days < to }.reduce(0) { $0 + $1.km } }
        let usual = km(7, 35) / 4
        guard usual >= 5, runs.contains(where: { today.timeIntervalSince($0.date) / 86_400 >= 21 }) else { return nil }
        return (km(0, 7), usual)
    }

    /// Metres for each heartbeat. Goes up when the same heart rate gives more speed.
    static func efficiency(km: Double, seconds: Int, heartRate: Int?) -> Double? {
        guard let heartRate, heartRate > 0, seconds > 0, km > 0 else { return nil }
        return km * 1000 / (Double(seconds) / 60 * Double(heartRate))
    }
    /// Nothing for a run with the pace of the plan, also when a heart rate was filled in.
    static func efficiency(_ run: RunLog) -> Double? { run.isMeasured ? efficiency(km: run.km, seconds: run.seconds, heartRate: run.heartRate) : nil }

    /// Whole kilometres after the first one, in which the heart rate is still rising.
    private static func steady(_ run: RunLog) -> [RunSplit] { Array(run.splits.filter { $0.km > 0.9 }.dropFirst()) }

    /// How much less distance a heartbeat gives in the second half, in percent. Nil for short runs or without heart rate.
    static func drift(_ run: RunLog) -> Double? {
        let splits = steady(run).filter { $0.heartRate != nil }
        guard splits.count >= 6, run.kind != .interval else { return nil }
        func value(_ part: ArraySlice<RunSplit>) -> Double { part.compactMap { efficiency(km: $0.km, seconds: $0.seconds, heartRate: $0.heartRate) }.reduce(0, +) / Double(part.count) }
        let first = value(splits.prefix(splits.count / 2)), second = value(splits.suffix(splits.count / 2))
        return (1 - second / first) * 100
    }

    /// Seconds per kilometre that the second half was slower. Negative when it was faster.
    static func slowdown(_ run: RunLog) -> Double? {
        let splits = run.splits.filter { $0.km > 0.9 }
        guard splits.count >= 4, run.kind != .interval else { return nil }
        func pace(_ part: ArraySlice<RunSplit>) -> Double { part.reduce(0) { $0 + $1.pace } / Double(part.count) }
        return pace(splits.suffix(splits.count / 2)) - pace(splits.prefix(splits.count / 2))
    }

    /// Part of the time below 80% of the highest heart rate, over the last four weeks.
    static func easyShare(_ runs: [RunLog], maxHeartRate: Int?, today: Date = .now) -> Double? {
        guard let maxHeartRate else { return nil }
        var easy = 0, all = 0
        for run in runs where today.timeIntervalSince(run.date) < 28 * 86_400 {
            let parts = run.splits.contains { $0.heartRate != nil } ? run.splits.map { ($0.seconds, $0.heartRate) } : [(run.seconds, run.heartRate)]
            for (seconds, rate) in parts { if let rate { all += seconds; if Double(rate) <= Double(maxHeartRate) * 0.8 { easy += seconds } } }
        }
        return all >= 3600 ? Double(easy) / Double(all) : nil
    }

    /// The time for a distance that the best run of the last eight weeks points to (Riegel). An easy run gives a slow estimate, so it is a lower limit of what is possible.
    static func prediction(_ km: Double, from runs: [RunLog], today: Date = .now) -> (seconds: Int, run: RunLog)? {
        runs.filter { let days = today.timeIntervalSince($0.date) / 86_400; return $0.isMeasured && days >= 0 && days < 56 && $0.km >= max(3, km / 4) && $0.km <= km * 4 }
            .map { (Int((Double($0.seconds) * pow(km / $0.km, 1.06)).rounded()), $0) }.min { $0.0 < $1.0 }
    }

    struct Insight: Hashable, Identifiable { var icon: String; var isGood: Bool?; var text: String; var id: String { text } }

    /// What stands out in one run, compared with the runs before it.
    static func insights(_ run: RunLog, among runs: [RunLog], maxHeartRate: Int?) -> [Insight] {
        var list: [Insight] = []
        let before = runs.filter { $0.id != run.id && $0.date < run.date && run.date.timeIntervalSince($0.date) < 60 * 86_400 }
        if let own = efficiency(run) {
            let others = before.filter { $0.km >= 3 }.compactMap(efficiency)
            if others.count >= 3 {
                let change = (own / (others.reduce(0, +) / Double(others.count)) - 1) * 100
                if abs(change) >= 2 { list.append(.init(icon: change > 0 ? "arrow.up.right" : "arrow.down.right", isGood: change > 0, text: change > 0 ? loc("\(Int(change.rounded()))% more distance per heartbeat than in the 60 days before.") : loc("\(Int(-change.rounded()))% less distance per heartbeat than in the 60 days before. Heat, tiredness or hills can cause that."))) }
            }
        }
        if let drift = drift(run) {
            if drift > 5 { list.append(.init(icon: "heart", isGood: false, text: loc("Your heart rate rose by \(Int(drift.rounded()))% against your pace. For an easy run you could start slower."))) } else { list.append(.init(icon: "heart", isGood: true, text: loc("Heart rate and pace stayed together until the end. This pace fits your endurance."))) }
        }
        if let slower = slowdown(run) {
            if slower <= -3 { list.append(.init(icon: "hare", isGood: true, text: loc("Second half \(Int(-slower.rounded())) seconds per km faster than the first."))) } else if slower >= 8 { list.append(.init(icon: "tortoise", isGood: false, text: loc("Second half \(Int(slower.rounded())) seconds per km slower than the first."))) }
        }
        if let rate = run.heartRate, let maxHeartRate, run.kind == .easy || run.kind == .long, Double(rate) > Double(maxHeartRate) * 0.8 {
            list.append(.init(icon: "gauge.with.needle", isGood: false, text: loc("Average heart rate \(Int((Double(rate) / Double(maxHeartRate) * 100).rounded()))% of your maximum. That is hard for an easy run.")))
        }
        if let longest = before.filter({ run.date.timeIntervalSince($0.date) < 30 * 86_400 }).map(\.km).max(), run.km > longest * 1.1, run.km >= 5 { list.append(.init(icon: "flag.checkered", isGood: nil, text: loc("Your longest run in 30 days."))) }
        return list
    }
}
