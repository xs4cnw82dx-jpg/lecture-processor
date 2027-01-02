import Foundation

/// Something the assistant wants to change. Nothing happens before the user agrees.
struct AssistantChange: Identifiable {
    enum Action {
        case create(PlannerDraft), update(PlannerDraft), complete(PlannerItem), delete(PlannerItem)
        case pack(JSONValue), routine(WorkoutRoutine), run(RunLog), race(RunRace), runPlan([RunPlanItem]), maxHeartRate(Int)
    }
    let id = UUID()
    var action: Action
    /// Something to know before agreeing, as it was when the proposal came in.
    var remark: String?
    var isOn = true
    /// Set after it was carried out.
    var outcome: String?
    var hasFailed = false
}

struct AssistantProposal: Identifiable {
    enum State { case open, saving, done, declined }
    let id = UUID()
    var summary: String
    var changes: [AssistantChange]
    var state = State.open
    var chosen: Int { changes.count { $0.isOn } }
}

extension AssistantTools {
    // MARK: From the assistant's words to changes

    /// Reads the changes of `propose_changes`, also from an answer that was pasted from the Claude or ChatGPT app.
    func changes(_ input: JSONValue) throws -> [AssistantChange] {
        let list = input.changes.array
        guard !list.isEmpty else { throw APIError(message: "changes is empty. Give at least one change.") }
        guard list.count <= 60 else { throw APIError(message: "Give at most 60 changes at once.") }
        var problems: [String] = []
        let result = list.enumerated().compactMap { index, value -> AssistantChange? in
            do { return try change(value) } catch { problems.append("changes[\(index)]: \(APIError.from(error).message)"); return nil }
        }
        guard problems.isEmpty else { throw APIError(message: problems.joined(separator: "\n")) }
        return result
    }

    private func change(_ value: JSONValue) throws -> AssistantChange {
        let action = value.action.string
        if action == "create" {
            guard let title = value.title.stringOrNil else { throw APIError(message: "title is required.") }
            var draft = PlannerDraft(kind: value.kind.string == "appointment" ? .event : .task, title: title)
            try fill(&draft, from: value)
            if draft.kind == .event, draft.start == nil { throw APIError(message: "An appointment needs a date.") }
            return .init(action: .create(draft))
        }
        guard let item = item(value.ref.string) else { throw APIError(message: "ref \"\(value.ref.string)\" is unknown. Use a ref from get_planning or search_items.") }
        guard item.list.isWritable else { throw APIError(message: "\"\(item.title)\" is in a read-only calendar.") }
        switch action {
        case "complete":
            guard item.kind == .task else { throw APIError(message: "Only tasks can be completed.") }
            return .init(action: .complete(item))
        case "delete": return .init(action: .delete(item))
        case "update":
            var draft = PlannerDraft(item)
            if let title = value.title.stringOrNil { draft.title = title }
            if let kind = value.kind.stringOrNil { draft.kind = kind == "appointment" ? .event : .task }
            try fill(&draft, from: value)
            guard PlannerSeries.question(draft) != .losesRule else { throw APIError(message: "\"\(item.title)\" repeats in a way that only Reminders knows, so it has to stay a task.") }
            return .init(action: .update(draft))
        default: throw APIError(message: "action must be create, update, complete or delete.")
        }
    }

    /// "09:00", "9:00", "9.00 uur", "2:00 PM" and the beginning of "09:00–10:30". 24:00 is the end of the day.
    static func clock(_ text: String) -> (hour: Int, minute: Int)? {
        guard let match = text.prefixMatch(of: /\s*(\d{1,2})(?:[:.hu](\d{2})|(?![:.hu]?\d))(?!\d)(?:\s*([ap])\.?m\b)?/.ignoresCase()), var hour = Int(match.1) else { return nil }
        let minute = match.2.flatMap { Int($0) } ?? 0
        if let half = match.3 {
            // 12 AM is midnight and 12 PM is noon.
            guard (1...12).contains(hour) else { return nil }
            hour = hour % 12 + (half.lowercased() == "p" ? 12 : 0)
        }
        return (0..<24).contains(hour) && (0..<60).contains(minute) || hour == 24 && minute == 0 ? (hour, minute) : nil
    }
    /// How models write a repeat, with how often.
    private static let repeats: [String: (PlannerRepeat.Frequency, Int)] = [
        "daily": (.daily, 1), "every day": (.daily, 1), "dagelijks": (.daily, 1), "elke dag": (.daily, 1), "weekdays": (.weekdays, 1), "every weekday": (.weekdays, 1), "werkdagen": (.weekdays, 1),
        "weekly": (.weekly, 1), "every week": (.weekly, 1), "wekelijks": (.weekly, 1), "elke week": (.weekly, 1), "biweekly": (.weekly, 2), "every two weeks": (.weekly, 2), "tweewekelijks": (.weekly, 2), "om de week": (.weekly, 2),
        "monthly": (.monthly, 1), "every month": (.monthly, 1), "maandelijks": (.monthly, 1), "yearly": (.yearly, 1), "annually": (.yearly, 1), "every year": (.yearly, 1), "jaarlijks": (.yearly, 1),
    ]

