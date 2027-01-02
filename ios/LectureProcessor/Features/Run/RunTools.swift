import Foundation

/// Running for the assistant: what it can read, and runs or races it proposes. Texts here are for the model.
extension AssistantTools {
    func running(_ input: JSONValue) -> JSONValue {
        let store = RunStore.shared, weeks = min(max(input.weeks.intOrNil ?? 12, 1), 104), since = Date.now.addingTimeInterval(-Double(weeks) * 7 * 86_400)
        let runs = store.runs.filter { $0.date >= since }
        func split(_ value: RunSplit) -> JSONValue {
            var item: JSONValue = ["km": .number(value.km), "pace": .string(RunFormat.pace(value.pace))]
            if let rate = value.heartRate { item["heart_rate"] = JSONValue(rate) }
            if let cadence = value.cadence { item["cadence"] = JSONValue(cadence) }
            return item
        }
        func run(_ index: Int, _ value: RunLog) -> JSONValue {
            var item: JSONValue = ["run_id": .string(value.id), "date": .string(Format.dayKey(value.date)), "time": .string(value.date.formatted(.dateTime.hour(.twoDigits(amPM: .omitted)).minute().locale(Locale(identifier: "en_GB")))),
                                   "kind": .string(value.kind.rawValue), "distance_km": .number(value.km), "duration_seconds": JSONValue(value.seconds), "pace_per_km": .string(RunFormat.pace(value.pace))]
            for (key, number) in [("average_heart_rate", value.heartRate), ("max_heart_rate", value.maxHeartRate), ("cadence", value.cadence), ("ascent_m", value.ascent), ("vo2max", value.vo2max), ("recovery_hours", value.recoveryHours)] { if let number { item[key] = JSONValue(number) } }
            if let drift = RunCoach.drift(value) { item["heart_rate_drift_percent"] = .number((drift * 10).rounded() / 10) }
            // The latest runs in detail, the rest in one line.
            if !value.isMeasured { item["as_planned"] = .bool(true) }
            if index < 6, !value.splits.isEmpty { item["splits"] = .array(value.splits.map(split)) }
            if !value.notes.trimmed.isEmpty { item["notes"] = .string(String(value.notes.prefix(300))) }
            return item
        }
        func race(_ value: RunRace) -> JSONValue {
            var item: JSONValue = ["race_id": .string(value.id), "name": .string(value.name), "date": .string(Format.dayKey(value.date)), "days_left": JSONValue(value.daysLeft()), "distance_km": .number(value.km)]
            if let goal = value.goalSeconds { item["goal_seconds"] = JSONValue(goal); item["goal_pace"] = .string(RunFormat.pace(Double(goal) / value.km)) }
            if let guess = RunCoach.prediction(value.km, from: store.runs) { item["estimated_seconds_from_recent_runs"] = JSONValue(guess.seconds) }
            if !value.notes.isEmpty { item["notes"] = .string(value.notes) }
            return item
        }
        var answer: JSONValue = ["runs": .array(runs.prefix(60).enumerated().map { run($0.offset, $0.element) }), "races": .array(store.races.map(race))]
        answer["weeks"] = .array(RunCoach.weeks(store.runs, count: min(weeks, 16)).map { ["monday": .string(Format.dayKey($0.monday)), "km": .number(($0.km * 10).rounded() / 10)] })
        let today = Calendar.current.startOfDay(for: .now), coming = store.planned.filter { $0.day >= today }
        if !coming.isEmpty { answer["running_plan"] = .array(coming.prefix(120).map(planned)) }
        if let maximum = store.maxHeartRate { answer["user_max_heart_rate"] = JSONValue(maximum) }
        if let load = RunCoach.load(store.runs) { answer["last_7_days_km"] = .number(load.recent.rounded()); answer["usual_week_km"] = .number(load.usual.rounded()) }
        if let easy = RunCoach.easyShare(store.runs, maxHeartRate: store.maxHeartRate) { answer["easy_time_percent_last_4_weeks"] = JSONValue(Int((easy * 100).rounded())) }
        return answer
    }

    private func planned(_ item: RunPlanItem) -> JSONValue {
        var value: JSONValue = ["date": .string(Format.dayKey(item.day)), "kind": .string(item.kind.rawValue), "distance_km": .number(item.km), "done": .bool(item.runID != nil)]
        if !item.detail.isEmpty { value["what_to_do"] = .string(item.detail) }
        if !item.pace.isEmpty { value["pace"] = .string(item.pace) }
        if let clock = item.clock { value["time"] = .string(TrainingReminders.clock(clock)) }
        return value
    }

