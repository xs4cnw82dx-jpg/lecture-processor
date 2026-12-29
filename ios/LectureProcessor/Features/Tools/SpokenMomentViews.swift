import SwiftUI

/// Asks whether the moments in a voice note belong in Reminders or Calendar. Nothing is added before the user confirms.
struct SpokenMomentSheet: View {
    fileprivate struct Draft: Identifiable {
        var moment: SpokenMoment
        var isOn = true
        var isAdded = false
        var title: String
        var start: Date
        var hasTime: Bool
        var length: Double?
        var isWeekly: Bool
        var id: String { moment.id }
    }

    var prompt: SpokenMomentStore.Prompt
    @AppStorage("momentDestination") private var destination = AppleCalendar.Destination.reminders
    @AppStorage("momentAlert") private var alert = AppleCalendar.Alert.atTime.rawValue
    @State private var drafts: [Draft]
    @State private var problem: APIError?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL

    init(prompt: SpokenMomentStore.Prompt) {
        self.prompt = prompt
        _drafts = State(initialValue: prompt.moments.map { moment in
            Draft(moment: moment, title: moment.title, start: moment.start, hasTime: moment.hasTime, length: moment.end.map { $0.timeIntervalSince(moment.start) }, isWeekly: moment.isWeekly)
        })
    }

    private var chosen: [Draft] { drafts.filter { $0.isOn && !$0.isAdded && !$0.title.trimmed.isEmpty } }

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    Section {
                        Picker("Add to", selection: $destination) { ForEach(AppleCalendar.Destination.allCases) { Text(verbatim: $0.name).tag($0) } }.pickerStyle(.segmented)
                    } footer: { Text(destination == .reminders ? "Goes to your default list in Reminders." : "Goes to your default calendar. The app cannot see your other events.") }
                    ForEach($drafts) { $draft in
                        Section {
                            HStack(spacing: 12) {
                                if draft.isAdded { Image(systemName: "checkmark.circle.fill").font(.title2).foregroundStyle(Tone.success.ink).accessibilityLabel("Added") } else if drafts.count > 1 {
                                    Button { draft.isOn.toggle() } label: { Image(systemName: draft.isOn ? "checkmark.circle.fill" : "circle").font(.title2).foregroundStyle(draft.isOn ? Color.brand : .muted).frame(minWidth: 32, minHeight: 44) }
                                        .buttonStyle(.plain).accessibilityLabel(draft.isOn ? "Added too" : "Left out").accessibilityAddTraits(draft.isOn ? .isSelected : [])
                                }
                                TextField("Title", text: $draft.title, axis: .vertical).font(.headline)
                            }
                            if draft.isOn, !draft.isAdded {
                                DatePicker("When", selection: $draft.start, displayedComponents: draft.hasTime ? [.date, .hourAndMinute] : .date)
                                Toggle("With a time", isOn: Binding(get: { draft.hasTime }, set: { setTime($0, $draft) }))
                                Toggle("Every week", isOn: $draft.isWeekly)
                            }
                        } footer: { Text("Heard: “\(draft.moment.phrase)”") }
                    }
                    Section { Picker("Alert", selection: $alert) { ForEach(AppleCalendar.Alert.allCases) { Text(verbatim: $0.name).tag($0.rawValue) } } }
                }
                .listRowBackground(Color.surface)
            }
            .appBackground()
            .navigationTitle(drafts.count == 1 ? "Add this moment?" : "Add these moments?")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Not now") { dismiss() } } }
            .safeAreaInset(edge: .bottom) {
                AsyncButton(action: add) { Text(destination == .reminders ? "Add to Reminders" : "Add to Calendar") }
                    .buttonStyle(.primary).disabled(chosen.isEmpty).padding(.horizontal, 16).padding(.vertical, 10).background(.bar)
            }
            .alert("Access is needed", isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } }), presenting: problem) { _ in
                Button("Open Settings") { if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) } }
                Button("Cancel", role: .cancel) {}
            } message: { Text(verbatim: $0.message) }
        }
        .presentationDetents([.large])
    }

    private func setTime(_ isOn: Bool, _ draft: Binding<Draft>) {
        draft.wrappedValue.hasTime = isOn
        // A day without a time starts at midnight, which nobody means.
        if isOn, Calendar.current.component(.hour, from: draft.wrappedValue.start) == 0 {
            draft.wrappedValue.start = Calendar.current.date(bySettingHour: 9, minute: 0, second: 0, of: draft.wrappedValue.start) ?? draft.wrappedValue.start
        }
    }

    private func add() async throws {
        let items = chosen
        do {
            for draft in items {
                try await AppleCalendar.add(.init(title: draft.title.trimmed, start: draft.hasTime ? draft.start : Calendar.current.startOfDay(for: draft.start), end: draft.length.map { draft.start.addingTimeInterval($0) }, hasTime: draft.hasTime,
                                                  isWeekly: draft.isWeekly, alert: .init(rawValue: alert) ?? .atTime, notes: loc("From the voice note “\(prompt.noteTitle)”"), url: URL(string: "lectureprocessor://voicenote/\(prompt.noteID.pathEscaped)")), to: destination)
                SpokenMomentStore.shared.set(destination == .reminders ? .reminders : .calendar, draft.id, in: prompt.noteID)
                // When a later one fails, the first is not added twice.
                if let index = drafts.firstIndex(where: { $0.id == draft.id }) { drafts[index].isAdded = true }
            }
        } catch let error as APIError where error.code == "access" { problem = error; return }
        dismiss()
        Toasts.shared.show(destination == .reminders ? loc("Added to Reminders") : loc("Added to Calendar"))
    }
}

