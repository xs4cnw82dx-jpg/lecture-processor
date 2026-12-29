import SwiftUI

struct WorkoutTodayView: View {
    var openLogger: () -> Void
    var showRoutines: () -> Void
    private var store: WorkoutStore { .shared }
    @State private var showsPlan = false


    private var thisWeek: [WorkoutOccurrence] { store.occurrences.filter { $0.week == store.week } }
    /// The first planned workout from today, or one that was missed this week.
    private var next: WorkoutOccurrence? {
        let today = Format.dayKey(.now)
        let planned = thisWeek.filter { $0.status == .planned }
        return planned.first { $0.date >= today } ?? planned.first
    }

    var body: some View {
        Screen(spacing: 18) {
            WorkoutSyncBanner()
            if let log = store.active { resume(log) } else if let next { nextCard(next) }
            if let cycle = store.data?.activeCycle { weekCard(cycle) } else { setup }
            if !thisWeek.isEmpty { schedule }
            quickStart
        }
        .refreshable { await store.refresh() }
        .sheet(isPresented: $showsPlan) { WorkoutPlanView() }
    }

    private func resume(_ log: WorkoutLog) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Badge(log.session.status == .paused ? "Paused" : "In progress", tone: .success, icon: log.session.status == .paused ? "pause.fill" : "record.circle")
                Spacer()
                WorkoutClock(log: log).font(.title3.weight(.semibold).monospacedDigit()).foregroundStyle(Color.ink)
            }
            Text(log.session.title).font(.title2.bold()).foregroundStyle(Color.ink)
            let done = WorkoutMath.completedSets(log.session), all = WorkoutMath.plannedSets(log.session)
            ProgressView(value: Double(min(done, all)), total: Double(max(all, 1))) { Text("\(done) of \(all) sets").font(.subheadline).foregroundStyle(Color.muted) }.tint(.brand)
            Button("Resume workout", systemImage: "play.fill", action: openLogger).buttonStyle(.primary)
        }
        .card()
    }

    private func nextCard(_ item: WorkoutOccurrence) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            NavigationLink { WorkoutOccurrenceView(occurrenceID: item.id, openLogger: openLogger) } label: {
                HStack(alignment: .top, spacing: 12) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(WorkoutDay.relative(item.date)).font(.subheadline.weight(.semibold)).foregroundStyle(Color.brand)
                        Text(item.name).font(.title2.bold()).foregroundStyle(Color.ink).multilineTextAlignment(.leading)
                        Text("\(item.exercises.count) exercises · \(item.exercises.reduce(0) { $0 + $1.sets }) sets").font(.subheadline).foregroundStyle(Color.muted)
                    }
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Color.muted).padding(.top, 6)
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            Button("Start workout", systemImage: "play.fill") { store.start(item); openLogger() }.buttonStyle(.primary)
        }
        .card()
    }

    private func weekCard(_ cycle: WorkoutCycle) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
                Text("Week \(store.week) of 10").font(.headline).foregroundStyle(Color.ink)
                Spacer()
                Text(WorkoutMath.phase(week: store.week)).font(.subheadline).foregroundStyle(Color.muted)
            }
            HStack(spacing: 4) {
                ForEach(1...10, id: \.self) { week in
                    Capsule().fill(week < store.week ? Color.brand.opacity(0.45) : week == store.week ? Color.brand : Color.line).frame(height: 6)
                }
            }
            .accessibilityHidden(true)
            let required = thisWeek.filter { !$0.optional }
            Text("\(required.count { $0.status == .completed }) of \(required.count) planned workouts done this week").font(.subheadline).foregroundStyle(Color.muted)
            Divider()
            HStack {
                NavigationLink { WorkoutCalendarView(openLogger: openLogger) } label: { Label("Training calendar", systemImage: "calendar").frame(minHeight: 44) }
                Spacer()
                Button("Manage plan") { showsPlan = true }.frame(minHeight: 44)
            }
            .font(.subheadline.weight(.semibold))
            .padding(.vertical, -8)
        }
        .card()
    }

    private var setup: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Set up your program").font(.title3.bold()).foregroundStyle(Color.ink)
            Text("Choose a start Monday and your training days to schedule the 10-week plan.").foregroundStyle(Color.muted)
            Button("Set up 10-week calendar") { showsPlan = true }.buttonStyle(.primary)
        }
        .card()
    }

    private var schedule: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle("This week")
            VStack(spacing: 0) {
                ForEach(thisWeek) { item in
                    NavigationLink { WorkoutOccurrenceView(occurrenceID: item.id, openLogger: openLogger) } label: { WorkoutOccurrenceRow(item: item).padding(.horizontal, 14).padding(.vertical, 10) }
                        .buttonStyle(.plain)
                    if item.id != thisWeek.last?.id { Divider().padding(.leading, 70) }
                }
            }
            .card(padding: 0)
        }
    }

    private var quickStart: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle("Other workouts")
            HStack(spacing: 12) {
                tile("Empty workout", store.active == nil ? "Add exercises as you go" : "Finish the open workout first", "plus") { store.startEmpty(); openLogger() }
                    .disabled(store.active != nil)
                    .opacity(store.active == nil ? 1 : 0.6)
                tile("Routines", "\(store.routines.count) saved", "list.bullet.rectangle") { showRoutines() }
            }
            .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func tile(_ title: LocalizedStringKey, _ detail: LocalizedStringKey, _ icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 10) {
                IconTile(icon: icon, size: 36)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.headline).foregroundStyle(Color.ink)
                    Text(detail).font(.footnote).foregroundStyle(Color.muted)
                }
                Spacer(minLength: 0)
            }
            .multilineTextAlignment(.leading)
            .card(padding: 14)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

