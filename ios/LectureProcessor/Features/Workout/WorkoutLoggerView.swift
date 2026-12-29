import SwiftUI

/// Points at one set of the open workout.
struct WorkoutSetRef: Hashable {
    var entry: UUID
    var set: String
}

/// Logging a workout: the list of sets, with one set at a time in the control panel under the thumb.
struct WorkoutLoggerView: View {
    enum Sheet: Identifiable {
        case add, replace(UUID), notes(UUID), loads(UUID), history(String), finish
        var id: String {
            switch self {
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
    @State private var selected: WorkoutSetRef?
    @State private var sheet: Sheet?
    @State private var confirmsDiscard = false
    @State private var completedCount = 0
    private var store: WorkoutStore { .shared }
    private var rest: WorkoutRestTimer { .shared }

    var body: some View {
        NavigationStack {
            Group {
                if let log = store.active { logger(log) } else if store.finished != nil { WorkoutSummaryView() } else {
                    EmptyState("No open workout", message: "Start one from the Today page.", icon: "figure.strengthtraining.traditional") {
                        Button("Close") { dismiss() }.buttonStyle(.borderedProminent)
                    }
                }
            }
            .background(Color.canvas)
        }
        .sheet(item: $sheet, content: sheetView)
        #if DEBUG
        .task { await runPreview() }
        #endif
        .overlay { ToastOverlay() }
        .onAppear { keepAwake(true) }
        .onDisappear { keepAwake(false) }
        .onChange(of: store.active == nil) { _, closed in if closed { keepAwake(false); rest.stop() } }
        .sensoryFeedback(.impact(weight: .medium), trigger: completedCount)
        .interactiveDismissDisabled()
    }

    #if DEBUG
    /// `complete5` completes five sets with the real controls; other steps open a sheet or finish.
    private func runPreview() async {
        for step in WorkoutPreview.steps.dropFirst() {
            try? await Task.sleep(for: .milliseconds(500))
            guard let session = store.active?.session else { return }
            if step.hasPrefix("complete") {
                for _ in 0..<(Int(step.dropFirst(8)) ?? 1) {
                    guard let selected, let entry = store.active?.session.exercises.first(where: { $0.id == selected.entry }), let index = entry.sets.firstIndex(where: { $0.id == selected.set }) else { break }
                    complete(entry.id, selected.set, WorkoutSetPanel.reps(entry, index))
                    try? await Task.sleep(for: .milliseconds(60))
                }
            }
            switch step {
            case "finish": sheet = .finish
            case "add": sheet = .add
            case "loads": sheet = .loads(session.exercises[0].id)
            case "notes": sheet = .notes(session.exercises[0].id)
            case "history": sheet = .history(session.exercises[0].exerciseID)
            case "warmup": addWarmups(session.exercises[0])
            case "pair": pair(0)
            case "pause": store.setPaused(true)
            case "plank": add(store.exercises.filter { $0.tracking == .duration })
            case "skiprest": rest.stop()
            case "shortrest": rest.start(12)
            case "end": store.finish(elapsed: 3480)
            case "discard": store.discard()
            default: break
            }
        }
    }
    #endif

    private func keepAwake(_ on: Bool) {
        UIApplication.shared.isIdleTimerDisabled = on && store.active != nil && store.settings.keepAwake
    }

    // MARK: Layout

    private func logger(_ log: WorkoutLog) -> some View {
        let sideBySide = vertical == .compact || horizontal == .regular
        return ScrollViewReader { proxy in
            Group {
                if sideBySide {
                    HStack(spacing: 0) {
                        list(log)
                        Divider()
                        ScrollView { panel(log) }.scrollBounceBehavior(.basedOnSize).frame(width: 350).background(Color.surface)
                    }
                } else {
                    list(log).safeAreaInset(edge: .bottom, spacing: 0) {
                        panel(log).background(Color.surface.shadow(.drop(color: .black.opacity(0.12), radius: 10, y: -2)), ignoresSafeAreaEdges: .bottom)
                    }
                }
            }
            .onAppear {
                if selected == nil || !exists(selected, in: log) { selected = firstOpen(in: log.session) }
            }
            // Low enough to keep the name and technique of the exercise in view, and above the panel.
            .onChange(of: selected) { _, selected in
                guard let selected else { return }
                withAnimation(reduceMotion ? nil : .smooth) { proxy.scrollTo(selected, anchor: UnitPoint(x: 0.5, y: 0.62)) }
            }
        }
        .onChange(of: log.session.exercises.map(\.id)) { _, _ in
            if let current = store.active, !exists(selected, in: current) { selected = firstOpen(in: current.session) }
        }
        .navigationTitle(log.session.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Color.canvas, for: .navigationBar)
        .toolbarBackgroundVisibility(.visible, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Minimize workout", systemImage: "chevron.down") { dismiss() } }
            ToolbarItem(placement: .principal) {
                VStack(spacing: 0) {
                    Text(log.session.title).font(.subheadline.weight(.semibold)).lineLimit(1)
                    WorkoutClock(log: log).font(.caption.monospacedDigit()).foregroundStyle(log.session.status == .paused ? Tone.warning.ink : Color.muted)
                }
                .accessibilityElement(children: .combine)
            }
            ToolbarItem(placement: .confirmationAction) { Button("Finish") { sheet = .finish }.fontWeight(.semibold) }
        }
    }

    private func list(_ log: WorkoutLog) -> some View {
        Screen(spacing: 12) {
            metrics(log)
            WorkoutSyncBanner()
            WorkoutRestAlertPrompt()
            if log.session.exercises.isEmpty {
                EmptyState("Add your first exercise", message: "Choose from the exercise library.", icon: "dumbbell") {
                    Button("Add exercise") { sheet = .add }.buttonStyle(.borderedProminent)
                }
                .card()
            }
            ForEach(Array(log.session.exercises.enumerated()), id: \.element.id) { index, entry in
                WorkoutExerciseCard(entry: entry, phase: log.session.phase, selected: selected?.entry == entry.id ? selected?.set : nil,
                                    showsRPE: store.settings.rpe, onSelect: { select(entry, $0) }, onToggle: { toggle(entry, $0) },
                                    onChangeSets: { change in edit(entry.id, change) }, onAddSet: { addSet(entry) }) { menu(entry, index, log.session) }
                    .id(entry.id)
            }
            if !log.session.exercises.isEmpty {
                Button("Add exercise", systemImage: "plus") {
                    if log.session.exercises.count >= WorkoutLimits.exercises { Toasts.shared.show(loc("A workout can have \(WorkoutLimits.exercises) exercises."), error: true) } else { sheet = .add }
                }
                .buttonStyle(.secondary)
            }
            Button("Discard workout", role: .destructive) { confirmsDiscard = true }
                .frame(maxWidth: .infinity, minHeight: 44)
                .foregroundStyle(Tone.danger.ink)
                .alert("Discard this workout?", isPresented: $confirmsDiscard) {
                    Button("Discard workout", role: .destructive) { store.discard(); rest.stop(); dismiss() }
                    Button("Cancel", role: .cancel) {}
                } message: { Text("The sets you logged are removed.") }
        }
    }

    private func metrics(_ log: WorkoutLog) -> some View {
        let warmups = store.settings.warmupsInStatistics
        return HStack(spacing: 0) {
            Button { store.setPaused(log.session.status != .paused) } label: {
                metric(log.session.status == .paused ? "Paused" : "Duration") {
                    HStack(spacing: 5) {
                        WorkoutClock(log: log)
                        Image(systemName: log.session.status == .paused ? "play.circle.fill" : "pause.circle").font(.subheadline).foregroundStyle(Color.brand)
                    }
                }
            }
            .buttonStyle(.plain)
            .accessibilityHint(log.session.status == .paused ? "Continues the clock" : "Pauses the clock")
            metric("Volume") { Text(verbatim: WorkoutFormat.kg(WorkoutMath.volume(log.session, warmups: warmups), digits: 0)) }
            metric("Sets") { Text(verbatim: "\(WorkoutMath.completedSets(log.session, warmups: warmups))/\(WorkoutMath.plannedSets(log.session, warmups: warmups))") }
        }
        .card(padding: 8)
    }

    private func metric<Value: View>(_ title: LocalizedStringKey, @ViewBuilder value: () -> Value) -> some View {
        VStack(spacing: 2) {
            Text(title).font(.caption).foregroundStyle(Color.muted)
            value().font(.headline.monospacedDigit()).foregroundStyle(Color.ink).lineLimit(1).minimumScaleFactor(0.7)
        }
        .frame(maxWidth: .infinity, minHeight: 44)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }

    // MARK: Control panel

    @ViewBuilder private func panel(_ log: WorkoutLog) -> some View {
        VStack(spacing: 10) {
            WorkoutRestBar()
            if let selected, let entry = log.session.exercises.first(where: { $0.id == selected.entry }), let index = entry.sets.firstIndex(where: { $0.id == selected.set }) {
                WorkoutSetPanel(entry: entry, index: index, settings: store.settings, loads: store.data?.loads(for: entry.loadType) ?? [],
                                suggestedKg: store.suggestedKg(for: entry.exerciseID), onChange: { change in edit(entry.id) { change(&$0) } }, onComplete: { complete(entry.id, selected.set, $0) })
                    .id(selected)
            } else if !log.session.exercises.isEmpty {
                VStack(spacing: 10) {
                    Label("All sets are done", systemImage: "checkmark.circle.fill").font(.headline).foregroundStyle(Tone.success.ink)
                    Button("Finish workout") { sheet = .finish }.buttonStyle(.primary)
                }
            }
        }
        // Very large text would push the list of sets off the screen.
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(maxWidth: Metrics.readableWidth)
        .frame(maxWidth: .infinity)
    }

    // MARK: Menu of an exercise

    @ViewBuilder private func menu(_ entry: WorkoutEntry, _ index: Int, _ session: WorkoutSession) -> some View {
        Button("Notes", systemImage: "note.text") { sheet = .notes(entry.id) }
        Button("Previous results", systemImage: "clock.arrow.circlepath") { sheet = .history(entry.exerciseID) }
        if entry.usesWeight {
            Button("Add warm-up sets", systemImage: "flame") { addWarmups(entry) }
            Button("Load guide", systemImage: "scalemass") { sheet = .loads(entry.id) }
        }
        Section {
            if index > 0 { Button("Move up", systemImage: "arrow.up") { store.edit { $0.exercises.swapAt(index, index - 1) } } }
            if index < session.exercises.count - 1 {
                Button("Move down", systemImage: "arrow.down") { store.edit { $0.exercises.swapAt(index, index + 1) } }
                if entry.supersetID.isEmpty { Button("Pair with next exercise", systemImage: "link") { pair(index) } }
            }
            if !entry.supersetID.isEmpty { Button("Remove superset", systemImage: "link.badge.plus") { unpair(entry.supersetID) } }
        }
        Section {
            Button("Replace exercise", systemImage: "arrow.triangle.2.circlepath") { sheet = .replace(entry.id) }
            Button("Remove exercise", systemImage: "trash", role: .destructive) { store.edit { $0.exercises.removeAll { $0.id == entry.id } } }
        }
    }

    @ViewBuilder private func sheetView(_ sheet: Sheet) -> some View {
        switch sheet {
        case .add: WorkoutExercisePicker(title: "Add exercise", multiple: true) { add($0) }
        case .replace(let id): WorkoutExercisePicker(title: "Replace exercise", multiple: false) { if let first = $0.first { replace(id, with: first) } }
        case .notes(let id): if let entry = store.active?.session.exercises.first(where: { $0.id == id }) { WorkoutNotesView(title: entry.name, text: entry.notes) { text in edit(id) { $0.notes = text } } }
        case .loads(let id): if let entry = store.active?.session.exercises.first(where: { $0.id == id }) { WorkoutLoadGuide(name: entry.name, loadType: entry.loadType) }
        case .history(let id): NavigationStack { WorkoutExerciseHistoryView(exerciseID: id).toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { self.sheet = nil } } } }
        case .finish: WorkoutFinishView()
        }
    }

