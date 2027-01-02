import SwiftUI

/// The study plan: what to do today, the week, and how it is going.
struct PlanView: View {
    enum Section: String, CaseIterable { case today, schedule, progress }
    enum Sheet: Identifiable {
        case editor(PlanSession?, String), log(PlanSession), calendars, reset
        /// Not a sheet but a question, because a menu cannot ask one.
        case restart(PlanSession)
        var id: String {
            switch self {
            case .editor(let session, _): "editor-" + (session?.id ?? "new")
            case .log(let session): "log-" + session.id
            case .calendars: "calendars"
            case .reset: "reset"
            case .restart(let session): "restart-" + session.id
            }
        }
    }

    private var store = PlanStore.shared
    @State private var section = Section.today
    @State private var sheet: Sheet?
    @State private var restarting: PlanSession?
    @State private var error: APIError?
    @Environment(Router.self) private var router

    var body: some View {
        ScrollViewReader { scroll in
            Screen(spacing: 20, maxWidth: Platform.isMac && section != .schedule ? Metrics.wideWidth : Metrics.readableWidth) {
                #if os(iOS)
                picker
                #endif
                if let removed = store.removed { removedBanner(removed) }
                if store.hasUnfinishedRestart, !store.isRestarting { PlanRestartBanner(store: store, error: $error) }
                PlanErrorBanner(store: store)
                LoadState(value: store.isLoaded ? store : nil, error: store.error, retry: { await store.load() }) { store in
                    VStack(alignment: .leading, spacing: 20) {
                        switch section {
                        case .today: PlanTodaySection(store: store, open: open, error: $error)
                        case .schedule: PlanScheduleSection(store: store, open: open, error: $error) { day in withAnimation { scroll.scrollTo("day-" + day, anchor: .top) } }
                        case .progress: PlanProgressSection(store: store)
                        }
                    }
                }
            }
        }
        .navigationTitle("Study plan")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { toolbar }
        .reloads { await store.load() }
        .task { await store.open(); openLaunchSheet() }
        .onReturn { await store.open() }
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case .editor(let session, let day): PlanSessionEditor(session: session, day: day)
            case .log(let session): StudyLogSheet(session: session)
            case .calendars: PlanCalendarView()
            case .reset: PlanResetSheet()
            case .restart: EmptyView()
            }
        }
        .alert("Restart this study run?", isPresented: Binding(get: { restarting != nil }, set: { if !$0 { restarting = nil } }), presenting: restarting) { session in
            Button("Cancel", role: .cancel) {}
            Button("Restart study run", role: .destructive) { Task { do { try await store.reopen(session) } catch { self.error = .from(error) } } }
        } message: { _ in Text("The answers and the time of this session go, and it starts with a new list. What you learned from the cards stays.") }
        .errorAlert($error)
    }

    private func open(_ next: Sheet) { if case .restart(let session) = next { restarting = session } else { sheet = next } }

    private var picker: some View {
        Picker("View", selection: $section) {
            Text("Today").tag(Section.today)
            Text("Schedule").tag(Section.schedule)
            // On a Mac, Progress is a place in the sidebar.
            if !Platform.isMac { Text("Progress").tag(Section.progress) }
        }
        .pickerStyle(.segmented).labelsHidden()
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        #if os(macOS)
        ToolbarItem(placement: .principal) { picker }
        #endif
        ToolbarItem(placement: .topBarTrailing) {
            Menu("Add", systemImage: "plus") {
                Button("New study goal", systemImage: "target") { router.open(.planGoal(nil)) }
                Button("Add a session", systemImage: "calendar.badge.plus") { sheet = .editor(nil, store.today) }
            }.tint(.ink)
            .disabled(!store.isLoaded)
        }
        ToolbarItem(placement: .topBarTrailing) {
            Menu("More", systemImage: "ellipsis") {
                Button("Calendars and reminders", systemImage: "bell") { sheet = .calendars }
                if store.canReset { Button("Reset study plan", systemImage: "arrow.counterclockwise") { sheet = .reset } }
            }.tint(.ink)
        }
    }

    private func removedBanner(_ session: PlanSession) -> some View {
        Banner("“\(session.title)” was removed.", tone: .neutral, icon: "trash") {
            HStack(spacing: 20) {
                AsyncButton("Undo") { try await store.restoreRemoved() }
                Button("Dismiss") { withAnimation { store.forgetRemoved() } }.foregroundStyle(Color.muted)
            }
            .buttonStyle(.roomy)
            .frame(minHeight: 32)
        }
    }
    #if DEBUG
    private static var hasOpenedLaunchSheet = false
    #endif
    private func openLaunchSheet() {
        #if DEBUG
        // Lets a screenshot start in a given state: -LPPlan schedule, progress, editor, log, calendars or session.
        guard AppConfig.usesPreviewServer, !Self.hasOpenedLaunchSheet, let value = UserDefaults.standard.string(forKey: "LPPlan") else { return }
        Self.hasOpenedLaunchSheet = true
        if let start = Section(rawValue: value) { section = start }
        let next = HomeModel.shared.today?.next?.session ?? store.upcoming
        if value == "editor" { sheet = .editor(next, store.today) }
        if value == "log", let next { sheet = .log(next) }
        if value == "calendars" { sheet = .calendars }
        if value == "reset" { sheet = .reset }
        if value == "session", let next, router.paths[.study, default: []].count < 2 { PlanStore.start(next, router) }
        #endif
    }
}

