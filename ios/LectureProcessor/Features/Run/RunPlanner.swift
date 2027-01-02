import Foundation

/// A run that still has to be done, or was done according to plan.
nonisolated struct RunPlanItem: Codable, Hashable, Identifiable, Sendable {
    var id = UUID().uuidString
    /// Start of the day.
    var day: Date
    var kind: RunKind
    var km: Double
    /// "2 km easy, 5 km at 4:50/km, 1.5 km easy"
    var detail = ""
    /// Seconds per kilometre, fast and slow end.
    var paceFrom: Int?
    var paceTo: Int?
    /// The run that was logged for it.
    var runID: String?
    /// The appointment in Apple Calendar.
    var itemID: String?
    /// Minutes after midnight, for a run with its own start time, such as a race.
    var clock: Int?

    var pace: String { paceFrom.map { from in paceTo.map { $0 > from ? "\(RunFormat.pace(Double(from)))–\(RunFormat.pace(Double($0)))/km" : "\(RunFormat.pace(Double(from)))/km" } ?? "\(RunFormat.pace(Double(from)))/km" } ?? "" }
    /// The pace, unless what to do already says it.
    var hint: String { paceFrom.map { detail.contains(RunFormat.pace(Double($0))) } == true ? "" : pace }
    var title: String { "\(kind.name) \(RunFormat.km(km, digits: 1))" }
    /// How long it takes, for the calendar.
    var minutes: Int { max(20, Int((km * Double(paceTo ?? paceFrom ?? 360) / 60 / 5).rounded(.up)) * 5) }
}

nonisolated struct RunPlan: Codable, Hashable, Sendable {
    var raceID: String?
    var items: [RunPlanItem]
    /// Hour and minute for runs in the calendar.
    var hour = 8
    var minute = 0
}

