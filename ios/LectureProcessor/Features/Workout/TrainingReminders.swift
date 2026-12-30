import SwiftUI
import UserNotifications

/// Notifications before workouts and runs, made on this device from the plans.
@Observable
final class TrainingReminders {
    static let shared = TrainingReminders()

    nonisolated struct Settings: Codable, Equatable {
        var isOn = false
        var forGym = true
        var forRuns = true
        /// Minutes after midnight.
        var gym = 17 * 60 + 30
        var gymWeekend = 10 * 60
        var run = 8 * 60
        var runWeekend = 10 * 60
        /// Minutes before a run and before a workout.
        var lead = 60
        var gymLead = 60
        /// The evening before a hard or a long run, and before a workout.
        var eveningBefore = true
        var gymEvening = true
        var evening = 20 * 60 + 30

        init() {}
        /// What a version before this one did not know keeps its usual value.
        init(from decoder: any Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            func read<Value: Decodable>(_ key: CodingKeys, _ usual: Value) throws -> Value { try values.decodeIfPresent(Value.self, forKey: key) ?? usual }
            let usual = Settings()
            isOn = try read(.isOn, usual.isOn); forGym = try read(.forGym, usual.forGym); forRuns = try read(.forRuns, usual.forRuns)
            gym = try read(.gym, usual.gym); gymWeekend = try read(.gymWeekend, usual.gymWeekend); run = try read(.run, usual.run); runWeekend = try read(.runWeekend, usual.runWeekend)
            lead = try read(.lead, usual.lead); gymLead = try read(.gymLead, lead)
            eveningBefore = try read(.eveningBefore, usual.eveningBefore); gymEvening = try read(.gymEvening, usual.gymEvening); evening = try read(.evening, usual.evening)
        }
        func gym(on day: Date) -> Int { Calendar.current.isDateInWeekend(day) ? gymWeekend : gym }
        /// A race has its own time, and nobody knows it until it is filled in.
        func start(of run: RunPlanItem) -> Int? { run.clock ?? (run.kind == .race ? nil : Calendar.current.isDateInWeekend(run.day) ? runWeekend : self.run) }
    }
    /// Whether the times are the user's own, and not only the ones the app begins with.
    var knowsTimes: Bool { settings.isOn || settings != Settings() }
    /// "05:00", for lists.
    func gymTime(on day: Date) -> String? { knowsTimes ? Self.clock(settings.gym(on: day)) : nil }
    func runTime(_ run: RunPlanItem) -> String? { run.clock.map(Self.clock) ?? (knowsTimes ? settings.start(of: run).map(Self.clock) : nil) }
    nonisolated static func clock(_ minutes: Int) -> String { String(format: "%02d:%02d", minutes / 60, minutes % 60) }

    /// One notification, before it is given to iOS.
    nonisolated struct Item: Equatable { var id: String; var date: Date; var title: String; var body: String }

    private static let key = "trainingReminders", prefix = "training-"
    /// iOS keeps 64 for the whole app, and the study plan and timers need some as well.
    private static let limit = 24
    var settings: Settings = UserDefaults.standard.data(forKey: TrainingReminders.key).flatMap { try? JSONDecoder().decode(Settings.self, from: $0) } ?? Settings() {
        didSet {
            guard settings != oldValue else { return }
            UserDefaults.standard.set(try? JSONEncoder().encode(settings), forKey: Self.key)
            update()
        }
    }
    @ObservationIgnored private var work: Task<Void, Never>?