/// The plan or the progress on screen is an older one.
struct PlanErrorBanner: View {
    var store: PlanStore
    var body: some View {
        if store.isLoaded, let error = store.error {
            Banner(verbatim: error.isOffline ? loc("You are offline. This is your last saved plan. Changes need a connection.") : error.message, tone: .warning, icon: error.isOffline ? "wifi.slash" : "exclamationmark.triangle.fill") {
                AsyncButton("Try again") { await store.load() }.buttonStyle(.roomy).frame(minHeight: 32)
            }
        }
    }
}

// MARK: Today

private struct PlanTodaySection: View {
    var store: PlanStore
    var open: (PlanView.Sheet) -> Void
    @Binding var error: APIError?
    @Environment(Router.self) private var router

    var body: some View {
        if store.isEmpty {
            EmptyState("Plan your studying", message: "Choose what to study, your deadline and when you have time. You see the schedule before anything is saved.", icon: "calendar.badge.clock") {
                Button("Set up my plan") { router.open(.planGoal(nil)) }.buttonStyle(.primaryCompact)
                Button("Add a session yourself") { open(.editor(nil, store.today)) }
            }
            .frame(minHeight: 340)
        } else {
            let today = HomeModel.shared.today ?? StudyToday(), first = today.next?.session ?? store.upcoming
            let sessions = store.sessions(on: store.today).filter { $0.id != first?.id }
            if !today.left.isEmpty { StudyWorkTitle(work: today.left, day: nil) } else if !today.items.isEmpty { Label("Done for today", systemImage: "checkmark.circle.fill").font(.app(.headline)).foregroundStyle(Tone.success.ink) }
            if Platform.isMac {
                Columns {
                    work(first, sessions, today).column(spacing: 20)
                    // Starting over is in the menu at the top.
                    goals.column(spacing: 20)
                }
            } else {
                work(first, sessions, today)
                goals
                Button { open(.reset) } label: { Label("Reset study plan", systemImage: "arrow.counterclockwise") }.buttonStyle(.secondary)
            }
        }
    }

