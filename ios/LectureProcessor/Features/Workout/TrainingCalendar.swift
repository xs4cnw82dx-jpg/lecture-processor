import Foundation
import Observation

/// Keeps every planned workout and run in Apple Calendar with one switch, also those of plans that are made later.
/// Something that is moved in the calendar moves in the plan, and something that is deleted there stays away.
@Observable
final class TrainingCalendar {
    static let shared = TrainingCalendar()

    nonisolated struct Settings: Codable, Equatable {
        var isOn = false
        /// The calendars for workouts and for runs. Nil takes one that fits.
        var gym: String?
        var runs: String?
    }
    /// One planned workout or run, as it should be in the calendar.
    nonisolated struct Entry: Codable, Equatable {
        /// "gym-" or "run-" with the id in the plan. It is in the address of the appointment, so it is found again on every device.
        var key: String
        var day: String
        /// Minutes after midnight. Nil is the whole day, for a race whose start is not known yet.
        var clock: Int?
        var minutes: Int
        var title: String
        var notes: String
        /// Minutes before the start. Nil gives no notification.
        var alert: Int?
        var calendar: String
    }
    /// An appointment that is in the calendar now.
    nonisolated struct Found: Equatable { var key: String; var id: String; var day: String }
    /// What was written last. With it a change in the plan can be told from a change in the calendar.
    nonisolated struct Link: Codable, Equatable { var written: Entry; var isLeftOut = false }

    nonisolated enum Step: Equatable {
        case add(Entry)
        /// Brings an appointment up to date. What did not change in the plan stays as it is in the calendar.
        case change(Entry, id: String)
        case remove(id: String)
        /// The user moved it to another day in the calendar.
        case follow(key: String, day: String)
        /// The user deleted it in the calendar.
        case leaveOut(key: String)
    }

    private nonisolated static let settingsKey = "trainingCalendar", linksKey = "trainingCalendarLinks"
    private(set) var settings = Settings() { didSet { UserDefaults.standard.set(try? JSONEncoder().encode(settings), forKey: Self.settingsKey) } }
    private var links: [String: Link] = [:] { didSet { if links != oldValue { UserDefaults.standard.set(try? JSONEncoder().encode(links), forKey: Self.linksKey) } } }
    @ObservationIgnored private var work: Task<Void, Never>?
    @ObservationIgnored private var isBusy = false

    private init() {
        func read<Value: Decodable>(_ key: String) -> Value? { UserDefaults.standard.data(forKey: key).flatMap { try? JSONDecoder().decode(Value.self, from: $0) } }
        settings = read(Self.settingsKey) ?? Settings()
        links = read(Self.linksKey) ?? [:]
    }

    var isOn: Bool { settings.isOn }
    func isInCalendar(_ key: String) -> Bool { isOn && links[key].map { !$0.isLeftOut } ?? false }
    /// How many planned ones are in the calendar, and how many the user took out there.
    var counts: (gym: Int, runs: Int, leftOut: Int) {
        let today = Format.dayKey(.now), coming = links.values.filter { $0.written.day >= today }, known = coming.filter { !$0.isLeftOut }
        return (known.count { $0.written.key.hasPrefix("gym-") }, known.count { $0.written.key.hasPrefix("run-") }, coming.count(where: \.isLeftOut))
    }

    // MARK: Switching

    /// Asks for the calendar when needed. False when iOS does not allow it.
    @discardableResult
    func turnOn() async -> Bool {
        let store = PlannerStore.shared
        if store.eventAccess == .unknown { await store.requestAccess() }
        guard store.eventAccess == .granted else { return false }
        await store.load()
        settings.isOn = true
        await sync()
        return true
    }
    /// - Parameter removing: Also takes out what is still to come. What has been stays in any case.
    func turnOff(removing: Bool) async {
        settings.isOn = false
        work?.cancel()
        if removing {
            let store = PlannerStore.shared, today = Format.dayKey(.now)
            for item in await store.trainingEvents() where item.day >= today { store.removeTraining(item.id) }
            store.commitTraining()
            for run in RunStore.shared.coming { RunStore.shared.link(run.id, to: nil) }
        }
        links = [:]
    }
    func choose(gym: String? = nil, runs: String? = nil) {
        if let gym { settings.gym = gym }
        if let runs { settings.runs = runs }
        update()
    }
    /// Takes planned ones out by hand. They stay out until they are put back.
    func leaveOut(_ keys: [String]) {
        for key in keys { if let link = links[key] { links[key] = Link(written: link.written, isLeftOut: true) } else if let entry = entries().list.first(where: { $0.key == key }) { links[key] = Link(written: entry, isLeftOut: true) } }
        Task {
            let store = PlannerStore.shared, keys = Set(keys)
            for item in await store.trainingEvents() where keys.contains(item.key) { store.removeTraining(item.id) }
            store.commitTraining()
        }
    }
    /// Puts back what was deleted in the calendar. Without keys that is everything.
    func putBack(_ keys: [String]? = nil) {
        links = links.filter { !($0.value.isLeftOut && (keys?.contains($0.key) ?? true)) }
        update()
    }