    // MARK: Changes

    private func edit(_ id: UUID, _ change: (inout WorkoutEntry) -> Void) {
        store.edit { session in
            guard let index = session.exercises.firstIndex(where: { $0.id == id }) else { return }
            change(&session.exercises[index])
        }
    }

    private func exists(_ ref: WorkoutSetRef?, in log: WorkoutLog) -> Bool {
        guard let ref else { return false }
        return log.session.exercises.first { $0.id == ref.entry }?.sets.contains { $0.id == ref.set } ?? false
    }

    private func firstOpen(in session: WorkoutSession) -> WorkoutSetRef? {
        for entry in session.exercises { if let set = entry.sets.first(where: { !$0.completed }) { return WorkoutSetRef(entry: entry.id, set: set.id) } }
        return nil
    }

    /// The set to do after this one: the paired exercise, the rest of this exercise, then the exercises that follow.
    private func next(after ref: WorkoutSetRef, in session: WorkoutSession) -> WorkoutSetRef? {
        guard let position = session.exercises.firstIndex(where: { $0.id == ref.entry }) else { return firstOpen(in: session) }
        let entry = session.exercises[position]
        func open(_ entry: WorkoutEntry) -> WorkoutSetRef? { entry.sets.first { !$0.completed }.map { WorkoutSetRef(entry: entry.id, set: $0.id) } }
        if !entry.supersetID.isEmpty, store.settings.supersetScrolling {
            let group = session.exercises.indices.filter { session.exercises[$0].supersetID == entry.supersetID }
            for index in group.filter({ $0 > position }) + group.filter({ $0 < position }) { if let ref = open(session.exercises[index]) { return ref } }
        }
        if let ref = open(entry) { return ref }
        return session.exercises[(position + 1)...].lazy.compactMap(open).first ?? firstOpen(in: session)
    }

