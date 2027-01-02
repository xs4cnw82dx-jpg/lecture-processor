import SwiftUI

/// Everything for today in one list: what is late, the day in order, and study and training.
struct TodayView: View {
    @State private var store = PlannerStore.shared
    @State private var showsDone = false
    @State private var showsSettings = false
    /// The first items appear at once; later changes move.
    @State private var isSettled = false
    @State private var home = HomeModel.shared
    @Environment(Router.self) private var router
    @Environment(AppSession.self) private var session
    @Environment(JobCenter.self) private var jobs
    private var plan: PlanStore { .shared }
    private var workouts: WorkoutStore { .shared }
    /// In a wide window studying, training and the month stand next to the list.
    @State private var isWide = false

    var body: some View {
        // Redraws every minute, so what has passed steps back.
        TimelineView(.everyMinute) { context in
            let now = max(context.date, .now)
            #if os(iOS)
            list(now)
            #else
            HStack(spacing: 0) {
                list(now).frame(maxWidth: 760)
                if isWide { TodaySide(now: now) { extraRows }.frame(width: 340) }
            }
            .frame(maxWidth: .infinity)
            .onGeometryChange(for: Bool.self) { $0.size.width >= 820 } action: { isWide = $0 }
            #endif
        }
            .background(Color.canvas)
            .navigationTitle("Today")
            .toolbar {
                #if os(macOS)
                PlannerAddItems()
                #endif
                ToolbarItem(placement: .assistant) { Button("Assistant", systemImage: "sparkles") { router.openAssistant(from: .today) }.tint(.brand) }
                ToolbarItem(placement: .topBarTrailing) { Button("Focus timer", systemImage: "timer") { router.openFocus() }.tint(.ink) }
                ToolbarItem(placement: .topBarTrailing) {
                    Menu("More", systemImage: "ellipsis") {
                        Button(showsDone ? "Hide completed" : "Show completed", systemImage: showsDone ? "eye.slash" : "checkmark.circle") { withAnimation { showsDone.toggle() } }
                        Button("Calendars and lists", systemImage: "slider.horizontal.3") { showsSettings = true }
                    }
                    .tint(.ink)
                }
            }
            .overlay(alignment: .bottomTrailing) { if store.hasAnyAccess, !Platform.isMac { PlannerAddButtons() } }
            .sheet(isPresented: $showsSettings) { PlannerSettingsView() }
            .reloads { await reload() }
            .task(id: jobs.finishedCount) { await load() }
            // Tasks and appointments follow by themselves; see `PlannerStore`.
            .onReturn { await home.returned() }
    }

    private func load() async {
        async let items: Void = store.open()
        async let study: Void = home.open(finished: jobs.finishedCount)
        async let sessions: Void = plan.open()
        async let training: Void = openWorkouts()
        await items
        isSettled = true
        _ = await (study, sessions, training)
    }
    /// Who pulls down wants to know what it is now, also when it was read a moment ago.
    private func reload() async {
        async let items: Void = store.load()
        async let study: Void = home.load()
        async let sessions: Void = plan.update()
        async let training: Void = refreshWorkouts()
        _ = await (items, study, sessions, training)
    }
    private func refreshWorkouts() async { if session.isAdmin, workouts.data != nil { await workouts.refresh() } else { await openWorkouts() } }
    private func openWorkouts() async {
        guard session.isAdmin, workouts.data == nil, let uid = AuthStore.shared.account?.uid else { return }
        workouts.isSignedIn = { AuthStore.shared.account?.uid == $0 }
        await workouts.open(uid: uid)
    }

