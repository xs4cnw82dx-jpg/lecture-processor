import SwiftUI

/// The Training tab. One screen that starts with what to do now. Everything works from the copy on this device; see `WorkoutStore`.
struct WorkoutView: View {
    @Environment(AuthStore.self) private var auth
    @Environment(Router.self) private var router
    @State private var store = WorkoutStore.shared
    #if DEBUG
    @State private var previewed: String?
    @State private var previewedSheet: SharedFile?
    #endif

    var body: some View {
        Group {
            if store.loadError?.status == 403 {
                EmptyState("Not available for this account", message: "The training log is only for the administrator of the website.", icon: "lock")
            } else {
                LoadState(value: store.data, error: store.loadError, retry: { await store.refresh() }) { WorkoutHome(data: $0) }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.canvas)
        .navigationTitle("Training")
        .navigationBarTitleDisplayMode(.large)
        .toolbar {
            if store.data != nil {
                ToolbarItem(placement: .assistant) { Button("Assistant", systemImage: "sparkles") { router.openAssistant(from: .training) }.tint(.brand) }
                ToolbarItem(placement: .topBarTrailing) { NavigationLink(value: Route.training(.manage)) { Label("Manage training", systemImage: "gearshape") }.tint(.ink) }
            }
        }
        .fullScreenCover(isPresented: $store.showsLogger) { WorkoutLoggerView() }
        .task(id: auth.account?.uid) {
            #if DEBUG
            if !WorkoutPreview.steps.isEmpty {
                Task { await store.activate() }
                while store.data == nil, store.loadError == nil { try? await Task.sleep(for: .milliseconds(100)) }
                return applyPreview()
            }
            #endif
            await store.activate()
        }
        #if DEBUG
        .navigationDestination(item: $previewed) { WorkoutPreview.screen($0) }
        .sheet(item: $previewedSheet) { WorkoutPreview.screen($0.url.lastPathComponent) }
        #endif
    }

    #if DEBUG
    private func applyPreview() {
        guard let target = WorkoutPreview.steps.first else { return }
        if target == "logger" {
            WorkoutPreview.prepareLogger()
            store.showsLogger = true
        } else if ["settings", "newplan", "builtin", "planedit", "adapt", "ownplan", "weight", "edit", "item", "picker", "newexercise", "conflict"].contains(target) { previewedSheet = SharedFile(url: URL(filePath: target)) } else { previewed = target }
    }
    #endif
}

/// What to do now, this week, other workouts, and the way to progress and history.
struct WorkoutHome: View {
    var data: WorkoutData
    @State private var showsPlan = false
    private var store: WorkoutStore { .shared }

    private var hasPlan: Bool { data.activeCycle != nil }
    /// The open one first, then your own, then the built-in ones for people without a plan.
    private var routines: [WorkoutRoutine] {
        let active = store.activeRoutineID, all = store.routines
        let shown = all.filter { !$0.seeded } + (hasPlan ? [] : all.filter { $0.seeded && $0.block == 1 })
        return Array((all.filter { $0.id == active } + shown.filter { $0.id != active }).prefix(4))
    }
    /// The open workout has no routine: it was started empty.
    private var isEmptyActive: Bool { store.active.map { $0.session.routineID.isEmpty && $0.session.occurrenceID.isEmpty } ?? false }

    var body: some View {
        let days = WorkoutWeekDay.week(of: .now, occurrences: store.occurrences, history: store.history)
        Screen(spacing: 24, maxWidth: Platform.isMac ? Metrics.wideWidth : Metrics.readableWidth) {
            WorkoutSyncBanner()
            WorkoutPlanImportCard()
            if Platform.isMac {
                Columns {
                    Group { now(days); WorkoutWeekCard(days: days, cycle: data.activeCycle) }.column()
                    // Running has a place of its own in the sidebar.
                    Group { entries; starts }.column()
                }
            } else {
                now(days)
                WorkoutWeekCard(days: days, cycle: data.activeCycle)
                RunHomeCard()
                starts
                entries
            }
        }
        .reloads { await store.refresh() }
        .sheet(isPresented: $showsPlan) { WorkoutNewPlanView() }
        .workoutUndoBar()
    }