    // MARK: Keeping up

    /// Called after every change in the plans, the times and the calendar. Several in a row cost one round.
    func update() {
        guard isOn else { return }
        work?.cancel()
        work = Task {
            try? await Task.sleep(for: .seconds(0.8))
            if !Task.isCancelled { await sync() }
        }
    }

    private func sync() async {
        guard isOn, !isBusy, PlannerStore.shared.eventAccess == .granted, AppSession.shared.isAdmin else { return }
        isBusy = true
        defer { isBusy = false }
        let store = PlannerStore.shared
        var found = await store.trainingEvents()
        let (entries, isKept) = entries(), known = Set(found.map(\.key))
        // Runs that were put in the calendar by hand, before the switch was there.
        for run in RunStore.shared.coming where !known.contains("run-" + run.id) { if let id = run.itemID, let item = store.trainingEvent(id, key: "run-" + run.id) { found.append(item) } }
        let steps = Self.steps(entries, found: found, links: links, today: Format.dayKey(.now), hasCalendar: { store.hasCalendar($0) }, isKept: isKept)
        var links = links.filter { link in entries.contains { $0.key == link.key } }
        guard !steps.isEmpty else { self.links = links; return }

        var moves: [(key: String, day: String)] = [], runs: [String: String?] = [:]
        for step in steps {
            switch step {
            case .add(let entry):
                guard let id = try? store.saveTraining(entry, id: nil, before: nil) else { continue }
                links[entry.key] = Link(written: entry)
                runs[entry.key] = id
            case .change(let entry, let id):
                guard let id = try? store.saveTraining(entry, id: id, before: links[entry.key]?.written) else { continue }
                links[entry.key] = Link(written: entry)
                runs[entry.key] = id
            case .remove(let id): store.removeTraining(id)
            case .follow(let key, let day): moves.append((key, day))
            case .leaveOut(let key):
                links[key]?.isLeftOut = true
                runs[key] = .some(nil)
            }
        }
        store.commitTraining()
        self.links = links
        for (key, id) in runs where key.hasPrefix("run-") { RunStore.shared.link(String(key.dropFirst(4)), to: id) }
        for (key, day) in moves { await follow(key, day) }
    }

    private func follow(_ key: String, _ day: String) async {
        let id = String(key.dropFirst(4))
        if key.hasPrefix("run-") { if let date = Format.day(day) { RunStore.shared.move(id, to: date) } } else if let item = WorkoutStore.shared.occurrences.first(where: { $0.id == id }) {
            do { try await WorkoutStore.shared.update(item, date: day) } catch {
                // Without a connection it is tried again later. When it cannot move at all, the calendar goes back to the plan.
                guard !APIError.from(error).isConnectionProblem else { return }
                Toasts.shared.show(loc("“\(item.name)” could not be moved in the plan, so it goes back to its own day."), error: true)
                links[key]?.written.day = day
                update()
                return
            }
        }
        links[key]?.written.day = day
    }

    // MARK: What should be there

