import SwiftUI

/// Everything that is not needed for training itself: the plan, exercises, body weight, sharing and settings.
struct WorkoutManageView: View {
    private var store: WorkoutStore { .shared }
    @State private var showsSettings = false
    @State private var confirmsRestore = false
    @State private var savesOptionalDay = false

    var body: some View {
        let profile = store.data?.profile
        List {
            Group {
                Section("Plan and routines") {
                    NavigationLink { WorkoutPlanView() } label: { row("Training plan", "calendar", store.cycle?.progress() ?? loc("None")) }
                    NavigationLink { RunPlanView() } label: { row("Running plan", "figure.run", RunStore.shared.plan == nil ? loc("None") : loc("\(RunStore.shared.coming.count) to go")) }
                    if let cycle = store.cycle, cycle.plan == nil {
                        Toggle(isOn: Binding(get: { profile?.optionalDay ?? true }, set: setOptionalDay)) {
                            label("Optional fourth workout", "plus.circle")
                        }
                        .disabled(savesOptionalDay)
                    }
                    NavigationLink { WorkoutStartTestsView() } label: {
                        let done = profile?.startTests.count { $0.reps != nil } ?? 0
                        row("Start tests", "scalemass", done > 0 ? "\(done)" : "")
                    }
                    Button { confirmsRestore = true } label: { row("Restore original routines", "arrow.counterclockwise", nil) }
                }
                Section("Exercises and body") {
                    NavigationLink { WorkoutExerciseLibrary() } label: { row("Exercises", "dumbbell", "\(store.exercises.count)") }
                    NavigationLink { WorkoutBodyWeightView() } label: { row("Body weight", "figure", profile.map { WorkoutFormat.kg($0.bodyweightKg) } ?? "") }
                }
                Section("App") {
                    if TrainingCalendar.isHere { NavigationLink { TrainingCalendarView() } label: { row("Calendar", "calendar.badge.plus", TrainingCalendar.shared.isOn ? loc("On") : loc("Off")) } }
                    NavigationLink { TrainingRemindersView() } label: { row("Notifications", "bell", TrainingReminders.shared.settings.isOn ? loc("On") : loc("Off")) }
                    Button { showsSettings = true } label: { row("Logging and rest timer", "timer", nil, opens: true) }
                    NavigationLink { StravaView() } label: { row("Strava", "arrow.up.right.square", StravaStore.shared.needsConnection ? loc("Connect again") : StravaStore.shared.isConnected ? loc("On") : loc("Off")) }
                    NavigationLink { WorkoutSharesView() } label: { row("Shared links", "link", "\(store.data?.shares.count { !$0.revoked } ?? 0)") }
                }
            }
            .listRowBackground(Color.row)
        }
        .buttonStyle(.plain)
        .environment(\.defaultMinListRowHeight, 52)
        .appBackground()
        .navigationTitle("Manage training")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $showsSettings) { WorkoutSettingsView() }
        .alert("Restore the original routines?", isPresented: $confirmsRestore) {
            Button("Restore routines", role: .destructive) {
                Task { do { let count = try await store.restoreOriginalPlan(); Toasts.shared.show(loc("Built-in routines are back. Planned workouts changed: \(count)")) } catch { Toasts.shared.show(error) } }
            }
            Button("Cancel", role: .cancel) {}
        } message: { Text("Deleted built-in routines come back, and your changes to them are lost. Planned workouts that use them change too.") }
    }

    private func label(_ title: LocalizedStringKey, _ icon: String) -> some View {
        HStack(spacing: 14) {
            Image(systemName: icon).font(.app(.title3)).foregroundStyle(Color.muted).frame(width: 28)
            Text(title).foregroundStyle(Color.ink)
        }
    }
    private func row(_ title: LocalizedStringKey, _ icon: String, _ value: String?, opens: Bool = false) -> some View {
        HStack {
            label(title, icon)
            Spacer(minLength: 8)
            if let value { Text(verbatim: value).foregroundStyle(Color.muted).monospacedDigit() }
            // Rows that open a sheet look the same as rows that open a page.
            if opens { RowChevron() }
        }
        .contentShape(.rect)
    }

    private func setOptionalDay(_ on: Bool) {
        savesOptionalDay = true
        Task {
            do { try await store.saveProfile(["optional_day_enabled": .bool(on)]) } catch { Toasts.shared.show(error) }
            savesOptionalDay = false
        }
    }
}

/// Body weight over time. It counts in the volume of pull-ups and push-ups.
struct WorkoutBodyWeightView: View {
    private var store: WorkoutStore { .shared }
    @State private var logsWeight = false

    var body: some View {
        let weights = store.data?.weights ?? []
        Screen(spacing: 20) {
            if weights.isEmpty { EmptyState("No body weight yet", message: "It counts in the volume of exercises such as pull-ups.", icon: "figure") } else {
                WorkoutTrendChart(points: weights.map { WorkoutTrendPoint(date: $0.date, value: $0.kg) }, label: loc("Body weight")).card()
                VStack(spacing: 0) {
                    ForEach(weights.suffix(30).reversed()) { weight in
                        HStack {
                            Text(WorkoutFormat.date(weight.date)).foregroundStyle(Color.inkSoft)
                            Spacer()
                            Text(verbatim: WorkoutFormat.kg(weight.kg)).fontWeight(.semibold).foregroundStyle(Color.ink)
                        }
                        .monospacedDigit().padding(.horizontal, 16).frame(minHeight: 48)
                        .accessibilityElement(children: .combine)
                        if weight.id != weights.suffix(30).first?.id { Divider().padding(.leading, 16) }
                    }
                }
                .card(padding: 0)
            }
        }
        .safeAreaInset(edge: .bottom) { Button("Add weight", systemImage: "plus") { logsWeight = true }.buttonStyle(WorkoutMainButtonStyle()).workoutBottomBar() }
        .navigationTitle("Body weight")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $logsWeight) { WorkoutWeightView() }
    }
}

/// Logs body weight. Works without a connection.
struct WorkoutWeightView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var date = Date.now
    @State private var kg = WorkoutStore.shared.data?.profile.bodyweightKg ?? 70

    var body: some View {
        NavigationStack {
            Screen {
                WorkoutStepper(value: WorkoutFormat.number(kg), caption: Text("kg"), name: "kg", decimal: true) { up in kg = min(max(((kg + (up ? 0.1 : -0.1)) * 10).rounded() / 10, 20), 400) } onType: { kg = $0 }
                DatePicker("Date", selection: $date, in: ...Date.now, displayedComponents: .date).frame(minHeight: 44).card(padding: 12)
                Button("Save weight") {
                    WorkoutStore.shared.logWeight(kg, on: Format.dayKey(date))
                    Toasts.shared.show(loc("Weight saved"))
                    dismiss()
                }
                .buttonStyle(.primary)
                .disabled(!(20...400).contains(kg))
            }
            .navigationTitle("Body weight")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { dismiss() } } }
        }
        .presentationDetents([.medium])
    }
}
