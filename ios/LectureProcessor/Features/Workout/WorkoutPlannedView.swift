import SwiftUI

enum WorkoutDay {
    static func relative(_ day: String) -> String {
        guard let date = Format.day(day) else { return "" }
        if Calendar.current.isDateInToday(date) { return loc("today") }
        if Calendar.current.isDateInTomorrow(date) { return loc("tomorrow") }
        return WorkoutFormat.date(day, .dateTime.weekday(.wide).day().month(.wide))
    }
}

/// One planned workout: look at the exercises, start it, or move and skip it.
struct WorkoutOccurrenceView: View {
    var occurrenceID: String
    private var store: WorkoutStore { .shared }
    @State private var moving: WorkoutOccurrence?

    var body: some View {
        if let item = store.occurrences.first(where: { $0.id == occurrenceID }) {
            Screen {
                VStack(alignment: .leading, spacing: 4) {
                    Text(item.name).font(.app(.title2).bold()).foregroundStyle(Color.ink)
                    Text("Week \(item.week) · \(WorkoutMath.phase(item.phase)) · \(WorkoutFormat.date(item.date))").font(.app(.subheadline)).foregroundStyle(Color.muted)
                    if item.status == .skipped { Badge("Skipped").padding(.top, 4) } else if item.optional { Badge("Optional").padding(.top, 4) }
                }
                WorkoutPlanList(items: item.exercises)
                WorkoutMuscleSection(load: MuscleLoad(planned: item.exercises.map { (store.name(of: $0), store.data?.exercise($0.exerciseID)?.muscle ?? $0.muscle, $0.sets) }), title: "Muscles you train")
            }
            .safeAreaInset(edge: .bottom) {
                if item.status == .completed {
                    if let session = store.history.first(where: { $0.occurrenceID == item.id }) {
                        NavigationLink { WorkoutSessionView(session: session) } label: { Text("View results") }.buttonStyle(WorkoutMainButtonStyle(isQuiet: true)).workoutBottomBar()
                    }
                } else { WorkoutStartBar(isActive: item.status == .active) { store.start(item) } }
            }
            .navigationTitle("Planned workout")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if item.status == .planned || item.status == .skipped {
                    ToolbarItem(placement: .topBarTrailing) { Menu("Options", systemImage: "ellipsis") { WorkoutOccurrenceActions(item: item, moving: $moving) }.tint(.ink) }
                }
            }
            .sheet(item: $moving) { WorkoutMoveView(item: $0) }
        } else {
            EmptyState("This workout is no longer planned", message: "The training plan changed.", icon: "calendar")
        }
    }
}

struct WorkoutOccurrenceActions: View {
    var item: WorkoutOccurrence
    @Binding var moving: WorkoutOccurrence?
    var body: some View {
        Button("Move to another day", systemImage: "calendar.badge.clock") { moving = item }.tint(.brandFill)
        Button(item.status == .skipped ? "Plan again" : "Skip this workout", systemImage: item.status == .skipped ? "arrow.uturn.backward" : "forward.end") {
            Task { do { try await WorkoutStore.shared.update(item, skipped: item.status == .planned) } catch { Toasts.shared.show(error) } }
        }
        .tint(.archiveFill)
    }
}

/// The exercises of a routine or a planned workout. A tap shows earlier results and the technique.
struct WorkoutPlanList: View {
    var items: [WorkoutPlanItem]
    private var store: WorkoutStore { .shared }

    static func target(_ item: WorkoutPlanItem, _ exercise: WorkoutExercise?) -> String {
        guard exercise?.tracking != .duration else { return loc("\(item.sets) sets") }
        let range = WorkoutStore.shared.rules.range(exercise?.tracking ?? .weightReps, min: item.repMin, max: item.repMax)
        return "\(item.sets) × \(range.lowerBound)–\(range.upperBound)"
    }