enum WorkoutDay {
    static func relative(_ day: String) -> String {
        guard let date = Format.day(day) else { return "" }
        if Calendar.current.isDateInToday(date) { return loc("Today") }
        if Calendar.current.isDateInTomorrow(date) { return loc("Tomorrow") }
        let text = WorkoutFormat.date(day, .dateTime.weekday(.wide).day().month(.wide))
        return day < Format.dayKey(.now) ? loc("Planned for \(text)") : text
    }
}

struct WorkoutOccurrenceRow: View {
    var item: WorkoutOccurrence
    var body: some View {
        HStack(spacing: 12) {
            VStack(spacing: 0) {
                Text(verbatim: item.day).font(.headline)
                Text(WorkoutFormat.date(item.date, .dateTime.weekday(.abbreviated))).font(.caption2)
            }
            .foregroundStyle(item.status == .completed ? Tone.success.ink : item.status == .skipped ? Color.muted : Color.brand)
            .frame(width: 44, height: 44)
            .background(item.status == .completed ? Tone.success.soft : item.status == .skipped ? Color.surfaceSoft : Color.brandSoft, in: .rect(cornerRadius: 12))
            VStack(alignment: .leading, spacing: 2) {
                Text(item.focus.isEmpty ? item.name : item.focus).font(.body.weight(.medium)).foregroundStyle(Color.ink).multilineTextAlignment(.leading)
                HStack(spacing: 4) {
                    Text(WorkoutFormat.date(item.date, .dateTime.day().month(.abbreviated)))
                    if item.optional { Text(verbatim: "·"); Text("Optional") }
                }
                .font(.footnote).foregroundStyle(Color.muted)
            }
            Spacer(minLength: 4)
            switch item.status {
            case .completed: Image(systemName: "checkmark.circle.fill").font(.title3).foregroundStyle(Tone.success.ink).accessibilityLabel("Done")
            case .active: Badge("Open", tone: .success)
            case .skipped: Badge("Skipped")
            case .planned: Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Color.muted)
            }
        }
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }
}

/// The complete 10-week plan.
struct WorkoutCalendarView: View {
    var openLogger: () -> Void
    private var store: WorkoutStore { .shared }
    @State private var moving: WorkoutOccurrence?


