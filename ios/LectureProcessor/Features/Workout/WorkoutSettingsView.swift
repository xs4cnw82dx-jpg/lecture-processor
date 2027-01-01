import SwiftUI

struct WorkoutSettingsView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var draft: WorkoutSettings
    @State private var handle: Double
    @State private var saved: [JSONValue]
    @State private var rules = WorkoutStore.shared.rules
    @State private var confirmsClose = false
    @State private var notificationsRefused = false
    private var store: WorkoutStore { .shared }

    init() {
        let profile = WorkoutStore.shared.data?.profile ?? WorkoutProfile(.null)
        _draft = State(initialValue: profile.settings)
        _handle = State(initialValue: profile.handleKg)
        _saved = State(initialValue: [profile.settings.json, .number(profile.handleKg)])
    }

    private var isChanged: Bool { saved != [draft.json, .number(handle)] || rules != store.rules }

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    Section("Logging") {
                        Toggle(isOn: $draft.rpe) { label("Log reps in reserve (RIR)", "How many reps you had left. The app estimates it, and you can correct it.") }
                        Picker("Previous results", selection: $draft.previousScope) {
                            Text("Same routine").tag("same_routine")
                            Text("Any workout").tag("any_workout")
                        }
                        Toggle(isOn: $draft.supersetScrolling) { label("Alternate supersets", "Continue with the paired exercise after a set") }
                        Toggle(isOn: $draft.warmupsInStatistics) { label("Count warm-up sets", "In totals and statistics") }
                        Toggle(isOn: $draft.recordAlerts) { label("Show personal records", "After finishing a workout") }
                        Toggle(isOn: $draft.keepAwake) { label("Keep the screen on", "While a workout is open on screen") }
                    }
                    Section {
                        Toggle(isOn: $rules.followsRoutine.inverted) { label("Same reps for every exercise", "Otherwise the reps of the routine count") }
                        if !rules.followsRoutine {
                            Stepper(value: $rules.repMin, in: 1...30) { LabeledContent("Start at") { Text("\(rules.repMin) reps").monospacedDigit() } }
                                .onChange(of: rules.repMin) { _, value in rules.repMax = max(rules.repMax, value) }
                            Stepper(value: $rules.repMax, in: rules.repMin...50) { LabeledContent("More weight at") { Text("\(rules.repMax) reps").monospacedDigit() } }
                        }
                        Toggle(isOn: $rules.extends) { label("More reps before a big step", "When you would drop below the minimum with your next weight") }
                        Toggle(isOn: $rules.fillsIn) { label("Fill in the goal", "Otherwise the result of last time is filled in") }
                    } header: { Text("Getting stronger") } footer: { Text("Reps go up first. When every set reaches the top, the weight goes up.") }
                    Section {
                        Picker("Default rest", selection: $draft.defaultRest) { ForEach(WorkoutRestOptions.including(draft.defaultRest), id: \.self) { Text(WorkoutFormat.rest($0)).tag($0) } }
                        Picker("Rest after a warm-up set", selection: Binding(get: { rules.warmupRest ?? WorkoutRules.usualWarmupRest }, set: { rules.warmupRest = $0 })) {
                            ForEach([30, 45, 60, 90, 120], id: \.self) { Text(WorkoutFormat.rest($0)).tag($0) }
                            Text("As after other sets").tag(0)
                        }
                        Toggle(isOn: $draft.restNotifications) { label("Notification after rest", "Also when the phone is locked") }
                        Toggle("Sound", isOn: $draft.timerSound)
                        if draft.timerSound {
                            HStack {
                                Image(systemName: "speaker.fill").foregroundStyle(Color.muted)
                                Slider(value: $draft.timerVolume, in: 0...1, step: 0.05) { Text("Volume") } onEditingChanged: { editing in if !editing { WorkoutRestTimer.shared.playSound(volume: draft.timerVolume) } }
                                Image(systemName: "speaker.wave.3.fill").foregroundStyle(Color.muted)
                            }
                        }
                    } header: { Text("Rest timer") } footer: { if notificationsRefused { Text("Notifications are turned off for this app. Turn them on in the Settings app of your iPhone.").foregroundStyle(Tone.danger.ink) } else { Text("The default is used for exercises you add yourself.") } }
                    Section {
                        ForEach(draft.warmupSteps.indices, id: \.self) { index in
                            HStack(spacing: 16) {
                                Text(verbatim: "\(index + 1)").foregroundStyle(Color.muted).monospacedDigit()
                                Stepper(value: $draft.warmupSteps[index].percent, in: 5...100, step: 5) { Text(verbatim: "\(draft.warmupSteps[index].percent)%").monospacedDigit() }
                                Stepper(value: $draft.warmupSteps[index].reps, in: 1...50) { Text(verbatim: "\(draft.warmupSteps[index].reps)×").monospacedDigit() }
                            }
                            .accessibilityElement(children: .contain)
                            .macMenu { if draft.warmupSteps.count > 1 { Button("Delete", systemImage: "trash", role: .destructive) { draft.warmupSteps.remove(at: index) } } }
                        }
                        .onDelete { if draft.warmupSteps.count > $0.count { draft.warmupSteps.remove(atOffsets: $0) } }
                        if draft.warmupSteps.count < 6 { Button("Add step", systemImage: "plus") { draft.warmupSteps.append(WorkoutWarmupStep(percent: min((draft.warmupSteps.last?.percent ?? 30) + 10, 100), reps: 3)) } }
                    } header: { Text("Warm-up sets") } footer: { Text("Percentage of the first working weight, and reps. Weights are rounded down to your equipment.") }
                    Section("Equipment") { WorkoutNumberRow(title: "Dumbbell handle (kg)", value: $handle, range: 0...10) }
                }
                .listRowBackground(Color.row)
            }
            .appBackground()
            .navigationTitle("Logging and rest timer")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CloseButton(isChanged ? "Cancel" : "Close") { if isChanged { confirmsClose = true } else { dismiss() } } }
                ToolbarItem(placement: .confirmationAction) { if isChanged { AsyncConfirmButton("Save") { try await save() } } }
            }
            .onChange(of: draft.restNotifications) { _, on in
                guard on else { notificationsRefused = false; return }
                Task {
                    guard await !WorkoutRestTimer.allowNotifications() else { return }
                    draft.restNotifications = false
                    notificationsRefused = true
                }
            }
            .alert("Leave without saving?", isPresented: $confirmsClose) { Button("Discard changes", role: .destructive) { dismiss() }; Button("Cancel", role: .cancel) {} }
        }
        .interactiveDismissDisabled(isChanged)
        .overlay { ToastOverlay() }
    }

    private func save() async throws {
        store.rules = rules
        if saved != [draft.json, .number(handle)] { try await store.saveProfile(["handle_weight_kg": .number(handle), "settings": draft.json]) }
        saved = [draft.json, .number(handle)]
        Toasts.shared.show(loc("Settings saved"))
        dismiss()
    }

    private func label(_ title: LocalizedStringKey, _ detail: LocalizedStringKey) -> some View {
        VStack(alignment: .leading, spacing: 2) { Text(title); Text(detail).font(.app(.footnote)).foregroundStyle(Color.muted) }
    }
}