    @ViewBuilder private func now(_ days: [WorkoutWeekDay]) -> some View {
        if let log = store.active { WorkoutOpenCard(log: log) } else if let next = store.nextWorkout {
            WorkoutNextCard(item: next, isDoneToday: days.contains { $0.isToday && $0.state == .done })
        } else { startCard }
    }

    /// Nothing is planned: a workout can start without a plan.
    private var startCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Start a workout").font(.app(.title2).bold()).foregroundStyle(Color.ink)
                Text(routines.isEmpty ? "Choose exercises as you go. The app remembers your weights." : "Choose exercises as you go, or pick a routine below.").font(.app(.subheadline)).foregroundStyle(Color.muted)
            }
            Button("Start empty workout", systemImage: "play.fill") { store.startEmpty(); store.showsLogger = true }.buttonStyle(WorkoutMainButtonStyle())
            Divider()
            Button { showsPlan = true } label: {
                HStack(spacing: 12) {
                    Image(systemName: "calendar.badge.plus").font(.app(.title3)).foregroundStyle(Color.brand).frame(width: 30)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(hasPlan ? "Make a new training plan" : "Make a training plan").font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink)
                        Text("Your own weeks and days, or a plan that is ready").font(.app(.footnote)).foregroundStyle(Color.muted)
                    }
                    Spacer(minLength: 0)
                    WorkoutChevron()
                }
                .frame(minHeight: 44).contentShape(.rect)
            }
            .buttonStyle(.plain)
        }
        .card()
    }

    private var starts: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle("Routines")
            VStack(spacing: 0) {
                ForEach(routines) { routine in
                    WorkoutRoutineRow(routine: routine)
                    Divider().padding(.leading, 16)
                }
                if store.nextWorkout != nil || store.active != nil {
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text("Empty workout").font(.app(.body).weight(.medium)).foregroundStyle(Color.ink)
                            if isEmptyActive, let log = store.active { WorkoutRunningLabel(log: log).font(.app(.footnote)) } else { Text("Choose exercises as you go").font(.app(.footnote)).foregroundStyle(Color.muted) }
                        }
                        Spacer(minLength: 0)
                        WorkoutPlayButton(name: loc("Empty workout"), isActive: isEmptyActive) { store.startEmpty() }
                    }
                    .padding(.leading, 16).padding(.trailing, 10).frame(minHeight: 64)
                    Divider().padding(.leading, 16)
                }
                NavigationLink(value: Route.training(.routines)) {
                    HStack {
                        Text("All routines").font(.app(.body).weight(.medium)).foregroundStyle(Color.ink)
                        Spacer()
                        Text(verbatim: "\(store.routines.count)").foregroundStyle(Color.muted)
                        WorkoutChevron()
                    }
                    .padding(.horizontal, 16).frame(minHeight: 52).contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
            .card(padding: 0)
        }
    }

    private var entries: some View {
        VStack(spacing: 0) {
            NavigationLink(value: Route.training(.progress)) {
                entry("Progress", "chart.line.uptrend.xyaxis", store.history.isEmpty ? Text("Weekly sets and records") : Text("\(data.statistics.completedWorkouts) workouts · \(WorkoutFormat.hours(data.statistics.seconds))"))
            }
            Divider().padding(.leading, 58)
            NavigationLink(value: Route.training(.history)) {
                entry("History", "clock.arrow.circlepath", store.history.first.map { Text(verbatim: [WorkoutFormat.date($0.dayDone), $0.title].joined(separator: " · ")) } ?? Text("No workouts yet"))
            }
        }
        .buttonStyle(.plain)
        .card(padding: 0)
    }

    private func entry(_ title: LocalizedStringKey, _ icon: String, _ detail: Text) -> some View {
        HStack(spacing: 14) {
            Image(systemName: icon).font(.app(.title3)).foregroundStyle(Color.inkSoft).frame(width: 28)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.app(.body).weight(.medium)).foregroundStyle(Color.ink)
                detail.font(.app(.footnote)).foregroundStyle(Color.muted).lineLimit(1)
            }
            Spacer(minLength: 0)
            WorkoutChevron()
        }
        .padding(.horizontal, 16).frame(minHeight: Platform.isMac ? 54 : 64).contentShape(.rect).lightsUp()
    }
}