    var body: some View {
        ScrollViewReader { proxy in
            List {
                Group {
                    ForEach(1...10, id: \.self) { week in
                        let items = store.occurrences.filter { $0.week == week }
                        if !items.isEmpty {
                            Section {
                                ForEach(items) { item in
                                    NavigationLink { WorkoutOccurrenceView(occurrenceID: item.id, openLogger: openLogger) } label: { WorkoutOccurrenceRow(item: item) }
                                        .navigationLinkIndicatorVisibility(.hidden)
                                        .swipeActions { actions(item) }
                                        .contextMenu { actions(item) }
                                }
                            } header: {
                                HStack {
                                    Text("Week \(week)")
                                    if week == store.week { Badge("This week", tone: .brand) }
                                    Spacer()
                                    Text(WorkoutMath.phase(week: week))
                                }
                                .textCase(nil)
                                .id(week)
                            }
                        }
                    }
                }
                .listRowBackground(Color.surface)
            }
            .appBackground()
            .onAppear { proxy.scrollTo(store.week, anchor: UnitPoint(x: 0.5, y: 0.17)) }
        }
        .overlay {
            if store.occurrences.isEmpty { EmptyState("No calendar yet", message: "Set up the 10-week plan on the Today page first.", icon: "calendar") }
        }
        .navigationTitle("Training calendar")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await store.refresh() }
        .sheet(item: $moving) { WorkoutMoveView(item: $0) }
    }

    @ViewBuilder private func actions(_ item: WorkoutOccurrence) -> some View {
        if item.status == .planned || item.status == .skipped {
            Button("Move", systemImage: "calendar.badge.clock") { moving = item }.tint(.brand)
            Button(item.status == .skipped ? "Plan again" : "Skip", systemImage: item.status == .skipped ? "arrow.uturn.backward" : "forward.end") {
                Task { do { try await store.update(item, skipped: item.status == .planned) } catch { Toasts.shared.show(error) } }
            }
            .tint(.gray)
        }
    }
}

/// Picks another day for a planned workout.
struct WorkoutMoveView: View {
    var item: WorkoutOccurrence
    @Environment(\.dismiss) private var dismiss
    @State private var date: Date

    init(item: WorkoutOccurrence) {
        self.item = item
        _date = State(initialValue: Format.day(item.date) ?? .now)
    }

    var body: some View {
        NavigationStack {
            Screen {
                Text(item.name).font(.headline).foregroundStyle(Color.ink)
                DatePicker("New date", selection: $date, displayedComponents: .date).datePickerStyle(.graphical).card(padding: 8)
                AsyncButton("Move workout") {
                    try await WorkoutStore.shared.update(item, date: Format.dayKey(date))
                    dismiss()
                }
                .buttonStyle(.primary)
                .disabled(Format.dayKey(date) == item.date)
            }
            .navigationTitle("Move workout")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        .presentationDetents([.large])
    }
}

/// One planned workout with its exercises.
struct WorkoutOccurrenceView: View {
    var occurrenceID: String
    var openLogger: () -> Void
    private var store: WorkoutStore { .shared }
    @State private var moving: WorkoutOccurrence?


