import CoreLocation
import EventKit
import Foundation
import Observation

/// Tasks live in Apple Reminders and appointments in Apple Calendar, so they are also on the
/// user's other devices and stay when this app is deleted. This store reads and changes them.
@Observable
final class PlannerStore {
    /// A day that another screen asks Planning to show.
    var asked: Date?
    static let shared = PlannerStore()
    nonisolated enum Access: String, Sendable { case unknown, granted, denied }

    private(set) var taskAccess = Access.unknown
    private(set) var eventAccess = Access.unknown
    /// Every open task.
    private(set) var tasks: [PlannerItem] = []
    /// Tasks completed today or later than the start of the loaded period.
    private(set) var doneTasks: [PlannerItem] = []
    /// Appointments in `loaded`.
    private(set) var events: [PlannerItem] = []
    private(set) var lists: [PlannerList] = []
    private(set) var calendars: [PlannerList] = []
    private(set) var days: [Date: [PlannerItem]] = [:]
    private(set) var isLoaded = false
    /// Calendars the user does not want to see in this app.
    var hiddenCalendars: Set<String> = Set(UserDefaults.standard.stringArray(forKey: "plannerHiddenCalendars") ?? []) {
        didSet { UserDefaults.standard.set(Array(hiddenCalendars), forKey: "plannerHiddenCalendars"); reload() }
    }
    /// Where new appointments and tasks go. Nil until the user chose, then the phone's own default is offered.
    var chosenCalendar: String? = UserDefaults.standard.string(forKey: "plannerCalendar") { didSet { UserDefaults.standard.set(chosenCalendar, forKey: "plannerCalendar") } }
    var chosenList: String? = UserDefaults.standard.string(forKey: "plannerList") { didSet { UserDefaults.standard.set(chosenList, forKey: "plannerList") } }

    @ObservationIgnored private let store = EKEventStore()
    @ObservationIgnored private var loaded = DateInterval(start: .now, duration: 0)
    @ObservationIgnored private var objects: [String: EKEvent] = [:]
    @ObservationIgnored private var pending: Task<Void, Never>?
    @ObservationIgnored private var loading: Task<Void, Never>?

    /// What iOS uses when nothing is chosen. It is read with the lists, because asking iOS takes a while and every row on screen wants to know.
    private var usualList: String?
    private var usualCalendar: String?

    var needsAccess: Bool { taskAccess == .unknown || eventAccess == .unknown }
    var hasAnyAccess: Bool { taskAccess == .granted || eventAccess == .granted }
    var defaultList: PlannerList? {
        lists.first { $0.id == chosenList && $0.isWritable } ?? lists.first { $0.id == usualList } ?? lists.first(where: \.isWritable)
    }
    var defaultCalendar: PlannerList? {
        calendars.first { $0.id == chosenCalendar && $0.isWritable } ?? calendars.first { $0.id == usualCalendar } ?? calendars.first(where: \.isWritable)
    }

    private init() {
        NotificationCenter.default.addObserver(forName: .EKEventStoreChanged, object: store, queue: .main) { _ in MainActor.assumeIsolated { PlannerStore.shared.reload(after: 0.3) } }
        NotificationCenter.default.addObserver(forName: Platform.didBecomeActive, object: nil, queue: .main) { _ in MainActor.assumeIsolated { PlannerStore.shared.returned() } }
        NotificationCenter.default.addObserver(forName: .NSCalendarDayChanged, object: nil, queue: .main) { _ in MainActor.assumeIsolated { PlannerStore.shared.reload() } }
        // Days are kept by their midnight, and that is another moment in another country.
        NotificationCenter.default.addObserver(forName: .NSSystemTimeZoneDidChange, object: nil, queue: .main) { _ in MainActor.assumeIsolated { PlannerStore.shared.arrange(); PlannerStore.shared.reload() } }
        // Asking the system takes longer than all the rest of the start. What it said last time is almost always still right, and `load` asks again.
        if let known = UserDefaults.standard.stringArray(forKey: "plannerAccess"), known.count == 2 { (taskAccess, eventAccess) = (Access(rawValue: known[0]) ?? .unknown, Access(rawValue: known[1]) ?? .unknown) }
        else { take(Self.access()) }
    }

    // MARK: Access

    /// A test on a Mac runs next to the real calendar, so it never asks for it.
    @ObservationIgnored private var isPretending = false

    private func checkAccess() async {
        if isPretending { return }
        take(await Task.detached(priority: .userInitiated) { Self.access() }.value)
    }
    private func take(_ next: (Access, Access)) {
        guard !isPretending, next != (taskAccess, eventAccess) || UserDefaults.standard.stringArray(forKey: "plannerAccess") == nil else { return }
        (taskAccess, eventAccess) = next
        UserDefaults.standard.set([next.0.rawValue, next.1.rawValue], forKey: "plannerAccess")
    }
    private nonisolated static func access() -> (Access, Access) {
        func access(_ type: EKEntityType) -> Access {
            switch EKEventStore.authorizationStatus(for: type) {
            case .fullAccess: .granted
            // Write-only was enough for an earlier version of this app.
            case .notDetermined, .writeOnly: .unknown
            default: .denied
            }
        }
        return (access(.reminder), access(.event))
    }

    /// Asks for what was not asked before.
    func requestAccess() async {
        if isPretending { return }
        if taskAccess == .unknown { _ = try? await store.requestFullAccessToReminders() }
        if eventAccess == .unknown { _ = try? await store.requestFullAccessToEvents() }
        await checkAccess()
        store.reset()
        await load()
    }

    // MARK: Reading