    /// Reads a complete running plan. It takes the place of all runs that are still to come.
    func runPlan(_ input: JSONValue) throws -> AssistantChange {
        let list = input.runs.array, today = Calendar.current.startOfDay(for: .now)
        guard !list.isEmpty, list.count <= 200 else { throw APIError(message: "Give between 1 and 200 planned runs.") }
        var problems: [String] = []
        let items = list.enumerated().compactMap { index, value -> RunPlanItem? in
            do {
                guard let day = Format.day(value["date"].string) else { throw APIError(message: "date must be YYYY-MM-DD.") }
                guard day >= today else { throw APIError(message: "date is in the past.") }
                guard (0.5...200).contains(value.distance_km.double) else { throw APIError(message: "distance_km is not possible.") }
                func pace(_ key: String) throws -> Int? {
                    guard let text = value[key].stringOrNil else { return nil }
                    // "4:57/km" and "4:57 min/km" as well.
                    let seconds = RunForm.seconds(String(text.trimmed.prefix { $0.isNumber || ":.,".contains($0) }))
                    guard (120...1200).contains(seconds) else { throw APIError(message: "\(key) must be minutes:seconds per kilometre, such as 5:40.") }
                    return seconds
                }
                var clock: Int?
                if let time = value.time.stringOrNil {
                    guard let (hour, minute) = AssistantTools.clock(time), hour < 24 else { throw APIError(message: "time must be HH:MM.") }
                    clock = hour * 60 + minute
                }
                return RunPlanItem(day: Calendar.current.startOfDay(for: day), kind: RunKind(rawValue: value.kind.string) ?? .easy, km: value.distance_km.double, detail: String(value.what_to_do.string.trimmed.prefix(500)), paceFrom: try pace("pace_from"), paceTo: try pace("pace_to"), clock: clock)
            } catch { problems.append("runs[\(index)]: \(APIError.from(error).message)"); return nil }
        }
        guard problems.isEmpty else { throw APIError(message: problems.joined(separator: "\n")) }
        return .init(action: .runPlan(items.sorted { $0.day < $1.day }), remark: RunStore.shared.next() == nil ? nil : loc("Replaces the runs that are still to come"))
    }

    /// Reads runs and refuses numbers that cannot be right, so a misread screenshot does not end up in the statistics.
    func runs(_ input: JSONValue) throws -> [AssistantChange] {
        guard !input.runs.array.isEmpty else { throw APIError(message: "runs is empty. Give at least one run.") }
        var problems: [String] = []
        var changes = input.runs.array.enumerated().compactMap { index, value -> AssistantChange? in
            do {
                let found = try run(value)
                return .init(action: .run(found), remark: RunStore.shared.runs.contains { found.isSame(as: $0) } ? loc("Completes a run you already have") : nil)
            } catch { problems.append("runs[\(index)]: \(APIError.from(error).message)"); return nil }
        }
        guard problems.isEmpty else { throw APIError(message: problems.joined(separator: "\n")) }
        if let maximum = input.user_max_heart_rate.intOrNil, maximum != RunStore.shared.maxHeartRate {
            guard (140...230).contains(maximum) else { throw APIError(message: "user_max_heart_rate must be between 140 and 230.") }
            changes.append(.init(action: .maxHeartRate(maximum)))
        }
        return changes
    }

