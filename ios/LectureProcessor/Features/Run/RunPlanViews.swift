import SwiftUI

/// What to run next, with the way to the calendar and to the whole plan.
struct RunNextCard: View {
    @State private var editing: RunPlanItem?
    @State private var showsSetup = false
    private var store: RunStore { .shared }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle("Running plan") { if store.plan != nil { NavigationLink("Whole plan") { RunPlanView() }.foregroundStyle(Color.brand) } }
            if let next = store.next() {
                VStack(alignment: .leading, spacing: 14) {
                    Button { editing = next } label: {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("Next: \(PlannerText.day(next.day))").font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.brand)
                            Text(verbatim: next.title).font(.app(.title2).bold()).foregroundStyle(Color.ink)
                            if !next.detail.isEmpty { Text(verbatim: next.detail).font(.app(.subheadline)).foregroundStyle(Color.inkSoft).fixedSize(horizontal: false, vertical: true) }
                            if !next.hint.isEmpty { Label(next.hint, systemImage: "speedometer").font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.muted) }
                        }
                        .multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("Opens it to change")
                    if store.canLogAsPlanned(next) { RunAsPlannedButton(item: next) }
                    RunCalendarButton(item: next)
                }
                .card()
            } else {
                VStack(alignment: .leading, spacing: 14) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(store.plan == nil ? "No plan yet" : "Your plan is done").font(.app(.headline)).foregroundStyle(Color.ink)
                        Text(store.races.isEmpty ? "The app plans your runs from the distance and pace you are used to, next to your strength training." : "The app plans your runs up to \(store.races.first?.name ?? ""), from the distance and pace you are used to and next to your strength training.").font(.app(.subheadline)).foregroundStyle(Color.muted)
                    }
                    Button("Make a plan", systemImage: "calendar.badge.plus") { showsSetup = true }.buttonStyle(.primary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .card()
            }
        }
        .sheet(item: $editing) { RunPlanEditor(item: $0) }
        .sheet(isPresented: $showsSetup) { RunPlanSetup() }
        .onChange(of: PlannerStore.shared.events, initial: true) { store.followCalendar() }
    }
}

/// Logs a run that went as planned in one tap. The message offers to change the numbers.
struct RunAsPlannedButton: View {
    var item: RunPlanItem
    var isSwipe = false
    var body: some View {
        if isSwipe { Button("Done", systemImage: "checkmark") { log() }.tint(.doneFill) } else { Button("Done as planned", systemImage: "checkmark") { log() }.buttonStyle(.primary) }
    }
    private func log() {
        let store = RunStore.shared
        guard let run = store.asPlanned(item) else {
            // Without a pace somebody has to say how long it took.
            RunSheetCenter.shared.editing = RunLog(date: min(.now, Calendar.current.date(bySettingHour: 12, minute: 0, second: 0, of: item.day) ?? item.day), km: item.km, seconds: 0, kind: item.kind)
            return
        }
        let saved = withAnimation(.snappy) { store.save(run) }
        Toasts.shared.show(loc("\(item.title) logged"), action: ("Change", { RunSheetCenter.shared.editing = store.run(saved.id) }))
    }
}
/// The run that is being changed from a message. The button that logged it is gone by then, so `MainTabs` shows the form.
@Observable
final class RunSheetCenter {
    static let shared = RunSheetCenter()
    var editing: RunLog?
}

/// Puts one run in Apple Calendar, or shows that it is there.
struct RunCalendarButton: View {
    var item: RunPlanItem
    var body: some View {
        if item.itemID != nil || TrainingCalendar.shared.isInCalendar("run-" + item.id) { Label("In your calendar", systemImage: "checkmark.circle.fill").font(.app(.subheadline).weight(.medium)).foregroundStyle(Tone.success.ink).frame(minHeight: 44) } else if TrainingCalendar.isHere {
            Button("Add to calendar", systemImage: "calendar.badge.plus") {
                do { try RunStore.shared.addToCalendar([item]); Toasts.shared.show(loc("Added to your calendar")) } catch { Toasts.shared.show(error) }
            }
            .buttonStyle(.secondary)
        }
    }
}

