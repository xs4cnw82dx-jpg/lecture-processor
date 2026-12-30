import SwiftUI

/// The controls for the set in hand. What they show is what one tap logs.
struct WorkoutSetControls: View {
    var logger: WorkoutLogger
    var entry: WorkoutEntry
    var index: Int
    private var store: WorkoutStore { .shared }
    private static let rpeSteps: [Double] = [6, 7, 7.5, 8, 8.5, 9, 9.5, 10]

    private var set: WorkoutSet { logger.filled(entry, index) }
    private var ref: WorkoutSetRef { WorkoutSetRef(entry: entry.id, set: entry.sets[index].id) }
    private var isTimed: Bool { logger.stopwatch?.ref == ref }

    var body: some View {
        VStack(spacing: 8) {
            header
            if entry.tracking == .duration { duration } else {
                if entry.usesWeight { weight }
                WorkoutStepper(value: "\(set.reps)", caption: repsCaption, name: "reps") { up in
                    logger.setReps(set.reps + (up ? 1 : -1), ref)
                } onType: { logger.setReps(Int($0), ref) }
            }
        }
    }

    private var header: some View {
        HStack(spacing: 6) {
            Text(WorkoutFlow.title(entry, index)).font(.headline).foregroundStyle(Color.ink).lineLimit(1).minimumScaleFactor(0.8).layoutPriority(1)
            if set.kind == .drop || set.kind == .failure { Badge(verbatim: set.kind.name, tone: .danger) }
            Spacer(minLength: 0)
            WorkoutUndoButton(logger: logger)
            if store.settings.rpe, set.kind != .warmup, entry.tracking != .duration { rpe }
            options
        }
        .frame(minHeight: 44)
    }

    private var rpe: some View {
        Menu {
            Picker("Effort (RPE)", selection: Binding(get: { set.rpe }, set: { logger.setRPE($0, ref) })) {
                ForEach(Self.rpeSteps.reversed(), id: \.self) { Text(verbatim: "RPE \(WorkoutFormat.number($0))").tag($0) }
            }
        } label: { WorkoutChip { Text(verbatim: set.rpe > 0 ? "RPE \(WorkoutFormat.number(set.rpe))" : "RPE –") } }
        .accessibilityLabel("Effort (RPE)")
        .accessibilityValue(set.rpe > 0 ? WorkoutFormat.number(set.rpe) : loc("None"))
    }

    private var options: some View {
        Menu {
            Picker(selection: Binding(get: { set.kind }, set: { logger.setKind($0, ref) })) {
                ForEach(WorkoutSetKind.allCases) { Text($0.name).tag($0) }
            } label: { Label("Set type", systemImage: "tag"); Text(set.kind.name) }
            .pickerStyle(.menu)
            Picker(selection: Binding(get: { entry.restSeconds }, set: { logger.setRest($0, entry.id) })) {
                ForEach(WorkoutRestOptions.including(entry.restSeconds), id: \.self) { Text(WorkoutFormat.rest($0)).tag($0) }
            } label: { Label("Rest after a set", systemImage: "timer"); Text(WorkoutFormat.rest(entry.restSeconds)) }
            .pickerStyle(.menu)
            Section { Button("Remove set", systemImage: "trash", role: .destructive) { logger.removeSet(ref) } }
        } label: { Image(systemName: "ellipsis").font(.body.weight(.semibold)).foregroundStyle(Color.inkSoft).frame(width: 40, height: 44).contentShape(.rect) }
        .accessibilityLabel("Options for this set")
    }

    private var weight: some View {
        WorkoutStepper(value: WorkoutFormat.number(set.kg, digits: 2), caption: weightCaption, name: "kg", decimal: true) { up in logger.stepKg(up: up, ref) } onType: { logger.setKg($0, ref) }
    }
    private var goal: WorkoutTip.Goal? { self.set.kind == .normal && !entry.sets[index].completed ? logger.goal(entry, index) : nil }
    private var repsCaption: Text {
        let range = store.rules.range(entry)
        guard let goal, abs(goal.kg - set.kg) < 0.001 else { return Text("reps · target \(range.lowerBound)–\(range.upperBound)") }
        return Text("reps · \(Text("goal \(goal.reps)").foregroundStyle(set.reps >= goal.reps ? Tone.success.ink : Color.muted).fontWeight(.semibold))")
    }
    private var weightCaption: Text {
        let unit = entry.pairMultiplier == 2 ? Text("kg per hand") : entry.tracking == .assistedBodyweight ? Text("kg assistance") : entry.tracking == .weightedBodyweight ? Text("kg extra") : Text("kg")
        guard let suggestion else { return unit }
        return Text("\(unit) · \(Text("try \(WorkoutFormat.number(suggestion))").foregroundStyle(Tone.success.ink).fontWeight(.semibold))")
    }
    /// The coach suggests another weight than the one that is filled in.
    private var suggestion: Double? { goal.flatMap { abs($0.kg - set.kg) > 0.001 ? $0.kg : nil } }

