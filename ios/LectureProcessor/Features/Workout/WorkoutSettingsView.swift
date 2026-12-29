import SwiftUI

struct WorkoutSettingsView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var draft: WorkoutSettings
    @State private var handle: Double
    @State private var optionalDay: Bool
    @State private var saved: [JSONValue]
    @State private var confirmsClose = false
    @State private var confirmsRestore = false
    @State private var showsPlan = false
    @State private var notificationsRefused = false
    private var store: WorkoutStore { .shared }

    init() {
        let profile = WorkoutStore.shared.data?.profile ?? WorkoutProfile(.null)
        _draft = State(initialValue: profile.settings)
        _handle = State(initialValue: profile.handleKg)
        _optionalDay = State(initialValue: profile.optionalDay)
        _saved = State(initialValue: [profile.settings.json, .number(profile.handleKg), .bool(profile.optionalDay)])
    }

    private var isChanged: Bool { saved != [draft.json, .number(handle), .bool(optionalDay)] }

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    Section("Logging") {
                        Toggle(isOn: $draft.rpe) { label("Log effort (RPE)", "From 1 to 10 for every set") }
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
                        Picker("Default rest", selection: $draft.defaultRest) { ForEach(WorkoutRestOptions.including(draft.defaultRest), id: \.self) { Text(WorkoutFormat.rest($0)).tag($0) } }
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
                        }
                        .onDelete { if draft.warmupSteps.count > $0.count { draft.warmupSteps.remove(atOffsets: $0) } }
                        if draft.warmupSteps.count < 6 { Button("Add step", systemImage: "plus") { draft.warmupSteps.append(WorkoutWarmupStep(percent: min((draft.warmupSteps.last?.percent ?? 30) + 10, 100), reps: 3)) } }
                    } header: { Text("Warm-up sets") } footer: { Text("Percentage of the first working weight, and reps. Weights are rounded down to your equipment.") }
                    Section("Equipment and plan") {
                        WorkoutNumberRow(title: "Dumbbell handle (kg)", value: $handle, range: 0...10)
                        Toggle(isOn: $optionalDay) { label("Optional fourth workout", "Arms, shoulders and weak points") }
                        NavigationLink("Start tests") { WorkoutStartTestsScreen() }
                        Button("Manage 10-week plan") { showsPlan = true }
                        Button("Restore original training plan", role: .destructive) { confirmsRestore = true }
                    }
                    Section("Privacy") { NavigationLink { WorkoutSharesView() } label: { LabeledContent("Shared links") { Text(verbatim: "\(store.data?.shares.count { !$0.revoked } ?? 0)") } } }
                }
                .listRowBackground(Color.surface)
            }
            .appBackground()
            .navigationTitle("Workout settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(isChanged ? "Cancel" : "Close") { if isChanged { confirmsClose = true } else { dismiss() } } }
                ToolbarItem(placement: .confirmationAction) { if isChanged { AsyncButton("Save") { try await save() }.fontWeight(.semibold) } }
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
            .alert("Restore the original plan?", isPresented: $confirmsRestore) {
                Button("Restore future workouts", role: .destructive) {
                    Task { do { let count = try await store.restoreOriginalPlan(); Toasts.shared.show(loc("Original plan restored for \(count) workouts")) } catch { Toasts.shared.show(error) } }
                }
                Button("Cancel", role: .cancel) {}
            } message: { Text("Your changes to the original routines and to future workouts are replaced. Open and completed workouts stay as they are.") }
            .sheet(isPresented: $showsPlan) { WorkoutPlanView() }
        }
        .interactiveDismissDisabled(isChanged)
        .overlay { ToastOverlay() }
    }

    private func save() async throws {
        try await store.saveProfile(["handle_weight_kg": .number(handle), "optional_day_enabled": .bool(optionalDay), "settings": draft.json])
        saved = [draft.json, .number(handle), .bool(optionalDay)]
        Toasts.shared.show(loc("Workout settings saved"))
        dismiss()
    }

    private func label(_ title: LocalizedStringKey, _ detail: LocalizedStringKey) -> some View {
        VStack(alignment: .leading, spacing: 2) { Text(title); Text(detail).font(.footnote).foregroundStyle(Color.muted) }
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
                        Text(name(share)).font(.body.weight(.medium)).foregroundStyle(Color.ink)
                        Text("\(share.kind == "routine" ? loc("Routine") : loc("Workout")) · \(WorkoutFormat.date(share.createdAt))").font(.footnote).foregroundStyle(Color.muted)
                        HStack(spacing: 20) {
                            ShareLink(item: share.url) { Text("Share") }
                            Button("Copy link") { UIPasteboard.general.url = share.url; Toasts.shared.show(loc("Link copied")) }
                            Spacer()
                            Button("Revoke", role: .destructive) { revoking = share }.foregroundStyle(Tone.danger.ink)
                        }
                        .font(.subheadline.weight(.medium)).buttonStyle(.borderless).frame(minHeight: 40)
                    }
                }
            }
            .listRowBackground(Color.surface)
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
