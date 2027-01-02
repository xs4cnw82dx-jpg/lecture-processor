import SwiftUI

/// Tells what has not been sent, and what needs a decision.
struct WorkoutSyncBanner: View {
    /// While logging, only what needs an answer. The clock shows that a workout has not been sent yet.
    var onlyProblems = false
    private var store: WorkoutStore { .shared }
    @State private var deciding: WorkoutLog?

    var body: some View {
        Group {
            if store.cannotSave {
                Banner("This device could not save the workout. Free up some storage.", tone: .danger, icon: "exclamationmark.circle.fill")
            } else if let log = store.conflicted {
                Banner("“\(log.session.title)” needs your decision before it can be saved.", tone: .warning, icon: "exclamationmark.triangle.fill") {
                    Button("Choose a version") { deciding = log }
                }
            } else if case .failed(let message) = store.sync {
                Banner(verbatim: message, tone: .danger, icon: "exclamationmark.circle.fill") { AsyncButton("Try again") { await store.refresh() } }
            } else if onlyProblems { EmptyView() } else if store.sync == .waiting || (store.isOffline && !store.queue.isEmpty) {
                Banner("No connection. Your workout is saved on this device and is sent when you are back online.", tone: .warning, icon: "wifi.slash")
            } else if store.isOffline {
                Banner("No connection. You can train and log as usual. Changing routines and settings needs a connection.", tone: .neutral, icon: "wifi.slash")
            } else if let error = store.loadError {
                Banner(verbatim: error.message, tone: .danger, icon: "exclamationmark.circle.fill") { AsyncButton("Try again") { await store.refresh() } }
            }
        }
        .sheet(item: $deciding) { WorkoutConflictView(log: $0) }
    }
}

/// Lets the user choose between two versions of a workout.
struct WorkoutConflictView: View {
    var log: WorkoutLog
    private var store: WorkoutStore { .shared }
    @Environment(\.dismiss) private var dismiss
    @State private var confirmsDelete = false
    @State private var confirmsDiscard = false
    @State private var error: APIError?

    var body: some View {
        NavigationStack {
            Screen {
                switch log.conflict {
                case .changed(let server):
                    Text("This workout was also changed on another device.").foregroundStyle(Color.inkSoft)
                    version("On this device", log.session)
                    version("On the other device", server)
                    AsyncButton("Keep this device’s version") { await store.keepMine(log); dismiss() }.buttonStyle(.primary)
                    AsyncButton("Use the other version") { await store.useTheirs(log); dismiss() }.buttonStyle(.secondary)
                case .otherOpen(let server):
                    Text("Another workout is still open. Close that one first, then this one is saved.").foregroundStyle(Color.inkSoft)
                    version("Open workout", server)
                    version("On this device", log.session)
                    AsyncButton("Finish the open workout") { try await store.closeOther(log, finish: true); dismiss() }.buttonStyle(.primary)
                    Button("Discard the open workout", role: .destructive) { confirmsDiscard = true }.buttonStyle(.secondary(.danger))
                        .alert("Discard the open workout?", isPresented: $confirmsDiscard) {
                            Button("Discard workout", role: .destructive) { close(finish: false) }
                            Button("Cancel", role: .cancel) {}
                        } message: { Text("Its logged sets are removed.") }
                    Button("Delete this device’s workout", role: .destructive) { confirmsDelete = true }.buttonStyle(.secondary(.danger))
                case .closed, nil:
                    Text("This workout was finished, discarded or removed on another device, so it no longer accepts changes.").foregroundStyle(Color.inkSoft)
                    version("On this device", log.session)
                    AsyncButton("Save as a separate workout") { await store.saveSeparately(log); dismiss() }.buttonStyle(.primary)
                    Button("Delete this device’s version", role: .destructive) { confirmsDelete = true }.buttonStyle(.secondary(.danger))
                }
            }
            .navigationTitle("Choose a version")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Later") { dismiss() }.tint(.ink) } }
            .alert("Delete the version on this device?", isPresented: $confirmsDelete) {
                Button("Delete", role: .destructive) { Task { await store.useTheirs(log); dismiss() } }
                Button("Cancel", role: .cancel) {}
            } message: { Text("The sets you logged here are removed.") }
            .errorAlert($error)
        }
    }

    private func close(finish: Bool) {
        Task { do { try await store.closeOther(log, finish: finish); dismiss() } catch { self.error = .from(error) } }
    }

    private func version(_ title: LocalizedStringKey, _ session: WorkoutSession) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.app(.caption).weight(.semibold)).foregroundStyle(Color.muted)
            Text(session.title).font(.app(.headline)).foregroundStyle(Color.ink)
            Text(verbatim: [loc("\(WorkoutMath.completedSets(session)) sets"), WorkoutFormat.kg(WorkoutMath.volume(session), digits: 0), WorkoutFormat.hours(session.elapsedSeconds)].joined(separator: " · "))
                .font(.app(.subheadline)).foregroundStyle(Color.muted)
        }
        .card()
    }
}
