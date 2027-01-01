import SwiftUI

/// Asks whether the moments in a voice note become tasks or appointments. Nothing is added before the user confirms.
struct SpokenMomentSheet: View {
    private struct Entry: Identifiable {
        var moment: SpokenMoment
        var draft: PlannerDraft
        var isOn = true
        var isAdded = false
        var id: String { moment.id }
    }
    var prompt: SpokenMomentStore.Prompt
    @State private var entries: [Entry]
    @State private var editing: PlannerDraft?
    @State private var problem: APIError?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL

    init(prompt: SpokenMomentStore.Prompt) {
        self.prompt = prompt
        _entries = State(initialValue: prompt.moments.map { Entry(moment: $0, draft: PlannerStore.shared.reader.draft(for: $0)) })
    }
    private var chosen: [Entry] { entries.filter { $0.isOn && !$0.isAdded && !$0.draft.title.trimmed.isEmpty } }

    var body: some View {
        NavigationStack {
            Screen(spacing: 12) {
                Text("Tap one to change it.").font(.app(.subheadline)).foregroundStyle(Color.muted)
                ForEach(entries) { entry in
                    HStack(spacing: 10) {
                        VoiceCard(draft: entry.draft, onSwitch: { if let index = entries.firstIndex(where: { $0.id == entry.id }) { entries[index].draft = entries[index].draft.switched() } }) { editing = entry.draft }.disabled(entry.isAdded).opacity(entry.isOn || entry.isAdded ? 1 : 0.45)
                        Button { if let index = entries.firstIndex(where: { $0.id == entry.id }) { withAnimation(.snappy) { entries[index].isOn.toggle() } } } label: {
                            Image(systemName: entry.isOn || entry.isAdded ? "checkmark.circle.fill" : "circle").font(.app(.title2)).foregroundStyle(entry.isAdded ? Tone.success.ink : entry.isOn ? Color.brand : .muted).frame(width: 44, height: 44)
                        }
                        .buttonStyle(.plain).disabled(entry.isAdded)
                        .accessibilityLabel(entry.isAdded ? "Added" : entry.isOn ? "Added too" : "Left out")
                    }
                }
            }
            .navigationTitle(entries.count == 1 ? "Add this moment?" : "Add these moments?")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Not now") { dismiss() }.tint(.ink) } }
            .safeAreaInset(edge: .bottom) {
                AsyncButton(action: add) { Text(chosen.count == 1 ? "Add 1 item" : "Add \(chosen.count) items") }
                    .buttonStyle(.primary).disabled(chosen.isEmpty).padding(.horizontal, 16).padding(.vertical, 10).background(.bar)
            }
            .sheet(item: $editing) { draft in
                PlannerEditor(draft, onChange: { value in if let index = entries.firstIndex(where: { $0.draft.id == value.id }) { entries[index].draft = value } })
            }
            .alert("Access is needed", isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } }), presenting: problem) { _ in
                Button("Open Settings") { if let url = Platform.settings { openURL(url) } }
                Button("Cancel", role: .cancel) {}
            } message: { Text(verbatim: $0.message) }
        }
    }

    private func add() async throws {
        let store = PlannerStore.shared, items = chosen
        if store.needsAccess { await store.requestAccess() }
        do {
            for entry in items {
                var draft = entry.draft
                if draft.notes.isEmpty { draft.notes = loc("From the voice note “\(prompt.noteTitle)”") }
                try store.save(draft, from: .note)
                SpokenMomentStore.shared.set(draft.kind == .task ? .reminders : .calendar, entry.id, in: prompt.noteID)
                // When a later one fails, the first is not added twice.
                if let index = entries.firstIndex(where: { $0.id == entry.id }) { entries[index].isAdded = true }
            }
        } catch let error as APIError where error.code == "access" { problem = error; return }
        dismiss()
        Toasts.shared.show(items.count == 1 ? loc("Added") : loc("\(items.count) items added"))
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
                            Text(verbatim: entry.moment.title).font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink).lineLimit(2)
                            Text(verbatim: when(entry.moment)).font(.app(.caption)).foregroundStyle(Color.muted)
                            if entry.status != .open { Text(entry.status == .reminders ? "In Reminders" : "In Calendar").font(.app(.caption)).foregroundStyle(Tone.success.ink) }
                        }
                        Spacer(minLength: 0)
                        if entry.status == .open {
                            Button("Hide this date", systemImage: "xmark") { withAnimation { store.set(.hidden, entry.id, in: note.id) } }
                                .labelStyle(.iconOnly).font(.app(.footnote).weight(.semibold)).foregroundStyle(Color.muted).buttonStyle(AreaButtonStyle(width: 44, height: 44))
                        }
                    }
                }
                if entries.contains(where: { $0.status == .open }) {
                    Button("Add to tasks or calendar", systemImage: "plus") { store.ask(about: note.id, title: note.title) }.buttonStyle(.secondary)
                }
            }
            .card()
        }
    }

    private func when(_ moment: SpokenMoment) -> String {
        let style = Date.FormatStyle.dateTime.weekday(.wide).day().month(.wide).locale(AppLanguage.current)
        let day = moment.start.formatted(style)
        guard moment.hasTime else { return PlannerText.period(moment.start, moment.end) ?? day }
        let time = moment.end.map { (moment.start..<$0).formatted(.interval.hour().minute().locale(AppLanguage.current)) } ?? moment.start.formatted(.dateTime.hour().minute().locale(AppLanguage.current))
        return moment.isWeekly ? loc("\(day), \(time), every week") : "\(day), \(time)"
    }
}