    @ViewBuilder private func work(_ first: PlanSession?, _ sessions: [PlanSession], _ today: StudyToday) -> some View {
        next(first)
        if let goal = store.catchUpGoal { catchUp(goal) } else if store.missedCount > 0 {
            // Their exam has passed, so there is nothing to plan them in.
            Banner(verbatim: loc("\(StudyText.sessions(store.missedCount)) missed"), tone: .warning, icon: "calendar.badge.exclamationmark") { AsyncButton("Skip") { try await store.skipMissed() }.buttonStyle(.roomy).frame(minHeight: 32) }
        }
        // The next session is at the top already, with the same actions.
        if !sessions.isEmpty || first?.date != store.today {
            VStack(alignment: .leading, spacing: 12) {
                SectionTitle(first?.date == store.today ? "Also today" : "Today") { Button("Add session") { open(.editor(nil, store.today)) }.buttonStyle(.roomy) }
                if sessions.isEmpty { Text("No sessions today.").font(.app(.subheadline)).foregroundStyle(Color.muted).card() }
                PlanSessionList(sessions: sessions, store: store, open: open, error: $error)
            }
        }
        if !today.reviews.isEmpty { reviews(today) }
    }

    /// Cards that are due but not part of a session today. With the sessions above they are the number at the top.
    private func reviews(_ today: StudyToday) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle("Reviews outside a session") {
                if today.reviews.count > 1 { Button("Review all") { router.open(.study(HomeModel.shared.otherReview)) }.buttonStyle(.roomy) }
            }
            StudyReviewRows(reviews: today.reviews).card(padding: 0)
        }
    }

    @ViewBuilder private func next(_ session: PlanSession?) -> some View {
        if let session {
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    Badge(verbatim: "\(PlanText.day(session.date, today: store.today)) · \(session.time)", tone: .brand, icon: "clock")
                    Spacer()
                    Text(verbatim: StudyText.minutes(session.duration)).font(.app(.subheadline)).foregroundStyle(Color.muted)
                    Menu { PlanSessionMenu(session: session, store: store, open: open, error: $error, isShort: true) } label: {
                        Label("Session actions", systemImage: "ellipsis").labelStyle(.iconOnly).foregroundStyle(Color.muted).frame(width: 44, height: 44).contentShape(.rect)
                    }
                    .padding(.vertical, -10).padding(.trailing, -12)
                }
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: session.title).font(.app(.title3).bold()).foregroundStyle(Color.ink)
                    Text(verbatim: StudyText.work(session)).font(.app(.subheadline)).foregroundStyle(Color.muted)
                }
                if !session.packID.isEmpty { Button(session.hasRun ? "Continue session" : "Start session") { PlanStore.start(session, router) }.buttonStyle(.primary) }
                HStack(spacing: 10) {
                    Button("Log study") { open(.log(session)) }.buttonStyle(.secondary)
                    Button("Reschedule") { open(.editor(session, session.date)) }.buttonStyle(.secondary)
                }
            }
            .card()
        } else {
            Banner("There is no upcoming session in your plan.", icon: "calendar") { Button("Add a session") { open(.editor(nil, store.today)) }.buttonStyle(.roomy).frame(minHeight: 32) }
        }
    }

    private func catchUp(_ goal: PlanGoal) -> some View {
        let missed = store.missed.count { $0.goalID == goal.id }
        return Banner(verbatim: missed > 0 ? loc("\(StudyText.sessions(missed)) missed. Look at a new schedule; nothing moves until you accept it.") : loc("Your progress changed the remaining work. Look at a new schedule; nothing moves until you accept it."),
                      tone: .warning, icon: "arrow.triangle.2.circlepath") { Button("Review a new schedule") { router.open(.planGoal(goal.id)) }.buttonStyle(.roomy).frame(minHeight: 32) }
    }

    private var goals: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle("Goals") { Button("New goal") { router.open(.planGoal(nil)) }.buttonStyle(.roomy) }
            if store.activeGoals.isEmpty { Text("A goal connects your packs to a deadline and plans the sessions.").font(.app(.subheadline)).foregroundStyle(Color.muted).card() }
            ForEach(store.activeGoals) { goal in PlanGoalCard(goal: goal, store: store) }
        }
    }
}