/// Public links that were created, with a way to stop them.
struct WorkoutSharesView: View {
    private var store: WorkoutStore { .shared }
    @State private var revoking: WorkoutShare?

    var body: some View {
        let shares = (store.data?.shares ?? []).filter { !$0.revoked }.sorted { $0.createdAt > $1.createdAt }
        List {
            Group {
                ForEach(shares) { share in
                    VStack(alignment: .leading, spacing: 6) {
                        Text(name(share)).font(.app(.body).weight(.medium)).foregroundStyle(Color.ink)
                        Text("\(share.kind == "routine" ? loc("Routine") : loc("Workout")) · \(WorkoutFormat.date(share.createdAt))").font(.app(.footnote)).foregroundStyle(Color.muted)
                        HStack(spacing: 20) {
                            ShareLink(item: share.url) { Text("Share").workoutHitArea() }
                            Button { Platform.copy(share.url); Toasts.shared.show(loc("Link copied")) } label: { Text("Copy link").workoutHitArea() }
                            Spacer()
                            Button(role: .destructive) { revoking = share } label: { Text("Revoke").workoutHitArea() }.foregroundStyle(Tone.danger.ink)
                        }
                        .font(.app(.subheadline).weight(.medium)).buttonStyle(.borderless)
                    }
                }
            }
            .listRowBackground(Color.row)
        }
        .appBackground()
        .overlay { if shares.isEmpty { EmptyState("No shared links", message: "Links to routines and workouts you share appear here.", icon: "link") } }
        .navigationTitle("Shared links")
        .navigationBarTitleDisplayMode(.inline)
        .alert("Revoke this link?", isPresented: Binding(get: { revoking != nil }, set: { if !$0 { revoking = nil } }), presenting: revoking) { share in
            Button("Revoke link", role: .destructive) { Task { do { try await store.revoke(share); Toasts.shared.show(loc("Link revoked")) } catch { Toasts.shared.show(error) } } }
            Button("Cancel", role: .cancel) {}
        } message: { _ in Text("People who have this link lose access at once.") }
    }

    private func name(_ share: WorkoutShare) -> String {
        let found = share.kind == "routine" ? store.data?.routines.first { $0.id == share.sourceID }?.name : store.history.first { $0.id == share.sourceID }?.title
        return found ?? (share.kind == "routine" ? loc("Routine") : loc("Workout"))
    }
}

private extension Binding where Value == Bool {
    var inverted: Binding<Bool> { Binding(get: { !wrappedValue }, set: { wrappedValue = !$0 }) }
}
