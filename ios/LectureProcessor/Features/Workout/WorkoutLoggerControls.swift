import SwiftUI

/// The controls for the set in hand. What they show is what one tap logs.
struct WorkoutSetControls: View {
    var logger: WorkoutLogger
    var entry: WorkoutEntry
    var index: Int
    private var store: WorkoutStore { .shared }
    // Asked once, because nearly everything here shows them.
    private let set: WorkoutSet
    private let goal: WorkoutTip.Goal?

    init(logger: WorkoutLogger, entry: WorkoutEntry, index: Int) {
        (self.logger, self.entry, self.index) = (logger, entry, index)
        set = logger.filled(entry, index)
        goal = set.kind == .normal && !entry.sets[index].completed ? logger.goal(entry, index) : nil
    }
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
                if entry.sets[index].completed, store.settings.rpe, WorkoutEffort.counts(set, entry.tracking) { WorkoutEffortRow(logger: logger, entry: entry, index: index) }
            }
        }
    }

    private var header: some View {
        HStack(spacing: 6) {
            VStack(alignment: .leading, spacing: 0) {
                Text(WorkoutFlow.title(entry, index)).font(.app(.headline)).foregroundStyle(Color.ink)
                if let aim { Text(aim).font(.app(.caption)).foregroundStyle(Color.muted) }
            }
            .lineLimit(1).minimumScaleFactor(0.8).layoutPriority(1)
            .accessibilityElement(children: .combine)
            if set.kind == .drop || set.kind == .failure { Badge(verbatim: set.kind.name, tone: .danger) }
            Spacer(minLength: 0)
            WorkoutUndoButton(logger: logger)
            options
        }
        .frame(minHeight: 44)
    }

    /// How hard the plan wants this set to be.
    private var aim: LocalizedStringKey? {
        guard store.settings.rpe, set.kind == .normal, !entry.sets[index].completed, entry.tracking != .duration, let left = WorkoutEffort.left(entry.plannedRPE(index)) else { return nil }
        return "Aim for \(WorkoutEffort.number(left)) RIR"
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
        } label: { Image(systemName: "ellipsis").font(.app(.body).weight(.semibold)).foregroundStyle(Color.inkSoft).frame(width: 40, height: 44).contentShape(.rect) }
        .accessibilityLabel("Options for this set")
    }

    private var weight: some View {
        WorkoutStepper(value: WorkoutFormat.number(set.kg, digits: 2), caption: weightCaption, name: "kg", decimal: true) { up in logger.stepKg(up: up, ref) } onType: { logger.setKg($0, ref, isTyped: true) }
    }
    private var repsCaption: Text {
        // The range is for the sets after the warm-up.
        guard set.kind != .warmup else { return Text("reps") }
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
                Button { logger.cancelStopwatch() } label: { Text("Cancel stopwatch").font(.app(.subheadline)).foregroundStyle(Color.muted).padding(.horizontal, 16).frame(minHeight: 44).contentShape(.rect) }.buttonStyle(WorkoutPressStyle())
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
        Group {
            if entry.sets[index].completed {
                Button("Done", systemImage: "checkmark") { logger.press() }.buttonStyle(WorkoutMainButtonStyle(isQuiet: true))
            } else if logger.needsTime(entry, index) {
                Button("Start stopwatch", systemImage: "stopwatch") { logger.press() }.buttonStyle(WorkoutMainButtonStyle())
            } else {
                Button("Set done", systemImage: "checkmark") { logger.press() }.buttonStyle(WorkoutMainButtonStyle(isQuiet: WorkoutRestTimer.shared.isRunning))
            }
        }
        .key(.return, loc("Return"))
    }
}