    @ObservationIgnored private var loadedAt = Date.distantPast
    /// A Mac hears about every change while it runs, also behind other windows. A phone sleeps in between, so it has to look again.
    private var isFresh: Bool { Platform.isMac && isLoaded && abs(loadedAt.timeIntervalSinceNow) < 600 && Calendar.current.isDateInToday(loadedAt) }
    private func returned() {
        Task {
            let access = (taskAccess, eventAccess)
            await checkAccess()
            if !isFresh || access != (taskAccess, eventAccess) { reload() }
        }
    }
    /// For a screen that opens.
    func open() async { if !isFresh { await load() } }

    /// Loads again shortly, so that several changes in a row cost one load.
    func reload(after seconds: Double = 0.05) {
        pending?.cancel()
        pending = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            if !Task.isCancelled { await self?.load() }
        }
    }

    /// Makes sure that the appointments of this period are loaded.
    func show(_ interval: DateInterval) {
        guard interval.start < loaded.start || interval.end > loaded.end else { return }
        let calendar = Calendar.current
        let start = loaded.duration == 0 ? interval.start : min(loaded.start, interval.start), end = loaded.duration == 0 ? interval.end : max(loaded.end, interval.end)
        loaded = DateInterval(start: calendar.date(byAdding: .day, value: -28, to: start) ?? start, end: calendar.date(byAdding: .day, value: 90, to: end) ?? end)
        loading?.cancel()
        loading = Task { await loadEvents() }
    }
    /// The same, for who needs the appointments right away.
    func showNow(_ interval: DateInterval) async {
        show(interval)
        await loading?.value
    }

    func load() async {
        await checkAccess()
        if loaded.duration == 0 { loaded = DateInterval(start: Calendar.current.startOfDay(for: .now).addingTimeInterval(-7 * 86_400), duration: 60 * 86_400) }
        // Side by side, so tasks do not wait for the calendar.
        async let appointments: Void = loadEvents()
        await loadTasks()
        await appointments
        isLoaded = true
        loadedAt = .now
    }

    private func loadTasks() async {
        if isPretending { return }
        guard taskAccess == .granted else { (tasks, doneTasks, lists) = ([], [], []); arrange(); return }
        // The first question to Reminders opens a connection. That takes a while, and the app is just starting.
        nonisolated(unsafe) let source = store
        let (usual, all) = await Task.detached(priority: .userInitiated) { (source.defaultCalendarForNewReminders()?.calendarIdentifier, source.calendars(for: .reminder).map(Self.list)) }.value
        usualList = usual
        lists = all.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        let today = Calendar.current.startOfDay(for: .now)
        async let open = fetch(store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: nil))
        async let done = fetch(store.predicateForCompletedReminders(withCompletionDateStarting: today, ending: nil, calendars: nil))
        let answer = await (open, done)
        guard !Task.isCancelled else { return }
        let found = answer.0.sorted(by: PlannerItem.order), finished = answer.1.sorted { ($0.doneAt ?? .distantPast) > ($1.doneAt ?? .distantPast) }
        if finished != doneTasks { doneTasks = finished }
        if found != tasks { tasks = found; arrange() }
    }

    private nonisolated struct Found: @unchecked Sendable { var items: [PlannerItem] = []; var objects: [String: EKEvent] = [:] }

    /// Reading many months takes a while, so it does not happen on the main thread: that would stop a swipe halfway.
    private func loadEvents() async {
        if isPretending { return }
        guard eventAccess == .granted else { (events, calendars, objects) = ([], [], [:]); arrange(); return }
        nonisolated(unsafe) let source = store
        nonisolated struct Calendars: @unchecked Sendable { var all: [EKCalendar]; var usual: String? }
        let now = await Task.detached(priority: .userInitiated) { Calendars(all: source.calendars(for: .event), usual: source.defaultCalendarForNewEvents?.calendarIdentifier) }.value, all = now.all
        guard eventAccess == .granted else { return }
        usualCalendar = now.usual
        calendars = all.map(Self.list).sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        let visible = all.filter { !hiddenCalendars.contains($0.calendarIdentifier) }
        guard !visible.isEmpty else { (events, objects) = ([], [:]); arrange(); return }
        let period = loaded
        nonisolated(unsafe) let store = store, calendars = visible
        let found = await Task.detached(priority: .userInitiated) {
            var found = Found()
            for event in store.events(matching: store.predicateForEvents(withStart: period.start, end: period.end, calendars: calendars)) where event.status != .canceled {
                let item = Self.item(event)
                found.objects[item.id] = event
                found.items.append(item)
            }
            found.items = Self.once(found.items)
            return found
        }.value
        // Another period is on its way. What was read for the same period is used, also when a new load has started: those follow each other quickly after opening.
        guard period == loaded else { return }
        objects = found.objects
        if found.items != events { events = found.items; arrange() }
        // Something can be moved or deleted in the calendar.
        TrainingCalendar.shared.update()
    }

    /// The same appointment in two calendars, such as a public holiday, is shown once. One that can be changed goes first.
    nonisolated static func once(_ items: [PlannerItem]) -> [PlannerItem] {
        struct Key: Hashable { var title: String; var start: Date?; var end: Date?; var hasTime: Bool }
        var known: [Key: Int] = [:], result: [PlannerItem] = []
        for item in items {
            let key = Key(title: item.title.lowercased().trimmed, start: item.start, end: item.end, hasTime: item.hasTime)
            guard let index = known[key], result[index].list.id != item.list.id else { known[key] = result.count; result.append(item); continue }
            if item.list.isWritable, !result[index].list.isWritable { result[index] = item }
        }
        return result
    }

    private func fetch(_ predicate: NSPredicate) async -> [PlannerItem] {
        let store = store
        return await withCheckedContinuation { continuation in
            store.fetchReminders(matching: predicate) { @Sendable reminders in continuation.resume(returning: (reminders ?? []).map(Self.item)) }
        }
    }

    /// Tasks that were completed since a day, the last one first.
    func completed(since day: Date) async -> [PlannerItem] {
        guard taskAccess == .granted else { return [] }
        return await fetch(store.predicateForCompletedReminders(withCompletionDateStarting: day, ending: nil, calendars: nil)).sorted { ($0.doneAt ?? .distantPast) > ($1.doneAt ?? .distantPast) }
    }

    /// Appointments and open tasks on a day, in the order of the day.
    func items(on day: Date) -> [PlannerItem] { days[Calendar.current.startOfDay(for: day)] ?? [] }

    /// For a list: something that goes on after midnight stands on the day it begins, and not on the next day as well.
    func listed(on day: Date, now: Date = .now) -> [PlannerItem] {
        let first = Calendar.current.startOfDay(for: day)
        return items(on: day).filter { item in
            guard item.kind == .event, item.hasTime, let start = item.start, start < first, let end = item.end, end.timeIntervalSince(start) < 86_400 else { return true }
            // It is still going on.
            return start <= now && now < end && Calendar.current.isDate(now, inSameDayAs: day)
        }
    }

    /// Whether an appointment that belongs to something else, such as a planned run, stands in the lists. Only a hidden calendar keeps it away.
    func isListed(_ itemID: String?, on day: Date) -> Bool {
        guard let itemID, eventAccess == .granted else { return false }
        return hiddenCalendars.isEmpty || !isLoaded || items(on: day).contains { Self.itemID($0.id) == itemID }
    }

    /// Sorts everything into days once, because lists and calendars ask for many days at a time.
    private func arrange() {
        let calendar = Calendar.current
        var result: [Date: [PlannerItem]] = [:]
        for item in events + tasks {
            guard let start = item.start else { continue }
            // A long period can have begun before what is loaded.
            var day = item.kind == .event ? max(calendar.startOfDay(for: start), calendar.startOfDay(for: loaded.start)) : calendar.startOfDay(for: start)
            repeat {
                result[day, default: []].append(item)
                day = calendar.date(byAdding: .day, value: 1, to: day) ?? .distantFuture
            } while day <= loaded.end && item.kind == .event && item.isOn(day)
        }
        days = result.mapValues { $0.sorted(by: PlannerItem.order) }
    }
    func overdue(at now: Date = .now) -> [PlannerItem] { tasks.filter { $0.isOverdue(at: now) }.sorted { ($0.start ?? .distantPast) < ($1.start ?? .distantPast) } }
    var undated: [PlannerItem] { tasks.filter { $0.start == nil } }
    func item(_ id: String) -> PlannerItem? { tasks.first { $0.id == id } ?? events.first { $0.id == id } ?? doneTasks.first { $0.id == id } }

    /// Reads sentences with the names of the lists and calendars that something can be added to.
    var reader: PlannerReader { PlannerReader(lists: lists.filter(\.isWritable).map(\.name), calendars: calendars.filter(\.isWritable).map(\.name)) }
    /// The list or calendar that a draft will go to.
    func target(of draft: PlannerDraft) -> PlannerList? {
        let all = draft.kind == .task ? lists : calendars
        return all.first { $0.id == draft.listID } ?? draft.listName.flatMap { name in all.first { $0.name.caseInsensitiveCompare(name) == .orderedSame && $0.isWritable } } ?? (draft.kind == .task ? defaultList : defaultCalendar)
    }
    /// The part of an identifier that stays when an appointment moves.
    nonisolated static func itemID(_ id: String) -> String { id.components(separatedBy: "|")[0] }
    /// An item as it is now, also when its day is not loaded.
    func current(_ itemID: String) -> PlannerItem? {
        if let known = tasks.first(where: { $0.id == itemID }) ?? events.first(where: { Self.itemID($0.id) == itemID }) { return known }
        switch store.calendarItem(withIdentifier: itemID) {
        case let reminder as EKReminder: return reminder.isCompleted ? nil : Self.item(reminder)
        case let event as EKEvent: return Self.item(event)
        default: return nil
        }
    }

    /// What was deleted, here or in the other apps, leaves "Recently added" as well.
    func clearLog() {
        guard taskAccess == .granted, eventAccess == .granted else { return }
        PlannerLog.shared.forgetMissing { id in store.calendarItem(withIdentifier: id) != nil }
    }

    // MARK: Changing

    /// Saves something new and remembers it under "Recently added". Items with the same `batch` are shown together.
    @discardableResult
    func save(_ draft: PlannerDraft, from origin: PlannerLogEntry.Origin, batch: UUID = UUID()) throws -> String {
        // Something that was said or found once more. What is typed or planned is meant that way.
        if [.voice, .note, .assistant].contains(origin), let known = twin(of: draft) { return known.id }
        let id = try save(draft)
        if draft.original == nil { PlannerLog.shared.add(PlannerLogEntry(batch: batch, date: .now, origin: origin, itemID: Self.itemID(id), title: draft.title.trimmed)) }
        return id
    }

    /// The same thing at the same moment that is already there. It is asked from the calendar itself, because the list on screen can be a moment behind.
    func twin(of draft: PlannerDraft) -> PlannerItem? {
        guard draft.original == nil else { return nil }
        if draft.kind == .task { return tasks.first { Self.isTwin($0, of: draft) } }
        guard eventAccess == .granted, let start = draft.start else { return nil }
        let day = Calendar.current.startOfDay(for: start)
        return store.events(matching: store.predicateForEvents(withStart: day, end: day.addingTimeInterval(90_000), calendars: nil)).filter { $0.status != .canceled && !hiddenCalendars.contains($0.calendar?.calendarIdentifier ?? "") }.map(Self.item).first { Self.isTwin($0, of: draft) }
    }
    nonisolated static func isTwin(_ item: PlannerItem, of draft: PlannerDraft) -> Bool {
        item.kind == draft.kind && !item.isDone && item.title.trimmed.lowercased() == draft.title.trimmed.lowercased() && item.hasTime == draft.hasTime && item.start == draft.start
            // Till the 15th is longer than till the 8th.
            && (draft.hasTime || draft.repeats != nil || PlannerText.nights(item.start, item.end) == PlannerText.nights(draft.start, draft.end))
            // Once is less than every week.
            && (draft.repeats == nil || item.repeats != nil || item.hasOtherRepeat)
    }

    /// Adds or changes an item and returns its identifier.
    @discardableResult
    func save(_ draft: PlannerDraft, wholeSeries: Bool = false) throws -> String {
        // A task that became an appointment, or the other way around, moves to the other app.
        if let original = draft.original, original.kind != draft.kind {
            let id = try save(PlannerSeries.copy(draft, wholeSeries: wholeSeries))
            try delete(original, wholeSeries: wholeSeries)
            return id
        }
        let id = try draft.kind == .task ? saveTask(draft) : saveEvent(draft, wholeSeries: wholeSeries)
        reload()
        return id
    }

    private func saveTask(_ draft: PlannerDraft) throws -> String {
        guard taskAccess == .granted else { throw APIError(code: "access", message: loc("Allow access to Reminders in Settings to add this.")) }
        let reminder = draft.original.flatMap { store.calendarItem(withIdentifier: $0.sourceID) as? EKReminder } ?? EKReminder(eventStore: store)
        // The same as the card shows. A calendar that was chosen while this was still an appointment does not fit a task.
        let list = target(of: draft)?.id
        guard let calendar = list.flatMap(store.calendar) ?? store.defaultCalendarForNewReminders() else { throw APIError(message: loc("There is no list in Reminders yet. Open Reminders and make one first.")) }
        if reminder.calendar != calendar { reminder.calendar = calendar }
        reminder.title = draft.title.trimmed
        reminder.notes = notes(draft)
        reminder.priority = draft.original?.priority == draft.priority ? reminder.priority : draft.priority.reminderValue
        reminder.location = draft.place?.name
        let isMoved = draft.original?.start != draft.start || draft.original?.hasTime != draft.hasTime || draft.original?.alerts != draft.alerts
        if draft.original == nil || isMoved {
            let parts: Set<Calendar.Component> = draft.hasTime ? [.calendar, .timeZone, .year, .month, .day, .hour, .minute] : [.calendar, .year, .month, .day]
            reminder.dueDateComponents = draft.start.map { Calendar.current.dateComponents(parts, from: $0) }
            // Alarms at a place stay.
            reminder.alarms?.filter { $0.structuredLocation == nil }.forEach(reminder.removeAlarm)
            for date in Self.alarmDates(draft) { reminder.addAlarm(EKAlarm(absoluteDate: date)) }
        }
        // "Every week" follows the day that was chosen, also when the rule in Reminders names the old one.
        let isOtherDay = draft.original?.start.map { old in draft.start.map { !Calendar.current.isDate($0, inSameDayAs: old) } ?? false } ?? false
        if PlannerSeries.writesRule(draft, wholeSeries: true) || isOtherDay && draft.repeats != nil { reminder.recurrenceRules = draft.repeats.map { [Self.rule($0)] } }
        if draft.start == nil { reminder.recurrenceRules = nil }
        try store.save(reminder, commit: true)
        return reminder.calendarItemIdentifier
    }

    private func saveEvent(_ draft: PlannerDraft, wholeSeries: Bool) throws -> String {
        guard eventAccess == .granted else { throw APIError(code: "access", message: loc("Allow access to Calendars in Settings to add this.")) }
        guard let start = draft.start else { throw APIError(message: loc("Choose a date first.")) }
        let event = draft.original.flatMap { objects[$0.id] ?? store.event(withIdentifier: $0.sourceID) } ?? EKEvent(eventStore: store)
        let target = target(of: draft)?.id
        guard let calendar = target.flatMap(store.calendar) ?? store.defaultCalendarForNewEvents else { throw APIError(message: loc("There is no calendar to add this to. Open Calendar and make one first.")) }
        if event.calendar != calendar { event.calendar = calendar }
        event.title = draft.title.trimmed
        event.notes = notes(draft)
        event.isAllDay = !draft.hasTime
        event.startDate = start
        event.endDate = draft.hasTime ? (draft.end.flatMap { $0 > start ? $0 : nil } ?? start.addingTimeInterval(3600)) : max(draft.end ?? start, start)
        if draft.original?.place != draft.place?.name ?? "" {
            event.structuredLocation = draft.place.map { place in
                let location = EKStructuredLocation(title: place.name)
                if let latitude = place.latitude, let longitude = place.longitude { location.geoLocation = CLLocation(latitude: latitude, longitude: longitude) }
                return location
            }
            event.location = draft.place?.name
        }
        // A notification of a whole day counts from nine in the morning, so it moves when a time is added.
        if draft.original == nil || draft.original?.alerts != draft.alerts || draft.original?.hasTime != draft.hasTime {
            event.alarms?.forEach(event.removeAlarm)
            for date in Self.alarmDates(draft) { event.addAlarm(EKAlarm(relativeOffset: date.timeIntervalSince(start))) }
        }
        if event.url == nil, let training = draft.training { event.url = URL(string: Self.trainingAddress + training) }
        let writesRule = PlannerSeries.writesRule(draft, wholeSeries: wholeSeries)
        if writesRule { event.recurrenceRules = draft.repeats.map { [Self.rule($0)] } }
        try store.save(event, span: wholeSeries || writesRule ? .futureEvents : .thisEvent, commit: true)
        return "\(event.calendarItemIdentifier)|\(Int(start.timeIntervalSince1970))"
    }

    private func notes(_ draft: PlannerDraft) -> String? { draft.notes.trimmed.isEmpty ? nil : draft.notes }

    /// A whole day warns at nine in the morning.
    static func alarmDates(_ draft: PlannerDraft) -> [Date] {
        guard let start = draft.start else { return [] }
        let alerts = alerts(draft), calendar = Calendar.current
        if draft.hasTime { return alerts.map { start.addingTimeInterval(-Double($0.rawValue) * 60) } }
        let morning = calendar.date(bySettingHour: 9, minute: 0, second: 0, of: start) ?? start
        return Set(alerts.map { $0.rawValue / 1440 }).sorted(by: >).compactMap { calendar.date(byAdding: .day, value: -$0, to: morning) }
    }
    /// What was chosen, or else the usual notification.
    static func alerts(_ draft: PlannerDraft) -> [PlannerAlert] { PlannerAlert.sorted(draft.alerts ?? (draft.hasTime ? [usualAlert(draft.kind)] : [])) }
    static func usualAlert(_ kind: PlannerItem.Kind) -> PlannerAlert {
        let key = kind == .task ? "plannerTaskAlert" : "plannerEventAlert"
        return (UserDefaults.standard.object(forKey: key) as? Int).map(PlannerAlert.init) ?? (kind == .task ? .atTime : .quarter)
    }

    /// Completes a task, or opens it again. A repeating task moves to its next date by itself.
    func setDone(_ item: PlannerItem, _ isDone: Bool) throws {
        guard let reminder = store.calendarItem(withIdentifier: item.sourceID) as? EKReminder else { throw APIError(message: loc("This task no longer exists.")) }
        reminder.isCompleted = isDone
        try store.save(reminder, commit: true)
        if isDone { tasks.removeAll { $0.id == item.id }; arrange() }
        reload(after: 0.4)
    }

    /// Puts something off for once. False when what repeats can move along.
    @discardableResult
    func move(_ item: PlannerItem, to day: Date) throws -> Bool {
        let (draft, keepsRepeat) = PlannerSeries.moved(item, to: day)
        try save(draft)
        return keepsRepeat
    }

    func delete(_ item: PlannerItem, wholeSeries: Bool = false) throws {
        if item.kind == .task {
            guard let reminder = store.calendarItem(withIdentifier: item.sourceID) as? EKReminder else { return }
            try store.remove(reminder, commit: true)
            tasks.removeAll { $0.id == item.id }
            doneTasks.removeAll { $0.id == item.id }
            arrange()
        } else {
            guard let event = objects[item.id] ?? store.event(withIdentifier: item.sourceID) else { return }
            try store.remove(event, span: wholeSeries ? .futureEvents : .thisEvent, commit: true)
            events.removeAll { $0.id == item.id }
            arrange()
        }
        reload(after: 0.4)
    }

    // MARK: Training

    /// Planned workouts and runs have an address that opens the app and says which one it is.
    private nonisolated static let trainingAddress = "lectureprocessor://training/"

    /// The planned workouts and runs in all calendars, from yesterday up to more than a year ahead.
    func trainingEvents() async -> [TrainingCalendar.Found] {
        guard eventAccess == .granted else { return [] }
        let start = Calendar.current.startOfDay(for: .now).addingTimeInterval(-86_400)
        nonisolated(unsafe) let store = store
        return await Task.detached(priority: .utility) {
            store.events(matching: store.predicateForEvents(withStart: start, end: start.addingTimeInterval(420 * 86_400), calendars: nil)).compactMap { event in
                guard let address = event.url?.absoluteString, address.hasPrefix(Self.trainingAddress), event.status != .canceled else { return nil }
                return .init(key: String(address.dropFirst(Self.trainingAddress.count)), id: event.calendarItemIdentifier, day: Self.day(event), clock: Self.clock(event))
            }
        }.value
    }
    /// One that has no address yet.
    func trainingEvent(_ id: String, key: String) -> TrainingCalendar.Found? { (store.calendarItem(withIdentifier: id) as? EKEvent).map { .init(key: key, id: id, day: Self.day($0)) } }
    /// The day where the appointment was made. Early in the morning in Amsterdam it is still the day before in New York, and that is not a move.
    private nonisolated static func day(_ event: EKEvent) -> String { Format.dayKey(event.startDate ?? .now, timeZone: event.isAllDay ? .current : event.timeZone ?? .current) }
    private nonisolated static func clock(_ event: EKEvent) -> Int? {
        guard !event.isAllDay, let start = event.startDate else { return nil }
        let parts = Calendar.current.dateComponents([.hour, .minute], from: start)
        return (parts.hour ?? 0) * 60 + (parts.minute ?? 0)
    }
    func hasCalendar(_ id: String) -> Bool { store.calendar(withIdentifier: id) != nil }

    /// Adds or changes one. With `before` only what is different in the plan changes, so what was changed in the calendar stays. `commitTraining` keeps it.
    func saveTraining(_ entry: TrainingCalendar.Entry, id: String?, before: TrainingCalendar.Entry?) throws -> String {
        guard let day = Format.day(entry.day) else { throw APIError(message: loc("Choose a date first.")) }
        let known = id.flatMap { store.calendarItem(withIdentifier: $0) as? EKEvent }, event = known ?? EKEvent(eventStore: store), calendar = Calendar.current
        event.url = URL(string: Self.trainingAddress + entry.key)
        if known == nil || before.map({ $0.calendar != entry.calendar }) ?? false {
            guard let target = store.calendar(withIdentifier: entry.calendar) ?? store.defaultCalendarForNewEvents else { throw APIError(message: loc("There is no calendar to add this to. Open Calendar and make one first.")) }
            event.calendar = target
        }
        if before?.title != entry.title { event.title = entry.title }
        if before?.notes != entry.notes { event.notes = entry.notes.isEmpty ? nil : entry.notes }
        // The time of the calendar stays, unless the usual time of the user changed.
        let keepsTime = known != nil && (before == nil || before?.clock == entry.clock) && known?.isAllDay == (entry.clock == nil)
        let clock = keepsTime ? known.flatMap { event in event.isAllDay ? nil : event.startDate.map { calendar.component(.hour, from: $0) * 60 + calendar.component(.minute, from: $0) } } : entry.clock
        let length = keepsTime && (before == nil || before?.minutes == entry.minutes) ? known.flatMap { event in event.startDate.flatMap { start in event.endDate?.timeIntervalSince(start) } } : nil
        event.isAllDay = clock == nil
        let start = clock.flatMap { calendar.date(bySettingHour: $0 / 60, minute: $0 % 60, second: 0, of: day) } ?? day
        event.startDate = start
        event.endDate = clock == nil ? start : start.addingTimeInterval(length ?? Double(entry.minutes) * 60)
        if known == nil || before.map({ $0.alert != entry.alert }) ?? true {
            event.alarms?.forEach(event.removeAlarm)
            // On a whole day the evening before says enough, and that one comes from the app.
            if let alert = entry.alert, clock != nil { event.addAlarm(EKAlarm(relativeOffset: -Double(alert) * 60)) }
        }
        try store.save(event, span: .thisEvent, commit: false)
        return event.calendarItemIdentifier
    }
    func removeTraining(_ id: String) { if let event = store.calendarItem(withIdentifier: id) as? EKEvent { try? store.remove(event, span: .thisEvent, commit: false) } }
    func commitTraining() {
        do { try store.commit() } catch { store.reset() }
        reload()
    }

    // MARK: EventKit to values

    nonisolated private static func list(_ calendar: EKCalendar) -> PlannerList {
        var hex: UInt32 = 0x8E8E93
        if let color = calendar.cgColor?.converted(to: CGColorSpace(name: CGColorSpace.sRGB)!, intent: .defaultIntent, options: nil), let parts = color.components, parts.count >= 3 {
            func byte(_ value: CGFloat) -> UInt32 { UInt32((min(max(value, 0), 1) * 255).rounded()) }
            hex = byte(parts[0]) << 16 | byte(parts[1]) << 8 | byte(parts[2])
        }
        return PlannerList(id: calendar.calendarIdentifier, name: calendar.title, account: calendar.source?.title ?? "", hex: hex, isWritable: calendar.allowsContentModifications)
    }

    nonisolated private static func item(_ reminder: EKReminder) -> PlannerItem {
        let parts = reminder.dueDateComponents, hasTime = parts?.hour != nil
        let start = parts.flatMap { parts in var parts = parts; parts.calendar = nil; return Calendar.current.date(from: parts) }
        let (repeats, isOther) = recurrence(reminder, start: start)
        return PlannerItem(id: reminder.calendarItemIdentifier, sourceID: reminder.calendarItemIdentifier, kind: .task, title: reminder.title ?? "", notes: reminder.notes ?? "", start: start, hasTime: hasTime,
                           isDone: reminder.isCompleted, doneAt: reminder.completionDate, priority: PlannerPriority(reminder: reminder.priority), list: list(reminder.calendar), place: reminder.location ?? "", repeats: repeats, hasOtherRepeat: isOther, alerts: start.map { alerts(reminder, from: $0, hasTime: hasTime) } ?? [])
    }

    nonisolated private static func item(_ event: EKEvent) -> PlannerItem {
        let (repeats, isOther) = recurrence(event)
        let start = event.startDate ?? .now
        return PlannerItem(id: "\(event.calendarItemIdentifier)|\(Int(start.timeIntervalSince1970))", sourceID: event.eventIdentifier ?? "", kind: .event, title: event.title ?? "", notes: event.notes ?? "", start: start, end: event.endDate, hasTime: !event.isAllDay,
                           list: list(event.calendar), training: event.url.map(\.absoluteString).flatMap { $0.hasPrefix(trainingAddress) ? String($0.dropFirst(trainingAddress.count)) : nil }, place: event.structuredLocation?.title ?? event.location ?? "", latitude: event.structuredLocation?.geoLocation?.coordinate.latitude, longitude: event.structuredLocation?.geoLocation?.coordinate.longitude, repeats: repeats, hasOtherRepeat: isOther, alerts: alerts(event, from: start, hasTime: !event.isAllDay))
    }

    /// Notifications at a place are left out. For a whole day only the number of days counts.
    nonisolated private static func alerts(_ item: EKCalendarItem, from start: Date, hasTime: Bool) -> [PlannerAlert] {
        PlannerAlert.sorted((item.alarms ?? []).filter { $0.structuredLocation == nil }.map { alarm in
            let minutes = max(0, (alarm.absoluteDate.map { start.timeIntervalSince($0) } ?? -alarm.relativeOffset) / 60)
            return PlannerAlert(rawValue: hasTime ? Int(minutes.rounded()) : Int((minutes / 1440).rounded(.up)) * 1440)
        })
    }

    /// With the start of a task, a rule for another day than that stays visible: it was put off for once.
    nonisolated private static func recurrence(_ item: EKCalendarItem, start: Date? = nil) -> (PlannerRepeat?, Bool) {
        guard let rules = item.recurrenceRules, let rule = rules.first else { return (nil, false) }
        let days = Set((rule.daysOfTheWeek ?? []).map(\.dayOfTheWeek))
        let isPlain = rules.count == 1 && rule.recurrenceEnd == nil && (rule.daysOfTheMonth ?? []).count <= 1 && (rule.daysOfTheMonth ?? []).allSatisfy { $0.intValue > 0 } && (rule.setPositions ?? []).isEmpty && (rule.weeksOfTheYear ?? []).isEmpty && (rule.daysOfTheYear ?? []).isEmpty
        guard isPlain else { return (nil, true) }
        switch rule.frequency {
        case .daily: return (.init(frequency: .daily, interval: rule.interval), false)
        case .weekly:
            if days == [.monday, .tuesday, .wednesday, .thursday, .friday], rule.interval == 1 { return (.init(frequency: .weekdays), false) }
            let numbers = days.map { ($0.rawValue + 5) % 7 + 1 }.sorted()
            return (.init(frequency: .weekly, interval: rule.interval, days: days.count > 1 || days.count == 1 && start.map { numbers != [PlannerSeries.weekday($0)] } == true ? numbers : []), false)
        case .monthly:
            let day = rule.daysOfTheMonth?.first?.intValue
            return days.isEmpty ? (.init(frequency: .monthly, interval: rule.interval, monthDay: start.flatMap { day == Calendar.current.component(.day, from: $0) ? nil : day }), false) : (nil, true)
        case .yearly: return days.isEmpty ? (.init(frequency: .yearly, interval: rule.interval), false) : (nil, true)
        @unknown default: return (nil, true)
        }
    }

    private static func rule(_ value: PlannerRepeat) -> EKRecurrenceRule {
        if value.frequency == .weekdays {
            return EKRecurrenceRule(recurrenceWith: .weekly, interval: 1, daysOfTheWeek: [.monday, .tuesday, .wednesday, .thursday, .friday].map { EKRecurrenceDayOfWeek($0) }, daysOfTheMonth: nil, monthsOfTheYear: nil, weeksOfTheYear: nil, daysOfTheYear: nil, setPositions: nil, end: nil)
        }
        if value.frequency == .weekly, !value.days.isEmpty {
            return EKRecurrenceRule(recurrenceWith: .weekly, interval: value.interval, daysOfTheWeek: value.days.compactMap { EKWeekday(rawValue: $0 % 7 + 1) }.map { EKRecurrenceDayOfWeek($0) }, daysOfTheMonth: nil, monthsOfTheYear: nil, weeksOfTheYear: nil, daysOfTheYear: nil, setPositions: nil, end: nil)
        }
        if value.frequency == .monthly, let day = value.monthDay {
            return EKRecurrenceRule(recurrenceWith: .monthly, interval: value.interval, daysOfTheWeek: nil, daysOfTheMonth: [NSNumber(value: day)], monthsOfTheYear: nil, weeksOfTheYear: nil, daysOfTheYear: nil, setPositions: nil, end: nil)
        }
        let frequency: EKRecurrenceFrequency = switch value.frequency { case .daily: .daily; case .monthly: .monthly; case .yearly: .yearly; default: .weekly }
        return EKRecurrenceRule(recurrenceWith: frequency, interval: value.interval, end: nil)
    }
}

