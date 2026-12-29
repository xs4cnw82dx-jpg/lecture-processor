import SwiftUI

/// The controls for the selected set. What it shows is what gets logged.
struct WorkoutSetPanel: View {
    var entry: WorkoutEntry
    var index: Int
    var settings: WorkoutSettings
    var loads: [Double]
    var suggestedKg: Double?
    var onChange: ((inout WorkoutEntry) -> Void) -> Void
    var onComplete: (_ reps: Int) -> Void
    @State private var stopwatch: Date?

    private var set: WorkoutSet { entry.sets[index] }
    private var past: WorkoutPastSet? { entry.past(for: index) }
    private static let rpeSteps: [Double] = [6, 7, 7.5, 8, 8.5, 9, 9.5, 10]

    /// The reps of the set, or the most likely number when none was entered: last time's, the previous set's, or the minimum.
    static func reps(_ entry: WorkoutEntry, _ index: Int) -> Int {
        let set = entry.sets[index]
        if set.reps > 0 || entry.tracking == .duration { return set.reps }
        if let past = entry.past(for: index), past.reps > 0 { return past.reps }
        if let last = entry.sets[..<index].last(where: { $0.completed && $0.kind == set.kind && $0.reps > 0 }) { return last.reps }
        return max(entry.repMin, 1)
    }

    var body: some View {
        VStack(spacing: 10) {
            header
            if past != nil || suggestion != nil { hints }
            if entry.tracking == .duration { duration } else {
                HStack(spacing: 12) {
                    if entry.usesWeight {
                        WorkoutStepper(title: entry.pairMultiplier == 2 ? "kg per hand" : entry.tracking == .assistedBodyweight ? "kg assistance" : "kg", value: WorkoutFormat.number(set.kg, digits: 2), decimal: true) { up in
                            setWeight(WorkoutMath.step(set.kg, up: up, loads: loads))
                        } onType: { setWeight(min(max($0, 0), 500)) }
                    }
                    let reps = Self.reps(entry, index)
                    WorkoutStepper(title: "reps", value: "\(reps)", isSuggestion: set.reps == 0) { up in
                        change { $0.reps = min(max(reps + (up ? 1 : -1), 1), 1000) }
                    } onType: { value in change { $0.reps = min(max(Int(value), 0), 1000) } }
                }
                if settings.rpe, set.kind != .warmup { effort }
            }
            Button(set.completed ? "Save set" : "Complete set", systemImage: "checkmark") {
                if let stopwatch { change { $0.seconds = Int(Date.now.timeIntervalSince(stopwatch)) } }
                stopwatch = nil
                onComplete(Self.reps(entry, index))
            }
            .buttonStyle(.primary)
        }
    }

