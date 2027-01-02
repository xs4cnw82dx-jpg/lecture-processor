import SwiftUI

// Starting while another workout is open, and deleting routines and workouts. The same words and steps on every screen.

// MARK: The open workout

/// "In progress · 12:34", in lists and on detail pages.
struct WorkoutRunningLabel: View {
    var log: WorkoutLog
    var body: some View {
        let isPaused = log.session.status == .paused
        HStack(spacing: 4) {
            Image(systemName: isPaused ? "pause.fill" : "record.circle").imageScale(.small)
            Text(isPaused ? "Paused" : "In progress")
            Text(verbatim: "·")
            WorkoutClock(log: log).monospacedDigit()
        }
        .fontWeight(.semibold)
        .foregroundStyle(isPaused ? Tone.warning.ink : Tone.success.ink)
        .accessibilityElement(children: .combine)
    }
}

/// Starts a workout with one tap from a row. For the open one it continues; next to another open one it asks first.
struct WorkoutPlayButton: View {
    var name: String
    var isActive = false
    var start: () -> Void
    @State private var asks = false
    private var store: WorkoutStore { .shared }

    var body: some View {
        Button {
            if isActive { store.showsLogger = true } else if store.active == nil { start(); store.showsLogger = true } else { asks = true }
        } label: {
            if isActive {
                Text("Continue").font(.app(.subheadline).weight(.semibold)).foregroundStyle(.white).lineLimit(1).padding(.horizontal, 14).frame(minHeight: 46).background(Color.brandFill, in: .capsule).contentShape(.capsule)
            } else {
                Image(systemName: "play.fill").font(.app(.body)).foregroundStyle(Color.brand).frame(width: 46, height: 46).background(Color.brandSoft, in: .circle).contentShape(.circle)
            }
        }
        .buttonStyle(WorkoutPressStyle())
        .accessibilityLabel(isActive ? "Continue \(name)" : "Start \(name)")
        .workoutReplaceAlert($asks, start: start)
    }
}

/// The button at the bottom of a routine or a planned workout.
struct WorkoutStartBar: View {
    var isActive: Bool
    var start: () -> Void
    @State private var asks = false
    private var store: WorkoutStore { .shared }

    var body: some View {
        VStack(spacing: 8) {
            if let log = store.active, isActive {
                WorkoutRunningLabel(log: log).font(.app(.subheadline))
                Button("Continue workout", systemImage: "play.fill") { store.showsLogger = true }.buttonStyle(WorkoutMainButtonStyle())
            } else if let log = store.active {
                let done = WorkoutMath.completedSets(log.session, warmups: true)
                Text(done > 0 ? "“\(log.session.title)” is still open. Sets done: \(done)." : "“\(log.session.title)” is still open. No sets are done yet.")
                    .font(.app(.footnote)).foregroundStyle(Color.muted).multilineTextAlignment(.center)
                Button("Discard it and start this one") { if done > 0 { asks = true } else { store.replaceOpen(start) } }.buttonStyle(WorkoutMainButtonStyle())
                Button { store.showsLogger = true } label: { Text("Continue “\(log.session.title)”").lineLimit(1) }.buttonStyle(WorkoutMainButtonStyle(isQuiet: true))
            } else {
                Button("Start workout", systemImage: "play.fill") { start(); store.showsLogger = true }.buttonStyle(WorkoutMainButtonStyle())
            }
        }
        .workoutReplaceAlert($asks, start: start)
        .workoutBottomBar()
    }
}

extension View {
    /// The bar that holds the main button of a page.
    func workoutBottomBar() -> some View {
        frame(maxWidth: Metrics.readableWidth).padding(.horizontal, 16).padding(.vertical, 10).frame(maxWidth: .infinity).background(.bar)
    }
    /// Names the workout that is open, and lets the user continue it or give it up for another one.
    func workoutReplaceAlert(_ asks: Binding<Bool>, start: @escaping () -> Void) -> some View {
        alert("“\(WorkoutStore.shared.active?.session.title ?? "")” is still open", isPresented: asks) {
            Button("Continue the open workout") { WorkoutStore.shared.showsLogger = true }
            Button("Discard it and start this one", role: .destructive) { WorkoutStore.shared.replaceOpen(start) }
            Button("Cancel", role: .cancel) {}
        } message: {
            let done = WorkoutStore.shared.active.map { WorkoutMath.completedSets($0.session, warmups: true) } ?? 0
            Text(done > 0 ? "Sets done: \(done). They are removed when you discard it." : "No sets are done yet.")
        }
    }
}

extension WorkoutStore {
    func discardOpen() { discard(); WorkoutRestTimer.shared.stop() }
    func replaceOpen(_ start: () -> Void) {
        discardOpen()
        start()
        showsLogger = true
    }
}

// MARK: Deleting

private struct WorkoutDeleteRoutineAlert: ViewModifier {
    @Binding var routine: WorkoutRoutine?
    var onDeleted: () -> Void
    func body(content: Content) -> some View {
        content.alert("Delete this routine?", isPresented: Binding(get: { routine != nil }, set: { if !$0 { routine = nil } }), presenting: routine) { routine in
            Button("Delete routine", role: .destructive) {
                Task {
                    do {
                        try await WorkoutStore.shared.delete(routine)
                        Toasts.shared.show(loc("Routine deleted"), action: ("Undo", { Task { do { try await WorkoutStore.shared.restore(routine) } catch { Toasts.shared.show(error) } } }))
                        onDeleted()
                    } catch { Toasts.shared.show(error) }
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: { routine in
            if routine.seeded { Text("“\(routine.name)” leaves your routines. “Restore original routines” in Manage training brings it back.") } else { Text("“\(routine.name)” leaves your routines. Workouts that are done or planned stay.") }
        }
    }
}

private struct WorkoutDeleteSessionAlert: ViewModifier {
    @Binding var session: WorkoutSession?
    var onDeleted: () -> Void
    func body(content: Content) -> some View {
        content.alert("Delete this workout?", isPresented: Binding(get: { session != nil }, set: { if !$0 { session = nil } }), presenting: session) { session in
            Button("Delete workout", role: .destructive) {
                WorkoutStore.shared.delete(session)
                Toasts.shared.show(loc("Workout deleted"))
                onDeleted()
            }
            Button("Cancel", role: .cancel) {}
        } message: { session in
            let text = Text("“\(session.title)” of \(WorkoutFormat.date(session.dayDone)) is removed for good, with everything you logged in it.")
            if StravaStore.shared.post(session)?.state == .done { Text("\(text) It stays on Strava until you delete it there.") } else { text }
        }
    }
}

extension View {
    func workoutDeleteRoutine(_ routine: Binding<WorkoutRoutine?>, onDeleted: @escaping () -> Void = {}) -> some View { modifier(WorkoutDeleteRoutineAlert(routine: routine, onDeleted: onDeleted)) }
    func workoutDeleteSession(_ session: Binding<WorkoutSession?>, onDeleted: @escaping () -> Void = {}) -> some View { modifier(WorkoutDeleteSessionAlert(session: session, onDeleted: onDeleted)) }
}