    @ViewBuilder private var duration: some View {
        if isTimed, let start = logger.stopwatch?.start {
            VStack(spacing: 4) {
                TimelineView(.periodic(from: start, by: 1)) { context in
                    Text(verbatim: Format.duration(context.date.timeIntervalSince(start))).font(.system(size: 60, weight: .bold, design: .rounded).monospacedDigit()).foregroundStyle(Color.ink)
                }
                Button { logger.cancelStopwatch() } label: { Text("Cancel stopwatch").font(.subheadline).foregroundStyle(Color.muted).padding(.horizontal, 16).frame(minHeight: 44).contentShape(.rect) }.buttonStyle(WorkoutPressStyle())
            }
            .frame(maxWidth: .infinity)
        } else {
            WorkoutStepper(value: "\(set.seconds)", caption: Text("seconds"), name: "seconds") { up in logger.setSeconds(set.seconds + (up ? 5 : -5), ref) } onType: { logger.setSeconds(Int($0), ref) }
            if set.seconds > 0, !set.completed { Button("Start stopwatch", systemImage: "stopwatch") { logger.startStopwatch(ref) }.buttonStyle(.secondary) }
        }
    }
}

/// The button that logs the set in hand.
struct WorkoutSetButton: View {
    var logger: WorkoutLogger
    var entry: WorkoutEntry
    var index: Int
    var body: some View {
        let ref = WorkoutSetRef(entry: entry.id, set: entry.sets[index].id)
        if entry.sets[index].completed {
            // Corrections are saved while typing, so this only goes back to the set that was in hand.
            Button("Done", systemImage: "checkmark") { logger.deselect() }.buttonStyle(WorkoutMainButtonStyle(isQuiet: true))
        } else if entry.tracking == .duration, logger.stopwatch?.ref != ref, logger.filled(entry, index).seconds == 0 {
            Button("Start stopwatch", systemImage: "stopwatch") { logger.startStopwatch(ref) }.buttonStyle(WorkoutMainButtonStyle())
        } else {
            Button("Set done", systemImage: "checkmark") { logger.completeSelected() }.buttonStyle(WorkoutMainButtonStyle(isQuiet: WorkoutRestTimer.shared.isRunning))
        }
    }
}

/// Large enough to hit without looking. Quiet while the rest timer is the main thing on screen.
struct WorkoutMainButtonStyle: ButtonStyle {
    var isQuiet = false
    var tone = Tone.brand
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.title3.weight(.semibold))
            .lineLimit(1).minimumScaleFactor(0.7)
            .foregroundStyle(isQuiet ? tone.ink : .white)
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: 60)
            .background(isQuiet ? tone.soft : tone == .danger ? Color(light: 0xB42318, dark: 0xC2414D) : .brandFill, in: .rect(cornerRadius: 18))
            .opacity(isEnabled ? (configuration.isPressed ? 0.75 : 1) : 0.45)
            .contentShape(.rect)
    }
}

struct WorkoutUndoButton: View {
    var logger: WorkoutLogger
    var body: some View {
        if logger.canUndo {
            Button { logger.undo() } label: { WorkoutChip { Label("Undo set", systemImage: "arrow.uturn.backward").labelStyle(.titleAndIcon) } }
                .buttonStyle(.plain)
                .accessibilityLabel("Undo the last set")
        }
    }
}

struct WorkoutChip<Content: View>: View {
    @ViewBuilder var content: () -> Content
    var body: some View {
        content()
            .font(.subheadline.weight(.medium).monospacedDigit()).foregroundStyle(Color.inkSoft).lineLimit(1)
            .padding(.horizontal, 12).frame(minHeight: 34).background(Color.surfaceSoft, in: .capsule)
            .padding(.vertical, 5).contentShape(.rect)
    }
}

enum WorkoutRestOptions {
    static let values = [0, 60, 90, 120, 150, 180, 210, 300]
    static func including(_ value: Int) -> [Int] { values.contains(value) ? values : (values + [value]).sorted() }
}

/// A number between two large buttons. Tapping the number opens the keyboard.
struct WorkoutStepper: View {
    var value: String
    var caption: Text
    /// For VoiceOver.
    var name: LocalizedStringKey
    var decimal = false
    var onStep: (_ up: Bool) -> Void
    var onType: (Double) -> Void
    @State private var text: String
    @FocusState private var focused: Bool

    init(value: String, caption: Text, name: LocalizedStringKey, decimal: Bool = false, onStep: @escaping (_ up: Bool) -> Void, onType: @escaping (Double) -> Void) {
        self.value = value; self.caption = caption; self.name = name; self.decimal = decimal; self.onStep = onStep; self.onType = onType
        _text = State(initialValue: value)
    }

