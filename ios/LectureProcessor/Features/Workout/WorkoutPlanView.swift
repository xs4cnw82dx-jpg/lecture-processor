import SwiftUI

/// The current plan: where you are, and every workout and run that is planned. Editing, replacing and stopping it start here.
struct WorkoutPlanView: View {
    private var store: WorkoutStore { .shared }
    @State private var moving: WorkoutOccurrence?
    @State private var showsEarlier = false
    @State private var edits = false
    @State private var makesNew = false
    @State private var confirmsStop = false
    @State private var movesStart = false
    @State private var needsUpdate = false
    @State private var editing: RunPlanItem?
    @State private var showsCalendar = false

    var body: some View {
        Group {
            if let cycle = store.cycle { plan(cycle) } else {
                EmptyState("No training plan", message: "A plan puts your routines on fixed days, for as many weeks as you want.", icon: "calendar") {
                    Button("Make a training plan") { makesNew = true }.buttonStyle(.primaryCompact)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.canvas)
        .navigationTitle("Training plan")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $makesNew) { WorkoutNewPlanView() }
        .sheet(isPresented: $edits) {
            if let cycle = store.cycle { NavigationStack { WorkoutPlanEditor(plan: .current(cycle, store.occurrences, week: store.week), cycle: cycle) { edits = false } } }
        }
        .sheet(item: $moving) { WorkoutMoveView(item: $0) }
        .sheet(item: $editing) { RunPlanEditor(item: $0) }
        .trainingCalendarSheet($showsCalendar)
        .onChange(of: PlannerStore.shared.events, initial: true) { RunStore.shared.followCalendar() }
        .sheet(isPresented: $movesStart) { if let cycle = store.cycle { WorkoutStartDateView(cycle: cycle) } }
    }

    /// One day of the plan: a strength workout or a run.
    enum Item: Identifiable {
        case workout(WorkoutOccurrence), run(RunPlanItem)
        var id: String { switch self { case .workout(let item): item.id; case .run(let item): "run-" + item.id } }
        var day: String { switch self { case .workout(let item): item.date; case .run(let item): Format.dayKey(item.day) } }
    }
    /// Workouts and runs by week of the plan. Runs before it starts are in week 0.
    static func weeks(_ occurrences: [WorkoutOccurrence], _ runs: [RunPlanItem], start: String) -> [(week: Int, items: [Item])] {
        guard let first = Format.day(start) else { return [] }
        let calendar = Calendar(identifier: .gregorian)
        func week(_ day: Date) -> Int { max(0, Int((Double(calendar.dateComponents([.day], from: first, to: day).day ?? 0) / 7).rounded(.down)) + 1) }
        let all = occurrences.map { ($0.week, Item.workout($0)) } + runs.map { (week($0.day), Item.run($0)) }
        return Dictionary(grouping: all, by: \.0).sorted { $0.key < $1.key }.map { ($0.key, $0.value.map(\.1).sorted { ($0.day, $0.id) < ($1.day, $1.id) }) }
    }

    private func plan(_ cycle: WorkoutCycle) -> some View {
        let isRunning = cycle.phase() == .running, current = cycle.phase() == .upcoming ? 0 : store.week
        let weeks = Self.weeks(store.occurrences, RunStore.shared.planned, start: cycle.startMonday)
        return List {
            Group {
                Section { header(cycle) }
                if weeks.contains(where: { $0.week < current }) {
                    Section { Button(showsEarlier ? "Hide earlier weeks" : "Show earlier weeks", systemImage: "clock.arrow.circlepath") { withAnimation { showsEarlier.toggle() } }.foregroundStyle(Color.brand).frame(minHeight: 32) }
                }
                ForEach(weeks.filter { showsEarlier || $0.week >= current }, id: \.week) { week, items in
                    Section {
                        ForEach(items) { item in
                            switch item {
                            case .workout(let item):
                                NavigationLink { WorkoutOccurrenceView(occurrenceID: item.id) } label: { WorkoutOccurrenceRow(item: item) }
                                    .navigationLinkIndicatorVisibility(.hidden)
                                    .rowActions { if item.status == .planned || item.status == .skipped { WorkoutOccurrenceActions(item: item, moving: $moving) } }
                            case .run(let item):
                                Button { editing = item } label: { RunInPlanRow(item: item) }.buttonStyle(.plain)
                            }
                        }
                    } header: {
                        HStack {
                            if week == 0 { Text("Before the plan") } else { Text("Week \(week)") }
                            if isRunning, week == current { Text("This week") }
                            Spacer()
                            Text(verbatim: summary(items)).foregroundStyle(Color.muted).monospacedDigit()
                        }
                        .foregroundStyle(isRunning && week == current ? Color.brand : Color.muted)
                        .font(.app(.subheadline).weight(.semibold))
                        .textCase(nil)
                    }
                }
            }
            .listRowBackground(Color.row)
        }
        .appBackground()
        .reloads { await store.refresh() }
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button("Edit") { if store.can("custom_plan") { edits = true } else { needsUpdate = true } }.tint(.ink)
                Menu("Options", systemImage: "ellipsis") {
                    if TrainingCalendar.isHere { Button("In my calendar", systemImage: "calendar.badge.plus") { showsCalendar = true } }
                    Button("Change start date", systemImage: "calendar") { movesStart = true }
                    Button("New training plan", systemImage: "calendar.badge.plus") { makesNew = true }
                    Button("Stop plan", systemImage: "stop.circle", role: .destructive) { if store.can("custom_plan") { confirmsStop = true } else { needsUpdate = true } }
                }.tint(.ink)
            }
        }
        .alert("Stop this plan?", isPresented: $confirmsStop) {
            Button("Stop plan", role: .destructive) { Task { do { try await store.stop(cycle); Toasts.shared.show(loc("Plan stopped")) } catch { Toasts.shared.show(error) } } }
            Button("Cancel", role: .cancel) {}
        } message: { Text("The workouts that are still planned disappear. Workouts that are done stay.") }
        .alert("The website needs an update first", isPresented: $needsUpdate) { Button("OK", role: .cancel) {} } message: { Text("Changing and stopping a plan is available after an update of the website.") }
    }

    /// "Building up · 24 km"
    private func summary(_ items: [Item]) -> String {
        let phase = items.lazy.compactMap { if case .workout(let item) = $0 { item.phase } else { nil } }.first.map { WorkoutMath.phase($0) } ?? ""
        let km = items.reduce(0) { if case .run(let item) = $1 { $0 + item.km } else { $0 } }
        return [phase, km > 0 ? RunFormat.km(km, digits: 0) : ""].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    private func header(_ cycle: WorkoutCycle) -> some View {
        let done = store.occurrences.count { !$0.optional && $0.status == .completed }, required = store.occurrences.count { !$0.optional && $0.status != .skipped }
        let runs = RunStore.shared.planned
        return VStack(alignment: .leading, spacing: 10) {
            Text(verbatim: cycle.title).font(.app(.title2).bold()).foregroundStyle(Color.ink)
            ProgressView(value: cycle.phase() == .upcoming ? 0 : Double(min(store.week, cycle.weekCount)), total: Double(cycle.weekCount)).tint(.brand).accessibilityHidden(true)
            HStack {
                Text(verbatim: cycle.progress())
                Spacer()
                if cycle.phase() != .finished { Text("until \(WorkoutFormat.planDate(cycle.endDate))") }
            }
            .font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.ink)
            Text("\(done) of \(required) workouts done").font(.app(.subheadline)).foregroundStyle(Color.muted)
            if !runs.isEmpty { Text("\(runs.count { $0.runID != nil }) of \(runs.count) runs done").font(.app(.subheadline)).foregroundStyle(Color.muted) }
            if cycle.phase() == .upcoming { Button("Change start date", systemImage: "calendar") { movesStart = true }.font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.brand).buttonStyle(.borderless).frame(minHeight: 32) }
        }
        .padding(.vertical, 6)
    }
}

