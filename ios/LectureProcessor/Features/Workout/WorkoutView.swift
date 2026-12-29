import SwiftUI

/// The personal training log. Everything works from the copy on this device; see `WorkoutStore`.
struct WorkoutView: View {
    enum Page: String, CaseIterable, Identifiable {
        case today, routines, progress
        var id: String { rawValue }
        var title: LocalizedStringKey {
            switch self {
            case .today: "Today"
            case .routines: "Routines"
            case .progress: "Progress"
            }
        }
    }

    @Environment(AuthStore.self) private var auth
    @Environment(\.scenePhase) private var scenePhase
    @State private var page = Page.today
    @State private var showsLogger = false
    @State private var showsSettings = false
    #if DEBUG
    @State private var previewed: String?
    @State private var previewedSheet: SharedFile?
    #endif
    private var store: WorkoutStore { .shared }

    var body: some View {
        Group {
            if store.loadError?.status == 403 {
                EmptyState("Not available for this account", message: "The training log is only for the administrator of the website.", icon: "lock")
            } else { content }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.canvas)
        .navigationTitle("Workout")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if store.data != nil {
                ToolbarItem(placement: .principal) { pagePicker }
                ToolbarItem(placement: .topBarTrailing) { Button("Workout settings", systemImage: "gearshape") { showsSettings = true } }
            }
        }
        .sheet(isPresented: $showsSettings) { WorkoutSettingsView() }
        .fullScreenCover(isPresented: $showsLogger) { WorkoutLoggerView() }
        .task(id: auth.account?.uid) {
            guard let uid = auth.account?.uid else { return }
            store.isSignedIn = { AuthStore.shared.account?.uid == $0 }
            await store.open(uid: uid)
            #if DEBUG
            applyPreview()
            #endif
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await store.refresh() } }
        }
        #if DEBUG
        .navigationDestination(item: $previewed) { WorkoutPreview.screen($0) }
        .sheet(item: $previewedSheet) { WorkoutPreview.screen($0.url.lastPathComponent) }
        #endif
    }

    private var content: some View {
        LoadState(value: store.data, error: store.loadError, retry: { await store.refresh() }) { _ in
            Group {
                switch page {
                case .today: WorkoutTodayView(openLogger: { showsLogger = true }, showRoutines: { page = .routines })
                case .routines: WorkoutRoutinesView(openLogger: { showsLogger = true })
                case .progress: WorkoutProgressView()
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if let log = store.active, page != .today { WorkoutResumeBar(log: log) { showsLogger = true } }
            }
        }
    }

    private var pagePicker: some View {
        Picker("Section", selection: $page) {
            ForEach(Page.allCases) { Text($0.title).tag($0) }
        }
        .pickerStyle(.segmented)
        .frame(maxWidth: 340)
    }

    #if DEBUG
    private func applyPreview() {
        let steps = WorkoutPreview.steps
        guard let target = steps.first else { return }
        if let page = Page(rawValue: target) { self.page = page } else if target == "settings" { showsSettings = true } else if target == "logger" {
            WorkoutPreview.prepareLogger()
            showsLogger = true
        } else if ["plan", "weight", "edit", "item", "picker", "newexercise", "conflict"].contains(target) { previewedSheet = SharedFile(url: URL(filePath: target)) } else { previewed = target }
    }
    #endif
}