    private var header: some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 1) {
                Text(entry.name).font(.subheadline.weight(.semibold)).foregroundStyle(Color.ink).lineLimit(1)
                Text("Set \(index + 1) of \(entry.sets.count)").font(.caption).foregroundStyle(Color.muted)
            }
            Spacer(minLength: 4)
            Menu {
                Picker("Set type", selection: Binding(get: { set.kind }, set: { kind in change { $0.kind = kind } })) {
                    ForEach(WorkoutSetKind.allCases) { Text($0.name).tag($0) }
                }
            } label: { chip(Text(set.kind.name), icon: "chevron.up.chevron.down") }
            .accessibilityLabel("Set type, \(set.kind.name)")
            Menu {
                Picker("Rest after a set", selection: Binding(get: { entry.restSeconds }, set: { seconds in onChange { $0.restSeconds = seconds } })) {
                    ForEach(WorkoutRestOptions.including(entry.restSeconds), id: \.self) { Text(WorkoutFormat.rest($0)).tag($0) }
                }
                if !entry.restRange.isEmpty { Text("Recommended: \(entry.restRange)") }
            } label: { chip(Text(WorkoutFormat.rest(entry.restSeconds)), icon: "timer") }
            .accessibilityLabel("Rest after a set, \(WorkoutFormat.rest(entry.restSeconds))")
        }
    }

    private func chip(_ text: Text, icon: String) -> some View {
        HStack(spacing: 4) { Image(systemName: icon).imageScale(.small); text }
            .font(.footnote.weight(.medium)).foregroundStyle(Color.inkSoft).lineLimit(1)
            .padding(.horizontal, 10).frame(minHeight: 36).background(Color.surfaceSoft, in: .capsule).padding(.vertical, 4).contentShape(.rect)
    }

    /// The progression rule says to use more weight than last time.
    private var suggestion: Double? {
        guard let suggestedKg, set.kind == .normal, !set.completed, let past, suggestedKg > past.kg + 0.001, abs(set.kg - suggestedKg) > 0.001 else { return nil }
        return suggestedKg
    }

    private var hints: some View {
        HStack(spacing: 8) {
            if let past {
                Button {
                    change { $0.reps = past.reps }
                    if entry.usesWeight { setWeight(past.kg) }
                } label: {
                    hint(Text("Last time \(WorkoutFormat.result(kg: past.kg, reps: past.reps, rpe: past.rpe, tracking: entry.tracking, showRPE: settings.rpe))"), icon: "clock.arrow.circlepath", tone: .neutral)
                }
                .accessibilityHint("Copies these values")
            }
            if let suggestion {
                Button { setWeight(suggestion) } label: { hint(Text("Try \(WorkoutFormat.kg(suggestion))"), icon: "arrow.up", tone: .success) }
            }
            Spacer(minLength: 0)
        }
        .buttonStyle(.plain)
    }

    private func hint(_ text: Text, icon: String, tone: Tone) -> some View {
        HStack(spacing: 5) { Image(systemName: icon).imageScale(.small); text.lineLimit(1).minimumScaleFactor(0.8) }
            .font(.footnote.monospacedDigit()).foregroundStyle(tone == .neutral ? Color.inkSoft : tone.ink)
            .padding(.horizontal, 10).frame(minHeight: 34).background(tone.soft, in: .capsule).padding(.vertical, 5).contentShape(.rect).padding(.vertical, -5)
    }

    private var effort: some View {
        VStack(alignment: .leading, spacing: 5) {
            let target = index == entry.sets.count - 1 ? entry.lastRPE : entry.earlyRPE
            HStack {
                Text("Effort (RPE)")
                Spacer()
                Text("target \(WorkoutFormat.number(target))")
            }
            .font(.caption).foregroundStyle(Color.muted)
            HStack(spacing: 4) {
                ForEach(Self.rpeSteps, id: \.self) { value in
                    let isOn = abs(set.rpe - value) < 0.01
                    Button { change { $0.rpe = value } } label: {
                        Text(verbatim: WorkoutFormat.number(value))
                            .font(.subheadline.weight(isOn ? .bold : .medium).monospacedDigit())
                            .lineLimit(1).minimumScaleFactor(0.6)
                            .foregroundStyle(isOn ? Color.white : Color.inkSoft)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .background(isOn ? Color.brandFill : Color.surfaceSoft, in: .rect(cornerRadius: 10))
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("RPE \(WorkoutFormat.number(value))")
                    .accessibilityAddTraits(isOn ? .isSelected : [])
                }
            }
            .sensoryFeedback(.selection, trigger: set.rpe)
        }
    }

    private var duration: some View {
        VStack(spacing: 10) {
            if let stopwatch {
                TimelineView(.periodic(from: stopwatch, by: 1)) { context in
                    Text(verbatim: Format.duration(context.date.timeIntervalSince(stopwatch))).font(.system(.largeTitle, design: .rounded).weight(.bold).monospacedDigit()).foregroundStyle(Color.ink)
                }
                Button("Stop", systemImage: "stop.fill") {
                    change { $0.seconds = Int(Date.now.timeIntervalSince(stopwatch)) }
                    self.stopwatch = nil
                }
                .buttonStyle(.secondary)
            } else {
                WorkoutStepper(title: "seconds", value: "\(set.seconds)") { up in change { $0.seconds = min(max($0.seconds + (up ? 5 : -5), 0), 86_400) } }
                    onType: { value in change { $0.seconds = min(max(Int(value), 0), 86_400) } }
                Button("Start stopwatch", systemImage: "stopwatch") { stopwatch = .now }.buttonStyle(.secondary)
            }
        }
    }

    private func change(_ change: (inout WorkoutSet) -> Void) { onChange { if $0.sets.indices.contains(index) { change(&$0.sets[index]) } } }

    /// Later sets that still had the same weight follow along.
    private func setWeight(_ kg: Double) {
        let old = set
        onChange { entry in
            guard entry.sets.indices.contains(index) else { return }
            entry.sets[index].kg = kg
            guard !old.completed else { return }
            for later in entry.sets.indices where later > index && !entry.sets[later].completed && entry.sets[later].kind == old.kind && abs(entry.sets[later].kg - old.kg) < 0.001 {
                entry.sets[later].kg = kg
            }
        }
    }
}

