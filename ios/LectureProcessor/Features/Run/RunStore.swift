import Foundation
import Observation

/// Runs and races. The website has no place for them, so they stay on the device: one file per account.
@Observable
final class RunStore {
    static let shared = RunStore()

    private nonisolated struct Saved: Codable {
        var runs: [RunLog] = []
        var races: [RunRace] = []
        var maxHeartRate: Int?
        /// Optional, so that files of an earlier version stay readable.
        var plan: RunPlan?
        /// Where the days in this file belong. A day is kept as the moment it starts, and that is another day further west.
        var timeZone: String?

        /// The same days in the time zone where the phone is now.
        func moved(to zone: TimeZone = .current) -> Saved {
            var value = self
            value.timeZone = zone.identifier
            guard let old = timeZone.flatMap(TimeZone.init(identifier:)), old.identifier != zone.identifier else { return value }
            func day(_ date: Date) -> Date { Format.day(Format.dayKey(date, timeZone: old), timeZone: zone) ?? date }
            if let items = plan?.items { value.plan?.items = items.map { item in var item = item; item.day = day(item.day); return item } }
            value.races = races.map { race in var race = race; race.date = day(race.date); return race }
            return value
        }
        /// An earlier version could give two runs on one day the same id, and then a change of one was a change of both. The first keeps it, with
        /// the appointment in the calendar. Nil when there is nothing to do.
        func withOwnIDs() -> Saved? {
            guard var items = plan?.items else { return nil }
            var seen = Set<String>(), isChanged = false
            for index in items.indices where !seen.insert(items[index].id).inserted { (items[index].id, items[index].itemID, isChanged) = (UUID().uuidString, nil, true) }
            guard isChanged else { return nil }
            var value = self
            value.plan?.items = items
            return value
        }
    }

    private var saved = Saved()
    @ObservationIgnored private var uid = ""
    @ObservationIgnored private var folder: URL
    @ObservationIgnored private let files = DispatchQueue(label: "run-files", qos: .utility)

    init(folder: URL = URL.applicationSupportDirectory.appending(path: "Runs")) {
        self.folder = folder
        NotificationCenter.default.addObserver(forName: .NSSystemTimeZoneDidChange, object: nil, queue: .main) { [weak self] _ in MainActor.assumeIsolated { self?.moveTimeZone() } }
    }
    func moveTimeZone(to zone: TimeZone = .current) {
        guard hasAccount, saved.timeZone != zone.identifier else { return }
        saved = saved.moved(to: zone)
        save()
    }

    /// Newest first.
    var runs: [RunLog] { saved.runs }
    /// Races that still have to be run, the nearest first.
    var races: [RunRace] { saved.races.filter { $0.daysLeft() >= 0 }.sorted { $0.date < $1.date } }
    /// Only what the user set or approved. The highest value of a run says little: an easy run never gets near the maximum.
    var maxHeartRate: Int? {
        get { saved.maxHeartRate }
        set { saved.maxHeartRate = newValue; save() }
    }
    func run(_ id: String) -> RunLog? { saved.runs.first { $0.id == id } }
    func race(_ id: String) -> RunRace? { saved.races.first { $0.id == id } }

    // MARK: Plan

    var plan: RunPlan? { saved.plan }
    /// Planned runs in order of day.
    var planned: [RunPlanItem] { saved.plan?.items ?? [] }
    func next(from today: Date = .now) -> RunPlanItem? { planned.first { $0.runID == nil && $0.day >= Calendar.current.startOfDay(for: today) } }
    func planned(on day: Date) -> [RunPlanItem] { planned.filter { Calendar.current.isDate($0.day, inSameDayAs: day) } }