    private func select(_ entry: WorkoutEntry, _ set: WorkoutSet) { selected = WorkoutSetRef(entry: entry.id, set: set.id) }

    private func toggle(_ entry: WorkoutEntry, _ set: WorkoutSet) {
        let ref = WorkoutSetRef(entry: entry.id, set: set.id)
        if set.completed {
            edit(entry.id) { entry in
                guard let index = entry.sets.firstIndex(where: { $0.id == set.id }) else { return }
                entry.sets[index].completed = false
                entry.sets[index].completedAt = ""
            }
            selected = ref
        } else if selected == ref, let index = entry.sets.firstIndex(where: { $0.id == set.id }) {
            complete(entry.id, set.id, WorkoutSetPanel.reps(entry, index))
        } else { selected = ref }
    }

    private func complete(_ entryID: UUID, _ setID: String, _ reps: Int) {
        guard let entry = store.active?.session.exercises.first(where: { $0.id == entryID }), let index = entry.sets.firstIndex(where: { $0.id == setID }) else { return }
        let wasDone = entry.sets[index].completed
        edit(entryID) { entry in
            if entry.tracking != .duration { entry.sets[index].reps = reps }
            entry.sets[index].completed = true
            if !wasDone { entry.sets[index].completedAt = Date.now.formatted(.iso8601) }
        }
        completedCount += 1
        guard let session = store.active?.session else { return }
        let ref = WorkoutSetRef(entry: entryID, set: setID)
        let following = next(after: ref, in: session)
        if !wasDone, entry.sets[index].kind != .drop, let following {
            rest.next = describe(following, in: session)
            rest.start(entry.restSeconds)
        } else if following == nil { rest.stop() }
        withAnimation(reduceMotion ? nil : .snappy) { selected = following }
    }