/// The found moments on the note, also after the prompt was closed.
struct SpokenMomentCard: View {
    var note: VoiceNote
    private let store = SpokenMomentStore.shared

    var body: some View {
        let entries = store.current(note.id)
        if !entries.isEmpty {
            VStack(alignment: .leading, spacing: 12) {
                SectionTitle("Dates in this note")
                ForEach(entries) { entry in
                    HStack(spacing: 12) {
                        IconTile(icon: entry.status == .open ? "calendar.badge.clock" : "checkmark", tone: entry.status == .open ? .brand : .success, size: 36)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: entry.moment.title).font(.subheadline.weight(.semibold)).foregroundStyle(Color.ink).lineLimit(2)
                            Text(verbatim: when(entry.moment)).font(.caption).foregroundStyle(Color.muted)
                            if entry.status != .open { Text(entry.status == .reminders ? "In Reminders" : "In Calendar").font(.caption).foregroundStyle(Tone.success.ink) }
                        }
                        Spacer(minLength: 0)
                        if entry.status == .open {
                            Button("Hide this date", systemImage: "xmark") { withAnimation { store.set(.hidden, entry.id, in: note.id) } }
                                .labelStyle(.iconOnly).font(.footnote.weight(.semibold)).foregroundStyle(Color.muted).frame(width: 44, height: 44).contentShape(.rect)
                        }
                    }
                }
                if entries.contains(where: { $0.status == .open }) {
                    Button("Add to Reminders or Calendar", systemImage: "plus") { store.ask(about: note.id, title: note.title) }.buttonStyle(.secondary)
                }
            }
            .card()
        }
    }

    private func when(_ moment: SpokenMoment) -> String {
        let style = Date.FormatStyle.dateTime.weekday(.wide).day().month(.wide).locale(AppLanguage.current)
        let day = moment.start.formatted(style)
        guard moment.hasTime else { return day }
        let time = moment.end.map { (moment.start..<$0).formatted(.interval.hour().minute().locale(AppLanguage.current)) } ?? moment.start.formatted(.dateTime.hour().minute().locale(AppLanguage.current))
        return moment.isWeekly ? loc("\(day), \(time), every week") : "\(day), \(time)"
    }
}