    var body: some View {
        VStack(spacing: 0) {
            ForEach(items) { item in
                let exercise = store.data?.exercise(item.exerciseID)
                NavigationLink { WorkoutExerciseHistoryView(exerciseID: item.exerciseID) } label: {
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(store.name(of: item)).font(.app(.body).weight(.medium)).foregroundStyle(Color.ink)
                            Text(detail(item, exercise)).font(.app(.footnote)).foregroundStyle(Color.muted)
                            if !item.supersetID.isEmpty { Badge("Superset", tone: .violet, icon: "link") }
                        }
                        .multilineTextAlignment(.leading)
                        Spacer(minLength: 4)
                        Text(verbatim: Self.target(item, exercise)).font(.app(.subheadline).monospacedDigit()).foregroundStyle(Color.inkSoft).fixedSize()
                        WorkoutChevron()
                    }
                    .padding(.horizontal, 16).padding(.vertical, 12).contentShape(.rect)
                }
                .buttonStyle(.plain)
                if item.id != items.last?.id { Divider().padding(.leading, 16) }
            }
        }
        .card(padding: 0)
    }

    private func detail(_ item: WorkoutPlanItem, _ exercise: WorkoutExercise?) -> String {
        var parts: [String] = []
        if exercise?.tracking != .bodyweight, exercise?.tracking != .duration, let kg = store.tip(for: item)?.kg ?? (item.startKg > 0 ? item.startKg : nil), kg > 0 { parts.append(WorkoutFormat.kg(kg)) }
        if let muscle = exercise?.muscle ?? (item.muscle.isEmpty ? nil : item.muscle), !muscle.isEmpty { parts.append(muscle) }
        parts.append(loc("rest \(WorkoutFormat.rest(item.restSeconds))"))
        return parts.joined(separator: " · ")
    }
}

struct WorkoutOccurrenceRow: View {
    var item: WorkoutOccurrence
    private var isMissed: Bool { item.status == .planned && item.date < Format.dayKey(.now) }
    var body: some View {
        HStack(spacing: 14) {
            WorkoutDateTile(day: item.date)
            VStack(alignment: .leading, spacing: 2) {
                Text(item.name).font(.app(.body).weight(.medium)).foregroundStyle(item.status == .skipped ? Color.muted : Color.ink)
                if item.status == .active, let log = WorkoutStore.shared.active { WorkoutRunningLabel(log: log) } else if item.status == .skipped { Text("Skipped") } else if isMissed { Text("Missed") } else if item.optional { Text("Optional") }
            }
            .font(.app(.footnote)).foregroundStyle(Color.muted).multilineTextAlignment(.leading)
            Spacer(minLength: 4)
            switch item.status {
            case .completed: Image(systemName: "checkmark.circle.fill").font(.app(.title3)).foregroundStyle(Tone.success.ink).accessibilityLabel("Done")
            case .active, .planned, .skipped: WorkoutChevron()
            }
        }
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }
}

/// Weekday above the day of the month, as in a calendar.
struct WorkoutDateTile: View {
    var day: String
    var body: some View {
        VStack(spacing: 1) {
            Text(WorkoutFormat.date(day, .dateTime.weekday(.abbreviated))).font(.app(.caption2).weight(.medium)).foregroundStyle(Color.muted)
            Text(WorkoutFormat.date(day, .dateTime.day())).font(.app(.title3).weight(.semibold).monospacedDigit()).foregroundStyle(Color.ink)
        }
        .frame(minWidth: 34, minHeight: 44)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(WorkoutFormat.date(day))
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
                Text(item.name).font(.app(.headline)).foregroundStyle(Color.ink)
                #if os(iOS)
                DatePicker("New date", selection: $date, displayedComponents: .date).datePickerStyle(.graphical).card(padding: 8)
                #else
                MacMonth(day: date) { date = $0 }.card(padding: 10)
                #endif
                AsyncButton("Move workout") {
                    try await WorkoutStore.shared.update(item, date: Format.dayKey(date))
                    dismiss()
                }
                .buttonStyle(.primary)
                .disabled(Format.dayKey(date) == item.date)
            }
            .navigationTitle("Move workout")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { dismiss() } } }
        }
        .presentationDetents([.large])
    }
}