private struct PlanGoalCard: View {
    var goal: PlanGoal
    var store: PlanStore
    @State private var confirmsDelete = false
    @State private var error: APIError?
    @Environment(Router.self) private var router

    var body: some View {
        let progress = store.progress.goals.first { $0.id == goal.id }
        Button { router.open(.planGoal(goal.id)) } label: {
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .top) {
                    Text(verbatim: goal.title).font(.app(.headline)).foregroundStyle(Color.ink).multilineTextAlignment(.leading)
                    Spacer()
                    Badge(verbatim: PlanText.countdown(goal.examDate, today: store.today), tone: goal.examDate <= store.today ? .danger : .brand)
                }
                Text(verbatim: goal.packIDs.map { store.pack($0)?.title ?? loc("Study pack") }.joined(separator: " · ")).font(.app(.subheadline)).foregroundStyle(Color.muted).lineLimit(2).multilineTextAlignment(.leading)
                if let progress {
                    ProgressView(value: Double(progress.readiness), total: 100).tint(progress.isOnTrack ? Tone.success.ink : Tone.warning.ink)
                    Text("\(progress.readiness)% ready · \(StudyDay.label(goal.examDate, .dateTime.day().month().year()))").font(.app(.footnote)).foregroundStyle(Color.muted)
                }
            }
            .card()
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityHint("Opens the goal and its schedule")
        .contextMenu {
            Button("Edit goal and schedule", systemImage: "pencil") { router.open(.planGoal(goal.id)) }
            Button("Delete goal", systemImage: "trash", role: .destructive) { confirmsDelete = true }
        }
        .planGoalDeletion(goal, isPresented: $confirmsDelete, error: $error) {}
    }
}

extension View {
    /// Asks before a goal and its automatic sessions are removed.
    func planGoalDeletion(_ goal: PlanGoal?, isPresented: Binding<Bool>, error: Binding<APIError?>, onDeleted: @escaping () -> Void) -> some View {
        alert("Delete this study goal?", isPresented: isPresented) {
            Button("Cancel", role: .cancel) {}
            Button("Delete goal", role: .destructive) {
                guard let goal else { return }
                Task {
                    do {
                        try await PlanStore.shared.delete(goal)
                        Toasts.shared.show(loc("Goal deleted"))
                        onDeleted()
                    } catch let failure { error.wrappedValue = .from(failure) }
                }
            }
        } message: {
            Text("Its upcoming automatic sessions are removed too. Completed work, sessions in progress, sessions you added, study packs and learning progress are kept.")
        }
        .errorAlert(error)
    }
}

// MARK: Schedule

private struct PlanScheduleSection: View {
    var store: PlanStore
    var open: (PlanView.Sheet) -> Void
    @Binding var error: APIError?
    /// Scrolls to a day below the week.
    var jump: (String) -> Void
    @Environment(Router.self) private var router

    private var days: [String] { (0..<7).map { StudyDay.adding($0, to: store.weekStart) } }

