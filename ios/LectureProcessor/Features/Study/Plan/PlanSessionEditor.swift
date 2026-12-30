import SwiftUI

/// Adds or changes one session.
struct PlanSessionEditor: View {
    var session: PlanSession?
    var day: String
    @State private var draft = PlanStore.Draft()
    @State private var hasLoaded = false
    @Environment(\.dismiss) private var dismiss
    private var store: PlanStore { .shared }

    private var date: Binding<Date> { Binding(get: { Format.day(draft.date) ?? .now }, set: { draft.date = Format.dayKey($0) }) }
    private var time: Binding<Date> { Binding(get: { PlanText.date(time: draft.time) }, set: { draft.time = PlanText.time($0) }) }

    var body: some View {
        NavigationStack {
            Form { Group {
                Section {
                    TextField("Title", text: $draft.title)
                    NavigationLink { PlanPackPicker(selection: $draft.packID) } label: {
                        LabeledContent("Study pack") { Text(verbatim: draft.packID.isEmpty ? loc("None") : store.pack(draft.packID)?.title ?? session?.packTitle ?? "").lineLimit(1) }
                    }
                    .disabled(session?.hasRun ?? false)
                }
                Section {
                    DatePicker("Date", selection: date, displayedComponents: .date)
                    DatePicker("Start", selection: time, displayedComponents: .hourAndMinute)
                    Stepper(value: $draft.duration, in: 5...360, step: 5) { LabeledContent("Duration", value: StudyText.minutes(draft.duration)) }.disabled(session?.hasRun ?? false)
                    if store.timeZone != .current { LabeledContent("Time zone", value: store.preferences.timezone) }
                } footer: {
                    if session?.hasRun ?? false { Text("This session is in progress. Restart the study run to change its pack or duration.") }
                }
                Section {
                    Toggle("Lock this session", isOn: $draft.isLocked)
                } footer: { Text("A new schedule never moves or replaces a locked session.") }
            }.listRowBackground(Color.surface) }
            .appBackground()
            .navigationTitle(session == nil ? "New session" : "Change session")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    AsyncButton("Save") {
                        try await store.save(draft, replacing: session)
                        dismiss()
                    }
                    .disabled(draft.title.trimmed.isEmpty)
                }
            }
        }
        .onAppear(perform: load)
    }

    private func load() {
        guard !hasLoaded else { return }
        hasLoaded = true
        draft.date = day
        draft.duration = store.preferences.sessionMinutes
        if let session {
            draft = PlanStore.Draft(title: session.title, packID: session.packID, date: session.date, time: session.time, duration: session.duration, isLocked: session.isLocked)
        }
    }
}

private struct PlanPackPicker: View {
    @Binding var selection: String
    @State private var search = ""
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        List {
            row("", loc("None"), nil)
            ForEach(PlanStore.shared.packs.filter { search.trimmed.isEmpty || $0.searchText.localizedStandardContains(search.trimmed) }) { pack in
                row(pack.id, pack.title, StudyText.material(cards: pack.cards, questions: pack.questions))
            }
        }
        .appBackground()
        .searchable(text: $search, prompt: "Find a study pack")
        .navigationTitle("Study pack")
        .navigationBarTitleDisplayMode(.inline)
    }
    private func row(_ id: String, _ title: String, _ detail: String?) -> some View {
        Button { selection = id; dismiss() } label: {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: title).foregroundStyle(Color.ink)
                    if let detail { Text(verbatim: detail).font(.footnote).foregroundStyle(Color.muted) }
                }
                Spacer()
                if selection == id { Image(systemName: "checkmark").foregroundStyle(Color.brand) }
            }
            .contentShape(.rect)
        }
        .listRowBackground(Color.surface)
    }
}

/// Records study time from outside the app and completes the session.
struct StudyLogSheet: View {
    var session: PlanSession
    @State private var minutes = ""
    // One key per sheet, so a repeated request is not counted twice.
    @State private var key = "study_log_" + UUID().uuidString.lowercased()
    @FocusState private var isTyping: Bool
    @Environment(\.dismiss) private var dismiss

    private var value: Int? { Int(minutes).flatMap { (1...1440).contains($0) ? $0 : nil } }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    LabeledContent("Minutes studied") {
                        TextField("0", text: $minutes).keyboardType(.numberPad).multilineTextAlignment(.trailing).focused($isTyping)
                    }
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(Array(Set([15, 30, 45, 60, 90, session.duration])).sorted(), id: \.self) { option in
                                Button { minutes = String(option) } label: { Text(verbatim: StudyText.minutes(option)) }.buttonStyle(.bordered).buttonBorderShape(.capsule).tint(minutes == String(option) ? .brand : .muted)
                            }
                        }
                    }
                } header: { Text(verbatim: "\(session.title) · \(StudyText.minutes(session.duration))") } footer: {
                    Text("This records your time and completes the session. Card progress only changes when you review cards.")
                }
                .listRowBackground(Color.surface)
            }
            .appBackground()
            .navigationTitle("Log study")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    AsyncButton("Save") {
                        guard let value else { return }
                        try await PlanStore.shared.log(minutes: value, for: session, key: key)
                        Toasts.shared.show(loc("Session completed"))
                        dismiss()
                    }
                    .disabled(value == nil)
                }
            }
        }
        .onAppear { isTyping = true }
        .presentationDetents([.medium, .large])
    }
}