extension WorkoutCycle {
    /// The website calls the built-in plan "10-week cycle" with a date.
    var title: String { plan?.name ?? loc("Full body, 10 weeks") }
}

/// Which plan to begin with: your own, or the built-in one as it is or as a starting point.
struct WorkoutNewPlanView: View {
    @Environment(\.dismiss) private var dismiss
    private var store: WorkoutStore { .shared }

    var body: some View {
        let isReady = store.can("custom_plan"), template = WorkoutPlan.builtIn(store.routines, days: store.data?.profile.trainingDays ?? [:])
        NavigationStack {
            Screen(spacing: 12) {
                NavigationLink { WorkoutPlanEditor(plan: WorkoutPlan()) { dismiss() } } label: { choice("Your own plan", "Choose the weeks, the days and the routine of each day.", "square.and.pencil", isReady: isReady) }.disabled(!isReady)
                NavigationLink { WorkoutBuiltInPlanView { dismiss() } } label: { choice("Full body, 10 weeks", "Three workouts a week and an optional fourth. From week 6 with other exercises.", "calendar") }
                if !template.days.isEmpty {
                    NavigationLink { WorkoutPlanEditor(plan: template) { dismiss() } } label: { choice("Adapt the full body plan", "Begin with its four workouts and change what you want.", "slider.horizontal.3", isReady: isReady) }.disabled(!isReady)
                }
            }
            .buttonStyle(WorkoutPressStyle())
            .navigationTitle("New training plan")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { dismiss() } } }
        }
    }

    private func choice(_ title: LocalizedStringKey, _ detail: LocalizedStringKey, _ icon: String, isReady: Bool = true) -> some View {
        HStack(alignment: .top, spacing: 14) {
            Image(systemName: icon).font(.app(.title2)).foregroundStyle(isReady ? Color.brand : Color.muted).frame(width: 34)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.app(.headline)).foregroundStyle(isReady ? Color.ink : Color.muted)
                Text(detail).font(.app(.subheadline)).foregroundStyle(Color.muted)
                if !isReady { Text("Available after an update of the website.").font(.app(.footnote).weight(.semibold)).foregroundStyle(Tone.warning.ink).padding(.top, 2) }
            }
            Spacer(minLength: 0)
            if isReady { WorkoutChevron().padding(.top, 4) }
        }
        .multilineTextAlignment(.leading)
        .card()
        .contentShape(.rect)
    }
}