    var body: some View {
        let days = days
        let sessions = store.visibleSessions.filter { $0.date >= days[0] && $0.date <= days[6] }, counted = sessions.filter { $0.status != .skipped }
        let colors = PlanText.colorIndexes(Set(store.visibleSessions.map(\.packID)))
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Button("Previous week", systemImage: "chevron.left") { move(-7) }
                Spacer()
                VStack(spacing: 2) {
                    Text(verbatim: "\(StudyDay.label(days[0])) – \(StudyDay.label(days[6], .dateTime.day().month().year()))").font(.app(.headline)).foregroundStyle(Color.ink)
                    Text("\(StudyText.minutes(counted.reduce(0) { $0 + $1.duration })) in \(StudyText.sessions(counted.count))").font(.app(.footnote)).foregroundStyle(Color.muted)
                }
                .accessibilityElement(children: .combine)
                Spacer()
                Button("Next week", systemImage: "chevron.right") { move(7) }
            }
            .labelStyle(.iconOnly)
            .buttonStyle(StudyIconButtonStyle())
            HStack(spacing: 4) { ForEach(days, id: \.self) { day in cell(day, sessions.filter { $0.date == day }, colors) } }
            if !days.contains(store.today) {
                Button("Back to this week") { Task { await store.showWeek(StudyDay.startOfWeek(store.today)) } }.font(.app(.subheadline).weight(.semibold)).buttonStyle(.roomy).frame(maxWidth: .infinity, minHeight: 32)
            }
        }
        .card(padding: 12)

        if store.isEmpty, store.visibleSessions.isEmpty {
            EmptyState("Your schedule starts with a goal", message: "Choose what to study, your deadline and when you have time.", icon: "calendar.badge.plus") {
                Button("Set up my plan") { router.open(.planGoal(nil)) }.buttonStyle(.primaryCompact)
            }
        } else {
            VStack(alignment: .leading, spacing: 8) { ForEach(days, id: \.self) { day in
                let list = sessions.filter { $0.date == day }
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text(verbatim: StudyDay.label(day, .dateTime.weekday(.wide).day().month())).font(.app(.headline)).foregroundStyle(day == store.today ? Color.brand : .ink)
                        if store.activeGoals.contains(where: { $0.examDate == day }) { Badge("Deadline", tone: .danger, icon: "flag.fill") }
                        Spacer()
                        if list.isEmpty { Text("Free").font(.app(.subheadline)).foregroundStyle(Color.muted) }
                        Button { open(.editor(nil, day)) } label: { Label("Add session", systemImage: "plus").labelStyle(.iconOnly).frame(width: 44, height: 40).contentShape(.rect) }.disabled(day < store.today)
                    }
                    PlanSessionList(sessions: list, store: store, open: open, error: $error)
                }
                // The days of the week above have the day itself as their id.
                .id("day-" + day)
                if day != days.last { Divider() }
            } }
        }
    }

    private func move(_ days: Int) { Task { await store.showWeek(StudyDay.adding(days, to: store.weekStart)) } }

    private func cell(_ day: String, _ sessions: [PlanSession], _ colors: [String: Int]) -> some View {
        let isToday = day == store.today
        return Button { jump(day) } label: { VStack(spacing: 5) {
            Text(verbatim: StudyDay.label(day, .dateTime.weekday(.narrow))).font(.app(.caption2).weight(.semibold)).foregroundStyle(Color.muted)
            Text(verbatim: StudyDay.label(day, .dateTime.day())).font(.app(.subheadline).weight(.semibold).monospacedDigit())
                .foregroundStyle(isToday ? .white : Color.ink)
                .frame(width: 32, height: 32)
                .background(isToday ? Color.brandFill : .clear, in: .circle)
            HStack(spacing: 3) {
                ForEach(sessions.prefix(3)) { Circle().fill(PlanText.color(colors[$0.packID])).frame(width: 5, height: 5) }
            }
            .frame(height: 6)
        }
        .frame(maxWidth: .infinity).contentShape(.rect) }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: "\(StudyDay.label(day, .dateTime.weekday(.wide).day().month())), \(StudyText.sessions(sessions.count))"))
    }
}

// MARK: Sessions

/// Sessions of one day, each with its actions in a menu.
private struct PlanSessionList: View {
    var sessions: [PlanSession]
    var store: PlanStore
    var open: (PlanView.Sheet) -> Void
    @Binding var error: APIError?
    @Environment(Router.self) private var router

    var body: some View {
        let colors = PlanText.colorIndexes(Set(store.visibleSessions.map(\.packID)))
        if !sessions.isEmpty {
            VStack(spacing: 10) { ForEach(sessions) { row($0, PlanText.color(colors[$0.packID])) } }
        }
    }