    var body: some View {
        HStack(spacing: 8) {
            button("minus", up: false)
            VStack(spacing: -2) {
                TextField(name, text: $text, prompt: Text(verbatim: value).foregroundStyle(Color.muted))
                    .font(.system(size: 38, weight: .bold, design: .rounded).monospacedDigit())
                    .foregroundStyle(Color.ink)
                    .multilineTextAlignment(.center)
                    .keyboardType(decimal ? .decimalPad : .numberPad)
                    .minimumScaleFactor(0.5)
                    .focused($focused)
                caption.font(.footnote.monospacedDigit()).foregroundStyle(Color.muted).lineLimit(1).minimumScaleFactor(0.75)
            }
            .frame(maxWidth: .infinity)
            .contentShape(.rect)
            .onTapGesture { focused = true }
            if focused {
                Button { focused = false } label: { key("checkmark").foregroundStyle(.white).background(Color.brandFill, in: .rect(cornerRadius: 18)) }.buttonStyle(WorkoutPressStyle()).accessibilityLabel("Close the keyboard")
            } else { button("plus", up: true) }
        }
        .frame(minHeight: 60)
        .sensoryFeedback(.selection, trigger: value)
        .onChange(of: value) { if !focused { text = value } }
        // An empty field with the old value as a hint, so typing replaces it.
        .onChange(of: focused) { _, focused in text = focused ? "" : value }
        .onChange(of: text) { _, text in if focused, let number = WorkoutFormat.parse(text) { onType(number) } }
        .accessibilityElement(children: .contain)
    }

    private func key(_ icon: String) -> some View { Image(systemName: icon).font(.title2.weight(.bold)).frame(width: 88, height: 60).contentShape(.rect) }
    private func button(_ icon: String, up: Bool) -> some View {
        Button { focused = false; onStep(up) } label: { key(icon).foregroundStyle(Color.ink).background(Color.surfaceSoft, in: .rect(cornerRadius: 18)) }
        .buttonStyle(WorkoutPressStyle())
        .buttonRepeatBehavior(.enabled)
        .accessibilityLabel(up ? Text("More, \(Text(name))") : Text("Less, \(Text(name))"))
        .accessibilityValue(value)
    }
}

extension View {
    /// Inside the label of a button, so the whole area reacts and not only the text.
    func workoutHitArea() -> some View { frame(minWidth: 44, minHeight: 44).contentShape(.rect) }
}

struct WorkoutPressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { configuration.label.opacity(configuration.isPressed ? 0.6 : 1) }
}

/// The running rest: readable from the bench, and always in the same place above the controls.
struct WorkoutRestBlock: View {
    private var rest: WorkoutRestTimer { .shared }
    var body: some View {
        if rest.isRunning {
            TimelineView(.periodic(from: .now, by: 0.2)) { context in
                let left = rest.remaining(at: context.date)
                let isEnding = left <= 10
                HStack(spacing: 8) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(verbatim: Format.duration(left.rounded(.up))).font(.system(size: 50, weight: .bold, design: .rounded).monospacedDigit()).lineLimit(1).minimumScaleFactor(0.6)
                        Text("rest").font(.subheadline.weight(.semibold)).opacity(0.85)
                    }
                    .accessibilityElement(children: .combine)
                    Spacer(minLength: 0)
                    button(Text(verbatim: "−15")) { rest.adjust(-15) }.accessibilityLabel("15 seconds less rest")
                    button(Text(verbatim: "+15")) { rest.adjust(15) }.accessibilityLabel("15 seconds more rest")
                    button(Text(Image(systemName: "forward.end.fill"))) { rest.stop() }.accessibilityLabel("Skip the rest")
                }
                .foregroundStyle(.white)
                .padding(.leading, 16).padding(.trailing, 9)
                .frame(maxWidth: .infinity, minHeight: 70)
                .background {
                    // Drains to the left while the rest runs.
                    GeometryReader { proxy in
                        ZStack(alignment: .leading) {
                            isEnding ? Color(light: 0x7A3B08, dark: 0x5C3010) : Color(light: 0x18397F, dark: 0x26365F)
                            (isEnding ? Color(light: 0xB4560C, dark: 0xA3520F) : .brandFill).frame(width: proxy.size.width * min(1, left / max(rest.total, 1)))
                        }
                    }
                }
                .clipShape(.rect(cornerRadius: 20))
            }
        }
    }
    private func button(_ title: Text, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            title.font(.subheadline.weight(.semibold).monospacedDigit()).lineLimit(1).minimumScaleFactor(0.7).padding(.horizontal, 6)
                .frame(minWidth: 52, minHeight: 52).background(.white.opacity(0.18), in: .rect(cornerRadius: 16)).contentShape(.rect)
        }
        .buttonStyle(WorkoutPressStyle())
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
                    AsyncButton {
                        guard await WorkoutRestTimer.allowNotifications() else { asked = true; return }
                        var settings = store.settings
                        settings.restNotifications = true
                        try await store.saveProfile(["settings": settings.json])
                        asked = true
                    } label: { Text("Turn on").workoutHitArea() }
                    Button { asked = true } label: { Text("Not now").workoutHitArea() }
                }
                .padding(.vertical, -6)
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
            .navigationTitle("Available weights")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }
}
