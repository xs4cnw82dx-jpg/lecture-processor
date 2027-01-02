import SwiftUI

/// Logging a workout: one exercise at a time, with the set in hand and the rest timer under the thumb.
struct WorkoutLoggerView: View {
    enum Sheet: Identifiable {
        case overview, add, replace(UUID), notes(UUID), loads(UUID), history(String), finish
        var id: String {
            switch self {
            case .overview: "overview"
            case .add: "add"
            case .replace(let id): "replace\(id)"
            case .notes(let id): "notes\(id)"
            case .loads(let id): "loads\(id)"
            case .history(let id): "history\(id)"
            case .finish: "finish"
            }
        }
    }

    @Environment(\.dismiss) private var dismiss
    @Environment(\.verticalSizeClass) private var vertical
    @Environment(\.horizontalSizeClass) private var horizontal
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var logger = WorkoutLogger()
    @State private var sheet: Sheet?
    @State private var removing: WorkoutEntry?
    private var store: WorkoutStore { .shared }
    private var rest: WorkoutRestTimer { .shared }

    var body: some View {
        NavigationStack {
            Group {
                if let log = store.active { training(log) } else if store.finished != nil { WorkoutSummaryView() } else {
                    EmptyState("No open workout", message: "Start one from the training screen.", icon: "figure.strengthtraining.traditional") {
                        Button("Close") { dismiss() }.buttonStyle(.primaryCompact)
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color.canvas)
        }
        .sheet(item: $sheet, content: sheetView)
        #if DEBUG
        .task { await runPreview() }
        #endif
        // Above the main button, which is needed for the next set.
        .overlay { ToastOverlay(clearance: Platform.isMac ? 16 : 84) }
        .onAppear { logger.takeOver(); keepAwake(true) }
        .onDisappear { keepAwake(false) }
        .onChange(of: store.active == nil) { _, closed in if closed { keepAwake(false); rest.stop() } }
        .sensoryFeedback(.impact(weight: .medium), trigger: logger.completions)
        .interactiveDismissDisabled()
    }

    private func discard() { sheet = nil; store.discardOpen(); dismiss() }
    private func keepAwake(_ on: Bool) { ScreenAwake.set("workout", on && store.active != nil && store.settings.keepAwake) }

    // MARK: Layout

    private func training(_ log: WorkoutLog) -> some View {
        layout(log)
            .onChange(of: log.session.exercises.map(\.id)) { logger.begin() }
            .navigationTitle(log.session.title)
            .navigationBarTitleDisplayMode(.inline)
            .plainBar()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(Platform.isMac ? "Close" : "Close, the workout stays open", systemImage: "chevron.down") { dismiss() }.tint(.ink) }
                ToolbarItem(placement: .principal) { WorkoutLoggerTitle(log: log) }
                // Not the button for Return on a Mac: there Return logs the set.
                ToolbarItem(placement: Platform.isMac ? .automatic : .confirmationAction) { Button("End") { sheet = .finish }.fontWeight(.semibold).tint(Platform.isMac ? .brandFill : .ink) }
            }
            .alert("Remove this exercise?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing) { entry in
                Button("Remove exercise", role: .destructive) { logger.remove(entry.id) }
                Button("Cancel", role: .cancel) {}
            } message: { Text("The sets you logged for “\($0.name)” are removed too.") }
    }

    @ViewBuilder private func layout(_ log: WorkoutLog) -> some View {
        if vertical == .compact || horizontal == .regular {
            HStack(spacing: 0) {
                pages(log)
                ScrollView { panel(log).padding(.top, 8) }.scrollBounceBehavior(.basedOnSize).frame(width: 380).background(Color.surface)
            }
        } else {
            VStack(spacing: 0) {
                pages(log)
                panel(log).background { UnevenRoundedRectangle(topLeadingRadius: 28, topTrailingRadius: 28).fill(Color.surface).ignoresSafeArea(edges: .bottom) }
            }
            .animation(reduceMotion ? nil : .snappy, value: rest.isRunning)
            .animation(reduceMotion ? nil : .snappy, value: logger.asked == nil)
        }
    }

