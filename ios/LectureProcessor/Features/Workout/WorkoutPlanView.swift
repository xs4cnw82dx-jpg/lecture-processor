import SwiftUI

/// The running plan: where you are, and every workout that is planned. Editing, replacing and stopping it start here.
struct WorkoutPlanView: View {
    private var store: WorkoutStore { .shared }
    @State private var moving: WorkoutOccurrence?
    @State private var showsEarlier = false
    @State private var edits = false
    @State private var makesNew = false
    @State private var confirmsStop = false
    @State private var movesStart = false
    @State private var needsUpdate = false

    var body: some View {
        Group {
            if let cycle = store.cycle { plan(cycle) } else {
                EmptyState("No training plan", message: "A plan puts your routines on fixed days, for as many weeks as you want.", icon: "calendar") {
                    Button("Make a training plan") { makesNew = true }.buttonStyle(.borderedProminent)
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
        .sheet(isPresented: $movesStart) { if let cycle = store.cycle { WorkoutStartDateView(cycle: cycle) } }
    }

    private func plan(_ cycle: WorkoutCycle) -> some View {
        let weeks = Dictionary(grouping: store.occurrences, by: \.week).sorted { $0.key < $1.key }, current = store.week, isRunning = cycle.phase() == .running
        return List {
            Group {
                Section { header(cycle) }
                if weeks.contains(where: { $0.key < current }) {
                    Section { Button(showsEarlier ? "Hide earlier weeks" : "Show earlier weeks", systemImage: "clock.arrow.circlepath") { withAnimation { showsEarlier.toggle() } }.foregroundStyle(Color.brand).frame(minHeight: 32) }
                }
                ForEach(weeks.filter { showsEarlier || $0.key >= current }, id: \.key) { week, items in
                    Section {
                        ForEach(items) { item in
                            NavigationLink { WorkoutOccurrenceView(occurrenceID: item.id) } label: { WorkoutOccurrenceRow(item: item) }
                                .navigationLinkIndicatorVisibility(.hidden)
                                .swipeActions { if item.status == .planned || item.status == .skipped { WorkoutOccurrenceActions(item: item, moving: $moving) } }
                        }
                    } header: {
                        HStack {
                            Text("Week \(week)")
                            if isRunning, week == current { Text("This week") }
                            Spacer()
                            Text(WorkoutMath.phase(items.first?.phase ?? "")).foregroundStyle(Color.muted)
                        }
                        .foregroundStyle(isRunning && week == current ? Color.brand : Color.muted)
                        .font(.subheadline.weight(.semibold))
                        .textCase(nil)
                    }
                }
            }
            .listRowBackground(Color.surface)
        }
        .appBackground()
        .refreshable { await store.refresh() }
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button("Edit") { if store.can("custom_plan") { edits = true } else { needsUpdate = true } }
                Menu("Options", systemImage: "ellipsis") {
                    Button("Change start date", systemImage: "calendar") { movesStart = true }
                    Button("New training plan", systemImage: "calendar.badge.plus") { makesNew = true }
                    Button("Stop plan", systemImage: "stop.circle", role: .destructive) { if store.can("custom_plan") { confirmsStop = true } else { needsUpdate = true } }
                }
            }
        }
        .alert("Stop this plan?", isPresented: $confirmsStop) {
            Button("Stop plan", role: .destructive) { Task { do { try await store.stop(cycle); Toasts.shared.show(loc("Plan stopped")) } catch { Toasts.shared.show(error) } } }
            Button("Cancel", role: .cancel) {}
        } message: { Text("The workouts that are still planned disappear. Workouts that are done stay.") }
        .alert("The website needs an update first", isPresented: $needsUpdate) { Button("OK", role: .cancel) {} } message: { Text("Changing and stopping a plan is available after an update of the website.") }
    }

    private func header(_ cycle: WorkoutCycle) -> some View {
        let done = store.occurrences.count { !$0.optional && $0.status == .completed }, required = store.occurrences.count { !$0.optional && $0.status != .skipped }
        return VStack(alignment: .leading, spacing: 10) {
            Text(verbatim: cycle.title).font(.title2.bold()).foregroundStyle(Color.ink)
            ProgressView(value: cycle.phase() == .upcoming ? 0 : Double(min(store.week, cycle.weekCount)), total: Double(cycle.weekCount)).tint(.brand).accessibilityHidden(true)
            HStack {
                Text(verbatim: cycle.progress())
                Spacer()
                if cycle.phase() != .finished { Text("until \(WorkoutFormat.planDate(cycle.endDate))") }
            }
            .font(.subheadline.weight(.medium)).foregroundStyle(Color.ink)
            Text("\(done) of \(required) workouts done").font(.subheadline).foregroundStyle(Color.muted)
            if cycle.phase() == .upcoming { Button("Change start date", systemImage: "calendar") { movesStart = true }.font(.subheadline.weight(.medium)).foregroundStyle(Color.brand).buttonStyle(.borderless).frame(minHeight: 32) }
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
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
    }

    private func choice(_ title: LocalizedStringKey, _ detail: LocalizedStringKey, _ icon: String, isReady: Bool = true) -> some View {
        HStack(alignment: .top, spacing: 14) {
            Image(systemName: icon).font(.title2).foregroundStyle(isReady ? Color.brand : Color.muted).frame(width: 34)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.headline).foregroundStyle(isReady ? Color.ink : Color.muted)
                Text(detail).font(.subheadline).foregroundStyle(Color.muted)
                if !isReady { Text("Available after an update of the website.").font(.footnote.weight(.semibold)).foregroundStyle(Tone.warning.ink).padding(.top, 2) }
            }
            Spacer(minLength: 0)
            if isReady { WorkoutChevron().padding(.top, 4) }
        }
        .multilineTextAlignment(.leading)
        .card()
        .contentShape(.rect)
    }
}