    /// Replaces what is still to come. Runs that were done stay in the plan.
    func setPlan(_ items: [RunPlanItem], raceID: String?, hour: Int? = nil, minute: Int? = nil, today: Date = .now) {
        let first = Calendar.current.startOfDay(for: today), old = saved.plan
        let done = planned.filter { $0.runID != nil || $0.day < first }, coming = planned.filter { item in !done.contains { $0.id == item.id } }
        var free = coming
        // A day that already has a run in the plan does not get a second one.
        let new = items.filter { item in !done.contains { $0.runID != nil && $0.day == item.day } }.map { item in
            // The same kind of run on the same day keeps its place in the calendar and the time that was chosen for it.
            // Two on one day stay two: each known run is taken once, the one with the same start time or about the same distance first.
            let same = free.indices.filter { free[$0].day == item.day && free[$0].kind == item.kind }
            func difference(_ index: Int) -> Double { abs(free[index].km - item.km) + (item.clock != nil && free[index].clock != item.clock ? 100 : 0) }
            guard let place = same.min(by: { difference($0) < difference($1) }) else { return item }
            let known = free.remove(at: place)
            var item = item
            (item.id, item.clock, item.itemID) = (known.id, item.clock ?? known.clock, known.itemID)
            return item
        }
        takeOut(coming.filter { item in !new.contains { $0.id == item.id } })
        var plan = RunPlan(raceID: raceID, items: (done + new).sorted { $0.day < $1.day }, hour: hour ?? old?.hour ?? 8, minute: minute ?? old?.minute ?? 0)
        // `TrainingCalendar` brings its appointments up to date by itself.
        if !keepsCalendar {
            let batch = UUID()
            for index in plan.items.indices where plan.items[index].itemID != nil && !planned.contains(plan.items[index]) { plan.items[index].itemID = schedule(plan.items[index], plan, batch: batch) }
        }
        saved.plan = plan
        matchPlan()
        save()
    }
    /// Whether runs that are still to come are in Apple Calendar.
    func isInCalendar(from today: Date = .now) -> Bool { planned.contains { $0.itemID != nil && $0.runID == nil && $0.day >= Calendar.current.startOfDay(for: today) } }
    var coming: [RunPlanItem] { planned.filter { $0.runID == nil && $0.day >= Calendar.current.startOfDay(for: .now) } }
    func deletePlan() { takeOut(planned.filter { $0.day >= Calendar.current.startOfDay(for: .now) }); saved.plan = nil; save() }

    /// Adds or changes one run of the plan. Its appointment moves along.
    func put(_ item: RunPlanItem) {
        var plan = saved.plan ?? RunPlan(items: []), item = item
        plan.items.removeAll { $0.id == item.id }
        if item.itemID != nil, !keepsCalendar { item.itemID = schedule(item, plan, batch: UUID()) }
        plan.items.append(item)
        plan.items.sort { $0.day < $1.day }
        saved.plan = plan
        matchPlan()
        save()
    }
    func remove(_ item: RunPlanItem) { takeOut([item]); saved.plan?.items.removeAll { $0.id == item.id }; save() }
    /// The way back from `remove`. With the switch of `TrainingCalendar` on the appointment comes back by itself.
    func putBack(_ item: RunPlanItem) {
        var copy = item
        copy.itemID = nil
        put(copy)
        if item.itemID != nil, item.runID == nil, !keepsCalendar { _ = try? addToCalendar([copy]) }
    }

    // MARK: Calendar

    /// Puts runs that are still to come in Apple Calendar and returns how many were added.
    @discardableResult
    func addToCalendar(_ items: [RunPlanItem]) throws -> Int {
        guard var plan = saved.plan else { return 0 }
        if keepsCalendar { TrainingCalendar.shared.putBack(items.map { "run-" + $0.id }); return items.count }
        let batch = UUID()
        var count = 0
        defer { saved.plan = plan; save() }
        for item in items where item.itemID == nil && item.runID == nil {
            guard let index = plan.items.firstIndex(where: { $0.id == item.id }) else { continue }
            plan.items[index].itemID = try write(item, plan, batch: batch)
            count += 1
        }
        return count
    }
    private func schedule(_ item: RunPlanItem, _ plan: RunPlan, batch: UUID) -> String? { try? write(item, plan, batch: batch) }
    private func write(_ item: RunPlanItem, _ plan: RunPlan, batch: UUID) throws -> String {
        let store = PlannerStore.shared
        // A time that was changed in the calendar stays.
        let known = item.itemID.flatMap(store.current)
        var draft = known.map(PlannerDraft.init) ?? PlannerDraft(kind: .event)
        draft.kind = .event
        draft.title = item.title
        draft.notes = [item.detail, item.hint].filter { !$0.isEmpty }.joined(separator: "\n")
        if known != nil { draft.setDay(item.day) } else if let clock = clock(of: item, in: plan) { draft.move(to: Calendar.current.date(bySettingHour: clock / 60, minute: clock % 60, second: 0, of: item.day), hasTime: true) } else { draft.move(to: item.day, hasTime: false) }
        if draft.hasTime { draft.minutes = item.minutes }
        return PlannerStore.itemID(try store.save(draft, from: .plan, batch: batch))
    }
    /// When a run starts, in minutes after midnight. Nil for a race whose time is not known yet.
    func clock(of item: RunPlanItem, in plan: RunPlan? = nil) -> Int? {
        let reminders = TrainingReminders.shared, plan = plan ?? saved.plan
        if item.clock != nil || item.kind == .race || reminders.knowsTimes { return reminders.settings.start(of: item) }
        return plan.map { $0.hour * 60 + $0.minute }
    }