/// Every planned run by week. Each one can be changed, moved or removed.
struct RunPlanView: View {
    @State private var editing: RunPlanItem?
    @State private var showsSetup = false
    @State private var asksDelete = false
    @State private var movesStart = false
    @State private var showsCalendar = false
    @Environment(Router.self) private var router
    @ScaledMetric(relativeTo: .headline) private var dayWidth = 36.0
    private var store: RunStore { .shared }
    private let calendar: Calendar = { var calendar = Calendar(identifier: .iso8601); calendar.timeZone = .current; return calendar }()

    private var weeks: [(monday: Date, items: [RunPlanItem])] {
        Dictionary(grouping: store.planned) { calendar.dateInterval(of: .weekOfYear, for: $0.day)?.start ?? $0.day }.sorted { $0.key < $1.key }.map { ($0.key, $0.value) }
    }

    var body: some View {
        let weeks = weeks, today = calendar.startOfDay(for: .now), current = calendar.dateInterval(of: .weekOfYear, for: today)?.start ?? today
        ScrollViewReader { proxy in
            List {
                ForEach(weeks, id: \.monday) { week in
                    // Weeks without a run count too.
                    let number = (calendar.dateComponents([.weekOfYear], from: weeks[0].monday, to: week.monday).weekOfYear ?? 0) + 1
                    Section {
                        ForEach(week.items) { item in row(item, today).listRowBackground(Color.row) }
                    } header: {
                        HStack {
                            Text("Week \(number)").foregroundStyle(week.monday == current ? Color.brand : .muted)
                            Spacer()
                            Text(verbatim: RunFormat.km(week.items.reduce(0) { $0 + $1.km }, digits: 0)).monospacedDigit()
                        }
                        .textCase(nil)
                        .id(week.monday)
                    }
                }
            }
            .appBackground()
            .onAppear { if weeks.first?.monday != current { proxy.scrollTo(current, anchor: .top) } }
        }
        .overlay { if weeks.isEmpty { EmptyState("No plan yet", message: "Make a plan, or add runs yourself with the plus.", icon: "figure.run") { Button("Make a plan") { showsSetup = true }.buttonStyle(.primaryCompact) } } }
        .onChange(of: PlannerStore.shared.events, initial: true) { store.followCalendar() }
        .navigationTitle("Running plan")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { Button("Add run to plan", systemImage: "plus") { editing = RunPlanItem(day: today, kind: .easy, km: 8) }.tint(.ink) }
            ToolbarItem(placement: .topBarTrailing) {
                Menu("More", systemImage: "ellipsis") {
                    let open = store.coming
                    if TrainingCalendar.isHere { Button("In my calendar", systemImage: "calendar.badge.clock") { showsCalendar = true } }
                    if TrainingCalendar.isHere, !TrainingCalendar.shared.isOn, open.contains(where: { $0.itemID == nil }) { Button("Put all in my calendar", systemImage: "calendar.badge.plus") { addAll(open) } }
                    if TrainingCalendar.isHere, !TrainingCalendar.shared.isOn, open.contains(where: { $0.itemID != nil }) { Button("Take out of my calendar", systemImage: "calendar.badge.minus") { store.removeFromCalendar(open); Toasts.shared.show(loc("Removed from your calendar")) } }
                    Button("Change with Claude or ChatGPT", systemImage: "sparkles") { AssistantDesk.shared.start(.runPlan, router: router) }
                    if !open.isEmpty { Button("Change start date", systemImage: "calendar") { movesStart = true } }
                    Button("Make again", systemImage: "arrow.clockwise") { showsSetup = true }
                    Button("Delete plan", systemImage: "trash", role: .destructive) { asksDelete = true }
                }.tint(.ink)
            }
        }
        .sheet(item: $editing) { RunPlanEditor(item: $0) }
        .sheet(isPresented: $showsSetup) { RunPlanSetup() }
        .sheet(isPresented: $movesStart) { RunStartDateView { showsSetup = true } }
        .trainingCalendarSheet($showsCalendar)
        .alert("Delete the running plan?", isPresented: $asksDelete) {
            Button("Delete", role: .destructive) { store.deletePlan() }
            Button("Cancel", role: .cancel) {}
        } message: { Text("Runs that are still to come also disappear from your calendar. The runs you did stay.") }
    }

    private func row(_ item: RunPlanItem, _ today: Date) -> some View {
        let isDone = item.runID != nil, isMissed = !isDone && item.day < today
        return Button { editing = item } label: {
            HStack(alignment: .top, spacing: 12) {
                VStack(spacing: 1) {
                    Text(verbatim: item.day.formatted(.dateTime.weekday(.abbreviated).locale(AppLanguage.current))).font(.app(.caption).weight(.medium)).foregroundStyle(Color.muted)
                    Text(verbatim: "\(Calendar.current.component(.day, from: item.day))").font(.app(.headline).monospacedDigit()).foregroundStyle(item.day == today ? Color.brand : isMissed ? .muted : .ink)
                }
                .frame(width: dayWidth)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: item.title).font(.app(.body).weight(.medium)).foregroundStyle(isMissed ? Color.muted : .ink)
                    if !item.detail.isEmpty { Text(verbatim: item.detail).font(.app(.footnote)).foregroundStyle(Color.muted) }
                    if !item.hint.isEmpty { Text(verbatim: item.hint).font(.app(.footnote).weight(.medium).monospacedDigit()).foregroundStyle(Color.muted) }
                }
                Spacer(minLength: 0)
                if isDone { Image(systemName: "checkmark.circle.fill").foregroundStyle(Tone.success.ink).accessibilityLabel("Done") } else if item.kind == .race { Image(systemName: "flag.checkered").foregroundStyle(Color.brand) } else if item.itemID != nil { Image(systemName: "calendar").foregroundStyle(Color.muted).accessibilityLabel("In your calendar") }
            }
            .multilineTextAlignment(.leading).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .rowActions {
            if store.canLogAsPlanned(item) { RunAsPlannedButton(item: item, isSwipe: true) }
            if !isDone, item.itemID == nil, TrainingCalendar.isHere { Button("Calendar", systemImage: "calendar.badge.plus") { addAll([item]) }.tint(.brandFill) }
        } trailing: {
            Button("Remove", systemImage: "trash", role: .destructive) { Self.remove(item) }.tint(.deleteFill)
        }
    }
    /// Takes a run out of the plan, with a way back.
    static func remove(_ item: RunPlanItem) {
        RunStore.shared.remove(item)
        Toasts.shared.show(loc("Taken out of your plan"), action: ("Undo", { RunStore.shared.putBack(item) }))
    }

    private func addAll(_ items: [RunPlanItem]) {
        do { let count = try store.addToCalendar(items); Toasts.shared.show(count == 1 ? loc("Added to your calendar") : loc("\(count) runs added to your calendar")) } catch { Toasts.shared.show(error) }
    }
}