    private func pages(_ log: WorkoutLog) -> some View {
        VStack(spacing: 0) {
            if log.session.exercises.count > 1 { WorkoutProgressStrip(entries: log.session.exercises, focus: logger.focus) { logger.show($0) }.padding(.horizontal, 14) }
            if log.session.exercises.isEmpty {
                ScrollView {
                    WorkoutSyncBanner(onlyProblems: true).padding(.horizontal, 16)
                    EmptyState("Which exercise first?", message: "Add one or more exercises. You can add others later.", icon: "dumbbell").padding(.top, 40)
                }
            } else {
                ScrollView(.horizontal) {
                    LazyHStack(spacing: 0) {
                        ForEach(log.session.exercises) { entry in
                            WorkoutExercisePage(logger: logger, entry: logger.shown(entry), phase: log.session.phase, next: logger.next(to: entry.id), onHistory: { sheet = .history(entry.exerciseID) }) { menu(entry) }
                                .containerRelativeFrame(.horizontal)
                                .id(entry.id)
                        }
                    }
                    .scrollTargetLayout()
                }
                .scrollIndicators(.hidden)
                .scrollTargetBehavior(.paging)
                .scrollPosition(id: Binding(get: { logger.focus }, set: { if let id = $0 { logger.show(id) } }))
                .animation(reduceMotion ? nil : .smooth(duration: 0.4), value: logger.focus)
            }
        }
    }

    // MARK: Control panel

    private func panel(_ log: WorkoutLog) -> some View {
        VStack(spacing: 10) {
            WorkoutRestBlock().transition(.opacity)
            if let (ref, entry, index) = logger.asked { WorkoutEffortRow(logger: logger, entry: entry, index: index, showsName: logger.focus != ref.entry).id(ref) }
            if let ref = logger.selected, let entry = log.session.exercises.first(where: { $0.id == ref.entry }), let index = entry.sets.firstIndex(where: { $0.id == ref.set }) {
                WorkoutSetControls(logger: logger, entry: entry, index: index).id(ref)
                buttons(log) { WorkoutSetButton(logger: logger, entry: entry, index: index) }
            } else if let next = logger.upcoming {
                exerciseDone(log)
                buttons(log) { Button { logger.show(next.id) } label: { Label { Text("Next: \(next.name)") } icon: { Image(systemName: "arrow.right") } }.buttonStyle(WorkoutMainButtonStyle()) }
            } else if log.session.exercises.isEmpty {
                Button("Add exercise", systemImage: "plus") { sheet = .add }.buttonStyle(WorkoutMainButtonStyle())
            } else {
                HStack {
                    Label("All sets are done", systemImage: "checkmark.circle.fill").font(.app(.headline)).foregroundStyle(Tone.success.ink)
                    Spacer()
                    WorkoutUndoButton(logger: logger)
                }
                .frame(minHeight: 44)
                Button("Add exercise", systemImage: "plus") { sheet = .add }.buttonStyle(WorkoutMainButtonStyle(isQuiet: true))
                buttons(log) { Button("Finish workout") { sheet = .finish }.buttonStyle(WorkoutMainButtonStyle()) }
            }
        }
        .onSubmit { logger.press() }
        // Very large text would push the sets off the screen.
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .padding(.horizontal, 16)
        .padding(.top, 12)
        .padding(.bottom, 8)
        .frame(maxWidth: Metrics.readableWidth)
        .frame(maxWidth: .infinity)
    }