    var body: some View {
        if let item = store.occurrences.first(where: { $0.id == occurrenceID }) {
            Screen {
                VStack(alignment: .leading, spacing: 6) {
                    Text(item.focus.isEmpty ? item.name : item.focus).font(.title2.bold()).foregroundStyle(Color.ink)
                    Text("Week \(item.week) · \(WorkoutMath.phase(week: item.week)) · \(WorkoutFormat.date(item.date))").font(.subheadline).foregroundStyle(Color.muted)
                    if item.optional { Badge("Optional") }
                }
                if item.status == .completed, let session = store.history.first(where: { $0.occurrenceID == item.id }) {
                    NavigationLink { WorkoutSessionView(session: session) } label: { Label("View results", systemImage: "checkmark.circle.fill") }.buttonStyle(.secondary(.success))
                }
                WorkoutPlanList(items: item.exercises)
            }
            .safeAreaInset(edge: .bottom) { startButton(item) }
            .navigationTitle("Day \(item.day)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if item.status == .planned || item.status == .skipped {
                    ToolbarItem(placement: .topBarTrailing) {
                        Menu("Options", systemImage: "ellipsis.circle") {
                            Button("Move to another day", systemImage: "calendar.badge.clock") { moving = item }
                            Button(item.status == .skipped ? "Plan again" : "Skip this workout", systemImage: item.status == .skipped ? "arrow.uturn.backward" : "forward.end") {
                                Task { do { try await store.update(item, skipped: item.status == .planned) } catch { Toasts.shared.show(error) } }
                            }
                        }
                    }
                }
            }
            .sheet(item: $moving) { WorkoutMoveView(item: $0) }
        } else {
            EmptyState("This workout is no longer planned", message: "The training plan changed.", icon: "calendar")
        }
    }

    @ViewBuilder private func startButton(_ item: WorkoutOccurrence) -> some View {
        if item.status != .completed { WorkoutStartButton(title: "Start workout", start: { store.start(item) }, openLogger: openLogger, isOpen: store.active?.session.occurrenceID == item.id) }
    }
}

/// Starts a workout, or opens the one that is already in progress.
struct WorkoutStartButton: View {
    var title: LocalizedStringKey
    var start: () -> Void
    var openLogger: () -> Void
    var isOpen = false
    private var store: WorkoutStore { .shared }


    var body: some View {
        VStack(spacing: 6) {
            if let active = store.active, !isOpen {
                Text("“\(active.session.title)” is still open.").font(.footnote).foregroundStyle(Color.muted)
            }
            Button(store.active == nil ? title : "Resume open workout", systemImage: "play.fill") {
                if store.active == nil { start() }
                openLogger()
            }
            .buttonStyle(.primary)
        }
        .frame(maxWidth: Metrics.readableWidth)
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity)
        .background(.bar)
    }
}

/// The exercises of a routine or a planned workout with last time's best set.
struct WorkoutPlanList: View {
    var items: [WorkoutPlanItem]
    private var store: WorkoutStore { .shared }

    var body: some View {
        VStack(spacing: 0) {
            ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                let exercise = store.data?.exercise(item.exerciseID)
                NavigationLink { WorkoutExerciseHistoryView(exerciseID: item.exerciseID) } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text(verbatim: "\(index + 1)").font(.subheadline.monospacedDigit()).foregroundStyle(Color.muted).frame(minWidth: 18, alignment: .leading)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(store.name(of: item)).font(.body.weight(.medium)).foregroundStyle(Color.ink)
                            Text(detail(item, exercise)).font(.footnote).foregroundStyle(Color.muted)
                            if !item.supersetID.isEmpty { Badge("Superset", tone: .violet) }
                        }
                        .multilineTextAlignment(.leading)
                        Spacer(minLength: 4)
                        if exercise?.tracking != .bodyweight, exercise?.tracking != .duration, item.startKg > 0 {
                            Text(verbatim: WorkoutFormat.kg(item.startKg)).font(.subheadline.monospacedDigit()).foregroundStyle(Color.inkSoft)
                        }
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                if index < items.count - 1 { Divider().padding(.leading, 44) }
            }
        }
        .card(padding: 0)
    }

    private func detail(_ item: WorkoutPlanItem, _ exercise: WorkoutExercise?) -> String {
        var parts = ["\(item.sets) × \(item.repMin)–\(item.repMax)"]
        if exercise?.tracking == .duration { parts = [loc("\(item.sets) sets")] }
        if let muscle = exercise?.muscle ?? (item.muscle.isEmpty ? nil : item.muscle), !muscle.isEmpty { parts.append(muscle) }
        parts.append(loc("rest \(WorkoutFormat.rest(item.restSeconds))"))
        return parts.joined(separator: " · ")
    }
}