/// Builds a running plan from the race, the distance someone is used to and the paces they really run.
/// Distance grows slowly with an easier week every fourth week, and goes down before the race.
nonisolated enum RunPlanner {
    struct Wishes: Hashable {
        /// 1 is Monday.
        var weekdays: Set<Int> = [2, 4, 7]
        var longDay = 7
        /// Days with heavy leg work. Hard runs avoid the day after.
        var legDays: Set<Int> = []
        /// What someone runs in a normal week now. Nil takes it from the logged runs.
        var weeklyKm: Double?
    }

    /// Distance per week over the four weeks before this one.
    static func usual(_ runs: [RunLog], today: Date = .now) -> Double {
        let known = RunCoach.weeks(runs, count: 5, today: today).dropLast().map(\.km)
        return known.isEmpty ? 0 : known.reduce(0, +) / Double(known.count)
    }

    /// Something to know before starting: the race may be too far for the time that is left.
    static func remark(_ items: [RunPlanItem], race: RunRace?) -> String? {
        if race != nil, !items.isEmpty, !items.contains(where: { $0.kind == .race }) { return loc("This race is more than a year away. The plan covers the first year, without the race.") }
        guard let race, race.km > 12, let longest = items.filter({ $0.kind != .race }).map(\.km).max(), longest < race.km * 0.6 else { return nil }
        return loc("Your longest run becomes \(RunFormat.km(longest, digits: 1)). That is short for \(RunFormat.km(race.km, digits: 1)), but building up faster raises the chance of an injury.")
    }
    struct Paces: Hashable { var easy: ClosedRange<Int>; var tempo: Int; var interval: Int; var race: Int? }

    static func paces(_ runs: [RunLog], race: RunRace?, maxHeartRate: Int?, today: Date = .now) -> Paces {
        let recent = runs.filter { $0.isMeasured && today.timeIntervalSince($0.date) < 60 * 86_400 && $0.km >= 3 }
        let calm = recent.filter { run in maxHeartRate.flatMap { top in run.heartRate.map { Double($0) <= Double(top) * 0.8 } } ?? [.easy, .long].contains(run.kind) }.map(\.pace).sorted()
        let ten = RunCoach.prediction(10, from: runs, today: today).map { Double($0.seconds) / 10 }
        let goal = race.flatMap { race in race.goalSeconds.map { Double($0) / race.km } }
        // Without runs the goal says something about the level, with a margin.
        let fromGoal = race.flatMap { race in goal.map { $0 * pow(10 / race.km, 0.06) * 1.05 } }
        let easy = calm.isEmpty ? (ten ?? fromGoal ?? 370) * 1.2 : calm[calm.count / 2]
        // Speed at 88% of the maximum heart rate, from the distance covered per heartbeat.
        let measured = maxHeartRate.flatMap { top -> Double? in
            let values = recent.compactMap(RunCoach.efficiency).sorted()
            return values.isEmpty ? nil : 60_000 / (values[values.count / 2] * Double(top) * 0.88)
        }
        let tempo = min(max(measured ?? min((ten ?? easy * 0.88) * 1.03, easy * 0.9), easy * 0.8), easy * 0.92)
        func round5(_ value: Double) -> Int { Int((value / 5).rounded()) * 5 }
        return Paces(easy: round5(easy - 5)...round5(easy + 25), tempo: round5(tempo), interval: round5(tempo * 0.94), race: goal.map { Int($0.rounded()) })
    }

    /// - Parameter others: Races that stay in the plan on the way to `race`.
    static func plan(race: RunRace?, others: [RunRace] = [], runs: [RunLog], wishes: Wishes, maxHeartRate: Int?, today: Date = .now, start: Date? = nil, weeks requested: Int = 8) -> [RunPlanItem] {
        var calendar = Calendar(identifier: .iso8601)
        calendar.timeZone = .current
        let first = calendar.startOfDay(for: max(start ?? today, today))
        guard let monday = calendar.dateInterval(of: .weekOfYear, for: first)?.start, !wishes.weekdays.isEmpty else { return [] }
        let raceDay = race.map { calendar.startOfDay(for: $0.date) }
        let raceWeek = raceDay.flatMap { day in calendar.dateInterval(of: .weekOfYear, for: day).map { calendar.dateComponents([.weekOfYear], from: monday, to: $0.start).weekOfYear ?? 0 } }
        guard (raceWeek ?? 0) >= 0 else { return [] }
        // At most a year: `TrainingCalendar` does not look much further ahead.
        let count = min(raceWeek.map { $0 + 1 } ?? requested, 53), distance = race?.km ?? 10
        let paces = paces(runs, race: race, maxHeartRate: maxHeartRate, today: today)

        // What someone is used to: the four weeks before this one.
        let usual = wishes.weeklyKm ?? usual(runs, today: today), isNew = usual < 12
        let base = max(usual, Double(wishes.weekdays.count) * 4)
        let longest = runs.filter { today.timeIntervalSince($0.date) < 42 * 86_400 }.map(\.km).max() ?? 0
        let isFar = distance > 25
        let peak = max(base, distance > 45 ? 75 : distance > 25 ? 58 : distance > 15 ? 42 : distance > 7 ? 32 : 24)
        let longCap = distance > 45 ? 38.0 : distance > 25 ? 32 : distance > 15 ? 19 : distance > 7 ? 14 : 10
        let taper: [Int: Double] = raceWeek == nil ? [:] : distance > 25 ? [2: 0.8, 1: 0.6, 0: 0.35] : distance > 15 ? [1: 0.7, 0: 0.4] : [0: 0.5]

        var items: [RunPlanItem] = [], level = base, long = min(max(longest * 0.85, base * 0.38, 5), longCap), isTempo = true
        for week in 0..<count {
            guard let start = calendar.date(byAdding: .weekOfYear, value: week, to: monday) else { continue }
            let left = raceWeek.map { $0 - week }, isEasier = week % 4 == 3 && (left ?? 9) > 2
            var km = level, longKm = long
            if let left, let part = taper[left] { km = level * part; longKm = min(long, longCap) * (left == 0 ? 0 : part) } else if isEasier { km = level * 0.75; longKm = long * 0.75 } else {
                level = min(level * 1.08, peak)
                long = min(long + max(isFar ? 1.5 : 1, long * 0.08), longCap)
            }
            func date(_ weekday: Int) -> Date { calendar.date(byAdding: .day, value: weekday - 1, to: start) ?? start }
            let isRaceWeek = left == 0, raceWeekday = raceDay.map { (calendar.component(.weekday, from: $0) + 5) % 7 + 1 } ?? 0
            // Nothing on the day before a race or after it.
            let days = wishes.weekdays.sorted().filter { !isRaceWeek || $0 < raceWeekday - 1 }
            let longDay = isRaceWeek ? nil : days.contains(wishes.longDay) ? wishes.longDay : days.last
            let quality = days.count >= 2 && !isRaceWeek ? hardDay(days, longDay: longDay, legDays: wishes.legDays) : nil
            let easyDays = days.filter { $0 != longDay && $0 != quality }
            longKm = min(longKm, days.count == 1 ? km : max(km * (days.count == 2 ? 0.62 : isFar || days.count == 3 ? 0.55 : 0.48), left == 0 ? 0 : min(longest * 0.7, longCap * (left.flatMap { taper[$0] } ?? 1)) * (isEasier ? 0.75 : 1)))
            var rest = km
            if let longDay {
                items.append(RunPlanItem(day: date(longDay), kind: .long, km: half(longKm), detail: distance > 15 && !isEasier && (left ?? 9) > 1 && week % 2 == 1 && paces.race != nil ? loc("Last \(RunFormat.km(half(longKm * 0.25), digits: 1)) at race pace, \(RunFormat.pace(Double(paces.race ?? 0)))/km") : loc("At a pace where you can talk"), paceFrom: paces.easy.lowerBound, paceTo: paces.easy.upperBound + 10))
                rest -= longKm
            }
            if let quality {
                let total = min(max(rest / Double(easyDays.count + 1) * 1.1, 5), 14)
                items.append(isEasier || isNew && week < 6 ? strides(date(quality), total * 0.8, paces) : isTempo ? tempo(date(quality), total, paces) : intervals(date(quality), total, paces))
                if !isEasier, !(isNew && week < 6) { isTempo.toggle() }
                rest -= total
            }
            for day in easyDays { items.append(RunPlanItem(day: date(day), kind: .easy, km: half(isRaceWeek ? min(max(rest / Double(easyDays.count), 3), isFar ? 8 : 6) : max(rest / Double(easyDays.count), 4)), detail: isRaceWeek ? loc("Short and relaxed") : loc("At a pace where you can talk"), paceFrom: paces.easy.lowerBound, paceTo: paces.easy.upperBound)) }
            if isRaceWeek, let race, let raceDay { items.append(RunPlanItem(day: raceDay, kind: .race, km: race.km, detail: race.name, paceFrom: paces.race)) }
        }
        items = items.filter { $0.day >= first }
        // The race week is light already. Early in the week the last days before the race are in the week before.
        if let raceDay, items.contains(where: { $0.kind == .race }) {
            func before(_ item: RunPlanItem) -> Int { item.kind == .race ? 0 : calendar.dateComponents([.day], from: item.day, to: raceDay).day ?? 0 }
            items.removeAll { before($0) == 1 }
            for index in items.indices where (2...3).contains(before(items[index])) && items[index].kind != .easy {
                items[index] = RunPlanItem(day: items[index].day, kind: .easy, km: min(items[index].km, isFar ? 8 : 6), detail: loc("Short and relaxed"), paceFrom: paces.easy.lowerBound, paceTo: paces.easy.upperBound)
            }
        }
        for other in others.sorted(by: { $0.date < $1.date }) where other.id != race?.id {
            let day = calendar.startOfDay(for: other.date)
            guard let raceDay, day >= first, day < raceDay else { continue }
            func distance(_ item: RunPlanItem) -> Int { calendar.dateComponents([.day], from: day, to: item.day).day ?? 0 }
            // No training on the day itself and around it, and nothing hard or long just before or in the days after: four for a half marathon, a week for a marathon.
            let recovery = max(3, Int((other.km / 6).rounded()))
            items.removeAll { (-1...1).contains(distance($0)) && $0.kind != .race }
            for index in items.indices where (-3...recovery).contains(distance(items[index])) && items[index].kind != .race {
                items[index] = RunPlanItem(day: items[index].day, kind: .easy, km: min(items[index].km, 8), detail: loc("Short and relaxed"), paceFrom: paces.easy.lowerBound, paceTo: paces.easy.upperBound)
            }
            items.append(RunPlanItem(day: day, kind: .race, km: other.km, detail: other.name, paceFrom: other.goalSeconds.map { Int((Double($0) / other.km).rounded()) }))
        }
        return items.sorted { $0.day < $1.day }
    }

    /// The day for tempo or intervals: away from the long run and not right after heavy legs.
    static func hardDay(_ days: [Int], longDay: Int?, legDays: Set<Int>) -> Int? {
        days.filter { $0 != longDay }.max { score($0, longDay, legDays) < score($1, longDay, legDays) }
    }
    private static func score(_ day: Int, _ longDay: Int?, _ legDays: Set<Int>) -> Double {
        let distance = longDay.map { min(abs(day - $0), 7 - abs(day - $0)) } ?? 3, before = day == 1 ? 7 : day - 1
        // A little preference for earlier in the week, so ties always give the same day.
        return Double(min(distance, 3)) * 2 - (legDays.contains(before) ? 3 : 0) - (legDays.contains(day) ? 1 : 0) - Double(day) * 0.01
    }

    private static func half(_ value: Double) -> Double { max(1, (value * 2).rounded() / 2) }
    private static func tempo(_ day: Date, _ km: Double, _ paces: Paces) -> RunPlanItem {
        let middle = half(max(2, km - 3.5))
        return RunPlanItem(day: day, kind: .tempo, km: middle + 3.5, detail: loc("2 km easy, \(RunFormat.km(middle, digits: 1)) at \(RunFormat.pace(Double(paces.tempo)))/km, 1.5 km easy"), paceFrom: paces.tempo)
    }
    private static func intervals(_ day: Date, _ km: Double, _ paces: Paces) -> RunPlanItem {
        if km < 8 {
            let times = min(8, max(4, Int(((km - 3) / 0.6).rounded())))
            return RunPlanItem(day: day, kind: .interval, km: half(Double(times) * 0.6 + 3), detail: loc("2 km easy, \(times) × 400 m at \(RunFormat.pace(Double(paces.interval - 5)))/km with 200 m easy between, 1 km easy"), paceFrom: paces.interval - 5)
        }
        let times = min(10, max(4, Int(((km - 3.5) / 1.2).rounded())))
        return RunPlanItem(day: day, kind: .interval, km: half(Double(times) * 1.2 + 3.5), detail: loc("2 km easy, \(times) × 800 m at \(RunFormat.pace(Double(paces.interval)))/km with 400 m easy between, 1.5 km easy"), paceFrom: paces.interval)
    }
    private static func strides(_ day: Date, _ km: Double, _ paces: Paces) -> RunPlanItem {
        RunPlanItem(day: day, kind: .easy, km: half(max(km, 4)), detail: loc("Relaxed, with 6 × 20 seconds faster at the end"), paceFrom: paces.easy.lowerBound, paceTo: paces.easy.upperBound)
    }
}