/// One planned run between the strength workouts of the training plan.
struct RunInPlanRow: View {
    var item: RunPlanItem
    var body: some View {
        let isDone = item.runID != nil, isMissed = !isDone && item.day < Calendar.current.startOfDay(for: .now)
        HStack(spacing: 14) {
            WorkoutDateTile(day: Format.dayKey(item.day))
            VStack(alignment: .leading, spacing: 2) {
                Label { Text(verbatim: item.title) } icon: { Image(systemName: item.kind == .race ? "flag.checkered" : "figure.run").foregroundStyle(Color.brand) }.labelStyle(WorkoutRestLabelStyle())
                    .font(.app(.body).weight(.medium)).foregroundStyle(Color.ink)
                let detail = isMissed ? loc("Missed") : [item.detail, item.hint].filter { !$0.isEmpty }.joined(separator: " · ")
                if !detail.isEmpty { Text(verbatim: detail).font(.app(.footnote)).foregroundStyle(Color.muted).lineLimit(2) }
            }
            .multilineTextAlignment(.leading)
            Spacer(minLength: 4)
            if isDone { Image(systemName: "checkmark.circle.fill").font(.app(.title3)).foregroundStyle(Tone.success.ink).accessibilityLabel("Done") } else { RowChevron() }
        }
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }
}