    @ViewBuilder private func exerciseDone(_ log: WorkoutLog) -> some View {
        if let entry = logger.entry(logger.focus) {
            let tip = store.tip(after: entry, in: log.session)
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Next time").font(.app(.caption).weight(.medium)).foregroundStyle(Color.muted)
                    Text(tip.map { $0.goalText } ?? loc("Exercise done")).font(.app(.subheadline).weight(.semibold).monospacedDigit()).foregroundStyle(Color.ink)
                    if let tip { Text(tip.reason).font(.app(.footnote)).foregroundStyle(Color.inkSoft).lineLimit(3) }
                }
                .accessibilityElement(children: .combine)
                Spacer(minLength: 0)
                WorkoutUndoButton(logger: logger)
            }
            .frame(minHeight: 44)
        }
    }

    /// The main button with the list of exercises next to it.
    private func buttons<Main: View>(_ log: WorkoutLog, @ViewBuilder main: () -> Main) -> some View {
        HStack(spacing: 10) {
            if log.session.exercises.count > 0 {
                let position = (log.session.exercises.firstIndex { $0.id == logger.focus } ?? 0) + 1
                Button { sheet = .overview } label: {
                    VStack(spacing: 2) {
                        Image(systemName: "list.bullet").font(.app(.body).weight(.semibold))
                        Text(verbatim: "\(position)/\(log.session.exercises.count)").font(.app(.caption).weight(.semibold).monospacedDigit())
                    }
                    .foregroundStyle(Color.ink)
                    .frame(width: 64, height: 60)
                    .background(Color.surfaceSoft, in: .rect(cornerRadius: 18))
                    .contentShape(.rect)
                }
                .buttonStyle(WorkoutPressStyle())
                .accessibilityLabel("All exercises")
                .accessibilityValue("Exercise \(position) of \(log.session.exercises.count)")
            }
            main()
        }
    }

    // MARK: Menu of an exercise

    @ViewBuilder private func menu(_ entry: WorkoutEntry) -> some View {
        Button("Notes", systemImage: "note.text") { sheet = .notes(entry.id) }
        Button("Previous results", systemImage: "clock.arrow.circlepath") { sheet = .history(entry.exerciseID) }
        if entry.usesWeight {
            Section {
                Button("Add warm-up sets", systemImage: "flame") { logger.addWarmups(entry.id) }
                Button("Available weights", systemImage: "scalemass") { sheet = .loads(entry.id) }
            }
        }
        Section {
            if !entry.supersetID.isEmpty { Button("Remove superset", systemImage: "link") { logger.unpair(entry.id) } } else if let next = logger.next(to: entry.id) {
                Button { logger.pairWithNext(entry.id) } label: { Label("Superset with \(next.name)", systemImage: "link") }
            }
            Button("Replace exercise", systemImage: "arrow.triangle.2.circlepath") { sheet = .replace(entry.id) }
            Button("Remove exercise", systemImage: "trash", role: .destructive) { if entry.sets.contains(where: \.completed) { removing = entry } else { logger.remove(entry.id) } }
        }
    }

    @ViewBuilder private func sheetView(_ sheet: Sheet) -> some View {
        switch sheet {
        case .overview: WorkoutOverviewSheet(logger: logger, onAdd: { self.sheet = .add }, onDiscard: discard)
        case .add: WorkoutExercisePicker(title: "Add exercise", multiple: true) { logger.add($0) }
        case .replace(let id): WorkoutExercisePicker(title: "Replace exercise", multiple: false) { if let first = $0.first { logger.replace(id, with: first) } }
        case .notes(let id): if let entry = logger.entry(id) { WorkoutNotesView(title: entry.name, text: entry.notes) { logger.setNotes($0, id) } }
        case .loads(let id): if let entry = logger.entry(id) { WorkoutLoadGuide(name: entry.name, exerciseID: entry.exerciseID, loadType: entry.loadType) }
        case .history(let id): NavigationStack { WorkoutExerciseHistoryView(exerciseID: id).toolbar { ToolbarItem(placement: .confirmationAction) { ConfirmButton { self.sheet = nil } } } }
        case .finish: WorkoutFinishView(onDiscard: discard)
        }
    }

    #if DEBUG
    /// `complete5` completes five sets with the real controls; other steps open a sheet or finish.
    private func runPreview() async {
        for step in WorkoutPreview.steps.dropFirst() {
            try? await Task.sleep(for: .milliseconds(500))
            guard let session = store.active?.session else { return }
            if step.hasPrefix("complete") {
                for _ in 0..<(Int(step.dropFirst(8)) ?? 1) {
                    guard let selected = logger.selected else { break }
                    logger.complete(selected)
                    try? await Task.sleep(for: .milliseconds(60))
                }
            }
            switch step {
            case "finish": sheet = .finish
            case "add": sheet = .add
            case "overview": sheet = .overview
            case "loads": sheet = .loads(session.exercises[0].id)
            case "notes": sheet = .notes(session.exercises[0].id)
            case "history": sheet = .history(session.exercises[0].exerciseID)
            case "warmup": logger.addWarmups(session.exercises[0].id)
            case "pair": logger.pairWithNext(session.exercises[0].id)
            case "back": logger.show(session.exercises[0].id)
            case "correct": logger.show(session.exercises[0].id); logger.select(WorkoutSetRef(entry: session.exercises[0].id, set: session.exercises[0].sets[0].id))
            case "pause": store.setPaused(true)
            case "plank": logger.add(store.exercises.filter { $0.tracking == .duration }); if let last = store.active?.session.exercises.last { logger.show(last.id) }
            case "skiprest": rest.stop()
            case "shortrest": rest.start(12)
            case "end": store.finish(elapsed: 3480)
            case "discard": store.discard()
            default: break
            }
        }
    }
    #endif
}