    private func list(_ now: Date) -> some View {
        let late = store.overdue(at: now), items = store.listed(on: now), timed = items.filter(\.hasTime), rest = items.filter { !$0.hasTime }
        let passed = timed.filter { ($0.end ?? $0.start ?? now) <= now && $0.kind == .event }, ahead = timed.filter { !passed.contains($0) }
        return List {
            Group {
                summary(items, late, now)
                if !store.hasAnyAccess || store.taskAccess != .granted || store.eventAccess != .granted { PlannerAccessCard().listRowSeparator(.hidden) }
                if !late.isEmpty {
                    Section {
                        ForEach(late) { row($0, showsDay: true, now) }
                    } header: { heading("Overdue", color: PlannerPriority.high.color) { Button("All to today") { withAnimation { PlannerActions.move(late, to: now) } } } }
                }
                Section {
                    // All-day appointments, then the clock, then tasks without a time.
                    ForEach(rest.filter { $0.kind == .event }) { row($0, now) }
                    ForEach(passed) { row($0, now) }
                    if !passed.isEmpty, !ahead.isEmpty { nowLine(now) }
                    ForEach(ahead) { row($0, now) }
                    ForEach(rest.filter { $0.kind == .task }) { row($0, now) }
                    if items.isEmpty, store.isLoaded, store.hasAnyAccess { empty(late.isEmpty) }
                } header: { if !late.isEmpty, !items.isEmpty { heading("Today") } }
                if !isWide, hasExtras { Section { extraRows } header: { heading("Study and training") } }
                if showsDone, !store.doneTasks.isEmpty {
                    Section { ForEach(store.doneTasks) { done($0) } } header: { heading("Completed") }
                }
                // Room for the round buttons.
                if !Platform.isMac { Color.clear.frame(height: 72).listRowSeparator(.hidden) }
            }
            .listRowBackground(Color.canvas)
            .listRowInsets(EdgeInsets(top: Platform.isMac ? 7 : 10, leading: 8, bottom: Platform.isMac ? 7 : 10, trailing: 16))
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .environment(\.defaultMinListRowHeight, 1)
        .animation(isSettled ? .smooth(duration: 0.3) : nil, value: items)
    }

    private func summary(_ items: [PlannerItem], _ late: [PlannerItem], _ now: Date) -> some View {
        let events = items.count { $0.kind == .event }, tasks = items.count { $0.kind == .task } + late.count
        var parts = [now.formatted(.dateTime.weekday(.wide).day().month(.wide).locale(AppLanguage.current)).capitalizedFirst]
        if events > 0 { parts.append(events == 1 ? loc("1 appointment") : loc("\(events) appointments")) }
        if tasks > 0 { parts.append(tasks == 1 ? loc("1 task") : loc("\(tasks) tasks")) }
        return Text(verbatim: parts.joined(separator: " · ")).font(.app(.subheadline)).foregroundStyle(Color.muted).listRowSeparator(.hidden).padding(.leading, 8)
    }

    private func heading<Trailing: View>(_ title: LocalizedStringKey, color: Color = .ink, @ViewBuilder trailing: () -> Trailing = { EmptyView() }) -> some View {
        HStack { Text(title).font(.app(.headline)).foregroundStyle(color); Spacer(); trailing().font(.app(.subheadline).weight(.semibold)) }
            .textCase(nil).frame(maxWidth: .infinity, minHeight: 32).padding(.horizontal, 16).padding(.top, 10).background(Color.canvas).listRowInsets(EdgeInsets())
    }

    private func nowLine(_ now: Date) -> some View {
        HStack(spacing: 8) {
            Text(verbatim: PlannerText.time(now)).font(.app(.caption2).weight(.bold).monospacedDigit())
            Rectangle().frame(height: 1.5)
        }
        .foregroundStyle(PlannerPriority.high.color)
        .listRowSeparator(.hidden)
        .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
        .accessibilityHidden(true)
    }

    private func empty(_ isFree: Bool) -> some View {
        VStack(spacing: 6) {
            Text(isFree ? "Nothing planned today" : "Nothing else today").font(.app(.headline)).foregroundStyle(Color.ink)
            Text("Add something with the plus, or say it with the button next to it.").font(.app(.subheadline)).foregroundStyle(Color.muted).multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity).padding(.vertical, 28).padding(.horizontal, 24).listRowSeparator(.hidden)
    }

    private func row(_ item: PlannerItem, showsDay: Bool = false, _ now: Date) -> some View {
        // A planned workout or run opens the training. Holding it gives the menu to change it.
        PlannerRow(item: item, showsDay: showsDay, now: now, onOpen: item.training.map { training in { router.show(.training, training.hasPrefix("run-") ? .runPlan : nil) } })
            .swipeActions(edge: .leading) { if item.kind == .task { Button("Complete task", systemImage: "checkmark") { withAnimation { PlannerActions.complete(item) } }.tint(.doneFill) } }
            .swipeActions(edge: .trailing) {
                if item.list.isWritable, item.kind == .task || !item.isRepeating {
                    Button("Tomorrow", systemImage: "sun.max") { withAnimation { PlannerActions.move([item], to: Calendar.current.date(byAdding: .day, value: 1, to: now) ?? now) } }.tint(.laterFill)
                    if PlannerSeries.canUndoDelete(item) { Button("Delete", systemImage: "trash") { withAnimation { PlannerActions.delete(item) } }.tint(.deleteFill) }
                }
            }
    }
    private func done(_ item: PlannerItem) -> some View {
        HStack(spacing: 2) {
            Button("Open again", systemImage: "checkmark.circle.fill") { withAnimation { do { try store.setDone(item, false) } catch { Toasts.shared.show(error) } } }.labelStyle(.iconOnly).font(.app(.title3)).foregroundStyle(Color.muted).buttonStyle(AreaButtonStyle(width: 44, height: Platform.isMac ? 36 : 44))
            Text(verbatim: item.title).strikethrough().foregroundStyle(Color.muted).lineLimit(2)
        }
        .buttonStyle(.plain)
    }

    // MARK: Study and training

    private var sessions: [PlanSession] { plan.sessions(on: StudyProgressStore.shared.today).filter { !$0.packID.isEmpty && $0.status != .skipped } }
    private var training: [WorkoutOccurrence] { session.isAdmin ? workouts.occurrences.filter { $0.date == Format.dayKey(.now) && $0.status != .skipped && ($0.status == .completed || !TrainingCalendar.shared.isListed("gym-" + $0.id)) } : [] }
    /// What is in the calendar is already in the list.
    private var runs: [RunPlanItem] { session.isAdmin ? RunStore.shared.planned(on: .now).filter { $0.runID != nil || !store.isListed($0.itemID, on: .now) } : [] }
    private var hasExtras: Bool { !sessions.isEmpty || (home.today?.reviewCount ?? 0) > 0 || !training.isEmpty || !runs.isEmpty || workouts.active != nil }

    @ViewBuilder private var extraRows: some View {
                let today = home.today
                // Cards that no session of today takes: the others are in its row.
                if let work = today, work.reviewCount > 0 {
                    PlannerExtraRow(icon: "rectangle.on.rectangle.angled", tone: .violet, title: loc("Review \(StudyText.cards(work.reviewCount))"), detail: work.reviews.prefix(3).map(\.title).joined(separator: ", ")) { router.show(.study, .study(home.otherReview)) }
                }
                ForEach(sessions) { item in
                    let isDone = today?.item(item.id)?.isDone ?? (item.status == .completed)
                    PlannerExtraRow(icon: "graduationcap.fill", tone: .brand, title: item.title, detail: "\(item.time) · \(StudyText.work(item))", isDone: isDone) { router.show(.study, .study(PlanStore.request(item))) }
                        .disabled(isDone)
                }
                if let log = workouts.active {
                    PlannerExtraRow(icon: "figure.strengthtraining.traditional", tone: .success, title: log.session.title, detail: loc("In progress")) { router.show(.training); workouts.showsLogger = true }
                } else {
                    ForEach(training) { item in
                        PlannerExtraRow(icon: "figure.strengthtraining.traditional", tone: .success, title: item.name, detail: [TrainingReminders.shared.gymTime(on: .now) ?? "", loc("\(item.exercises.count) exercises")].filter { !$0.isEmpty }.joined(separator: " · "), isDone: item.status == .completed) { router.show(.training) }
                    }
                }
                ForEach(runs) { item in
                    PlannerExtraRow(icon: "figure.run", tone: .success, title: item.title, detail: [TrainingReminders.shared.runTime(item) ?? "", item.detail, item.hint].filter { !$0.isEmpty }.joined(separator: " · "), isDone: item.runID != nil) { router.show(.training, .runs) }
                }
    }
}
