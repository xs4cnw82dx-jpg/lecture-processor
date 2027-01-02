import SwiftUI

/// Every routine: start, open, edit, delete, make a new one.
struct WorkoutRoutinesView: View {
    @State private var search = ""
    @State private var editing: WorkoutRoutine?
    @State private var deleting: WorkoutRoutine?
    private var store: WorkoutStore { .shared }

    var body: some View {
        let routines = store.routines.filter { $0.matches(search) }
        List {
            ForEach(WorkoutRoutineGroup.allCases) { group in
                let items = routines.filter(group.contains)
                if !items.isEmpty { Section(group.title) { ForEach(items, content: row) }.listRowBackground(Color.row) }
            }
        }
        .appBackground()
        .searchable(text: $search, prompt: "Search routines")
        .overlay {
            if routines.isEmpty {
                if search.isEmpty { EmptyState("No routines", message: "Make one with your own exercises, sets and rest.", icon: "list.bullet.rectangle") { Button("New routine") { editing = WorkoutRoutine(["id": ""]) }.buttonStyle(.primaryCompact) } } else { ContentUnavailableView.search(text: search) }
            }
        }
        .navigationTitle("Routines")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("New routine", systemImage: "plus") { editing = WorkoutRoutine(["id": ""]) }.tint(.ink) } }
        .reloads { await store.refresh() }
        .sheet(item: $editing) { WorkoutRoutineEditor(routine: $0) }
        .workoutDeleteRoutine($deleting)
    }

    private func row(_ routine: WorkoutRoutine) -> some View {
        let isActive = store.activeRoutineID == routine.id
        return HStack(spacing: 12) {
            NavigationLink { WorkoutRoutineView(routineID: routine.id) } label: {
                WorkoutRoutineTitle(routine: routine, active: isActive ? store.active : nil).frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 4)
            }
            .navigationLinkIndicatorVisibility(.hidden)
            WorkoutPlayButton(name: routine.name, isActive: isActive) { store.start(routine) }
        }
        .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 10))
        .swipeActions(edge: .trailing) {
            Button("Delete", systemImage: "trash") { deleting = routine }.tint(.deleteFill)
            Button("Edit", systemImage: "pencil") { editing = routine }.tint(.brandFill)
        }
        .contextMenu {
            Button("Edit", systemImage: "pencil") { editing = routine }
            Button("Duplicate", systemImage: "plus.square.on.square") { Task { do { try await store.duplicate(routine); Toasts.shared.show(loc("Routine duplicated")) } catch { Toasts.shared.show(error) } } }
            Button("Delete", systemImage: "trash", role: .destructive) { deleting = routine }
        }
    }
}

/// Own routines, and the ones that come with the built-in plan.
enum WorkoutRoutineGroup: Int, CaseIterable, Identifiable {
    case own, first, second
    var id: Int { rawValue }
    var title: LocalizedStringKey {
        switch self {
        case .own: "Own routines"
        case .first: "Built in, weeks 1–5"
        case .second: "Built in, weeks 6–10"
        }
    }
    func contains(_ routine: WorkoutRoutine) -> Bool {
        switch self {
        case .own: !routine.seeded
        case .first: routine.seeded && routine.block != 2
        case .second: routine.seeded && routine.block == 2
        }
    }
}

extension WorkoutRoutine {
    func matches(_ search: String) -> Bool {
        if search.isEmpty { return true }
        let words = [name, focus] + exercises.map { WorkoutStore.shared.name(of: $0) }
        return words.haveWords(of: search)
    }
    var setCount: Int { exercises.reduce(0) { $0 + $1.sets } }
}

/// The name of a routine with what it holds, or the running time when it is being done.
struct WorkoutRoutineTitle: View {
    var routine: WorkoutRoutine
    var active: WorkoutLog?
    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(routine.name).font(.app(.body).weight(.medium)).foregroundStyle(Color.ink)
            if let active { WorkoutRunningLabel(log: active).font(.app(.footnote)) } else { Text(detail).font(.app(.footnote)).foregroundStyle(Color.muted) }
        }
        .multilineTextAlignment(.leading)
    }
    private var detail: String {
        let last = WorkoutStore.shared.fullHistory.first { $0.sourceID == routine.id }
        return [loc("\(routine.exercises.count) exercises"), last.map { loc("last time \(WorkoutFormat.date($0.dayDone))") } ?? loc("\(routine.setCount) sets")].joined(separator: " · ")
    }
}

