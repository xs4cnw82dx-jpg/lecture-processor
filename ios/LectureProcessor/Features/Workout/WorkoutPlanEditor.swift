import SwiftUI

/// Makes a plan of your own, or changes the running one from today on.
struct WorkoutPlanEditor: View {
    /// The plan that is being changed. Nil for a new one.
    var cycle: WorkoutCycle?
    var onDone: () -> Void
    private let least: Int
    @State private var plan: WorkoutPlan
    @State private var original: WorkoutPlan
    @State private var rule: WorkoutPlan.Deload
    @State private var start: Date
    @State private var picking: Slot?
    @State private var saving = false
    @State private var confirmsReplace = false
    @State private var confirmsClose = false
    @State private var error: APIError?
    @Environment(\.dismiss) private var dismiss
    @ScaledMetric(relativeTo: .subheadline) private var dayWidth = 40.0
    private var store: WorkoutStore { .shared }

    /// Where a chosen routine goes: a new workout on a day, or another routine for one that is there.
    private enum Slot: Identifiable {
        case new(weekday: Int), change(UUID)
        var id: String { switch self { case .new(let weekday): "new\(weekday)"; case .change(let id): id.uuidString } }
    }

    init(plan: WorkoutPlan, cycle: WorkoutCycle? = nil, onDone: @escaping () -> Void) {
        self.cycle = cycle
        self.onDone = onDone
        // A running plan cannot end before the week it is in; one that ended goes on when it gets more weeks.
        least = cycle.map { WorkoutMath.week(of: $0.startMonday, weeks: WorkoutLimits.weeks.upperBound) } ?? WorkoutLimits.weeks.lowerBound
        var plan = plan
        plan.setWeeks(max(plan.weeks, least), rule: plan.deload)
        _plan = State(initialValue: plan)
        _original = State(initialValue: plan)
        _rule = State(initialValue: plan.deload)
        // A plan that starts halfway a week begins with missed workouts.
        let monday = WorkoutMath.monday(.now)
        _start = State(initialValue: Calendar.current.isDateInToday(monday) ? monday : Calendar.current.date(byAdding: .day, value: 7, to: monday) ?? monday)
    }

    private var monday: Date { cycle.flatMap { Format.day($0.startMonday) } ?? WorkoutMath.monday(start) }