    /// Everything that is still to come, and which other appointments may stay.
    private func entries() -> (list: [Entry], isKept: (Found) -> Bool) {
        let today = Format.dayKey(.now), workouts = WorkoutStore.shared, runs = RunStore.shared, reminders = TrainingReminders.shared.settings
        let occurrences = workouts.occurrences
        // The notification of the calendar takes the place of the one from the app, so it follows the same settings.
        func alert(_ isOn: Bool, _ lead: Int) -> Int? {
            if reminders.isOn { return isOn ? lead : nil }
            let usual = PlannerStore.usualAlert(.event).rawValue
            return usual < 0 ? nil : usual
        }
        let gymAlert = alert(reminders.forGym, reminders.gymLead), runAlert = alert(reminders.forRuns, reminders.lead)
        let gymCalendar = calendar(for: .gym), runCalendar = calendar(for: .runs)
        let gym = occurrences.filter { $0.status == .planned && $0.date >= today }.map { item in
            Entry(key: "gym-" + item.id, day: item.date, clock: Format.day(item.date).map { reminders.gym(on: $0) }, minutes: Self.minutes(item.exercises), title: item.name,
                  notes: item.exercises.map { "\(workouts.name(of: $0)) \(WorkoutPlanList.target($0, workouts.data?.exercise($0.exerciseID)))" }.joined(separator: "\n"), alert: gymAlert, calendar: gymCalendar)
        }
        let running = runs.coming.map { item in
            Entry(key: "run-" + item.id, day: Format.dayKey(item.day), clock: runs.clock(of: item), minutes: item.minutes, title: item.title, notes: [item.detail, item.hint].filter { !$0.isEmpty }.joined(separator: "\n"), alert: runAlert, calendar: runCalendar)
        }
        // What was done, or is going on, stays. Nothing is removed while a plan could not be read.
        let done = Set(occurrences.filter { ($0.status == .completed || $0.status == .active) && $0.date <= today }.map { "gym-" + $0.id } + runs.planned.filter { $0.runID != nil }.map { "run-" + $0.id })
        let knowsGym = workouts.data != nil, knowsRuns = runs.hasAccount
        return ((knowsGym ? gym : []) + running, { done.contains($0.key) || ($0.key.hasPrefix("gym-") ? !knowsGym : !knowsRuns) })
    }

    enum Kind { case gym, runs }
    /// The chosen calendar, or one whose name fits, or the usual one.
    func calendar(for kind: Kind) -> String {
        let store = PlannerStore.shared, all = store.calendars.filter(\.isWritable), chosen = kind == .gym ? settings.gym : settings.runs
        if let chosen, all.contains(where: { $0.id == chosen }) { return chosen }
        // Runs that are there already show where the user wants them.
        if kind == .runs, let known = RunStore.shared.coming.lazy.compactMap({ $0.itemID.flatMap(store.current) }).first, known.list.isWritable { return known.list.id }
        return (Self.fitting(all, kind) ?? store.defaultCalendar)?.id ?? ""
    }
    nonisolated static func fitting(_ calendars: [PlannerList], _ kind: Kind) -> PlannerList? {
        let general = ["gym", "sport", "training", "workout", "fitness"], words = kind == .gym ? general : ["hardlo", "running", "runs"] + general
        return words.lazy.compactMap { word in calendars.first { $0.isWritable && $0.name.lowercased().contains(word) } }.first
    }

    /// About how long a workout takes: every set with its rest, and a few minutes to change between exercises.
    nonisolated static func minutes(_ items: [WorkoutPlanItem]) -> Int {
        let seconds = items.reduce(0) { $0 + $1.sets * ($1.restSeconds + 40) + 120 }
        return max(15, Int((Double(seconds) / 300).rounded(.up)) * 5)
    }

    // MARK: Comparing

    /// What has to happen so that the calendar and the plans agree.
    nonisolated static func steps(_ entries: [Entry], found: [Found], links: [String: Link], today: String, hasCalendar: (String) -> Bool = { _ in true }, isKept: (Found) -> Bool = { _ in false }) -> [Step] {
        let events = Dictionary(grouping: found, by: \.key), planned = Set(entries.map(\.key))
        var steps: [Step] = []
        for entry in entries {
            let link = links[entry.key], all = events[entry.key] ?? []
            // A copy that the user made has the same address. The one on the known day is ours.
            let event = all.first { $0.day == link?.written.day ?? entry.day } ?? all.first
            guard let event else {
                // A calendar that is gone took everything with it. That is not the same as deleting one appointment.
                if let link, hasCalendar(link.written.calendar) { if !link.isLeftOut { steps.append(.leaveOut(key: entry.key)) } } else { steps.append(.add(entry)) }
                continue
            }
            if let link, link.isLeftOut { continue }
            if let link, event.day != link.written.day, entry.day == link.written.day {
                if event.day >= today { steps.append(.follow(key: entry.key, day: event.day)) }
            } else if entry != link?.written { steps.append(.change(entry, id: event.id)) }
        }
        for event in found where !planned.contains(event.key) && event.day >= today && !isKept(event) { steps.append(.remove(id: event.id)) }
        return steps
    }
}