struct WorkoutRoutineView: View {
    var routineID: String
    @Environment(\.dismiss) private var dismiss
    @State private var editing: WorkoutRoutine?
    @State private var deleting: WorkoutRoutine?
    @State private var shares = false
    private var store: WorkoutStore { .shared }

    var body: some View {
        if let routine = store.routines.first(where: { $0.id == routineID }) {
            Screen {
                VStack(alignment: .leading, spacing: 4) {
                    Text(routine.name).font(.app(.title2).bold()).foregroundStyle(Color.ink)
                    Text([loc("\(routine.exercises.count) exercises"), loc("\(routine.setCount) sets")].joined(separator: " · ")).font(.app(.subheadline)).foregroundStyle(Color.muted)
                }
                WorkoutPlanList(items: routine.exercises)
            }
            .safeAreaInset(edge: .bottom) { WorkoutStartBar(isActive: store.activeRoutineID == routine.id) { store.start(routine) } }
            .navigationTitle("Routine")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button("Edit") { editing = routine }.tint(.ink)
                    Menu("Options", systemImage: "ellipsis") {
                        Button("Share routine", systemImage: "square.and.arrow.up") { shares = true }
                        Button("Duplicate", systemImage: "plus.square.on.square") { Task { do { try await store.duplicate(routine); Toasts.shared.show(loc("Routine duplicated")) } catch { Toasts.shared.show(error) } } }
                        Button("Delete", systemImage: "trash", role: .destructive) { deleting = routine }
                    }.tint(.ink)
                }
            }
            .sheet(item: $editing) { WorkoutRoutineEditor(routine: $0) }
            .workoutShare($shares, kind: "routine", sourceID: routine.id)
            .workoutDeleteRoutine($deleting) { dismiss() }
        }
    }
}

/// Picks a routine for a day of a plan, or makes a new one for it.
struct WorkoutRoutinePicker: View {
    var onPick: (WorkoutRoutine) -> Void
    @State private var search = ""
    @State private var creates = false
    @Environment(\.dismiss) private var dismiss
    private var store: WorkoutStore { .shared }

    var body: some View {
        let routines = store.routines.filter { $0.matches(search) }
        NavigationStack {
            List {
                Group {
                    Section { Button("New routine", systemImage: "plus") { creates = true }.foregroundStyle(Color.brand).frame(minHeight: 32) }
                    ForEach(WorkoutRoutineGroup.allCases) { group in
                        let items = routines.filter(group.contains)
                        if !items.isEmpty {
                            Section(group.title) {
                                ForEach(items) { routine in
                                    Button { onPick(routine); dismiss() } label: { WorkoutRoutineTitle(routine: routine).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(.rect) }.buttonStyle(.plain)
                                }
                            }
                        }
                    }
                }
                .listRowBackground(Color.row)
            }
            .appBackground()
            .searchable(text: $search, prompt: "Search routines")
            .navigationTitle("Choose a routine")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { dismiss() } } }
            .sheet(isPresented: $creates) { WorkoutRoutineEditor(routine: WorkoutRoutine(["id": ""])) { onPick($0); dismiss() } }
        }
    }
}

/// Creates or changes a routine. Changes also apply to the planned workouts that use it.
struct WorkoutRoutineEditor: View {
    @State private var draft: WorkoutRoutine
    @State private var original: WorkoutRoutine
    @State private var adds = false
    @State private var editing: WorkoutPlanItem?
    @State private var confirmsClose = false
    @Environment(\.dismiss) private var dismiss
    /// Gets a new routine after it was saved.
    private var onCreate: ((WorkoutRoutine) -> Void)?
    private var store: WorkoutStore { .shared }

    init(routine: WorkoutRoutine, onCreate: ((WorkoutRoutine) -> Void)? = nil) {
        _draft = State(initialValue: routine)
        _original = State(initialValue: routine)
        self.onCreate = onCreate
    }
    /// How many planned workouts change with this routine.
    private var planned: Int { (store.data?.occurrences ?? []).count { $0.status == .planned && $0.date >= Format.dayKey(.now) && $0.sourceID == original.id } }