/// Changes one planned run.
struct RunPlanEditor: View {
    @State var item: RunPlanItem
    @State private var km = ""
    @State private var from = ""
    @State private var to = ""
    @State private var inCalendar = false
    @State private var original: [String]?
    @State private var asksToLeave = false
    @Environment(\.dismiss) private var dismiss
    private var store: RunStore { .shared }
    private var isNew: Bool { !store.planned.contains { $0.id == item.id } }
    private var distance: Double { WorkoutFormat.parse(km) ?? 0 }
    private var filled: [String] { [Format.dayKey(item.day), item.kind.rawValue, "\(item.clock ?? -1)", item.detail, km, from, to, "\(inCalendar)"] }
    private var isChanged: Bool { original.map { $0 != filled } ?? false }

    init(item: RunPlanItem) { _item = State(initialValue: item) }

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    Section {
                        DatePicker("Day", selection: $item.day, displayedComponents: .date)
                        Picker("Kind of run", selection: $item.kind) { ForEach(RunKind.allCases) { Text($0.name).tag($0) } }
                        LabeledContent("Distance (km)") { TextField("8", text: $km).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                        if item.kind == .race {
                            Toggle("I know the start time", isOn: Binding(get: { item.clock != nil }, set: { item.clock = $0 ? 10 * 60 : nil }))
                            if let clock = item.clock {
                                DatePicker("Start time", selection: Binding(get: { Calendar.current.date(bySettingHour: clock / 60, minute: clock % 60, second: 0, of: .now) ?? .now }, set: { let parts = Calendar.current.dateComponents([.hour, .minute], from: $0); item.clock = (parts.hour ?? 0) * 60 + (parts.minute ?? 0) }), displayedComponents: .hourAndMinute)
                            }
                        }
                    }
                    Section("Pace per km") {
                        LabeledContent("From") { TextField("5:40", text: $from).keyboardType(.numbersAndPunctuation).multilineTextAlignment(.trailing) }
                        LabeledContent("To") { TextField("Optional", text: $to).keyboardType(.numbersAndPunctuation).multilineTextAlignment(.trailing) }
                    }
                    Section("What to do") { TextField("For example 2 km easy, 5 km faster", text: $item.detail, axis: .vertical).lineLimit(2...6) }
                    if item.runID == nil, TrainingCalendar.isHere { Section { Toggle("In my calendar", isOn: $inCalendar) } footer: { if let plan = store.plan { if let clock = store.clock(of: item, in: plan) { Text("At \(TrainingReminders.clock(clock)). You can move it in the calendar.") } else { Text("As a whole day, until you fill in the start time.") } } } }
                    if !isNew { Section { DeleteButton("Remove from plan") { dismiss(); RunPlanView.remove(saved) } } }
                }
                .listRowBackground(Color.row)
            }
            .appBackground()
            .navigationTitle(isNew ? "New run" : "Planned run")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { if isChanged { asksToLeave = true } else { dismiss() } } }
                ToolbarItem(placement: .confirmationAction) { ConfirmButton("Save") { save() }.disabled(distance <= 0) }
            }
            .asksToDiscard($asksToLeave, isChanged: isChanged) { dismiss() }
            .onAppear {
                guard original == nil else { return }
                km = item.km.formatted(.number.grouping(.never).precision(.fractionLength(0...1)).locale(AppLanguage.current))
                from = item.paceFrom.map { RunFormat.pace(Double($0)) } ?? ""
                to = item.paceTo.map { RunFormat.pace(Double($0)) } ?? ""
                // With the switch on a new run goes there by itself.
                inCalendar = TrainingCalendar.isHere && (item.itemID != nil || isNew && TrainingCalendar.shared.isOn)
                original = filled
            }
        }
    }

    /// As it is in the plan, without what was typed here.
    private var saved: RunPlanItem { store.planned.first { $0.id == item.id } ?? item }

    private func save() {
        let isNew = isNew
        func pace(_ text: String) -> Int? { let value = RunForm.seconds(text); return (120...1200).contains(value) ? value : nil }
        item.day = Calendar.current.startOfDay(for: item.day)
        item.km = distance
        if item.kind != .race { item.clock = nil }
        (item.paceFrom, item.paceTo) = (pace(from), pace(to))
        if !inCalendar, item.itemID != nil { store.removeFromCalendar([item]); item.itemID = nil }
        store.put(item)
        if !inCalendar, isNew, TrainingCalendar.shared.isOn { TrainingCalendar.shared.leaveOut(["run-" + item.id]) }
        if inCalendar, item.itemID == nil { do { try store.addToCalendar([item]) } catch { Toasts.shared.show(error) } }
        dismiss()
    }
}