    private func row(_ session: PlanSession, _ color: Color) -> some View {
        HStack(spacing: 12) {
            RoundedRectangle(cornerRadius: 2).fill(color).frame(width: 4).padding(.vertical, 12)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: session.time).font(.app(.subheadline).weight(.semibold).monospacedDigit()).foregroundStyle(Color.ink)
                Text(verbatim: StudyText.minutes(session.duration)).font(.app(.caption)).foregroundStyle(Color.muted)
            }
            .frame(minWidth: 52, alignment: .leading)
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: session.title).font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink).lineLimit(2).strikethrough(session.status == .skipped)
                HStack(spacing: 5) {
                    if session.isLocked, session.status == .planned { Image(systemName: "lock.fill").accessibilityLabel("Locked") }
                    if session.status == .completed { Image(systemName: "checkmark.circle.fill").foregroundStyle(Tone.success.ink) }
                    Text(verbatim: detail(session))
                }
                .font(.app(.footnote)).foregroundStyle(Color.muted)
            }
            .padding(.vertical, 12)
            Spacer(minLength: 0)
            Menu { PlanSessionMenu(session: session, store: store, open: open, error: $error) } label: { Label("Session actions", systemImage: "ellipsis").labelStyle(.iconOnly).foregroundStyle(Color.muted).frame(width: 44, height: 44).contentShape(.rect) }
        }
        .padding(.leading, 6)
        .background(Color.surface, in: .rect(cornerRadius: Metrics.radius))
        .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Color.line.opacity(0.7)))
        .opacity(session.status == .skipped ? 0.65 : 1)
        .contentShape(.rect)
        .onTapGesture { if session.status == .planned, !session.packID.isEmpty { start(session) } else if session.status == .planned { open(.editor(session, session.date)) } }
        .contextMenu { PlanSessionMenu(session: session, store: store, open: open, error: $error) }
        .accessibilityElement(children: .contain)
    }

    private func detail(_ session: PlanSession) -> String {
        switch session.status {
        case .completed: StudyToday.isCovered(session) ? loc("Completed · cards studied outside the session") : session.isLogged ? loc("Completed · logged by you") : loc("Completed")
        case .skipped: loc("Skipped")
        default: session.hasRun ? loc("In progress · \(StudyText.work(session))") : StudyText.work(session)
        }
    }

    private func start(_ session: PlanSession) { PlanStore.start(session, router) }
}

/// What can be done with a session, in the menu of its row and of the session at the top.
private struct PlanSessionMenu: View {
    var session: PlanSession
    var store: PlanStore
    var open: (PlanView.Sheet) -> Void
    @Binding var error: APIError?
    /// For the session at the top, which has the other actions as buttons.
    var isShort = false
    @Environment(Router.self) private var router

    var body: some View {
        switch session.status {
        case .planned:
            if !isShort {
                if !session.packID.isEmpty { Button(session.hasRun ? "Continue session" : "Start session", systemImage: "play") { PlanStore.start(session, router) } }
                Button("Log study", systemImage: "checkmark.circle") { open(.log(session)) }
                Button("Change", systemImage: "pencil") { open(.editor(session, session.date)) }
            }
            Button("Skip", systemImage: "forward") { run { try await store.setStatus(.skipped, of: session) } }
            if session.hasRun { Button("Restart study run", systemImage: "arrow.counterclockwise") { open(.restart(session)) } }
            Button("Remove", systemImage: "trash", role: .destructive) { run { try await store.setStatus(.cancelled, of: session) } }
        case .completed:
            Button("Reopen session", systemImage: "arrow.uturn.backward") { run { try await store.reopen(session) } }
        case .skipped:
            Button("Plan again", systemImage: "calendar") { run { try await store.setStatus(.planned, of: session) } }
            Button("Remove", systemImage: "trash", role: .destructive) { run { try await store.setStatus(.cancelled, of: session) } }
        case .cancelled: EmptyView()
        }
    }
    private func run(_ action: @escaping () async throws -> Void) {
        Task { do { try await action() } catch { self.error = .from(error) } }
    }
}
