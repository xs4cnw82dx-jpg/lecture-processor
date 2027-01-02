import SwiftUI

/// Chooses, adds, changes and removes labels.
struct FocusLabelSheet: View {
    @State private var store = FocusStore.shared
    @State private var editing: FocusLabel?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                planned
                Section("Labels") {
                ForEach(store.labels) { label in
                    Button { store.focus(on: ""); store.select(label); dismiss() } label: {
                        HStack(spacing: 12) {
                            Circle().fill(FocusPalette.color(label)).frame(width: 14, height: 14)
                            Text(verbatim: FocusText.name(label)).foregroundStyle(Color.ink)
                            Spacer()
                            if label.id == store.label.id, store.subject.isEmpty { Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(Color.brand) }
                        }
                        .frame(minHeight: 34)
                        .contentShape(.rect)
                    }
                    .accessibilityAddTraits(label.id == store.label.id && store.subject.isEmpty ? .isSelected : [])
                    .swipeActions {
                        if label.id != FocusLabel.general.id {
                            Button("Delete", systemImage: "trash", role: .destructive) { store.remove(label) }.tint(.deleteFill)
                            Button("Edit", systemImage: "pencil") { editing = label }.tint(.brandFill)
                        }
                    }
                    .contextMenu {
                        if label.id != FocusLabel.general.id {
                            Button("Edit", systemImage: "pencil") { editing = label }
                            Button("Delete", systemImage: "trash", role: .destructive) { store.remove(label) }
                        }
                    }
                }
                .listRowBackground(Color.row)
                Button("New label", systemImage: "plus") { editing = FocusLabel(name: "", color: store.labels.count) }.listRowBackground(Color.row)
                }
            }
            .appBackground()
            .navigationTitle("What are you working on?")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { ConfirmButton { dismiss() } } }
            .sheet(item: $editing) { FocusLabelEditor(label: $0).presentationDetents([.medium]) }
        }
    }

    /// Appointments of today that are not over, and today's tasks.
    @ViewBuilder private var planned: some View {
        let items = PlannerStore.shared.items(on: .now), now = Date.now
        let events = items.filter { $0.kind == .event && $0.hasTime && ($0.end ?? now) > now && ($0.end ?? now).timeIntervalSince($0.start ?? now) <= 6 * 3600 }, tasks = items.filter { $0.kind == .task }
        if !events.isEmpty {
            Section("From your calendar") {
                ForEach(events.prefix(6)) { item in
                    choice(item.title, PlannerText.times(item.start ?? now, item.end), icon: "calendar", color: item.list.color, isChosen: store.link?.itemID == item.id) { store.follow(FocusLink(item)) }
                }
            }
        }
        if !tasks.isEmpty {
            Section("Tasks for today") {
                ForEach(tasks.prefix(8)) { item in choice(item.title, item.hasTime ? PlannerText.time(item.start ?? now) : item.list.name, icon: "circle", color: item.priority.color, isChosen: store.link == nil && store.subject == item.title) { store.focus(on: item.title) } }
            }
        }
    }
    private func choice(_ title: String, _ detail: String, icon: String, color: Color, isChosen: Bool, action: @escaping () -> Void) -> some View {
        Button { action(); dismiss() } label: {
            HStack(spacing: 12) {
                Image(systemName: icon).foregroundStyle(color).frame(width: 20)
                VStack(alignment: .leading, spacing: 1) { Text(verbatim: title).foregroundStyle(Color.ink).lineLimit(2); Text(verbatim: detail).font(.app(.footnote)).foregroundStyle(Color.muted) }
                Spacer(minLength: 0)
                if isChosen { Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(Color.brand) }
            }
            .multilineTextAlignment(.leading).frame(minHeight: 38).contentShape(.rect)
        }
        .listRowBackground(Color.row)
        .accessibilityAddTraits(isChosen ? .isSelected : [])
    }
}

private struct FocusLabelEditor: View {
    @State var label: FocusLabel
    @FocusState private var typing: Bool
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    TextField("Name, for example Anatomy", text: $label.name).focused($typing).submitLabel(.done).onSubmit(save)
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 4), spacing: 12) {
                        ForEach(FocusPalette.colors.indices, id: \.self) { index in
                            Button { label.color = index } label: {
                                Circle().fill(FocusPalette.colors[index]).frame(width: 34, height: 34)
                                    .overlay { if label.color % FocusPalette.colors.count == index { Image(systemName: "checkmark").font(.app(.footnote).bold()).foregroundStyle(Color.surface) } }
                                    .frame(maxWidth: .infinity, minHeight: 44)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Color \(index + 1)")
                            .accessibilityAddTraits(label.color % FocusPalette.colors.count == index ? .isSelected : [])
                        }
                    }
                }
                .listRowBackground(Color.row)
            }
            .appBackground()
            .navigationTitle("Label")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { ConfirmButton("Save", action: save).disabled(label.name.trimmed.isEmpty) }
            }
            .onAppear { typing = label.name.isEmpty }
        }
    }

    private func save() {
        guard !label.name.trimmed.isEmpty else { return }
        label.name = String(label.name.trimmed.prefix(40))
        let isNew = !FocusStore.shared.labels.contains { $0.id == label.id }
        FocusStore.shared.put(label)
        if isNew { FocusStore.shared.select(label) }
        dismiss()
    }
}