/// How often and on which days, and then the plan is there.
struct RunPlanSetup: View {
    /// The race to start with. Without it the first one coming up.
    var from: RunRace?
    init(race: RunRace? = nil) { from = race }

    @AppStorage("runPlanDays") private var savedDays = "2,4,7"
    @AppStorage("runPlanLong") private var longDay = 7
    @State private var days: Set<Int> = []
    @State private var raceID = ""
    @State private var weeks = 8
    @State private var weeklyKm = 0
    @State private var start = Calendar.current.startOfDay(for: .now)
    @State private var time = Calendar.current.date(bySettingHour: 8, minute: 0, second: 0, of: .now) ?? .now
    @State private var inCalendar = false
    @State private var newRace: RunRaceDraft?
    @State private var asksToReplace = false
    @Environment(\.dismiss) private var dismiss
    @Environment(Router.self) private var router
    private var store: RunStore { .shared }

    private var race: RunRace? { store.race(raceID) }
    private var items: [RunPlanItem] {
        RunPlanner.plan(race: race, others: store.races, runs: store.runs, wishes: .init(weekdays: days, longDay: days.contains(longDay) ? longDay : days.max() ?? 7, legDays: Self.legDays, weeklyKm: Double(weeklyKm)), maxHeartRate: store.maxHeartRate, start: start, weeks: weeks)
    }
    /// Weekdays with leg exercises in the strength plan of the coming week.
    static var legDays: Set<Int> {
        let today = Format.dayKey(.now), end = Format.dayKey(Date.now.addingTimeInterval(7 * 86_400)), workouts = WorkoutStore.shared
        return Set(workouts.occurrences.filter { $0.date >= today && $0.date < end && $0.status == .planned }.compactMap { workout in
            let isLegs = workout.exercises.contains { item in ["quad", "ham", "glute", "leg", "been"].contains { (workouts.data?.exercise(item.exerciseID)?.muscle ?? item.muscle).lowercased().contains($0) } }
            return isLegs ? Format.day(workout.date).map { (Calendar.current.component(.weekday, from: $0) + 5) % 7 + 1 } : nil
        })
    }