    private func describe(_ ref: WorkoutSetRef, in session: WorkoutSession) -> String {
        guard let entry = session.exercises.first(where: { $0.id == ref.entry }), let index = entry.sets.firstIndex(where: { $0.id == ref.set }) else { return "" }
        let load = entry.usesWeight ? ": " + WorkoutFormat.kg(entry.sets[index].kg) : ""
        return loc("\(entry.name), set \(index + 1)") + load
    }

    private func addSet(_ entry: WorkoutEntry) {
        guard entry.sets.count < WorkoutLimits.sets else { Toasts.shared.show(loc("An exercise can have \(WorkoutLimits.sets) sets."), error: true); return }
        let set = WorkoutSet(id: "set-\(entry.sets.count + 1)-\(Int(Date.now.timeIntervalSince1970 * 1000))", kg: entry.sets.last?.kg ?? 0, rpe: entry.lastRPE > 0 ? entry.lastRPE : 9)
        edit(entry.id) { $0.sets.append(set) }
        selected = WorkoutSetRef(entry: entry.id, set: set.id)
    }

    private func addWarmups(_ entry: WorkoutEntry) {
        guard let data = store.data else { return }
        let target = entry.sets.first { $0.kind != .warmup }?.kg ?? 0
        let stamp = Int(Date.now.timeIntervalSince1970 * 1000)
        let sets = WorkoutMath.warmups(target: target, loads: data.loads(for: entry.loadType), steps: data.warmupSteps).enumerated().map { index, step in
            WorkoutSet(id: "warmup-\(stamp)-\(index)", kind: .warmup, kg: step.kg, reps: step.reps)
        }
        guard entry.sets.count + sets.count <= WorkoutLimits.sets else { Toasts.shared.show(loc("An exercise can have \(WorkoutLimits.sets) sets."), error: true); return }
        edit(entry.id) { $0.sets.insert(contentsOf: sets, at: 0) }
        if let first = sets.first { selected = WorkoutSetRef(entry: entry.id, set: first.id) }
    }