    /// Only what is mentioned changes. `null` clears a field.
    private func fill(_ draft: inout PlannerDraft, from value: JSONValue) throws {
        let given = Set(value.object.keys), calendar = Calendar.current
        func clock(_ text: String, on day: Date) throws -> Date {
            guard let (hour, minute) = AssistantTools.clock(text) else { throw APIError(message: "time \"\(text)\" is not HH:MM.") }
            if hour == 24, let next = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: day)) { return next }
            guard let date = calendar.date(bySettingHour: hour, minute: minute, second: 0, of: day) else { throw APIError(message: "time \"\(text)\" is not HH:MM.") }
            return date
        }
        if given.contains("date"), value["date"].isNull {
            guard draft.kind == .task else { throw APIError(message: "An appointment needs a date. Use delete to remove it.") }
            draft.move(to: nil, hasTime: false)
        } else if given.contains("date") || given.contains("time") {
            var day = draft.start.map(calendar.startOfDay)
            if let text = value["date"].stringOrNil {
                guard let date = Format.day(text) else { throw APIError(message: "date \"\(text)\" is not YYYY-MM-DD.") }
                day = date
            }
            guard let day else { throw APIError(message: "time needs a date.") }
            if let text = value["time"].stringOrNil { draft.move(to: try clock(text, on: day), hasTime: true) } else if given.contains("time") || !draft.hasTime { draft.move(to: day, hasTime: false) } else { draft.setDay(day) }
        }
        if let start = draft.start, draft.hasTime {
            if let minutes = value.duration_minutes.intOrNil { draft.end = start.addingTimeInterval(Double(min(max(minutes, 5), 1440)) * 60) } else if let text = value.end_time.stringOrNil {
                let end = try clock(text, on: calendar.startOfDay(for: start))
                draft.end = end > start ? end : end.addingTimeInterval(86_400)
            }
        }
        if given.contains("location") { draft.place = value.location.stringOrNil.map { PlannerPlace(name: $0) } }
        if given.contains("priority") { draft.priority = value.priority.intOrNil.flatMap(PlannerPriority.init) ?? .none }
        if given.contains("notes") {
            // Long notes were copied without their end, so an answer cannot have it. What was there stays below.
            let old = draft.notes.trimmed, new = value.notes.string.trimmed
            draft.notes = old.count > AssistantTools.notesLength && !new.isEmpty && !new.contains(old.suffix(60)) ? new + "\n\n" + old : value.notes.string
        }
        if let name = value.list.stringOrNil {
            let all = draft.kind == .task ? PlannerStore.shared.lists : PlannerStore.shared.calendars
            guard let list = all.first(where: { $0.name.caseInsensitiveCompare(name) == .orderedSame && $0.isWritable }) else { throw APIError(message: "list \"\(name)\" does not exist. Choose from: \(all.filter(\.isWritable).map(\.name).joined(separator: ", ")).") }
            draft.listID = list.id
        }
        if given.contains("repeat") {
            let word = value["repeat"].string.trimmed.lowercased()
            draft.repeats = Self.repeats[word].map { PlannerRepeat(frequency: $0.0, interval: max(1, value.repeat_interval.intOrNil ?? $0.1)) }
            if draft.repeats == nil, !["", "none", "never", "no", "nooit", "geen", "niet"].contains(word) { throw APIError(message: "repeat must be daily, weekdays, weekly, monthly or yearly.") }
            let days = Set(value.repeat_days.array.compactMap(\.intOrNil).filter { (1...7).contains($0) }).sorted()
            if draft.repeats?.frequency == .weekly, days.count > 1 { draft.repeats?.days = days }
            if draft.repeats != nil, draft.start == nil { throw APIError(message: "Something that repeats needs a date.") }
        }
        // One number, or a list for several notifications.
        if given.contains("alert_minutes_before") { draft.alerts = PlannerAlert.sorted((value.alert_minutes_before.intOrNil.map { [$0] } ?? value.alert_minutes_before.array.compactMap(\.intOrNil)).filter { $0 <= 60_000 }.map(PlannerAlert.init)) }
    }

    func pack(_ input: JSONValue) throws -> AssistantChange {
        guard let title = input.title.stringOrNil else { throw APIError(message: "title is required.") }
        let cards = input.flashcards.array.compactMap { card -> JSONValue? in
            guard let front = card.front.stringOrNil, let back = card.back.stringOrNil else { return nil }
            return ["front": .string(front), "back": .string(back)]
        }
        let questions = try input.questions.array.map { question -> JSONValue in
            let options = question.options.strings
            guard question.question.stringOrNil != nil, options.count == 4, options.contains(question.answer.string) else { throw APIError(message: "Each question needs exactly 4 options, and answer must be one of them.") }
            return ["question": question.question, "options": JSONValue(options), "answer": question.answer, "explanation": .string(question.explanation.string)]
        }
        guard !cards.isEmpty || !questions.isEmpty || input.notes_markdown.stringOrNil != nil else { throw APIError(message: "Give flashcards, questions or notes.") }
        return .init(action: .pack(["title": .string(title), "course": .string(input.course.string), "notes_markdown": .string(PackContent.safeNotes(input.notes_markdown.string)), "flashcards": .array(cards), "test_questions": .array(questions)]))
    }

    func routine(_ input: JSONValue) throws -> AssistantChange {
        let store = WorkoutStore.shared
        var routine: WorkoutRoutine
        if let id = input.routine_id.stringOrNil {
            guard let found = store.routines.first(where: { $0.id == id }) else { throw APIError(message: "routine_id is unknown. Use an id from get_training.") }
            routine = found
        } else { routine = WorkoutRoutine(.null) }
        if let name = input.name.stringOrNil { routine.name = name }
        guard !routine.name.isEmpty else { throw APIError(message: "name is required.") }
        if let focus = input.focus.stringOrNil { routine.focus = focus }
        let items = try input.exercises.array.map { value -> WorkoutPlanItem in
            guard let exercise = store.exercises.first(where: { $0.id == value.exercise_id.string }) else { throw APIError(message: "exercise_id \"\(value.exercise_id.string)\" is unknown. Use an id from get_training.") }
            var item = routine.exercises.first { $0.exerciseID == exercise.id } ?? WorkoutPlanItem(exercise: exercise, defaultRest: 120)
            if let sets = value.sets.intOrNil { item.sets = min(max(sets, 1), WorkoutLimits.sets) }
            if let reps = value.rep_min.intOrNil { item.repMin = min(max(reps, 1), 100) }
            item.repMax = min(max(value.rep_max.intOrNil ?? item.repMax, item.repMin), 100)
            if let kg = value.start_kg.doubleOrNil { item.startKg = min(max(kg, 0), 1000) }
            if let rest = value.rest_seconds.intOrNil { item.restSeconds = min(max(rest, 0), 900) }
            return item
        }
        guard !items.isEmpty else { throw APIError(message: "exercises is empty.") }
        routine.exercises = items
        return .init(action: .routine(routine))
    }

    // MARK: Carrying out

    /// Carries out what is still on, and tells the assistant what happened to each change.
    func apply(_ proposal: inout AssistantProposal) async -> String {
        var lines: [String] = []
        for index in proposal.changes.indices {
            let change = proposal.changes[index]
            guard change.isOn else { lines.append("\(index): declined by the user"); continue }
            do {
                let outcome = try await perform(change.action, batch: proposal.id)
                proposal.changes[index].outcome = outcome
                lines.append("\(index): done\(outcome.isEmpty ? "" : " (\(outcome))")")
            } catch {
                proposal.changes[index].hasFailed = true
                proposal.changes[index].outcome = APIError.from(error).message
                lines.append("\(index): failed: \(APIError.from(error).message)")
            }
        }
        await PlannerStore.shared.load()
        return lines.joined(separator: "\n")
    }

    private func perform(_ action: AssistantChange.Action, batch: UUID) async throws -> String {
        let store = PlannerStore.shared
        switch action {
        case .create(let draft): try store.save(draft, from: .assistant, batch: batch); return ""
        case .update(let draft): try store.save(draft); return ""
        case .complete(let item): try store.setDone(item, true); return ""
        case .delete(let item): try store.delete(item); return ""
        case .pack(let body):
            let answer = try await APIClient.shared.json("POST", "/api/study-packs", body: body, timeout: 120)
            await HomeModel.shared.load()
            await LibraryStore.shared.reload()
            return "pack_id \(answer.study_pack_id.string)"
        case .routine(let routine): _ = try await WorkoutStore.shared.save(routine); return ""
        case .run(let run): return "run_id \(RunStore.shared.save(run).id)"
        case .race(let race): RunStore.shared.save(race); return "race_id \(race.id)"
        case .runPlan(let items):
            let runs = RunStore.shared, wasInCalendar = runs.isInCalendar()
            runs.setPlan(items, raceID: runs.goal(of: items)?.id)
            if wasInCalendar { try runs.addToCalendar(runs.coming) }
            return ""
        case .maxHeartRate(let value): RunStore.shared.maxHeartRate = value; return ""
        }
    }
}