/// The clock with the name of the workout.
struct WorkoutLoggerTitle: View {
    var log: WorkoutLog
    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 5) {
                if log.session.status == .paused { Image(systemName: "pause.fill").imageScale(.small).foregroundStyle(Tone.warning.ink) }
                WorkoutClock(log: log).font(.app(.headline).monospacedDigit()).foregroundStyle(Color.ink)
                if WorkoutStore.shared.sync == .waiting { Image(systemName: "icloud.slash").imageScale(.small).foregroundStyle(Tone.warning.ink).accessibilityLabel("Saved on this device, not sent yet") }
            }
            // On a Mac this stands next to the buttons, and the name is at the top already.
            if !Platform.isMac { Text(log.session.title).font(.app(.caption)).foregroundStyle(Color.muted).lineLimit(1) }
        }
        .accessibilityElement(children: .combine)
    }
}

/// How far each exercise is; the one on screen stands out.
struct WorkoutProgressStrip: View {
    var entries: [WorkoutEntry]
    var focus: UUID?
    /// A tap on a part goes to that exercise.
    var onTap: ((UUID) -> Void)?
    var body: some View {
        HStack(spacing: onTap == nil ? 4 : 0) {
            ForEach(entries) { entry in
                if let onTap {
                    let done = entry.sets.count(where: \.completed)
                    // Taller than the line itself, so it can be hit without looking.
                    Button { onTap(entry.id) } label: { bar(entry).padding(.horizontal, 2).frame(maxWidth: .infinity, minHeight: 34).contentShape(.rect.inset(by: -5)) }
                        .buttonStyle(WorkoutPressStyle())
                        .accessibilityLabel(entry.name)
                        .accessibilityValue("\(done) of \(entry.sets.count) sets")
                        .accessibilityAddTraits(entry.id == focus ? .isSelected : [])
                } else { bar(entry) }
            }
        }
        .frame(height: onTap == nil ? 8 : 34)
        .accessibilityElement(children: onTap == nil ? .ignore : .contain)
        .accessibilityHidden(onTap == nil)
        .sensoryFeedback(.selection, trigger: focus)
    }
    private func bar(_ entry: WorkoutEntry) -> some View {
        let done = Double(entry.sets.count(where: \.completed)), all = Double(max(entry.sets.count, 1))
        return Capsule().fill(entry.id == focus ? Color.brand.opacity(0.3) : Color.line)
            .overlay(alignment: .leading) { GeometryReader { Capsule().fill(done == all ? Tone.success.ink : .brand).frame(width: done > 0 ? max($0.size.height, $0.size.width * done / all) : 0) } }
            .frame(height: entry.id == focus ? 7 : 4)
    }
}