enum WorkoutRestOptions {
    static let values = [0, 60, 90, 120, 150, 180, 210, 300]
    static func including(_ value: Int) -> [Int] { values.contains(value) ? values : (values + [value]).sorted() }
}

/// A number with large − and + buttons. Tapping the number opens the keyboard.
struct WorkoutStepper: View {
    var title: LocalizedStringKey
    var value: String
    var isSuggestion = false
    var decimal = false
    var onStep: (_ up: Bool) -> Void
    var onType: (Double) -> Void
    @State private var text = ""
    @FocusState private var focused: Bool

    init(title: LocalizedStringKey, value: String, isSuggestion: Bool = false, decimal: Bool = false, onStep: @escaping (_ up: Bool) -> Void, onType: @escaping (Double) -> Void) {
        self.title = title; self.value = value; self.isSuggestion = isSuggestion; self.decimal = decimal; self.onStep = onStep; self.onType = onType
    }

    var body: some View {
        HStack(spacing: 0) {
            button("minus", up: false)
            VStack(spacing: 0) {
                TextField("", text: $text, prompt: Text(verbatim: value))
                    .font(.system(.title, design: .rounded).weight(.bold).monospacedDigit())
                    .foregroundStyle(isSuggestion ? Color.muted : Color.ink)
                    .multilineTextAlignment(.center)
                    .keyboardType(decimal ? .decimalPad : .numberPad)
                    .minimumScaleFactor(0.5)
                    .focused($focused)
                Text(title).font(.caption2).foregroundStyle(Color.muted).lineLimit(1).minimumScaleFactor(0.8)
            }
            .contentShape(.rect)
            .onTapGesture { focused = true }
            button("plus", up: true)
        }
        .frame(maxWidth: .infinity, minHeight: 60)
        .background(Color.surfaceSoft, in: .rect(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(focused ? Color.brand : .clear, lineWidth: 2))
        .sensoryFeedback(.selection, trigger: value)
        .onAppear { text = value }
        .onChange(of: value) { if !focused { text = value } }
        // An empty field with the old value as a hint, so typing replaces it.
        .onChange(of: focused) { _, focused in text = focused ? "" : value }
        .onChange(of: text) { _, text in if focused, let number = WorkoutFormat.parse(text) { onType(number) } }
        .accessibilityElement(children: .contain)
        .toolbar { if focused { ToolbarItemGroup(placement: .keyboard) { Spacer(); Button("Done") { focused = false }.fontWeight(.semibold) } } }
    }

    private func button(_ icon: String, up: Bool) -> some View {
        Button { onStep(up) } label: {
            Image(systemName: icon).font(.title3.weight(.bold)).foregroundStyle(Color.brand).frame(width: 50, height: 60).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .buttonRepeatBehavior(.enabled)
        .accessibilityLabel(up ? Text("More, \(Text(title))") : Text("Less, \(Text(title))"))
        .accessibilityValue(value)
    }
}

/// The running rest with its remaining time.
struct WorkoutRestBar: View {
    private var rest: WorkoutRestTimer { .shared }
    var body: some View {
        if rest.isRunning {
            TimelineView(.periodic(from: .now, by: 0.25)) { context in
                let left = rest.remaining(at: context.date)
                VStack(spacing: 8) {
                    HStack(spacing: 8) {
                        VStack(alignment: .leading, spacing: 0) {
                            Text("Rest").font(.caption.weight(.medium)).foregroundStyle(Color.muted)
                            Text(verbatim: Format.duration(left.rounded(.up))).font(.system(.title, design: .rounded).weight(.bold).monospacedDigit()).foregroundStyle(left <= 10 ? Tone.warning.ink : Color.ink)
                        }
                        .accessibilityElement(children: .combine)
                        Spacer(minLength: 0)
                        button("−15") { rest.adjust(-15) }.accessibilityLabel("15 seconds less rest")
                        button("+15") { rest.adjust(15) }.accessibilityLabel("15 seconds more rest")
                        button("Skip") { rest.stop() }
                    }
                    ProgressView(value: min(left, rest.total), total: max(rest.total, 1)).tint(left <= 10 ? Tone.warning.ink : .brand).accessibilityHidden(true)
                }
            }
            .transition(.move(edge: .bottom).combined(with: .opacity))
        }
    }
    private func button(_ title: LocalizedStringKey, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).font(.subheadline.weight(.semibold).monospacedDigit()).foregroundStyle(Color.brand).lineLimit(1).padding(.horizontal, 12).frame(minWidth: 52, minHeight: 44).background(Color.brandSoft, in: .rect(cornerRadius: 12)).contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

/// Offered once, when the first rest starts.
struct WorkoutRestAlertPrompt: View {
    @AppStorage("workoutRestAlertAsked") private var asked = false
    private var store: WorkoutStore { .shared }
    var body: some View {
        if !asked, !store.settings.restNotifications, WorkoutRestTimer.shared.isRunning {
            Banner("Get a notification when your rest is over while the phone is locked.", icon: "bell.fill") {
                HStack(spacing: 20) {
                    AsyncButton("Turn on") {
                        guard await WorkoutRestTimer.allowNotifications() else { asked = true; return }
                        var settings = store.settings
                        settings.restNotifications = true
                        try await store.saveProfile(["settings": settings.json])
                        asked = true
                    }
                    Button("Not now") { asked = true }
                }
                .frame(minHeight: 32)
            }
        }
    }
}

/// Private notes for one exercise, saved while typing.
struct WorkoutNotesView: View {
    var title: String
    @State var text: String
    var onChange: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            TextEditor(text: $text)
                .focused($focused)
                .scrollContentBackground(.hidden)
                .padding(12)
                .background(Color.surface, in: .rect(cornerRadius: Metrics.smallRadius))
                .padding(16)
                .background(Color.canvas)
                .onChange(of: text) { _, value in
                    if value.count > WorkoutLimits.notes { text = String(value.prefix(WorkoutLimits.notes)) } else { onChange(value) }
                }
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
                .onAppear { focused = true }
        }
        .presentationDetents([.medium, .large])
    }
}

/// The weights that can be made with the available equipment.
struct WorkoutLoadGuide: View {
    var name: String
    var loadType: String
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            Screen {
                Text(name).font(.headline).foregroundStyle(Color.ink)
                FlowLayout {
                    ForEach(WorkoutStore.shared.data?.loads(for: loadType) ?? [], id: \.self) { load in
                        Text(verbatim: WorkoutFormat.kg(load)).font(.body.weight(.medium).monospacedDigit()).foregroundStyle(Color.ink)
                            .padding(.horizontal, 12).padding(.vertical, 8).background(Color.surface, in: .capsule).overlay(Capsule().strokeBorder(Color.line))
                    }
                }
                Text("Dumbbell weights are per hand. Volume counts both hands for exercises with two dumbbells. Weighted pull-ups and chin-ups can include your body weight.").font(.footnote).foregroundStyle(Color.muted)
            }
            .navigationTitle("Load guide")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }
}