    var body: some View {
        Screen(spacing: 24) {
            basics
            week
            if !plan.days.isEmpty { muscles }
            deload
        }
        .safeAreaInset(edge: .bottom) { saveBar }
        // The keyboard is only for the name; the button may stay behind it.
        .ignoresSafeArea(.keyboard, edges: .bottom)
        .navigationTitle(cycle == nil ? "Your plan" : "Edit plan")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(plan != original)
        .toolbar {
            if cycle != nil || plan != original { ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { if plan == original { close() } else { confirmsClose = true } } } }
        }
        .sheet(item: $picking) { slot in
            WorkoutRoutinePicker { routine in
                switch slot {
                case .new(let weekday): plan.add(routine.id, on: weekday)
                case .change(let id): plan.change(id, routineID: routine.id)
                }
            }
        }
        .alert("Discard your changes?", isPresented: $confirmsClose) { Button("Discard changes", role: .destructive) { close() }; Button("Cancel", role: .cancel) {} }
        .workoutReplacePlanAlert($confirmsReplace) { save() }
        .errorAlert($error)
        .interactiveDismissDisabled(saving || plan != original)
    }

    private func close() { if cycle == nil { dismiss() } else { onDone() } }

    // MARK: Name and length

    private var basics: some View {
        VStack(spacing: 0) {
            TextField("Name", text: $plan.name, prompt: Text("Name of the plan")).font(.app(.title3).weight(.semibold)).submitLabel(.done).frame(minHeight: 56)
                .onChange(of: plan.name) { _, name in if name.count > 100 { plan.name = String(name.prefix(100)) } }
            Divider()
            HStack {
                Text(plan.weeks == 1 ? "1 week" : "\(plan.weeks) weeks").font(.app(.body).monospacedDigit()).foregroundStyle(Color.ink)
                Spacer()
                Stepper("Number of weeks", value: Binding(get: { plan.weeks }, set: { plan.setWeeks($0, rule: rule) }), in: least...WorkoutLimits.weeks.upperBound).labelsHidden()
            }
            .frame(minHeight: 56)
            .accessibilityElement(children: .combine)
            Divider()
            if cycle == nil { DatePicker("Start date", selection: Binding(get: { monday }, set: { start = $0 }), in: WorkoutMath.monday(.now)..., displayedComponents: .date).frame(minHeight: 56) }
            HStack {
                Text(cycle == nil ? "Runs from" : "Started").foregroundStyle(Color.ink)
                Spacer()
                Text("\(WorkoutFormat.date(Format.dayKey(monday))) to \(WorkoutFormat.planDate(Format.dayKey(WorkoutMath.end(of: monday, weeks: plan.weeks))))").foregroundStyle(Color.muted)
            }
            .font(.app(.subheadline)).frame(minHeight: 44)
        }
        .padding(.horizontal, 16)
        .card(padding: 0)
    }

    // MARK: The week

    private var week: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle("Your week") { Text("\(plan.days.count) × a week").foregroundStyle(Color.muted) }
            VStack(spacing: 0) {
                ForEach(1...7, id: \.self) { weekday in
                    day(weekday)
                    if weekday < 7 { Divider().padding(.leading, 16) }
                }
            }
            .card(padding: 0)
            Text("Tap a workout to change, move, copy or remove it.").font(.app(.footnote)).foregroundStyle(Color.muted)
        }
    }

    private func day(_ weekday: Int) -> some View {
        let items = plan.days(on: weekday)
        return HStack(alignment: .top, spacing: 10) {
            Text(verbatim: WorkoutMath.weekday(weekday, short: true)).font(.app(.subheadline).weight(.semibold)).foregroundStyle(items.isEmpty ? Color.muted : Color.ink).frame(width: dayWidth, height: 48, alignment: .leading)
                .accessibilityLabel(WorkoutMath.weekday(weekday))
            VStack(spacing: 6) {
                if items.isEmpty { Text("Rest").font(.app(.subheadline)).foregroundStyle(Color.muted).frame(maxWidth: .infinity, minHeight: 48, alignment: .leading) }
                ForEach(items) { chip($0) }
            }
            Button { picking = .new(weekday: weekday) } label: {
                Image(systemName: "plus").font(.app(.body).weight(.semibold)).foregroundStyle(plan.isFull ? Color.muted.opacity(0.5) : Color.brand).frame(width: 48, height: 48).contentShape(.rect)
            }
            .buttonStyle(WorkoutPressStyle())
            .disabled(plan.isFull)
            .accessibilityLabel("Add a workout on \(WorkoutMath.weekday(weekday, inSentence: true))")
        }
        .padding(.leading, 16).padding(.trailing, 4).padding(.vertical, 6)
    }

    private func chip(_ day: WorkoutPlan.Day) -> some View {
        let routine = store.routines.first { $0.id == day.routineID }
        return Menu {
            Section {
                Button("Another routine", systemImage: "arrow.triangle.2.circlepath") { picking = .change(day.id) }
                Toggle("Optional", systemImage: "questionmark.circle", isOn: Binding(get: { day.optional }, set: { plan.change(day.id, optional: $0) })).toggleStyle(.automatic)
            }
            Menu("Move to", systemImage: "arrow.right") { weekdays(except: day.weekday) { plan.move(day.id, to: $0) } }
            Menu("Also on", systemImage: "plus.square.on.square") { weekdays(except: nil) { plan.duplicate(day.id, to: $0) } }.disabled(plan.isFull)
            Section { Button("Remove", systemImage: "trash", role: .destructive) { plan.remove(day.id) } }
        } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 1) {
                    if let routine {
                        Text(verbatim: routine.name).font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.ink)
                        Text([loc("\(routine.setCount) sets"), day.optional ? loc("Optional") : ""].filter { !$0.isEmpty }.joined(separator: " · ")).font(.app(.footnote)).foregroundStyle(Color.muted)
                    } else {
                        Text("Deleted routine").font(.app(.subheadline).weight(.medium)).foregroundStyle(Tone.danger.ink)
                        Text("Choose another one").font(.app(.footnote)).foregroundStyle(Color.muted)
                    }
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                Image(systemName: "ellipsis").font(.app(.footnote).weight(.semibold)).foregroundStyle(Color.muted)
            }
            .padding(.horizontal, 12).padding(.vertical, 6)
            .frame(maxWidth: .infinity, minHeight: 48)
            .background(Color.surfaceSoft, in: .rect(cornerRadius: 14))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    private func weekdays(except own: Int?, _ action: @escaping (Int) -> Void) -> some View {
        ForEach((1...7).filter { $0 != own }, id: \.self) { weekday in Button { action(weekday) } label: { Text(verbatim: WorkoutMath.weekday(weekday)) } }
    }

    // MARK: Preview

    private var muscles: some View {
        let sets = plan.muscles(store.routines, store.data?.exercises ?? []), most = max(sets.map(\.all).max() ?? 1, 1)
        return VStack(alignment: .leading, spacing: 10) {
            SectionTitle("Sets in a week") { Text("\(sets.reduce(0) { $0 + $1.all })").foregroundStyle(Color.muted) }
            VStack(alignment: .leading, spacing: 12) {
                ForEach(sets) { item in
                    HStack(spacing: 12) {
                        Text(verbatim: item.name).foregroundStyle(Color.inkSoft).lineLimit(1).minimumScaleFactor(0.8).frame(width: 118, alignment: .leading)
                        GeometryReader { proxy in
                            HStack(spacing: 2) {
                                if item.sets > 0 { Capsule().fill(Color.brand).frame(width: max(6, proxy.size.width * Double(item.sets) / Double(most) - 2)) }
                                if item.optional > 0 { Capsule().fill(Color.brand.opacity(0.4)).frame(width: max(6, proxy.size.width * Double(item.optional) / Double(most) - 2)) }
                            }
                        }
                        .frame(height: 8)
                        Text(verbatim: "\(item.all)").foregroundStyle(Color.ink).monospacedDigit().frame(minWidth: 28, alignment: .trailing)
                    }
                    .font(.app(.subheadline))
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("\(item.name): \(item.all) sets")
                }
                if sets.contains(where: { $0.optional > 0 }) { Text("The light part comes from optional workouts.").font(.app(.footnote)).foregroundStyle(Color.muted) }
            }
            .card()
        }
    }

    // MARK: Deload weeks

    private var deload: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle("Deload weeks")
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text("Take it easy").foregroundStyle(Color.ink)
                    Spacer()
                    Picker("Deload weeks", selection: Binding(get: { rule }, set: { rule = $0; plan.setDeload($0) })) {
                        ForEach(WorkoutPlan.Deload.choices, id: \.self) { Text($0.name).tag($0) }
                    }
                    .labelsHidden().tint(.brand)
                }
                .frame(minHeight: 44)
                if rule == .chosen {
                    FlowLayout(spacing: 6) {
                        ForEach(1...plan.weeks, id: \.self) { week in
                            let isOn = plan.deloadWeeks.contains(week)
                            Button { plan.toggleDeload(week) } label: {
                                Text(verbatim: "\(week)").font(.app(.subheadline).weight(.semibold).monospacedDigit()).foregroundStyle(isOn ? .white : Color.inkSoft).frame(width: 44, height: 44).background(isOn ? Color.brandFill : Color.surfaceSoft, in: .rect(cornerRadius: 12)).contentShape(.rect)
                            }
                            .buttonStyle(WorkoutPressStyle())
                            .accessibilityLabel("Week \(week)")
                            .accessibilityAddTraits(isOn ? .isSelected : [])
                        }
                    }
                    .sensoryFeedback(.selection, trigger: plan.deloadWeeks)
                } else if !plan.deloadWeeks.isEmpty {
                    Text("Weeks \(plan.deloadWeeks.map(String.init).formatted(.list(type: .and).locale(AppLanguage.current)))").font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.ink)
                } else if case .every(let step) = rule { Text("This plan has fewer than \(step) weeks.").font(.app(.subheadline)).foregroundStyle(Color.muted) }
                Text("In a deload week every exercise has half of its sets, and the weights stay out of your progress.").font(.app(.footnote)).foregroundStyle(Color.muted)
            }
            .card()
        }
    }

    // MARK: Saving

    private var note: String? {
        guard let cycle else { return nil }
        // The built-in plan switches to other routines in week 6; a plan of your own does not.
        return cycle.plan == nil ? loc("Counts from today, with the same routines in every week. Workouts that are done stay.") : loc("Counts from today. Workouts that are done stay.")
    }

    private var saveBar: some View {
        let problem = plan.problem(store.routines)
        return VStack(spacing: 8) {
            if let note = problem ?? note { Text(note).font(.app(.footnote)).foregroundStyle(Color.muted).multilineTextAlignment(.center) }
            Button { if cycle == nil, store.cycle != nil { confirmsReplace = true } else { save() } } label: {
                Text(cycle == nil ? "Start plan" : "Save changes").opacity(saving ? 0 : 1).overlay { if saving { ProgressView().tint(.white) } }
            }
            .buttonStyle(WorkoutMainButtonStyle())
            .disabled(saving || problem != nil || (cycle != nil && plan.matches(original)))
        }
        .workoutBottomBar()
    }

    private func save() {
        saving = true
        Task {
            defer { saving = false }
            do {
                if let cycle { try await store.change(store.cycle?.id == cycle.id ? store.cycle ?? cycle : cycle, to: plan) } else { try await store.start(plan, monday: Format.dayKey(monday)) }
                Toasts.shared.show(cycle == nil ? loc("The plan is ready") : loc("Plan saved"))
                onDone()
            } catch { self.error = .from(error) }
        }
    }
}

extension WorkoutPlan.Deload {
    var name: LocalizedStringKey {
        switch self {
        case .none: "None"
        case .every(let step): "Every \(step) weeks"
        case .chosen: "Choose weeks"
        }
    }
}