/// One exercise: its target, technique and sets.
struct WorkoutExercisePage<Options: View>: View {
    var logger: WorkoutLogger
    var entry: WorkoutEntry
    var phase: String
    var next: WorkoutEntry?
    var onHistory: () -> Void
    @ViewBuilder var options: () -> Options
    @State private var showsCues = false
    @State private var headerHeight = 100.0
    @State private var rowHeight = 50.0
    @State private var viewHeight = 0.0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var store: WorkoutStore { .shared }
    private var hasPast: Bool { !entry.previous.isEmpty }
    /// A deload week follows the plan.
    private var tip: WorkoutTip? { logger.session?.phase == "Semi-deload" ? nil : store.tip(for: entry) }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    WorkoutSyncBanner(onlyProblems: true)
                    VStack(alignment: .leading, spacing: 8) {
                        header
                        if let tip, entry.sets.contains(where: { !$0.completed }) { WorkoutTipRow(tip: tip, action: onHistory) }
                    }
                    .onGeometryChange(for: CGFloat.self, of: \.size.height) { headerHeight = $0 }
                    sets
                    WorkoutRestAlertPrompt()
                    if let next, entry.sets.contains(where: { !$0.completed }) { upNext(next) }
                }
                .padding(.horizontal, 16)
                .padding(.top, 4)
                .padding(.bottom, 16)
                .id("top")
                .frame(maxWidth: Metrics.readableWidth)
                .frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: logger.selected) { withAnimation(reduceMotion ? nil : .smooth) { keepInView(proxy) } }
            // The rest timer and the keyboard take room; the set in hand stays in view.
            .onGeometryChange(for: CGFloat.self, of: \.size.height) { height in viewHeight = height; keepInView(proxy) }
        }
    }

    /// From the top when the set in hand fits there, so the name of the exercise stays on screen.
    private func keepInView(_ proxy: ScrollViewProxy) {
        guard let selected = logger.selected, selected.entry == entry.id, let index = entry.sets.firstIndex(where: { $0.id == selected.set }) else { return }
        if headerHeight + 50 + rowHeight * Double(index + 1) < viewHeight { proxy.scrollTo("top", anchor: .top) } else { proxy.scrollTo(selected, anchor: .bottom) }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .top, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(entry.name).font(.app(.title2).bold()).foregroundStyle(Color.ink).accessibilityAddTraits(.isHeader)
                    Text([store.target(entry), entry.muscle].filter { !$0.isEmpty }.joined(separator: " · ")).font(.app(.subheadline)).foregroundStyle(Color.muted)
                    if !entry.supersetID.isEmpty { Badge("Superset", tone: .violet, icon: "link").padding(.vertical, 4) }
                }
                Spacer(minLength: 0)
                Menu { options() } label: { Image(systemName: "ellipsis").font(.app(.body).weight(.semibold)).foregroundStyle(Color.ink).frame(width: 44, height: 44).background(Color.surfaceSoft, in: .circle).contentShape(.circle) }
                    .accessibilityLabel("Options for \(entry.name)")
            }
            if !entry.technique.isEmpty || !entry.cues.isEmpty { cues }
            if !entry.notes.isEmpty { Label(entry.notes, systemImage: "note.text").font(.app(.footnote)).foregroundStyle(Color.inkSoft) }
        }
    }

    private var cues: some View {
        Button { withAnimation(reduceMotion ? nil : .snappy) { showsCues.toggle() } } label: {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text([entry.technique, entry.cues].filter { !$0.isEmpty }.joined(separator: showsCues ? "\n" : " · ")).lineLimit(showsCues ? nil : 1)
                Image(systemName: "chevron.down").rotationEffect(.degrees(showsCues ? 180 : 0)).font(.app(.caption).weight(.semibold))
                Spacer(minLength: 0)
            }
            .font(.app(.footnote)).foregroundStyle(Color.muted).multilineTextAlignment(.leading)
            .frame(minHeight: 30).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityHint(showsCues ? "Shows less" : "Shows the full technique")
    }

    // MARK: Sets

    private var sets: some View {
        let shown = logger.filled(entry)
        return VStack(spacing: 0) {
            HStack(spacing: 10) {
                Text("Set").lineLimit(1).fixedSize().frame(width: 30)
                Spacer()
                if hasPast { Text("Last time") }
                Color.clear.frame(width: 40, height: 1)
            }
            .font(.app(.caption).weight(.medium)).foregroundStyle(Color.muted)
            .padding(.horizontal, 10).padding(.top, 10).padding(.bottom, 4)
            .accessibilityHidden(true)
            ForEach(Array(entry.sets.enumerated()), id: \.element.id) { index, set in row(set, index, shown[index]).id(WorkoutSetRef(entry: entry.id, set: set.id)) }
            Button { logger.addSet(entry.id) } label: {
                Label("Add set", systemImage: "plus").font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.brand).frame(maxWidth: .infinity, minHeight: 46, alignment: .leading).padding(.leading, 14).contentShape(.rect)
            }
            .buttonStyle(.plain)
        }
        .padding(4)
        .background(Color.surface, in: .rect(cornerRadius: 20))
    }

    private func row(_ set: WorkoutSet, _ index: Int, _ shown: WorkoutSet) -> some View {
        let ref = WorkoutSetRef(entry: entry.id, set: set.id), isSelected = logger.selected == ref
        let value = WorkoutFormat.result(kg: shown.kg, reps: shown.reps, seconds: shown.seconds, tracking: entry.tracking)
        return HStack(spacing: 10) {
            Text(WorkoutFlow.label(entry, index))
                .font(.app(.subheadline).weight(.bold).monospacedDigit())
                .foregroundStyle(set.kind == .warmup ? Tone.warning.ink : isSelected ? Color.brand : Color.muted)
                .frame(width: 30)
            VStack(alignment: .leading, spacing: 1) {
                Text(entry.tracking == .duration && shown.seconds == 0 ? "–" : value).font(.app(.body).weight(set.completed || isSelected ? .semibold : .regular).monospacedDigit()).foregroundStyle(set.completed || isSelected ? Color.ink : Color.muted).lineLimit(1).minimumScaleFactor(0.7)
                if let detail = detail(set) { Text(detail).font(.app(.caption).monospacedDigit()).foregroundStyle(Color.muted) }
            }
            Spacer(minLength: 0)
            if let past = entry.past(for: index), entry.tracking != .duration {
                Text(entry.usesWeight ? "\(WorkoutFormat.number(past.kg, digits: 2)) × \(past.reps)" : "\(past.reps)").font(.app(.subheadline).monospacedDigit()).foregroundStyle(Color.muted)
            }
            Color.clear.frame(width: 40, height: 1)
        }
        .padding(.horizontal, 10)
        .frame(minHeight: 50)
        .onGeometryChange(for: CGFloat.self, of: \.size.height) { rowHeight = max(rowHeight, $0) }
        .background(isSelected ? Color.brandSoft : .clear, in: .rect(cornerRadius: 16))
        .contentShape(.rect)
        .onTapGesture { logger.select(ref) }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([WorkoutFlow.title(entry, index), value, detail(set) ?? "", entry.past(for: index).map { loc("last time \(WorkoutFormat.result(kg: $0.kg, reps: $0.reps, tracking: entry.tracking))") } ?? ""].filter { !$0.isEmpty }.joined(separator: ", "))
        .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction { logger.select(ref) }
        .overlay(alignment: .trailing) {
            Button {
                if set.completed { logger.uncheck(ref) } else if entry.tracking == .duration, shown.seconds == 0, logger.stopwatch?.ref != ref {
                    // Nothing was timed yet: the stopwatch button comes up instead.
                    logger.select(ref)
                } else { logger.complete(ref) }
            } label: {
                Image(systemName: set.completed ? "checkmark.circle.fill" : "circle")
                    .font(.app(.title2))
                    .foregroundStyle(set.completed ? Tone.success.ink : isSelected ? Color.brand : Color.muted.opacity(0.6))
                    .contentTransition(.symbolEffect(.replace))
                    .frame(width: 56, height: 50)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(set.completed ? "Mark \(WorkoutFlow.title(entry, index).lowercasedFirst) as not done" : "Complete \(WorkoutFlow.title(entry, index).lowercasedFirst)")
        }
    }

    /// Only what is out of the ordinary, or the effort of a set that is done.
    private func detail(_ set: WorkoutSet) -> String? {
        var parts: [String] = []
        if set.kind == .drop || set.kind == .failure { parts.append(set.kind.name) }
        if set.completed, WorkoutEffort.counts(set, entry.tracking), WorkoutStore.shared.settings.rpe, let effort = WorkoutEffort.text(set) { parts.append(effort) }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private func upNext(_ next: WorkoutEntry) -> some View {
        Button { logger.show(next.id) } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Next").font(.app(.caption).weight(.medium)).foregroundStyle(Color.muted)
                    Text(next.name).font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.inkSoft)
                }
                Spacer(minLength: 4)
                Text(store.target(next)).font(.app(.subheadline).monospacedDigit()).foregroundStyle(Color.muted)
                RowChevron()
            }
            .multilineTextAlignment(.leading)
            .padding(.horizontal, 14).frame(minHeight: 52).contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