/// Large enough to hit without looking. Quiet while the rest timer is the main thing on screen.
struct WorkoutMainButtonStyle: ButtonStyle {
    var isQuiet = false
    var tone = Tone.brand
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Platform.isMac ? .app(.headline) : .app(.title3).weight(.semibold))
            .lineLimit(1).minimumScaleFactor(0.7)
            .foregroundStyle(isQuiet ? tone.ink : .white)
            .padding(.horizontal, Platform.isMac ? 24 : 12)
            .frame(maxWidth: Platform.isMac ? nil : .infinity, minHeight: Platform.isMac ? 38 : 60)
            .background(isQuiet ? tone.soft : tone == .danger ? Color.deleteFill : .brandFill, in: .rect(cornerRadius: Platform.isMac ? 10 : 18))
            .opacity(isEnabled ? (configuration.isPressed ? 0.75 : 1) : 0.45)
            .contentShape(.rect)
    }
}

/// Asks how many reps were left in a set that is done. The app's estimate has an outline until the user answers.
struct WorkoutEffortRow: View {
    var logger: WorkoutLogger
    var entry: WorkoutEntry
    var index: Int
    /// Named when another exercise is on screen.
    var showsName = false

    var body: some View {
        let set = entry.sets[index], known = WorkoutEffort.left(set.rpe), isOwn = set.isOwnEffort == true
        HStack(spacing: 5) {
            VStack(alignment: .leading, spacing: 0) {
                Text("RIR set \(WorkoutFlow.label(entry, index))").font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink)
                Group { if showsName { Text(verbatim: entry.name) } else if isOwn { Text("Your answer") } else if known != nil { Text("Estimate") } else { Text("Reps left?") } }.font(.app(.caption)).foregroundStyle(Color.muted)
            }
            .lineLimit(1).minimumScaleFactor(0.8)
            Spacer(minLength: 0)
            ForEach(WorkoutEffort.choices, id: \.self) { left in
                let isChosen = known == left
                Button { logger.setLeft(left, WorkoutSetRef(entry: entry.id, set: set.id)) } label: {
                    Text(verbatim: WorkoutEffort.number(left)).font(.app(.body).weight(.semibold).monospacedDigit()).foregroundStyle(isChosen && isOwn ? .white : isChosen ? Color.brand : Color.ink)
                        .frame(width: 42, height: 44)
                        .background(isChosen && isOwn ? Color.brandFill : .surfaceSoft, in: .rect(cornerRadius: 14))
                        .overlay { if isChosen, !isOwn { RoundedRectangle(cornerRadius: 14).strokeBorder(Color.brand, lineWidth: 2) } }
                        .contentShape(.rect)
                }
                .buttonStyle(WorkoutPressStyle())
                .accessibilityLabel(left == WorkoutEffort.choices.upperBound ? "\(left) or more reps left" : "\(left) reps left")
                .accessibilityValue(isChosen ? (isOwn ? Text("Your answer") : Text("Estimate")) : Text(verbatim: ""))
                .accessibilityAddTraits(isChosen ? .isSelected : [])
            }
        }
        .frame(minHeight: 44)
        .sensoryFeedback(.selection, trigger: set.rpe)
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
            .font(.app(.subheadline).weight(.medium).monospacedDigit()).foregroundStyle(Color.inkSoft).lineLimit(1)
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
                caption.font(.app(.footnote).monospacedDigit()).foregroundStyle(Color.muted).lineLimit(1).minimumScaleFactor(0.75)
            }
            .frame(maxWidth: .infinity)
            .contentShape(.rect)
            .onTapGesture { focused = true }
            if focused, !Platform.isMac {
                Button { focused = false } label: { key("checkmark").foregroundStyle(.white).background(Color.brandFill, in: .rect(cornerRadius: 18)) }.buttonStyle(WorkoutPressStyle()).accessibilityLabel("Close the keyboard")
            } else { button("plus", up: true) }
        }
        .frame(minHeight: 60)
        .sensoryFeedback(.selection, trigger: value)
        .onChange(of: value) { if !focused { text = value } }
        // An empty field with the old value as a hint, so typing replaces it.
        .onChange(of: focused) { _, focused in
            #if os(iOS)
            text = focused ? "" : value
            #else
            // The first field of a sheet is chosen by itself here, so the value stays and is selected.
            if focused { Task { MacTyping.editor?.selectAll(nil) } } else { text = value }
            #endif
        }
        .onChange(of: text) { _, text in if focused, let number = WorkoutFormat.parse(text) { onType(min(max(number, 0), 100_000)) } }
        .accessibilityElement(children: .contain)
    }

    private func key(_ icon: String) -> some View { Image(systemName: icon).font(.app(.title2).weight(.bold)).frame(width: 88, height: 60).contentShape(.rect) }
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
                        Text("rest").font(.app(.subheadline).weight(.semibold)).opacity(isEnding ? 1 : 0.85)
                    }
                    .accessibilityElement(children: .combine)
                    Spacer(minLength: 0)
                    button(Text(verbatim: "−15"), isEnding) { rest.adjust(-15) }.accessibilityLabel("15 seconds less rest")
                    button(Text(verbatim: "+15"), isEnding) { rest.adjust(15) }.accessibilityLabel("15 seconds more rest")
                    button(Text(Image(systemName: "forward.end.fill")), isEnding) { rest.stop() }.accessibilityLabel("Skip the rest")
                }
                .foregroundStyle(.white)
                .padding(.leading, 16).padding(.trailing, 9)
                .frame(maxWidth: .infinity, minHeight: 70)
                .background {
                    // Drains to the left while the rest runs.
                    GeometryReader { proxy in
                        ZStack(alignment: .leading) {
                            isEnding ? Color(light: 0xCB4F08, dark: 0xC94F0A) : Color(light: 0x18397F, dark: 0x26365F)
                            (isEnding ? Color(light: 0xEE7615, dark: 0xEC7418) : .brandFill).frame(width: proxy.size.width * min(1, left / max(rest.total, 1)))
                        }
                    }
                }
                .clipShape(.rect(cornerRadius: 20))
            }
        }
    }
    private func button(_ title: Text, _ isEnding: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            title.font(.app(.subheadline).weight(.semibold).monospacedDigit()).lineLimit(1).minimumScaleFactor(0.7).padding(.horizontal, 6)
                .frame(minWidth: 52, minHeight: 52).background(isEnding ? .black.opacity(0.16) : .white.opacity(0.18), in: .rect(cornerRadius: 16)).contentShape(.rect)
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
                        guard await WorkoutRestTimer.allowNotifications() else {
                            asked = true
                            return Toasts.shared.show(loc("Notifications are turned off for this app. Turn them on in the Settings app of your iPhone."), error: true)
                        }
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
                .toolbar { ToolbarItem(placement: .confirmationAction) { ConfirmButton { dismiss() } } }
                .onAppear { focused = true }
        }
        .presentationDetents([.medium, .large])
    }
}

/// The weights that can be made with the available equipment.
struct WorkoutLoadGuide: View {
    var name: String
    var exerciseID: String
    var loadType: String
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            Screen {
                Text(name).font(.app(.headline)).foregroundStyle(Color.ink)
                FlowLayout {
                    ForEach(WorkoutStore.shared.loads(for: loadType, exerciseID: exerciseID), id: \.self) { load in
                        Text(verbatim: WorkoutFormat.kg(load)).font(.app(.body).weight(.medium).monospacedDigit()).foregroundStyle(Color.ink)
                            .padding(.horizontal, 12).padding(.vertical, 8).background(Color.surface, in: .capsule).overlay(Capsule().strokeBorder(Color.line))
                    }
                }
                Text("Dumbbell weights are per hand. Volume counts both hands for exercises with two dumbbells. Weighted pull-ups and chin-ups can include your body weight.").font(.app(.footnote)).foregroundStyle(Color.muted)
            }
            .navigationTitle("Available weights")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { ConfirmButton { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }
}