    /// Asks for permission when needed. Returns false when iOS does not allow notifications.
    @discardableResult
    func turnOn() async -> Bool {
        #if DEBUG
        // An unanswered question would cover every app on a shared simulator.
        if UserDefaults.standard.bool(forKey: "LPAutoSignIn") { settings.isOn = true; return true }
        #endif
        guard (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])) ?? false else { return false }
        settings.isOn = true
        return true
    }

    /// Replaces what is waiting by what the plans say now. Several changes in a row cost one update.
    func update() {
        work?.cancel()
        work = Task {
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled else { return }
            let items = settings.isOn && AppSession.shared.isAdmin ? Self.items(settings, workouts: WorkoutStore.shared.occurrences, runs: RunStore.shared.coming) : [], center = UNUserNotificationCenter.current()
            let waiting = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(Self.prefix) }
            guard !Task.isCancelled else { return }
            center.removePendingNotificationRequests(withIdentifiers: waiting)
            for item in items.prefix(Self.limit) where !Task.isCancelled {
                let content = UNMutableNotificationContent()
                (content.title, content.body, content.sound, content.userInfo) = (item.title, item.body, .default, ["tab": "training"])
                let parts = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: item.date)
                try? await center.add(UNNotificationRequest(identifier: Self.prefix + item.id, content: content, trigger: UNCalendarNotificationTrigger(dateMatching: parts, repeats: false)))
            }
        }
    }

    /// The first ones that are still ahead, in order. A run that is in the calendar is left out: the calendar warns for it.
    nonisolated static func items(_ settings: Settings, workouts: [WorkoutOccurrence], runs: [RunPlanItem], now: Date = .now) -> [Item] {
        let calendar = Calendar.current, end = now.addingTimeInterval(21 * 86_400)
        func moment(_ day: Date, _ minutes: Int) -> Date? { calendar.date(bySettingHour: minutes / 60, minute: minutes % 60, second: 0, of: day) }
        var items: [Item] = [], evenings: [Date: [(title: String, body: String)]] = [:]
        if settings.forGym {
            for workout in workouts where workout.status == .planned {
                guard let day = Format.day(workout.date).map(calendar.startOfDay), day < end else { continue }
                let minutes = settings.gym(on: day), title = loc("\(workout.name) at \(clock(minutes))"), names = workout.exercises.prefix(3).map(\.name).filter { !$0.isEmpty }.joined(separator: ", ")
                if let start = moment(day, minutes) { items.append(Item(id: "gym-" + workout.id, date: start.addingTimeInterval(-Double(settings.gymLead) * 60), title: title, body: names)) }
                if settings.gymEvening { evenings[day, default: []].append((title, names)) }
            }
        }
        if settings.forRuns {
            for run in runs where run.runID == nil && run.day < end {
                let minutes = settings.start(of: run), title = minutes.map { loc("\(run.title) at \(clock($0))") } ?? run.title
                if run.itemID == nil, let start = minutes.flatMap({ moment(run.day, $0) }) {
                    items.append(Item(id: "run-" + run.id, date: start.addingTimeInterval(-Double(settings.lead) * 60), title: title, body: [run.hint, run.detail].filter { !$0.isEmpty }.joined(separator: ". ")))
                }
                if settings.eveningBefore, [.tempo, .interval, .long, .race].contains(run.kind) { evenings[calendar.startOfDay(for: run.day), default: []].append((title, run.detail)) }
            }
        }
        // One notification for all of tomorrow.
        for (day, plans) in evenings {
            guard let before = calendar.date(byAdding: .day, value: -1, to: day), let date = moment(before, settings.evening) else { continue }
            items.append(Item(id: "eve-" + Format.dayKey(day), date: date, title: loc("Tomorrow: \(plans.map(\.title).joined(separator: ", "))"), body: plans.count == 1 ? plans[0].body : plans.last?.body ?? ""))
        }
        return items.filter { $0.date > now }.sorted { ($0.date, $0.id) < ($1.date, $1.id) }
    }
}

struct TrainingRemindersView: View {
    @State private var reminders = TrainingReminders.shared
    @State private var isRefused = false

    var body: some View {
        Form {
            Group {
                Section {
                    Toggle("Notifications for training", isOn: Binding(get: { reminders.settings.isOn }, set: { isOn in
                        if isOn { Task { isRefused = !(await reminders.turnOn()) } } else { reminders.settings.isOn = false }
                    }))
                } footer: { if isRefused { Text("Notifications are turned off for this app. Turn them on in the Settings app of your iPhone.").foregroundStyle(Tone.danger.ink) } }
                if reminders.settings.isOn {
                    Section("Gym") {
                        Toggle("Before a workout", isOn: $reminders.settings.forGym)
                        if reminders.settings.forGym {
                            time("On weekdays at", $reminders.settings.gym)
                            time("On weekends at", $reminders.settings.gymWeekend)
                            lead($reminders.settings.gymLead)
                            Toggle("Also the evening before", isOn: $reminders.settings.gymEvening)
                        }
                    }
                    Section {
                        Toggle("Before a run", isOn: $reminders.settings.forRuns)
                        if reminders.settings.forRuns {
                            time("On weekdays at", $reminders.settings.run)
                            time("On weekends at", $reminders.settings.runWeekend)
                            lead($reminders.settings.lead)
                            Toggle("The evening before a hard or long run", isOn: $reminders.settings.eveningBefore)
                        }
                    } header: { Text("Running") } footer: { Text("A run that you put in your calendar gets the notification of the calendar instead.") }
                    if reminders.settings.forGym && reminders.settings.gymEvening || reminders.settings.forRuns && reminders.settings.eveningBefore {
                        Section { time("Evening at", $reminders.settings.evening) } footer: { Text("One notification for everything you do the next day.") }
                    }
                }
            }
            .listRowBackground(Color.surface)
        }
        .appBackground()
        .navigationTitle("Notifications")
        .navigationBarTitleDisplayMode(.inline)
        .animation(.snappy, value: reminders.settings)
    }

    private func lead(_ minutes: Binding<Int>) -> some View {
        Picker("How long before", selection: minutes) { ForEach([0, 15, 30, 60, 90, 120], id: \.self) { Text(verbatim: PlannerAlert(rawValue: $0).name).tag($0) } }
    }
    private func time(_ title: LocalizedStringKey, _ minutes: Binding<Int>) -> some View {
        DatePicker(title, selection: Binding(get: { Calendar.current.date(bySettingHour: minutes.wrappedValue / 60, minute: minutes.wrappedValue % 60, second: 0, of: .now) ?? .now }, set: { date in
            let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
            minutes.wrappedValue = (parts.hour ?? 0) * 60 + (parts.minute ?? 0)
        }), displayedComponents: .hourAndMinute)
    }
}