    // MARK: Start date

    /// What a new start date does. A race stays on its day, so a later start leaves out the first runs. Without a race the
    /// whole plan moves, on the same weekdays.
    nonisolated static func moved(_ coming: [RunPlanItem], to start: Date, race: Date?) -> (items: [RunPlanItem], leftOut: [RunPlanItem]) {
        let calendar = Calendar.current, start = calendar.startOfDay(for: start)
        guard let first = coming.map(\.day).min() else { return ([], []) }
        if race != nil || coming.contains(where: { $0.kind == .race }) { return (coming.filter { $0.day >= start }, coming.filter { $0.day < start }) }
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: first), to: start).day ?? 0
        // The first day on or after the start with the same weekday.
        let shift = Int((Double(days) / 7).rounded(.up)) * 7
        return (coming.map { item in var item = item; item.day = calendar.date(byAdding: .day, value: shift, to: item.day) ?? item.day; return item }, [])
    }
    /// The race the plan works towards, while it is still to come.
    var planRace: RunRace? { saved.plan?.raceID.flatMap(race).flatMap { $0.daysLeft() >= 0 ? $0 : nil } }
    /// The race that a new plan works towards: the same as before when it is still in there, and otherwise the last one. Earlier races are on the way.
    func goal(of items: [RunPlanItem]) -> RunRace? {
        let days = items.filter { $0.kind == .race }.map(\.day), known = races.filter { race in days.contains { Calendar.current.isDate($0, inSameDayAs: race.date) } }
        return known.first { $0.id == planRace?.id } ?? known.last ?? planRace ?? races.last
    }
    func start(on date: Date) {
        guard let plan = saved.plan else { return }
        let coming = coming, change = Self.moved(coming, to: date, race: planRace?.date), batch = UUID()
        takeOut(change.leftOut)
        let ids = Set(coming.map(\.id))
        saved.plan?.items.removeAll { ids.contains($0.id) }
        saved.plan?.items += change.items.map { item in
            var item = item
            if item.itemID != nil, !keepsCalendar { item.itemID = schedule(item, plan, batch: batch) }
            return item
        }
        saved.plan?.items.sort { $0.day < $1.day }
        matchPlan()
        save()
    }

    /// Follows what was changed in the calendar: a run that was moved there moves in the plan, and one that was deleted there is no longer linked.
    func followCalendar() {
        guard !keepsCalendar, PlannerStore.shared.eventAccess == .granted, var plan = saved.plan else { return }
        let before = plan
        for item in coming {
            guard let id = item.itemID, let index = plan.items.firstIndex(where: { $0.id == item.id }) else { continue }
            guard let known = PlannerStore.shared.current(id), let start = known.start else { plan.items[index].itemID = nil; continue }
            plan.items[index].day = Calendar.current.startOfDay(for: start)
        }
        guard plan != before else { return }
        plan.items.sort { $0.day < $1.day }
        saved.plan = plan
        matchPlan()
        save()
    }
    /// What the user takes out by hand. With the switch of `TrainingCalendar` on it stays out.
    func removeFromCalendar(_ items: [RunPlanItem]) {
        guard keepsCalendar else { return takeOut(items) }
        TrainingCalendar.shared.leaveOut(items.map { "run-" + $0.id })
        for item in items { link(item.id, to: nil) }
    }
    private var keepsCalendar: Bool { self === RunStore.shared && TrainingCalendar.shared.isOn }
    /// Remembers which appointment belongs to a run.
    func link(_ id: String, to itemID: String?) {
        guard let index = saved.plan?.items.firstIndex(where: { $0.id == id }), saved.plan?.items[index].itemID != itemID else { return }
        saved.plan?.items[index].itemID = itemID
        save()
    }
    /// The run was moved in the calendar.
    func move(_ id: String, to day: Date) {
        guard let index = saved.plan?.items.firstIndex(where: { $0.id == id }), let item = saved.plan?.items[index] else { return }
        saved.plan?.items[index].day = Calendar.current.startOfDay(for: day)
        // A race has its own card, with the same date.
        if item.kind == .race, let race = saved.races.firstIndex(where: { Calendar.current.isDate($0.date, inSameDayAs: item.day) }) { saved.races[race].date = Calendar.current.startOfDay(for: day) }
        saved.plan?.items.sort { $0.day < $1.day }
        matchPlan()
        save()
    }
    private func takeOut(_ items: [RunPlanItem]) {
        // `TrainingCalendar` sees by itself what left the plan.
        guard !keepsCalendar else { return }
        PlannerLog.shared.forget(items.compactMap(\.itemID))
        for item in items {
            guard let id = item.itemID else { continue }
            if let known = PlannerStore.shared.current(id) { try? PlannerStore.shared.delete(known) }
            if let index = saved.plan?.items.firstIndex(where: { $0.id == item.id }) { saved.plan?.items[index].itemID = nil }
        }
        save()
    }

    /// Finds the logged run that belongs to each planned one: on the same day, and not used for another.
    private func matchPlan() {
        guard var plan = saved.plan else { return }
        let calendar = Calendar.current, days = Dictionary(grouping: saved.runs) { calendar.startOfDay(for: $0.date) }, known = Dictionary(saved.runs.map { ($0.id, calendar.startOfDay(for: $0.date)) }, uniquingKeysWith: { $1 })
        // A run that was deleted, or that turned out to be on another day, no longer belongs to it.
        for index in plan.items.indices { if let id = plan.items[index].runID, known[id] != calendar.startOfDay(for: plan.items[index].day) { plan.items[index].runID = nil } }
        var used = Set(plan.items.compactMap(\.runID))
        for index in plan.items.indices where plan.items[index].runID == nil {
            guard let run = days[calendar.startOfDay(for: plan.items[index].day)]?.first(where: { !used.contains($0.id) }) else { continue }
            plan.items[index].runID = run.id
            used.insert(run.id)
        }
        if plan != saved.plan { saved.plan = plan }
    }

    /// Without an account nothing is saved.
    var hasAccount: Bool { !uid.isEmpty }
    func activate() { load(AuthStore.shared.isSignedIn ? AuthStore.shared.account?.uid ?? "" : "") }
    func load(_ account: String) {
        guard account != uid else { return }
        uid = account
        saved = Saved()
        guard !uid.isEmpty, let data = try? Data(contentsOf: file) else { return }
        if let value = try? JSONDecoder().decode(Saved.self, from: data) {
            saved = value.moved()
            let repaired = saved.withOwnIDs()
            if let repaired { saved = repaired }
            // A calendar names its appointments differently on every device, so those of the iPhone mean nothing on a Mac.
            if !TrainingCalendar.isHere, let items = saved.plan?.items { for index in items.indices { saved.plan?.items[index].itemID = nil } }
            // Written at once, because the next time it would get yet another id.
            if repaired != nil { save() }
        } else {
            // Keep a file that cannot be read instead of writing over it.
            try? FileManager.default.moveItem(at: file, to: file.deletingPathExtension().appendingPathExtension("unreadable-\(Int(Date.now.timeIntervalSince1970)).json"))
        }
    }

    /// Adds a run, or replaces the one it already knows.
    @discardableResult
    func save(_ run: RunLog) -> RunLog {
        let value = known(run).map { run.filled(from: $0) } ?? run
        saved.runs.removeAll { $0.id == value.id }
        saved.runs.insert(value, at: saved.runs.firstIndex { $0.date < value.date } ?? saved.runs.count)
        matchPlan()
        save()
        return value
    }
    /// The run that this one completes or replaces. Numbers from a plan never take the place of another run: a day can have two.
    private func known(_ run: RunLog) -> RunLog? {
        guard run.isMeasured, !saved.runs.contains(where: { $0.id == run.id }) else { return nil }
        let same = saved.runs.filter { run.isSame(as: $0) }
        return same.first(where: \.isMeasured) ?? same.min { abs($0.date.timeIntervalSince(run.date)) < abs($1.date.timeIntervalSince(run.date)) }
    }
    /// A planned run with the numbers of the plan, for a run that went as planned. Without a pace in the plan the usual pace of
    /// that kind of run counts, and without any run there is nothing to go by.
    func asPlanned(_ item: RunPlanItem, now: Date = .now) -> RunLog? {
        let measured = saved.runs.filter { $0.isMeasured && $0.km > 0 }, same = measured.filter { $0.kind == item.kind }
        let usual = (same.isEmpty ? measured : same).prefix(5).map(\.pace)
        guard let pace = item.paceFrom.map({ Double($0 + (item.paceTo ?? $0)) / 2 }) ?? (usual.isEmpty ? nil : usual.reduce(0, +) / Double(usual.count)) else { return nil }
        let seconds = Int((item.km * pace).rounded()), calendar = Calendar.current, day = calendar.startOfDay(for: item.day)
        let start = clock(of: item).flatMap { calendar.date(bySettingHour: $0 / 60, minute: $0 % 60, second: 0, of: day) }
        // Before the time of the plan, or without one, the run has just ended.
        let ended = calendar.isDate(day, inSameDayAs: now) ? max(day, now.addingTimeInterval(-Double(seconds))) : calendar.date(bySettingHour: 12, minute: 0, second: 0, of: day) ?? day
        let date = start.map { $0.addingTimeInterval(Double(seconds)) <= now ? $0 : ended } ?? ended
        return RunLog(date: date, km: item.km, seconds: seconds, kind: item.kind, isAsPlanned: true)
    }
    /// Today's run and the ones before it that are still open. A race has a real time.
    func canLogAsPlanned(_ item: RunPlanItem, today: Date = .now) -> Bool {
        item.runID == nil && item.kind != .race && item.day <= Calendar.current.startOfDay(for: today)
    }

    /// One line per run, for a spreadsheet.
    func spreadsheet(locale: Locale = .current) -> SpreadsheetText {
        let zone = TimeZone.current, clock = Date.FormatStyle(locale: Locale(identifier: "en_GB"), timeZone: zone).hour(.twoDigits(amPM: .omitted)).minute(.twoDigits)
        func time(_ seconds: Double) -> String { let all = Int(seconds.rounded()); return String(format: "%d:%02d:%02d", all / 3600, all / 60 % 60, all % 60) }
        func number(_ value: Int?) -> String { value.map(String.init) ?? "" }
        return SpreadsheetText(header: [loc("Date"), loc("Start"), loc("Kind of run"), loc("Distance (km)"), loc("Time"), loc("Pace per km"), loc("Average heart rate"), loc("Maximum heart rate"), loc("Cadence"), loc("Climb (m)"), loc("Calories"), "VO2max", loc("As planned"), loc("Notes")],
                               rows: saved.runs.sorted { $0.date < $1.date }.map { run in
            [Format.dayKey(run.date), run.date.formatted(clock), run.kind.name, SpreadsheetText.number(run.km, locale: locale), time(Double(run.seconds)), time(run.pace), number(run.heartRate), number(run.maxHeartRate),
             number(run.cadence), number(run.ascent), number(run.calories), number(run.vo2max), run.isMeasured ? "" : loc("Yes"), run.notes]
        })
    }

    func delete(_ run: RunLog) { saved.runs.removeAll { $0.id == run.id }; matchPlan(); save() }
    func save(_ race: RunRace) {
        let old = self.race(race.id)?.date
        saved.races.removeAll { $0.id == race.id }
        saved.races.append(race)
        // With another date the race in the plan moves too, and its appointment with it.
        if let old, !Calendar.current.isDate(old, inSameDayAs: race.date), var item = raceItem(on: old) {
            item.day = Calendar.current.startOfDay(for: race.date)
            put(item)
        }
        save()
    }
    /// The training of the plan stays, unless `withPlan` says otherwise. Only the race itself leaves it.
    func delete(_ race: RunRace, withPlan: Bool = false) {
        saved.races.removeAll { $0.id == race.id }
        if withPlan { deletePlan() } else {
            if saved.plan?.raceID == race.id { saved.plan?.raceID = nil }
            if !saved.races.contains(where: { Calendar.current.isDate($0.date, inSameDayAs: race.date) }), let item = raceItem(on: race.date) { remove(item) }
        }
        save()
    }
    private func raceItem(on day: Date) -> RunPlanItem? { planned.first { $0.kind == .race && $0.runID == nil && Calendar.current.isDate($0.day, inSameDayAs: day) } }

    private var file: URL {
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appending(path: "\(uid.fileNameSafe).json")
    }
    private func save() {
        guard !uid.isEmpty else { return }
        if saved.timeZone == nil { saved.timeZone = TimeZone.current.identifier }
        TrainingReminders.shared.update()
        if self === RunStore.shared { TrainingCalendar.shared.update() }
        let copy = saved, target = file
        files.async { try? JSONEncoder().encode(copy).write(to: target, options: .atomic) }
    }
    /// Waits until everything is on disk.
    func flush() { files.sync {} }
}
