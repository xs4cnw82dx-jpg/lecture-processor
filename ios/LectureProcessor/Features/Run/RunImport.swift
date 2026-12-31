import Foundation

/// Takes over runs, a race and a running plan from a file that was put in the app's own folder over the cable, for example
/// made from Strava on the Mac. It has the same form as an answer of the assistant and gets the same checks.
enum RunImport {
    static var file: URL { URL.applicationSupportDirectory.appending(path: "Runs/incoming.json") }

    /// Returns what was taken over, or nil when there is no file.
    @discardableResult
    static func take(from file: URL = file, into store: RunStore = .shared) -> (runs: Int, planned: Int, leftOut: Int)? {
        guard store.hasAccount, let data = try? Data(contentsOf: file) else { return nil }
        // Read once, also when it turns out to be unusable.
        let done = file.deletingLastPathComponent().appending(path: "incoming-done.json")
        try? FileManager.default.removeItem(at: done)
        try? FileManager.default.moveItem(at: file, to: done)
        guard let value = try? JSONDecoder().decode(JSONValue.self, from: data) else { return (0, 0, 1) }
        let tools = AssistantTools()
        var leftOut = 0, runs = 0, planned = 0
        for item in value.runs.array {
            guard let change = try? tools.runs(["runs": [item]]).first, case .run(let run) = change.action else { leftOut += 1; continue }
            store.save(run)
            runs += 1
        }
        if let maximum = value.user_max_heart_rate.intOrNil, (140...230).contains(maximum) { store.maxHeartRate = maximum }
        if !value.training_times.object.isEmpty { take(times: value.training_times) }
        if value.training_calendar.bool, store === RunStore.shared { Task { if await TrainingCalendar.shared.turnOn() { Toasts.shared.show(loc("Your workouts and runs go into your calendar")) } } }
        var raceID: String?
        for (index, item) in ([value.race] + value.races.array).enumerated() where !item.object.isEmpty {
            guard let change = try? tools.race(item), case .race(var race) = change.action else { leftOut += 1; continue }
            // The same race is changed instead of added again. With the same name the date may have been a guess.
            let known = store.races.filter { other in
                let days = abs(other.date.timeIntervalSince(race.date)) / 86_400
                return abs(other.km - race.km) < 1 && (days < 7 || days < 60 && other.name.trimmed.lowercased() == race.name.trimmed.lowercased())
            }
            if let kept = known.first(where: { $0.id == store.planRace?.id }) ?? known.first { race.id = kept.id }
            store.save(race)
            for double in known where double.id != race.id { store.delete(double) }
            // The plan works towards `race`. The others are on the way.
            if index == 0 { raceID = race.id }
        }
        if !value.running_plan.array.isEmpty {
            if let change = try? tools.runPlan(["runs": value.running_plan]), case .runPlan(let items) = change.action {
                let wasInCalendar = store.isInCalendar()
                store.setPlan(items, raceID: raceID ?? store.goal(of: items)?.id)
                if wasInCalendar { _ = try? store.addToCalendar(store.coming) }
                planned = items.count
            } else { leftOut += 1 }
        }
        if !value.strength.object.isEmpty { if WorkoutPlanImport.isUsable(value.strength) { WorkoutPlanImport.shared.keep(value.strength) } else { leftOut += 1 } }
        return (runs, planned, leftOut)
    }

    /// When someone trains: `gym`, `gym_weekend`, `run` and `run_weekend` as HH:MM, and `gym_lead` in minutes.
    static func take(times value: JSONValue, into reminders: TrainingReminders = .shared) {
        func minutes(_ key: String, _ usual: Int) -> Int {
            let parts = value[key].string.split(separator: ":").compactMap { Int($0) }
            return parts.count == 2 && (0..<24).contains(parts[0]) && (0..<60).contains(parts[1]) ? parts[0] * 60 + parts[1] : usual
        }
        var settings = reminders.settings
        settings.gym = minutes("gym", settings.gym); settings.gymWeekend = minutes("gym_weekend", settings.gymWeekend)
        settings.run = minutes("run", settings.run); settings.runWeekend = minutes("run_weekend", settings.runWeekend)
        if let lead = value.gym_lead.intOrNil, (0...240).contains(lead) { settings.gymLead = lead }
        reminders.settings = settings
    }

    static func takeAndTell() {
        // Without an account the store has nowhere to save, and the file would be read for nothing.
        RunStore.shared.activate()
        guard AuthStore.shared.isSignedIn, RunStore.shared.hasAccount, let found = take() else { return }
        RunStore.shared.flush()
        // A file can also hold only a race or times.
        if found.runs + found.planned == 0 { if found.leftOut > 0 { Toasts.shared.show(loc("The running file could not be read."), error: true) } } else { Toasts.shared.show(loc("\(found.runs) runs and a plan of \(found.planned) runs added")) }
    }
}