    var body: some View {
        let items = items, first = items.filter { $0.day < (items.first?.day ?? start).addingTimeInterval(7 * 86_400) }
        NavigationStack {
            Form {
                Group {
                    Section {
                        Picker("Goal", selection: $raceID) {
                            Text("No race").tag("")
                            ForEach(store.races) { Text(verbatim: $0.name).tag($0.id) }
                        }
                        if race == nil { Stepper(value: $weeks, in: 2...26) { LabeledContent("Length") { Text("\(weeks) weeks").monospacedDigit() } } }
                        DatePicker("Start date", selection: $start, in: Calendar.current.startOfDay(for: .now)...(race.map { max($0.date, .now) } ?? .distantFuture), displayedComponents: .date)
                        Button("Add race", systemImage: "flag.checkered") { newRace = RunRaceDraft() }
                    }
                    Section {
                        HStack(spacing: 6) {
                            ForEach(1...7, id: \.self) { day in
                                let isOn = days.contains(day)
                                Button { if isOn { if days.count > 1 { days.remove(day) } } else { days.insert(day) } } label: { Text(verbatim: name(day, short: true)).font(.app(.subheadline).weight(.semibold)).foregroundStyle(isOn ? .white : Color.inkSoft).frame(maxWidth: .infinity, minHeight: 44).background(isOn ? Color.brandFill : .surfaceSoft, in: .rect(cornerRadius: 12)) }
                                    .buttonStyle(.plain).accessibilityLabel(name(day)).accessibilityAddTraits(isOn ? .isSelected : [])
                            }
                        }
                        Picker("Long run", selection: $longDay) { ForEach(days.sorted(), id: \.self) { Text(verbatim: name($0)).tag($0) } }
                    } header: { Text("Days you run") } footer: { if !Self.legDays.isEmpty { Text("Hard runs avoid the day after your leg training.") } }
                    Section {
                        Stepper(value: $weeklyKm, in: 0...160, step: 5) { LabeledContent("You run now per week") { Text(verbatim: "\(weeklyKm) km").monospacedDigit() } }
                    } footer: { if let remark = RunPlanner.remark(items, race: race) { Text(verbatim: remark) } else { Text("The plan starts here and grows step by step, with an easier week every fourth week.") } }
                    if TrainingCalendar.isHere {
                        Section {
                            // With the switch on they go there anyway.
                            if !TrainingCalendar.shared.isOn { Toggle("Put them in my calendar", isOn: $inCalendar) }
                            if inCalendar { DatePicker("Time", selection: $time, displayedComponents: .hourAndMinute) }
                        }
                    }
                    Section("First week") {
                        ForEach(first) { item in
                            VStack(alignment: .leading, spacing: 2) { Text(verbatim: "\(PlannerText.day(item.day)) · \(item.title)").foregroundStyle(Color.ink); Text(verbatim: [item.detail, item.hint].filter { !$0.isEmpty }.joined(separator: " · ")).font(.app(.footnote)).foregroundStyle(Color.muted) }
                        }
                        if first.isEmpty { Text("Nothing left this week.").foregroundStyle(Color.muted) }
                    }
                }
                .listRowBackground(Color.row)
            }
            .appBackground()
            .navigationTitle("Running plan")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Make plan") { if store.coming.isEmpty { make(items) } else { asksToReplace = true } }.tint(.brandFill).disabled(items.isEmpty) }
            }
            .alert("Replace the runs that are still to come?", isPresented: $asksToReplace) {
                Button("Replace \(store.coming.count) runs", role: .destructive) { make(items) }
                Button("Cancel", role: .cancel) {}
            } message: { Text("Runs you did stay. What you changed in the plan yourself is lost.") }
            .sheet(item: $newRace) { RunRaceEditor(draft: $0) }
            .onAppear {
                guard days.isEmpty else { return }
                days = Set(savedDays.split(separator: ",").compactMap { Int($0) })
                if days.isEmpty { days = [2, 4, 7] }
                raceID = (from ?? store.planRace ?? store.races.first)?.id ?? ""
                inCalendar = TrainingCalendar.isHere && (TrainingCalendar.shared.isOn || store.isInCalendar())
                weeklyKm = Int((RunPlanner.usual(store.runs) / 5).rounded()) * 5
                if let clock = store.clock(of: RunPlanItem(day: .now, kind: .easy, km: 1)) { time = Calendar.current.date(bySettingHour: clock / 60, minute: clock % 60, second: 0, of: .now) ?? time }
                if let next = store.coming.first?.day { start = next }
            }
            .onChange(of: store.races) { old, new in if new.count > old.count, let added = new.first(where: { race in !old.contains { $0.id == race.id } }) { raceID = added.id } }
            .onChange(of: raceID) { if let race { start = min(start, max(race.date, Calendar.current.startOfDay(for: .now))) } }
            .onChange(of: days) { if !days.contains(longDay) { longDay = days.max() ?? 7 } }
        }
    }

    private func name(_ day: Int, short: Bool = false) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = AppLanguage.current
        let names = short ? calendar.veryShortStandaloneWeekdaySymbols : calendar.standaloneWeekdaySymbols
        return names[day % 7].capitalizedFirst
    }
    private func make(_ items: [RunPlanItem]) {
        savedDays = days.sorted().map(String.init).joined(separator: ",")
        let clock = Calendar.current.dateComponents([.hour, .minute], from: time)
        store.setPlan(items, raceID: raceID.isEmpty ? nil : raceID, hour: clock.hour, minute: clock.minute)
        // The time that was chosen here is also the one for notifications. A time for the weekend alone stays.
        if inCalendar, let hour = clock.hour {
            let reminders = TrainingReminders.shared, chosen = hour * 60 + (clock.minute ?? 0)
            if reminders.knowsTimes, reminders.settings.run != chosen { (reminders.settings.run, reminders.settings.runWeekend) = (chosen, reminders.settings.run == reminders.settings.runWeekend ? chosen : reminders.settings.runWeekend) }
        }
        if inCalendar, !TrainingCalendar.shared.isOn { do { try store.addToCalendar(store.coming) } catch { Toasts.shared.show(error) } }
        dismiss()
        Toasts.shared.show(loc("Your running plan is ready"))
    }
}