struct WorkoutChevron: View {
    var body: some View { Image(systemName: "chevron.right").font(.app(.footnote).weight(.semibold)).foregroundStyle(Color.muted.opacity(0.6)).accessibilityHidden(true) }
}

/// The workout that is open now.
struct WorkoutOpenCard: View {
    var log: WorkoutLog
    private var store: WorkoutStore { .shared }
    private var rest: WorkoutRestTimer { .shared }

    var body: some View {
        let done = WorkoutMath.completedSets(log.session), all = WorkoutMath.plannedSets(log.session)
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .firstTextBaseline) {
                Label(log.session.status == .paused ? "Paused" : "In progress", systemImage: log.session.status == .paused ? "pause.fill" : "record.circle")
                    .font(.app(.subheadline).weight(.semibold)).foregroundStyle(log.session.status == .paused ? Tone.warning.ink : Tone.success.ink)
                Spacer()
                WorkoutClock(log: log).font(.app(.title3).weight(.semibold).monospacedDigit()).foregroundStyle(Color.ink)
            }
            Text(log.session.title).font(.app(.title2).bold()).foregroundStyle(Color.ink)
            if all > 0 {
                VStack(alignment: .leading, spacing: 8) {
                    WorkoutProgressStrip(entries: log.session.exercises)
                    HStack {
                        Text("\(done) of \(all) sets done")
                        Spacer()
                        if rest.isRunning {
                            TimelineView(.periodic(from: .now, by: 0.5)) { Text("rest \(Format.duration(rest.remaining(at: $0.date).rounded(.up)))").monospacedDigit().foregroundStyle(Color.brand) }
                        }
                    }
                    .font(.app(.subheadline)).foregroundStyle(Color.muted)
                }
            }
            Button("Continue workout", systemImage: "play.fill") { store.showsLogger = true }.buttonStyle(WorkoutMainButtonStyle())
        }
        .card()
    }
}

/// Today's planned workout, or the one after it, with its exercises at a glance.
struct WorkoutNextCard: View {
    var item: WorkoutOccurrence
    var isDoneToday: Bool
    private var store: WorkoutStore { .shared }

    private var isToday: Bool { item.date == Format.dayKey(.now) }
    private var facts: String {
        var parts = [loc("\(item.exercises.reduce(0) { $0 + $1.sets }) sets")]
        if let last = store.history.first(where: { $0.sourceID == item.sourceID && $0.elapsedSeconds > 0 }) { parts.append(loc("last time \(WorkoutFormat.hours(last.elapsedSeconds))")) }
        return parts.joined(separator: " · ")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            NavigationLink(value: Route.training(.occurrence(item.id))) {
                VStack(alignment: .leading, spacing: 12) {
                    HStack(alignment: .top) {
                        VStack(alignment: .leading, spacing: 4) {
                            if isDoneToday, !isToday { Label("Done today", systemImage: "checkmark.circle.fill").font(.app(.subheadline).weight(.semibold)).foregroundStyle(Tone.success.ink).padding(.bottom, 4) }
                            HStack(spacing: 6) {
                                Text(isToday ? loc("Today") : loc("Next: \(WorkoutDay.relative(item.date))")).foregroundStyle(Color.brand)
                                if item.optional { Text(verbatim: "·"); Text("Optional") }
                            }
                            .font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.muted)
                            Text(item.name).font(.app(.title2).bold()).foregroundStyle(Color.ink)
                            Text(facts).font(.app(.subheadline)).foregroundStyle(Color.muted)
                        }
                        Spacer(minLength: 0)
                        WorkoutChevron().padding(.top, 4)
                    }
                    VStack(spacing: 7) {
                        ForEach(item.exercises) { exercise in
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                Text(store.name(of: exercise)).foregroundStyle(Color.inkSoft).lineLimit(1)
                                if item.phase != "Semi-deload", store.tip(for: exercise)?.step == .addWeight { Image(systemName: "arrow.up").font(.app(.caption).weight(.bold)).foregroundStyle(Tone.success.ink).accessibilityLabel("More weight") }
                                Spacer(minLength: 0)
                                Text(verbatim: WorkoutPlanList.target(exercise, store.data?.exercise(exercise.exerciseID))).foregroundStyle(Color.muted).monospacedDigit()
                            }
                            .font(.app(.subheadline))
                        }
                    }
                }
                .multilineTextAlignment(.leading)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityHint("Shows the workout, to move or skip it")
            Button("Start workout", systemImage: "play.fill") { store.start(item); store.showsLogger = true }.buttonStyle(WorkoutMainButtonStyle(isQuiet: isDoneToday && !isToday))
        }
        .card()
    }
}