/// Sets how long the next round lasts.
struct FocusDurationSheet: View {
    @State private var store = FocusStore.shared
    @Environment(\.dismiss) private var dismiss
    private static let presets = [25, 45, 50, 60, 90]

    private var phase: FocusPhase { store.nextPhase }
    private var minutes: Binding<Int> {
        Binding(get: { Int(store.settings.seconds(phase) / 60) }, set: { value in
            switch phase {
            case .focus:
                store.settings.focusMinutes = value
                // Also when it was the usual length already: the clock may show the time of an appointment.
                store.dropLinkTime()
            case .shortBreak: store.settings.shortBreakMinutes = value
            case .longBreak: store.settings.longBreakMinutes = value
            }
        })
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 14) {
                #if os(iOS)
                Picker("Minutes", selection: minutes) { ForEach(1...180, id: \.self) { Text("\($0) min").tag($0) } }.pickerStyle(.wheel).frame(height: 170)
                #else
                Stepper(value: minutes, in: 1...180) { Text("\(minutes.wrappedValue) min").font(.system(size: 34, weight: .light).monospacedDigit()).frame(minWidth: 120, alignment: .trailing) }.padding(.vertical, 18)
                #endif
                if phase == .focus {
                    HStack(spacing: 8) {
                        ForEach(Self.presets, id: \.self) { value in
                            Button { minutes.wrappedValue = value } label: {
                                Text(verbatim: "\(value)").font(.app(.headline).monospacedDigit()).foregroundStyle(minutes.wrappedValue == value ? .white : Color.ink)
                                    .frame(maxWidth: .infinity, minHeight: 44).background(minutes.wrappedValue == value ? Color.brandFill : .surfaceSoft, in: .rect(cornerRadius: 12))
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("\(value) minutes")
                        }
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal)
            .background(Color.canvas)
            .navigationTitle(Text(verbatim: FocusText.phase(phase)))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { ConfirmButton { dismiss() } } }
        }
    }
}

struct FocusSettingsView: View {
    @State private var store = FocusStore.shared
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    Section {
                        length("Focus", $store.settings.focusMinutes, 1...180)
                        length("Short break", $store.settings.shortBreakMinutes, 1...60)
                        length("Long break", $store.settings.longBreakMinutes, 1...90)
                        Stepper(value: $store.settings.roundsBeforeLongBreak, in: 2...10) { LabeledContent("Rounds until the long break") { Text(verbatim: "\(store.settings.roundsBeforeLongBreak)").monospacedDigit() } }
                    } header: { Text("Pomodoro") } footer: { if store.run != nil { Text("A new duration applies from the next round.") } }
                    Section {
                        Toggle("Follow my calendar", isOn: $store.settings.followsCalendar)
                    } footer: { Text("Takes the appointment of this moment and counts down to its end.") }
                    Section {
                        Toggle("Start breaks automatically", isOn: $store.settings.startsBreaks)
                        Toggle("Start the next round automatically", isOn: $store.settings.startsFocus)
                    } footer: { Text("The next round only starts by itself while the app is open.") }
                    Section {
                        Toggle("Sound with notifications", isOn: $store.settings.hasSound)
                        Toggle("Keep the screen on", isOn: $store.settings.keepsScreenOn)
                    }
                    Section {
                        Stepper(value: $store.settings.dailyGoalMinutes, in: 15...720, step: 15) { LabeledContent("Daily goal") { Text(verbatim: FocusText.duration(Double(store.settings.dailyGoalMinutes) * 60)) } }
                    } footer: { Text("Your focus time is stored on this device. It is not part of your account on the website.") }
                }
                .listRowBackground(Color.row)
            }
            .appBackground()
            .navigationTitle("Timer settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { ConfirmButton { dismiss() } } }
        }
    }

    private func length(_ title: LocalizedStringKey, _ value: Binding<Int>, _ range: ClosedRange<Int>) -> some View {
        Picker(title, selection: value) { ForEach(Array(range), id: \.self) { Text("\($0) min").tag($0) } }
    }
}