    private func add(_ exercises: [WorkoutExercise]) {
        let previous = store.data?.previous ?? [:]
        let new = exercises.map { exercise in
            WorkoutEntry(adding: exercise, defaultRest: store.settings.defaultRest,
                         previous: previous[exercise.id] ?? store.previousSession(with: exercise.id)?.entry.sets.filter(\.completed).map(WorkoutPastSet.init) ?? [])
        }
        store.edit { $0.exercises = Array(($0.exercises + new).prefix(WorkoutLimits.exercises)) }
        if let first = new.first, selected == nil, let set = first.sets.first { selected = WorkoutSetRef(entry: first.id, set: set.id) }
    }

    private func replace(_ id: UUID, with exercise: WorkoutExercise) {
        let previous = store.data?.previous[exercise.id] ?? []
        edit(id) { entry in
            var next = WorkoutEntry(adding: exercise, defaultRest: store.settings.defaultRest, previous: previous)
            next.id = entry.id
            next.sets = entry.sets
            next.targetSets = entry.targetSets
            next.supersetID = entry.supersetID
            entry = next
        }
    }

    private func pair(_ index: Int) {
        store.edit { session in
            let id = session.exercises[index + 1].supersetID.isEmpty ? "superset-\(Int(Date.now.timeIntervalSince1970 * 1000))" : session.exercises[index + 1].supersetID
            session.exercises[index].supersetID = id
            session.exercises[index + 1].supersetID = id
        }
    }
    private func unpair(_ id: String) {
        store.edit { session in for index in session.exercises.indices where session.exercises[index].supersetID == id { session.exercises[index].supersetID = "" } }
    }
}

/// One exercise with its sets.
struct WorkoutExerciseCard<Options: View>: View {
    var entry: WorkoutEntry
    var phase: String
    var selected: String?
    var showsRPE: Bool
    var onSelect: (WorkoutSet) -> Void
    var onToggle: (WorkoutSet) -> Void
    var onChangeSets: ((inout WorkoutEntry) -> Void) -> Void
    var onAddSet: () -> Void
    @ViewBuilder var options: () -> Options
    @State private var showsCues = false