#if DEBUG && os(macOS)
extension PlannerStore {
    /// A realistic week in memory for screenshots. Nothing of it reaches Calendar or Reminders.
    func pretend() {
        guard AppConfig.usesPreviewServer else { return }
        isPretending = true
        (taskAccess, eventAccess) = (.granted, .granted)
        func list(_ name: String, _ hex: UInt32) -> PlannerList { PlannerList(id: "sample-" + name, name: name, account: "iCloud", hex: hex, isWritable: true) }
        let study = list("Studie", 0x4C7DF0), work = list("Stage", 0x2FA97C), home = list("Privé", 0xD0559B), sport = list("Sport", 0xE2762B), shop = list("Boodschappen", 0x35A853), job = list("Werk", 0xF29D38)
        (calendars, lists) = ([study, work, home, sport], [shop, job])
        let midnight = Calendar.current.startOfDay(for: .now)
        func at(_ day: Int, _ hour: Double) -> Date { midnight.addingTimeInterval(Double(day) * 86_400 + hour * 3600) }
        func event(_ title: String, _ day: Int, _ from: Double, _ length: Double, _ list: PlannerList, _ place: String = "", weekly: Bool = false) -> PlannerItem {
            PlannerItem(id: "\(title)|\(day)", sourceID: title, kind: .event, title: title, start: at(day, from), end: at(day, from + length), hasTime: true, list: list, place: place, repeats: weekly ? .init(frequency: .weekly) : nil)
        }
        func task(_ title: String, _ day: Int?, _ hour: Double? = nil, _ priority: PlannerPriority = .none, _ list: PlannerList) -> PlannerItem {
            PlannerItem(id: title, sourceID: title, kind: .task, title: title, start: day.map { at($0, hour ?? 0) }, hasTime: hour != nil, priority: priority, list: list)
        }
        for week in [-7, 0, 7] {
            events.append(event("Teamoverleg", week, 9, 1.5, work, "Kamer 2.14", weekly: true))
            events.append(event("Lunch met Sanne", week, 12.5, 1, home, "Coffee Company"))
            events.append(event("Hoorcollege pijn", week, 15, 2, study, "Lokaal 3.12"))
            events.append(event("Eten bij oma", week, 18.5, 1.5, home))
            events.append(event("Stagebegeleiding", week + 1, 10, 1.5, work, "Amsterdam UMC"))
            events.append(event("Werkgroep statistiek", week + 1, 10.5, 1.5, study, "Lokaal 1.08"))
            events.append(event("Gym B", week + 2, 5, 1.25, sport))
            events.append(event("Tandarts", week + 2, 9.25, 0.5, home, "Kerkstraat 14"))
            events.append(event("Gym A", week - 1, 5, 1.25, sport))
            events.append(event("Hardlopen 7 km", week - 1, 18, 0.75, sport))
            events.append(event("Tentamen anatomie", week - 2, 13, 2, study, "Sporthal Zuid"))
            events.append(event("Stage", week - 3, 8.5, 8, work, "Amsterdam UMC"))
        }
        tasks = [task("Factuur telefoon betalen", -2, nil, .high, job), task("Presentatie afmaken", 0, 16.5, .high, job), task("Planten water geven", 0, nil, .none, shop), task("Boek terugbrengen", 0, nil, .low, shop), task("Melk, brood en eieren", 0, nil, .none, shop), task("Verslag inleveren", 1, 17, .medium, job), task("Cadeau kopen voor Tom", 2, nil, .medium, shop), task("Fiets laten repareren", nil, nil, .none, job)]
        isLoaded = true
        arrange()
    }
}
#endif