/// All exercises of the open workout: jump to one, change the order, add or stop.
struct WorkoutOverviewSheet: View {
    var logger: WorkoutLogger
    var onAdd: () -> Void
    var onDiscard: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var confirmsDiscard = false
    private var store: WorkoutStore { .shared }

    var body: some View {
        NavigationStack {
            if let log = store.active {
                List {
                    Group {
                        Section {
                            ForEach(log.session.exercises) { entry in
                                Button { logger.show(entry.id); dismiss() } label: { row(entry) }.buttonStyle(.plain)
                                    .macMenu { MoveButtons(index: log.session.exercises.firstIndex { $0.id == entry.id } ?? 0, count: log.session.exercises.count) { logger.move(from: $0, to: $1) } }
                            }
                            .onMove { logger.move(from: $0, to: $1) }
                            Button("Add exercise", systemImage: "plus", action: onAdd).foregroundStyle(Color.brand).frame(minHeight: 32)
                        }
                        Section {
                            let isPaused = log.session.status == .paused
                            Button(isPaused ? "Continue the clock" : "Pause the clock", systemImage: isPaused ? "play" : "pause") { store.setPaused(!isPaused) }.foregroundStyle(Color.ink)
                        }
                        .frame(minHeight: 32)
                        Section { DeleteButton("Discard workout") { confirmsDiscard = true } }
                    }
                    .listRowBackground(Color.row)
                }
                .appBackground()
                // Shows the handles for changing the order.
                .reorders(.constant(.active))
                .navigationTitle("\(WorkoutMath.completedSets(log.session)) of \(WorkoutMath.plannedSets(log.session)) sets done")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { ConfirmButton { dismiss() } } }
                .alert("Discard this workout?", isPresented: $confirmsDiscard) {
                    Button("Discard workout", role: .destructive) { dismiss(); onDiscard() }
                    Button("Cancel", role: .cancel) {}
                } message: { Text("The sets you logged are removed.") }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func row(_ entry: WorkoutEntry) -> some View {
        let done = entry.sets.count(where: \.completed), isDone = done == entry.sets.count && done > 0
        return HStack(spacing: 12) {
            Image(systemName: isDone ? "checkmark.circle.fill" : done > 0 ? "circle.lefthalf.filled" : "circle").font(.app(.title3)).foregroundStyle(isDone ? Tone.success.ink : done > 0 ? Color.brand : Color.muted.opacity(0.6))
            VStack(alignment: .leading, spacing: 2) {
                Text(entry.name).font(.app(.body).weight(entry.id == logger.focus ? .semibold : .regular)).foregroundStyle(entry.id == logger.focus ? Color.brand : Color.ink)
                HStack(spacing: 4) {
                    if !entry.supersetID.isEmpty { Image(systemName: "link").imageScale(.small).accessibilityLabel("Superset") }
                    Text("\(done) of \(entry.sets.count) sets")
                }
                .font(.app(.footnote).monospacedDigit()).foregroundStyle(Color.muted)
            }
            Spacer(minLength: 0)
        }
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(entry.id == logger.focus ? .isSelected : [])
    }
}