/// Monday to Sunday: what is done, planned and missed.
struct WorkoutWeekCard: View {
    var days: [WorkoutWeekDay]
    /// The running plan, when there is one.
    var cycle: WorkoutCycle?
    private var store: WorkoutStore { .shared }

    private var summary: Text {
        let planned = days.compactMap(\.occurrence).filter { !$0.optional && $0.status != .skipped }
        if planned.isEmpty { return Text("Workouts this week: \(days.count { $0.state == .done })") }
        return Text("\(planned.count { $0.status == .completed }) of \(planned.count) workouts done")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle("This week")
            VStack(spacing: 12) {
                HStack(spacing: 0) { ForEach(days) { day in cell(day).frame(maxWidth: .infinity) } }
                    .dynamicTypeSize(...DynamicTypeSize.xLarge)
                HStack {
                    summary.font(.app(.subheadline)).foregroundStyle(Color.muted)
                    Spacer(minLength: 8)
                    if let cycle {
                        NavigationLink(value: Route.training(.plan)) {
                            HStack(spacing: 6) { Text(verbatim: cycle.progress()).font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink); WorkoutChevron() }.frame(minHeight: 44).contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint("Shows the whole plan")
                    }
                }
                .padding(.horizontal, 4)
            }
            .padding(.bottom, cycle == nil ? 4 : -6)
            .card(padding: 12)
        }
    }

    @ViewBuilder private func cell(_ day: WorkoutWeekDay) -> some View {
        if let item = day.occurrence, day.state != .done || day.session == nil { NavigationLink(value: Route.training(.occurrence(item.id))) { face(day) }.buttonStyle(.plain) }
        else if let session = day.session { NavigationLink(value: Route.training(.session(session))) { face(day) }.buttonStyle(.plain) }
        else { face(day) }
    }

    private func face(_ day: WorkoutWeekDay) -> some View {
        let state = day.state
        return VStack(spacing: 6) {
            Text(WorkoutFormat.date(day.key, .dateTime.weekday(.narrow))).font(.app(.caption).weight(day.isToday ? .bold : .medium)).foregroundStyle(day.isToday ? Color.brand : Color.muted)
            ZStack {
                switch state {
                case .done: Circle().fill(Tone.success.soft)
                case .planned: Circle().fill(Color.brandSoft)
                case .active: Circle().fill(Color.brandFill)
                case .missed: Circle().strokeBorder(Color.muted.opacity(0.7), style: StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
                case .free, .skipped: Color.clear
                }
                if state == .done { Image(systemName: "checkmark").font(.app(.subheadline).weight(.bold)).foregroundStyle(Tone.success.ink) } else {
                    Text(WorkoutFormat.date(day.key, .dateTime.day())).font(.app(.body).weight(state == .free || state == .skipped ? .regular : .semibold).monospacedDigit()).strikethrough(state == .skipped)
                        .foregroundStyle(state == .active ? .white : state == .planned ? Color.brand : state == .free ? Color.inkSoft : Color.muted)
                }
            }
            .frame(width: 40, height: 40)
            HStack(spacing: 2) {
                // The letters of the built-in plan are in its routine names. In a plan of your own they would only confuse.
                Text(verbatim: day.occurrence.flatMap { $0.routineID == nil ? $0.day : nil } ?? (hasRun(day) ? "" : " "))
                if hasRun(day) { Image(systemName: "figure.run").accessibilityHidden(true) }
            }
            .font(.app(.caption2).weight(.semibold)).foregroundStyle(Color.muted)
        }
        .frame(minWidth: 44)
        .contentShape(.rect)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label(day))
    }

    /// Only the runs around this week: a day key takes a while to make, and there can be hundreds of runs.
    private func hasRun(_ day: WorkoutWeekDay) -> Bool {
        guard let date = Format.day(day.key) else { return false }
        return RunStore.shared.runs.contains { abs($0.date.timeIntervalSince(date)) < 2 * 86_400 && Format.dayKey($0.date) == day.key }
    }
    private func label(_ day: WorkoutWeekDay) -> String {
        let state = switch day.state {
        case .done: loc("Done")
        case .planned: loc("Planned")
        case .active: loc("In progress")
        case .missed: loc("Missed")
        case .skipped: loc("Skipped")
        case .free: loc("No workout")
        }
        return [WorkoutFormat.date(day.key, .dateTime.weekday(.wide).day().month(.wide)), day.occurrence?.name ?? day.session?.title ?? "", state, hasRun(day) ? loc("Run") : ""].filter { !$0.isEmpty }.joined(separator: ", ")
    }
}