    private var isNew: Bool { draft.id.isEmpty }

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    Section {
                        TextField("Name", text: $draft.name, prompt: Text("My routine")).onChange(of: draft.name) { _, name in if name.count > 100 { draft.name = String(name.prefix(100)) } }
                    } footer: { if !isNew, planned > 0 { Text("Planned workouts that change with this routine: \(planned). Open and completed workouts stay as they are.") } }
                    Section {
                        ForEach(draft.exercises) { item in
                            Button { editing = item } label: { row(item) }.buttonStyle(.plain)
                                .macMenu { MoveButtons(index: index(item) ?? 0, count: draft.exercises.count) { draft.exercises.move(fromOffsets: $0, toOffset: $1) }; Button("Delete", systemImage: "trash", role: .destructive) { remove { $0.id == item.id } } }
                        }
                        .onMove { draft.exercises.move(fromOffsets: $0, toOffset: $1) }
                        .onDelete { places in let ids = Set(places.map { draft.exercises[$0].id }); remove { ids.contains($0.id) } }
                        Button("Add exercises", systemImage: "plus") { adds = true }.disabled(draft.exercises.count >= WorkoutLimits.exercises).frame(minHeight: 32)
                    } header: { HStack { Text("Exercises"); Spacer(); if draft.exercises.count > 1 { EditButton().font(.app(.subheadline)).textCase(nil) } } } footer: { Text("Tap an exercise to change its sets, reps, weight and rest.") }
                }
                .listRowBackground(Color.row)
            }
            .appBackground()
            .navigationTitle(isNew ? "New routine" : "Edit routine")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { if draft == original { dismiss() } else { confirmsClose = true } } }
                ToolbarItem(placement: .confirmationAction) {
                    AsyncConfirmButton("Save") {
                        // The revision may have been renewed after a conflict.
                        if let current = store.data?.routines.first(where: { $0.id == draft.id }) { draft.revision = current.revision }
                        let changed = try await store.save(draft)
                        if isNew, let onCreate, let saved = store.data?.routines.last { onCreate(saved) }
                        Toasts.shared.show(changed > 0 ? loc("Routine saved, \(changed) planned workouts updated") : loc("Routine saved"))
                        dismiss()
                    }
                    .disabled(draft.name.trimmed.isEmpty || draft.exercises.isEmpty || draft == original)
                }
            }
            .alert("Discard your changes?", isPresented: $confirmsClose) { Button("Discard changes", role: .destructive) { dismiss() }; Button("Cancel", role: .cancel) {} }
            .sheet(isPresented: $adds) {
                WorkoutExercisePicker(title: "Add exercises", multiple: true) { exercises in
                    draft.exercises += exercises.prefix(WorkoutLimits.exercises - draft.exercises.count).map { WorkoutPlanItem(exercise: $0, defaultRest: store.settings.defaultRest) }
                }
            }
            .sheet(item: $editing) { item in
                WorkoutPlanItemEditor(item: item, exercise: store.data?.exercise(item.exerciseID), next: nextName(item), pairedWithNext: isPaired(item)) { changed, paired in apply(changed, paired) }
            }
        }
        .interactiveDismissDisabled(draft != original)
    }

    private func row(_ item: WorkoutPlanItem) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 3) {
                Text(store.name(of: item)).foregroundStyle(Color.ink)
                Text(verbatim: "\(item.sets) × \(item.repMin)–\(item.repMax) · \(WorkoutFormat.kg(item.startKg)) · \(WorkoutFormat.rest(item.restSeconds))").font(.app(.footnote).monospacedDigit()).foregroundStyle(Color.muted)
                if !item.supersetID.isEmpty { Badge("Superset", tone: .violet, icon: "link") }
            }
            Spacer()
            RowChevron()
        }
        .contentShape(.rect)
    }

    private func remove(_ isGone: (WorkoutPlanItem) -> Bool) {
        draft.exercises.removeAll(where: isGone)
        for (index, group) in WorkoutFlow.supersets(draft.exercises.map(\.supersetID)).enumerated() { draft.exercises[index].supersetID = group }
    }
    private func index(_ item: WorkoutPlanItem) -> Int? { draft.exercises.firstIndex { $0.id == item.id } }
    private func nextName(_ item: WorkoutPlanItem) -> String? {
        guard let index = index(item), index + 1 < draft.exercises.count else { return nil }
        return store.name(of: draft.exercises[index + 1])
    }
    private func isPaired(_ item: WorkoutPlanItem) -> Bool {
        guard let index = index(item), index + 1 < draft.exercises.count else { return false }
        return !item.supersetID.isEmpty && draft.exercises[index + 1].supersetID == item.supersetID
    }
    private func apply(_ changed: WorkoutPlanItem, _ paired: Bool) {
        guard let index = index(changed) else { return }
        let wasPaired = isPaired(changed)
        draft.exercises[index] = changed
        guard paired != wasPaired, index + 1 < draft.exercises.count else { return }
        let id = paired ? (changed.supersetID.isEmpty ? "superset-\(UUID().uuidString.prefix(8).lowercased())" : changed.supersetID) : ""
        if !paired, draft.exercises.count(where: { $0.supersetID == changed.supersetID }) > 2 { draft.exercises[index + 1].supersetID = ""; return }
        draft.exercises[index].supersetID = id
        draft.exercises[index + 1].supersetID = id
    }
}