#if DEBUG && targetEnvironment(simulator)
extension PlannerStore {
    /// A realistic week for screenshots and tests, in a simulator only.
    func fillSample() async {
        await requestAccess()
        guard taskAccess == .granted, eventAccess == .granted else { return }
        let store = EKEventStore(), calendar = Calendar.current, names = ["Studie", "Stage", "Privé", "Boodschappen", "Werk"]
        for old in store.calendars(for: .event) + store.calendars(for: .reminder) where names.contains(old.title) { try? store.removeCalendar(old, commit: true) }
        func make(_ name: String, _ type: EKEntityType, _ color: UInt32) -> String {
            let new = EKCalendar(for: type, eventStore: store)
            new.title = name
            new.cgColor = PlatformColor(hex: color).cgColor
            new.source = (type == .event ? store.defaultCalendarForNewEvents?.source : store.defaultCalendarForNewReminders()?.source) ?? store.sources.first { $0.sourceType == .local }
            try? store.saveCalendar(new, commit: true)
            return new.calendarIdentifier
        }
        let study = make("Studie", .event, 0x4C7DF0), work = make("Stage", .event, 0x2FA97C), home = make("Privé", .event, 0xD0559B), shop = make("Boodschappen", .reminder, 0x35A853), job = make("Werk", .reminder, 0xF29D38)
        await load()
        for item in tasks { try? delete(item) }
        func at(_ day: Int, _ hour: Double) -> Date { calendar.startOfDay(for: .now).addingTimeInterval(Double(day) * 86_400 + hour * 3600) }
        func event(_ title: String, _ day: Int, _ from: Double, _ length: Double, _ list: String, _ place: String = "", _ repeats: PlannerRepeat? = nil) {
            var draft = PlannerDraft(kind: .event, title: title, start: at(day, from), hasTime: true)
            (draft.minutes, draft.listID, draft.repeats, draft.place) = (Int(length * 60), list, repeats, place.isEmpty ? nil : PlannerPlace(name: place))
            _ = try? save(draft)
        }
        func task(_ title: String, _ day: Int?, _ hour: Double? = nil, _ priority: PlannerPriority = .none, _ list: String? = nil, _ repeats: PlannerRepeat? = nil, _ notes: String = "") {
            var draft = PlannerDraft(kind: .task, title: title, start: day.map { at($0, hour ?? 0) }, hasTime: hour != nil)
            (draft.priority, draft.listID, draft.repeats, draft.notes) = (priority, list, repeats, notes)
            _ = try? save(draft)
        }
        let parts = calendar.dateComponents([.hour, .minute], from: .now)
        // One that is going on now, for the focus timer.
        event("Teamoverleg", 0, max(0, Double(parts.hour ?? 9) + (parts.minute ?? 0 >= 30 ? 0 : -0.5)), 1.5, work, "Kamer 2.14"); event("Lunch met Sanne", 0, 12.5, 1, home, "Coffee Company"); event("Hoorcollege pijn", 0, 15, 2, study, "Lokaal 3.12"); event("Eten bij oma", 0, 18.5, 1.5, home)
        event("Stagebegeleiding", 1, 10, 1.5, work, "Amsterdam UMC"); event("Werkgroep statistiek", 1, 10.5, 1.5, study, "Lokaal 1.08"); event("Tandarts", 2, 9.25, 0.5, home, "Kerkstraat 14"); event("Sportschool", 1, 19, 1.25, home, "", .init(frequency: .weekly))
        event("Tentamen anatomie", 6, 13, 2, study, "Sporthal Zuid"); event("Verjaardag Tom", 3, 20, 3, home)
        task("Factuur telefoon betalen", -2, nil, .high); task("Mail aan stagebegeleider", -1, 16)
        task("Presentatie afmaken", 0, 16.5, .high, job, nil, "Nog drie dia's over de conclusie"); task("Medicijnen", 0, 22, .none, nil, .init(frequency: .daily)); task("Planten water geven", 0); task("Boek terugbrengen", 0, nil, .low); task("Melk, brood en eieren", 0, nil, .none, shop)
        task("Verslag inleveren", 1, 17, .medium, job); task("Vuilnis buiten zetten", 5, 20, .none, nil, .init(frequency: .weekly)); task("Cadeau kopen voor Tom", 2, nil, .medium, shop); task("Fiets laten repareren", nil)
        await load()
    }
}
#endif