/// A routine that opens on a tap and starts with its button.
struct WorkoutRoutineRow: View {
    var routine: WorkoutRoutine
    private var store: WorkoutStore { .shared }
    var body: some View {
        let isActive = store.activeRoutineID == routine.id
        HStack(spacing: 12) {
            NavigationLink(value: Route.training(.routine(routine.id))) {
                WorkoutRoutineTitle(routine: routine, active: isActive ? store.active : nil).frame(maxWidth: .infinity, minHeight: 64, alignment: .leading).contentShape(.rect)
            }
            .buttonStyle(.plain)
            WorkoutPlayButton(name: routine.name, isActive: isActive) { store.start(routine) }
        }
        .padding(.leading, 16).padding(.trailing, 10)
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
        if steps.contains("routine"), store.active == nil, let routine = store.routines.first(where: { $0.block == 0 }) ?? store.routines.first { store.start(routine); return }
        if store.active == nil, let next = store.nextWorkout { store.start(next) }
    }
    @ViewBuilder static func screen(_ name: String) -> some View {
        let store = WorkoutStore.shared
        switch name {
        case "manage": WorkoutManageView()
        case "incalendar": TrainingCalendarView()
        case "progress": WorkoutProgressView()
        case "routines": WorkoutRoutinesView()
        case "occurrence": WorkoutOccurrenceView(occurrenceID: store.nextWorkout?.id ?? "")
        case "routine": WorkoutRoutineView(routineID: store.routines.first?.id ?? "")
        case "library": WorkoutExerciseLibrary()
        case "history": WorkoutHistoryView()
        case "session": if let session = store.history.first { WorkoutSessionView(session: session) }
        case "exercise": WorkoutExerciseHistoryView(exerciseID: UserDefaults.standard.string(forKey: "LPExercise") ?? store.history.first?.exercises.first?.exerciseID ?? "")
        case "shares": WorkoutSharesView()
        case "runs": RunsView()
        case "run": if let run = RunStore.shared.runs.first { RunDetailView(runID: run.id) }
        case "tests": WorkoutStartTestsView()
        case "weights": WorkoutBodyWeightView()
        case "settings": WorkoutSettingsView()
        case "plan": WorkoutPlanView()
        case "newplan": WorkoutNewPlanView()
        case "builtin": NavigationStack { WorkoutBuiltInPlanView {} }
        case "ownplan": NavigationStack { WorkoutPlanEditor(plan: WorkoutPlan()) {} }
        case "adapt": NavigationStack { WorkoutPlanEditor(plan: .builtIn(store.routines, days: [:])) {} }
        case "planedit": if let cycle = store.cycle { NavigationStack { WorkoutPlanEditor(plan: .current(cycle, store.occurrences, week: store.week), cycle: cycle) {} } }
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