/// Targets of one exercise in a routine.
struct WorkoutPlanItemEditor: View {
    @State var item: WorkoutPlanItem
    var exercise: WorkoutExercise?
    var next: String?
    @State var pairedWithNext: Bool
    var onSave: (WorkoutPlanItem, Bool) -> Void
    @Environment(\.dismiss) private var dismiss

    init(item: WorkoutPlanItem, exercise: WorkoutExercise?, next: String?, pairedWithNext: Bool, onSave: @escaping (WorkoutPlanItem, Bool) -> Void) {
        _item = State(initialValue: item)
        self.exercise = exercise
        self.next = next
        _pairedWithNext = State(initialValue: pairedWithNext)
        self.onSave = onSave
    }

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    Section {
                        Stepper(value: $item.sets, in: 1...WorkoutLimits.sets) { value("Sets", "\(item.sets)") }
                        Stepper(value: $item.repMin, in: 0...1000) { value("Minimum reps", "\(item.repMin)") }
                            .onChange(of: item.repMin) { _, value in item.repMax = max(item.repMax, value) }
                        Stepper(value: $item.repMax, in: item.repMin...1000) { value("Maximum reps", "\(item.repMax)") }
                    }
                    Section {
                        if exercise?.tracking != .bodyweight, exercise?.tracking != .duration {
                            let loads = WorkoutStore.shared.loads(for: exercise?.loadType ?? item.loadType, exerciseID: item.exerciseID)
                            WorkoutNumberRow(title: "Start weight (kg)", value: $item.startKg, range: 0...500) { up in item.startKg = WorkoutMath.step(item.startKg, up: up, loads: loads) }
                        }
                        Picker("Rest", selection: $item.restSeconds) { ForEach(WorkoutRestOptions.including(item.restSeconds), id: \.self) { Text(WorkoutFormat.rest($0)).tag($0) } }
                        if let next { Toggle(isOn: $pairedWithNext) { Text("Superset with \(next)") } }
                    }
                    Section("Technique") {
                        TextField("Technique", text: $item.technique, axis: .vertical)
                        TextField("Cues", text: $item.cues, axis: .vertical).lineLimit(2...6)
                    }
                }
                .listRowBackground(Color.row)
            }
            .appBackground()
            .navigationTitle(exercise?.name ?? item.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { ConfirmButton { onSave(item, pairedWithNext); dismiss() } }
            }
        }
    }

    private func value(_ title: LocalizedStringKey, _ text: String) -> some View {
        HStack { Text(title); Spacer(); Text(verbatim: text).foregroundStyle(Color.muted).monospacedDigit() }
    }
}

/// Chooses one or more exercises from the library.
struct WorkoutExercisePicker: View {
    var title: LocalizedStringKey
    var multiple: Bool
    var onPick: ([WorkoutExercise]) -> Void
    @State private var search = ""
    @State private var chosen: [String] = []
    @State private var creates = false
    @Environment(\.dismiss) private var dismiss
    private var store: WorkoutStore { .shared }