    private func run(_ value: JSONValue) throws -> RunLog {
        guard let day = Format.day(value["date"].string) else { throw APIError(message: "date must be YYYY-MM-DD.") }
        // By the clock: on the day the clock changes, twelve hours after midnight is not noon.
        var date = Calendar.current.date(bySettingHour: 12, minute: 0, second: 0, of: day) ?? day
        if let time = value.time.stringOrNil {
            guard let (hour, minute) = AssistantTools.clock(time), let exact = Calendar.current.date(bySettingHour: hour, minute: minute, second: 0, of: day) else { throw APIError(message: "time \"\(time)\" is not HH:MM.") }
            date = exact
        }
        guard date < Date.now.addingTimeInterval(86_400) else { throw APIError(message: "date is in the future. Put planned runs in the running plan with propose_run_plan.") }
        let km = value.distance_km.double, seconds = value.duration_seconds.int
        guard (0.1...500).contains(km), seconds > 0, (120.0...1800).contains(Double(seconds) / km) else { throw APIError(message: "distance_km and duration_seconds give an impossible pace. Read them again; duration_seconds is the whole run in seconds.") }
        func number(_ key: String, _ range: ClosedRange<Int>) throws -> Int? {
            guard let found = value[key].doubleOrNil.map({ Int($0.rounded()) }) else { return nil }
            guard range.contains(found) else { throw APIError(message: "\(key) \(found) is not possible.") }
            return found
        }
        var run = RunLog(date: date, km: km, seconds: seconds, kind: RunKind(rawValue: value.kind.string) ?? (km >= 18 ? .long : .easy))
        run.heartRate = try number("average_heart_rate", 60...230)
        run.maxHeartRate = try number("max_heart_rate", 60...240)
        run.cadence = try number("cadence", 60...260)
        run.ascent = try number("ascent_m", 0...10_000)
        run.calories = try number("calories", 0...20_000)
        run.vo2max = try number("vo2max", 15...95)
        run.recoveryHours = try number("recovery_hours", 0...240)
        run.splits = Self.splits(value.splits.array)
        // Some screens show the time since the start with every kilometre.
        if run.splits.count > 2, let last = run.splits.last, abs(last.seconds - seconds) <= max(90, seconds / 10), zip(run.splits, run.splits.dropFirst()).allSatisfy({ $0.seconds < $1.seconds }), run.splits.reduce(0, { $0 + $1.seconds }) > seconds * 3 / 2 {
            let ends = run.splits.map(\.seconds)
            for index in run.splits.indices.dropFirst() { run.splits[index].seconds = ends[index] - ends[index - 1] }
        }
        if !run.splits.isEmpty {
            let total = run.splits.reduce(0) { $0 + $1.seconds }
            guard total <= seconds + max(90, seconds / 10) else { throw APIError(message: "The times of the splits add up to \(total) seconds, but duration_seconds is \(seconds). seconds is the time of that split alone.") }
            guard run.splits.allSatisfy({ $0.km > 0 && (100.0...2400).contains($0.pace) }) else { throw APIError(message: "A split has an impossible pace. seconds is the time of that split alone.") }
            let distance = run.splits.reduce(0) { $0 + $1.km }
            guard abs(distance - km) <= max(1.1, km * 0.12) else { throw APIError(message: "The splits add up to \(distance) km, but distance_km is \(km). Include every split, also the last part, or leave splits out.") }
        }
        run.notes = String(value.notes.string.trimmed.prefix(2000))
        return run
    }

    /// Models often number the kilometres, 1, 2, 3, instead of giving their length, and copy the pace of a last short part as its time.
    static func splits(_ list: [JSONValue]) -> [RunSplit] {
        var splits = list.map { RunSplit(km: $0.length_km.doubleOrNil ?? $0.km.double, seconds: $0.seconds.int, heartRate: $0.heart_rate.intOrNil, cadence: $0.cadence.intOrNil) }
        let ends = splits.map(\.km)
        if ends.count > 1, abs(ends[0] - 1) < 0.01, abs(ends[1] - 2) < 0.01, zip(ends, ends.dropFirst()).allSatisfy({ $0 < $1 }) { for index in splits.indices.dropFirst() { splits[index].km = ((ends[index] - ends[index - 1]) * 100).rounded() / 100 } }
        let full = splits.filter { $0.km >= 0.95 }.map(\.pace), usual = full.reduce(0, +) / Double(max(full.count, 1))
        if let last = splits.last, last.km > 0, last.km < 0.6, usual > 0, (0.6...1.4).contains(Double(last.seconds) / usual) { splits[splits.count - 1].seconds = Int((Double(last.seconds) * last.km).rounded()) }
        return splits
    }

    func race(_ input: JSONValue) throws -> AssistantChange {
        guard let name = input.name.stringOrNil, let date = Format.day(input["date"].string) else { throw APIError(message: "name and date (YYYY-MM-DD) are required.") }
        guard (0.4...500).contains(input.distance_km.double) else { throw APIError(message: "distance_km is not possible.") }
        var race = RunRace(name: name, date: date, km: input.distance_km.double)
        if let id = input.race_id.stringOrNil {
            guard let known = RunStore.shared.race(id) else { throw APIError(message: "race_id is unknown. Use an id from get_running, or leave it out for a new race.") }
            // Only what is mentioned changes.
            (race.id, race.goalSeconds, race.notes) = (known.id, input.object.keys.contains("goal_seconds") ? nil : known.goalSeconds, known.notes)
        }
        if let goal = input.goal_seconds.intOrNil {
            guard (120.0...1800).contains(Double(goal) / race.km) else { throw APIError(message: "goal_seconds gives an impossible pace.") }
            race.goalSeconds = goal
        }
        if input.object.keys.contains("notes") { race.notes = input.notes.string.trimmed }
        return .init(action: .race(race))
    }
}