    private var isDone: Bool { !entry.sets.isEmpty && entry.sets.allSatisfy(\.completed) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top, spacing: 8) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(entry.name).font(.headline).foregroundStyle(Color.ink).accessibilityAddTraits(.isHeader)
                    Text([entry.muscle, entry.target].filter { !$0.isEmpty }.joined(separator: " · ")).font(.footnote).foregroundStyle(Color.muted)
                    if !entry.supersetID.isEmpty { Badge("Superset", tone: .violet, icon: "link") }
                }
                Spacer(minLength: 0)
                Menu("Options for \(entry.name)", systemImage: "ellipsis") { options() }
                    .labelStyle(.iconOnly)
                    .frame(width: 44, height: 44)
                    .contentShape(.rect)
                    .padding(.top, -10)
                    .padding(.trailing, -10)
            }
            .padding(.horizontal, 14)
            .padding(.top, 14)
            if !entry.technique.isEmpty || !entry.cues.isEmpty { cues }
            if !entry.notes.isEmpty {
                Label(entry.notes, systemImage: "note.text").font(.footnote).foregroundStyle(Color.inkSoft).padding(.horizontal, 14).padding(.top, 8)
            }
            VStack(spacing: 0) {
                ForEach(Array(entry.sets.enumerated()), id: \.element.id) { index, set in row(set, index).id(WorkoutSetRef(entry: entry.id, set: set.id)) }
            }
            .padding(.top, 8)
            HStack {
                Button("Add set", systemImage: "plus", action: onAddSet).font(.subheadline.weight(.semibold)).frame(minHeight: 44)
                Spacer()
                if isDone {
                    let advice = WorkoutMath.advice(entry, phase: phase)
                    Label(advice.text, systemImage: advice.icon).font(.footnote).foregroundStyle(Color.inkSoft).multilineTextAlignment(.trailing)
                }
            }
            .padding(.horizontal, 14)
            .padding(.bottom, 4)
        }
        .background(Color.surface, in: .rect(cornerRadius: Metrics.radius))
        .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(selected != nil ? Color.brand.opacity(0.6) : Color.line.opacity(0.7), lineWidth: selected != nil ? 1.5 : 1))
    }

    private var cues: some View {
        Button { showsCues.toggle() } label: {
            HStack(alignment: .top, spacing: 6) {
                VStack(alignment: .leading, spacing: 2) {
                    if !entry.technique.isEmpty { Text(entry.technique).fontWeight(.semibold) }
                    if !entry.cues.isEmpty { Text(entry.cues) }
                }
                .lineLimit(showsCues ? nil : 1)
                Spacer(minLength: 0)
                Image(systemName: "chevron.down").rotationEffect(.degrees(showsCues ? 180 : 0)).font(.caption.weight(.semibold))
            }
            .font(.footnote)
            .foregroundStyle(Color.inkSoft)
            .multilineTextAlignment(.leading)
            .padding(10)
            .background(Color.surfaceSoft, in: .rect(cornerRadius: 10))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 14)
        .padding(.top, 10)
        .accessibilityHint(showsCues ? "Shows less" : "Shows the full technique")
    }

    private func row(_ set: WorkoutSet, _ index: Int) -> some View {
        let isSelected = selected == set.id
        return HStack(spacing: 12) {
            Text(label(set, index))
                .font(.subheadline.weight(.bold).monospacedDigit())
                .foregroundStyle(set.kind == .normal ? Color.inkSoft : set.kind == .warmup ? Tone.warning.ink : Tone.danger.ink)
                .frame(width: 30, height: 30)
                .background(set.kind == .normal ? Color.surfaceSoft : set.kind == .warmup ? Tone.warning.soft : Tone.danger.soft, in: .circle)
            VStack(alignment: .leading, spacing: 2) {
                Text(value(set)).font(.body.weight(set.completed ? .semibold : .regular).monospacedDigit()).foregroundStyle(set.completed ? Color.ink : Color.inkSoft)
                if let past = entry.past(for: index) {
                    Text("Last time \(WorkoutFormat.result(kg: past.kg, reps: past.reps, rpe: past.rpe, tracking: entry.tracking, showRPE: showsRPE))").font(.caption.monospacedDigit()).foregroundStyle(Color.muted)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.leading, 14)
        .frame(minHeight: 52)
        .contentShape(.rect)
        .onTapGesture { onSelect(set) }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
        .accessibilityLabel(Text("Set \(index + 1), \(set.kind.name), \(value(set))"))
        .accessibilityAction { onSelect(set) }
        .padding(.trailing, 58)
        .overlay(alignment: .trailing) {
            Button { onToggle(set) } label: {
                Image(systemName: set.completed ? "checkmark.circle.fill" : "circle")
                    .font(.title2)
                    .foregroundStyle(set.completed ? Tone.success.ink : isSelected ? Color.brand : Color.muted.opacity(0.6))
                    .frame(width: 58, height: 52)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(set.completed ? "Mark set \(index + 1) as not done" : isSelected ? "Complete set \(index + 1)" : "Select set \(index + 1)")
        }
        .background(isSelected ? Color.brandSoft : set.completed ? Tone.success.soft.opacity(0.5) : .clear)
        .contextMenu {
            Picker("Set type", selection: Binding(get: { set.kind }, set: { kind in change(set) { $0.kind = kind } })) {
                ForEach(WorkoutSetKind.allCases) { Text($0.name).tag($0) }
            }
            Button("Remove set", systemImage: "trash", role: .destructive) { onChangeSets { $0.sets.removeAll { $0.id == set.id } } }
        }
    }

    private func change(_ set: WorkoutSet, _ change: (inout WorkoutSet) -> Void) {
        onChangeSets { entry in
            guard let index = entry.sets.firstIndex(where: { $0.id == set.id }) else { return }
            change(&entry.sets[index])
        }
    }

    private func label(_ set: WorkoutSet, _ index: Int) -> String {
        switch set.kind {
        case .normal: "\(entry.sets[...index].count { $0.kind == .normal })"
        case .warmup: loc("W")
        case .drop: loc("D")
        case .failure: loc("F")
        }
    }

    private func value(_ set: WorkoutSet) -> String {
        if set.completed || (set.reps > 0 && set.kind == .warmup) {
            return WorkoutFormat.result(kg: set.kg, reps: set.reps, rpe: set.rpe, seconds: set.seconds, tracking: entry.tracking, showRPE: showsRPE)
        }
        let reps = set.reps > 0 ? "\(set.reps)" : "\(entry.repMin)–\(entry.repMax)"
        switch entry.tracking {
        case .duration: return set.seconds > 0 ? Format.duration(Double(set.seconds)) : loc("Duration")
        case .bodyweight: return loc("\(reps) reps")
        default: return "\(WorkoutFormat.kg(set.kg)) × \(reps)"
        }
    }
}