    var body: some View {
        let matches = store.exercises.filter { $0.matches(search) }
        let groups = Dictionary(grouping: matches) { $0.muscle.isEmpty ? loc("Other") : $0.muscle }.sorted { $0.key < $1.key }
        NavigationStack {
            List {
                Group {
                    ForEach(groups, id: \.key) { group in
                        Section(group.key) {
                            ForEach(group.value) { exercise in
                                Button { pick(exercise) } label: {
                                    HStack {
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(exercise.name).foregroundStyle(Color.ink)
                                            if !exercise.equipment.isEmpty { Text(exercise.equipment).font(.app(.footnote)).foregroundStyle(Color.muted) }
                                        }
                                        Spacer()
                                        if multiple { Image(systemName: chosen.contains(exercise.id) ? "checkmark.circle.fill" : "circle").font(.app(.title3)).foregroundStyle(chosen.contains(exercise.id) ? Color.brand : Color.muted.opacity(0.6)) }
                                    }
                                    .contentShape(.rect)
                                }
                                .buttonStyle(.plain)
                                .accessibilityAddTraits(chosen.contains(exercise.id) ? .isSelected : [])
                            }
                        }
                    }
                }
                .listRowBackground(Color.row)
            }
            .appBackground()
            .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Name, muscle group or equipment")
            .overlay {
                if matches.isEmpty { ContentUnavailableView { Label("No matching exercises", systemImage: "dumbbell") } actions: { Button("Create exercise") { creates = true } } }
            }
            .safeAreaInset(edge: .bottom) {
                if !chosen.isEmpty {
                    Button("Add \(chosen.count) exercises") { onPick(chosen.compactMap { id in store.exercises.first { $0.id == id } }); dismiss() }.buttonStyle(.primary).padding(16).background(.bar)
                }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { dismiss() } }
                ToolbarItem(placement: .primaryAction) { Button("Create exercise", systemImage: "plus") { creates = true }.tint(.ink) }
            }
            .sheet(isPresented: $creates) { WorkoutExerciseEditor(exercise: WorkoutExercise(["name": .string(search), "tracking_type": "weight_reps", "default_rest_seconds": 150])) }
        }
    }

    private func pick(_ exercise: WorkoutExercise) {
        guard multiple else { onPick([exercise]); dismiss(); return }
        if let index = chosen.firstIndex(of: exercise.id) { chosen.remove(at: index) } else { chosen.append(exercise.id) }
    }
}

struct WorkoutExerciseLibrary: View {
    @State private var search = ""
    @State private var editing: WorkoutExercise?
    private var store: WorkoutStore { .shared }

    var body: some View {
        let groups = Dictionary(grouping: store.exercises.filter { $0.matches(search) }) { $0.muscle.isEmpty ? loc("Other") : $0.muscle }.sorted { $0.key < $1.key }
        List {
            Group {
                ForEach(groups, id: \.key) { group in
                    Section(group.key) {
                        ForEach(group.value) { exercise in
                            NavigationLink { WorkoutExerciseHistoryView(exerciseID: exercise.id) } label: {
                                VStack(alignment: .leading, spacing: 2) {
                                    HStack { Text(exercise.name).foregroundStyle(Color.ink); if !exercise.seeded { Badge("Own", tone: .brand) } }
                                    Text([exercise.equipment, exercise.tracking.name].filter { !$0.isEmpty }.joined(separator: " · ")).font(.app(.footnote)).foregroundStyle(Color.muted)
                                }
                            }
                            .swipeActions {
                                Button("Archive", systemImage: "archivebox") { archive(exercise) }.tint(.archiveFill)
                                Button("Edit", systemImage: "pencil") { editing = exercise }.tint(.brandFill)
                            }
                            .contextMenu {
                                Button("Edit", systemImage: "pencil") { editing = exercise }
                                Button("Archive", systemImage: "archivebox", role: .destructive) { archive(exercise) }
                            }
                        }
                    }
                }
                let archived = (store.data?.exercises ?? []).filter { $0.archived && $0.matches(search) }
                if !archived.isEmpty {
                    Section("Archived") {
                        ForEach(archived) { exercise in
                            HStack { Text(exercise.name).foregroundStyle(Color.muted); Spacer(); AsyncButton("Restore") { var item = exercise; item.archived = false; try await store.save(item) }.buttonStyle(.borderless) }
                        }
                    }
                }
            }
            .listRowBackground(Color.row)
        }
        .appBackground()
        .searchable(text: $search, prompt: "Name, muscle group or equipment")
        .overlay { if groups.isEmpty, !search.isEmpty { ContentUnavailableView.search(text: search) } }
        .navigationTitle("Exercises")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Create exercise", systemImage: "plus") { editing = WorkoutExercise(["tracking_type": "weight_reps", "default_rest_seconds": 150]) }.tint(.ink) } }
        .sheet(item: $editing) { WorkoutExerciseEditor(exercise: $0) }
    }