#if DEBUG
/// Opens a screen in a given state for screenshots on the preview server, for example
/// `workout/calendar` or `workout/logger/complete3/finish`.
enum WorkoutPreview {
    static var steps: [String] {
        guard AppConfig.usesPreviewServer, let route = UserDefaults.standard.string(forKey: "LPRoute"), route.hasPrefix("workout/") else { return [] }
        return route.split(separator: "/").dropFirst().map(String.init)
    }
    static func prepareLogger() {
        let store = WorkoutStore.shared
        if steps.contains("empty") { if store.active == nil { store.startEmpty() }; return }
        if store.active == nil, let next = store.occurrences.first(where: { $0.status == .planned && $0.week == store.week }) { store.start(next) }
    }
    @ViewBuilder static func screen(_ name: String) -> some View {
        let store = WorkoutStore.shared
        switch name {
        case "calendar": WorkoutCalendarView {}
        case "occurrence": WorkoutOccurrenceView(occurrenceID: store.occurrences.first { $0.status == .planned }?.id ?? "") {}
        case "routine": WorkoutRoutineView(routineID: store.routines.first?.id ?? "") {}
        case "library": WorkoutExerciseLibrary()
        case "history": WorkoutHistoryView()
        case "session": if let session = store.history.first { WorkoutSessionView(session: session) }
        case "exercise": WorkoutExerciseHistoryView(exerciseID: store.history.first?.exercises.first?.exerciseID ?? "")
        case "shares": WorkoutSharesView()
        case "tests": WorkoutStartTestsScreen()
        case "plan": WorkoutPlanView()
        case "weight": WorkoutWeightView()
        case "edit": if let routine = store.routines.first { WorkoutRoutineEditor(routine: routine) }
        case "item": if let item = store.routines.first?.exercises.first { WorkoutPlanItemEditor(item: item, exercise: store.data?.exercise(item.exerciseID), next: "Bench", pairedWithNext: false) { _, _ in } }
        case "picker": WorkoutExercisePicker(title: "Add exercises", multiple: true) { _ in }
        case "newexercise": WorkoutExerciseEditor(exercise: WorkoutExercise(["tracking_type": "weight_reps", "default_rest_seconds": 150]))
        case "conflict": if let session = store.history.first { WorkoutConflictView(log: { var log = WorkoutLog(session: session); log.conflict = .changed(session); return log }()) }
        case "shared": SharedWorkoutView(token: steps.last ?? "")
        default: EmptyView()
        }
    }
}
#endif

/// Stays above the tab bar while a workout is open.
struct WorkoutResumeBar: View {
    var log: WorkoutLog
    var open: () -> Void
    var body: some View {
        Button(action: open) {
            HStack(spacing: 12) {
                Image(systemName: log.session.status == .paused ? "pause.fill" : "figure.strengthtraining.traditional").font(.headline)
                VStack(alignment: .leading, spacing: 1) {
                    Text(log.session.title).font(.subheadline.weight(.semibold)).lineLimit(1)
                    WorkoutClock(log: log).font(.caption.monospacedDigit())
                }
                Spacer()
                Text("Resume").font(.subheadline.weight(.semibold))
            }
            .foregroundStyle(.white)
            .padding(.horizontal, 16)
            .frame(minHeight: 56)
            .background(Color.brandFill, in: .rect(cornerRadius: 16))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .frame(maxWidth: Metrics.readableWidth)
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
    }
}

/// The time spent on a workout, counting while it runs.
struct WorkoutClock: View {
    var log: WorkoutLog
    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            Text(verbatim: Format.duration(Double(log.elapsed(at: context.date))))
        }
    }
}

/// Tells what has not been sent, and what needs a decision.
struct WorkoutSyncBanner: View {
    private var store: WorkoutStore { .shared }
    @State private var deciding: WorkoutLog?

    var body: some View {
        Group {
            if let log = store.conflicted {
                Banner("“\(log.session.title)” needs your decision before it can be saved.", tone: .warning, icon: "exclamationmark.triangle.fill") {
                    Button("Choose a version") { deciding = log }
                }
            } else if case .failed(let message) = store.sync {
                Banner(verbatim: message, tone: .danger, icon: "exclamationmark.circle.fill") { AsyncButton("Try again") { await store.refresh() } }
            } else if store.sync == .waiting || (store.isOffline && !store.queue.isEmpty) {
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
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Later") { dismiss() } } }
            .alert("Delete the version on this device?", isPresented: $confirmsDelete) {
                Button("Delete", role: .destructive) { Task { await store.useTheirs(log); dismiss() } }
                Button("Cancel", role: .cancel) {}
            } message: { Text("The sets you logged here are removed.") }
        }
    }

    private func close(finish: Bool) {
        Task { do { try await store.closeOther(log, finish: finish); dismiss() } catch { Toasts.shared.show(error) } }
    }

    private func version(_ title: LocalizedStringKey, _ session: WorkoutSession) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.caption.weight(.semibold)).foregroundStyle(Color.muted)
            Text(session.title).font(.headline).foregroundStyle(Color.ink)
            Text("\(WorkoutMath.completedSets(session)) sets · \(WorkoutFormat.kg(WorkoutMath.volume(session), digits: 0)) · \(WorkoutFormat.hours(session.elapsedSeconds))")
                .font(.subheadline).foregroundStyle(Color.muted)
        }
        .card()
    }
}