    private func archive(_ exercise: WorkoutExercise) {
        Task {
            var item = exercise
            item.archived = true
            do { try await store.save(item); Toasts.shared.show(loc("Exercise archived")) } catch { Toasts.shared.show(error) }
        }
    }
}

struct WorkoutExerciseEditor: View {
    @State private var draft: WorkoutExercise
    @State private var original: WorkoutExercise
    @State private var confirmsClose = false
    @Environment(\.dismiss) private var dismiss
    private var store: WorkoutStore { .shared }

    init(exercise: WorkoutExercise) {
        _draft = State(initialValue: exercise)
        _original = State(initialValue: exercise)
    }

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    Section {
                        TextField("Name", text: $draft.name)
                        Picker("Weights", selection: Binding(get: { WorkoutGymLoad(rawValue: draft.loadType)?.rawValue ?? "" }, set: { draft.loadType = $0.isEmpty ? "Custom" : $0 })) {
                            Text("At home").tag("")
                            ForEach(WorkoutGymLoad.allCases) { Text(verbatim: $0.name).tag($0.rawValue) }
                        }
                        Picker("Tracking", selection: $draft.tracking) { ForEach(WorkoutTracking.allCases) { Text($0.name).tag($0) } }
                        Picker("Default rest", selection: $draft.restSeconds) { ForEach(WorkoutRestOptions.including(draft.restSeconds), id: \.self) { Text(WorkoutFormat.rest($0)).tag($0) } }
                    }
                    Section {
                        TextField("Muscle group", text: $draft.muscle)
                        let groups = Set(store.exercises.map(\.muscle)).filter { !$0.isEmpty }.sorted()
                        Menu("Choose a muscle group") { ForEach(groups, id: \.self) { group in Button(group) { draft.muscle = group } } }
                        TextField("Equipment", text: $draft.equipment)
                    }
                    Section {
                        Toggle(isOn: Binding(get: { draft.pairMultiplier == 2 }, set: { draft.pairMultiplier = $0 ? 2 : 1 })) { label("Two dumbbells", "Counts the weight per hand twice for volume") }
                        Toggle(isOn: $draft.bodyweightContributes) { label("Body weight counts", "Adds your body weight to the volume") }
                    }
                    Section("Notes") { TextField("Notes", text: $draft.notes, axis: .vertical).lineLimit(2...8) }
                }
                .listRowBackground(Color.row)
            }
            .appBackground()
            .navigationTitle(draft.id.isEmpty ? "Create exercise" : "Edit exercise")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { if draft == original { dismiss() } else { confirmsClose = true } } }
                ToolbarItem(placement: .confirmationAction) {
                    AsyncConfirmButton("Save") {
                        draft.name = String(draft.name.prefix(100)); draft.muscle = String(draft.muscle.prefix(80)); draft.equipment = String(draft.equipment.prefix(120))
                        // The revision may have been renewed after a conflict.
                        if let current = store.data?.exercises.first(where: { $0.id == draft.id }) { draft.revision = current.revision }
                        try await store.save(draft)
                        dismiss()
                    }
                    .disabled(draft.name.trimmed.isEmpty)
                }
            }
            .alert("Discard your changes?", isPresented: $confirmsClose) { Button("Discard changes", role: .destructive) { dismiss() }; Button("Cancel", role: .cancel) {} }
        }
        .interactiveDismissDisabled(draft != original)
    }

    private func label(_ title: LocalizedStringKey, _ detail: LocalizedStringKey) -> some View {
        VStack(alignment: .leading, spacing: 2) { Text(title); Text(detail).font(.app(.footnote)).foregroundStyle(Color.muted) }
    }
}
