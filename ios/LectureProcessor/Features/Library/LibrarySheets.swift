import SwiftUI

/// Every file the website can make from a pack.
struct PackExportSheet: View {
    var model: PackModel
    var pack: LibraryPackDetail
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            List {
                ForEach(model.exports(pack), id: \.title) { group in
                    Section(group.title) {
                        ForEach(group.items) { item in
                            ExportButton(export: { try await model.file(for: item) }) {
                                HStack(spacing: 12) {
                                    IconTile(icon: item.icon, size: 36)
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text(verbatim: item.title).font(.body.weight(.medium)).foregroundStyle(Color.ink)
                                        Text(verbatim: item.detail).font(.footnote).foregroundStyle(Color.muted)
                                    }
                                    Spacer(minLength: 0)
                                    Image(systemName: "square.and.arrow.up").foregroundStyle(Color.brand)
                                }
                                .contentShape(.rect)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .listRowBackground(Color.surface)
                }
            }
            .appBackground()
            .navigationTitle("Export")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }
}

/// Turns the public link of a pack or folder on and off.
struct LibraryShareSheet: View {
    enum Entity: Hashable {
        case pack(String), folder(String)
        var path: String {
            switch self {
            case .pack(let id): LibraryAPI.pack(id, "share")
            case .folder(let id): LibraryAPI.folder(id, "share")
            }
        }
    }
    var entity: Entity
    var name: String

    @State private var state: JSONValue?
    @State private var error: APIError?
    @State private var saving = false
    @State private var confirmsDisable = false
    @State private var failure: APIError?
    @Environment(\.dismiss) private var dismiss

    private var isPublic: Bool { state?.access_scope.string == "public" }
    private var link: URL? { isPublic ? (state?.share_url.stringOrNil).flatMap(URL.init) : nil }
    private var isFolder: Bool { if case .folder = entity { true } else { false } }

    var body: some View {
        NavigationStack {
            SurfaceForm {
                LoadState(value: state, error: error, retry: load) { _ in
                    Section {
                        Toggle(isOn: Binding(get: { isPublic }, set: { on in if on { save(true) } else { confirmsDisable = true } })) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Anyone with the link").font(.body.weight(.medium))
                                Text(isPublic ? "People can read this without an account." : "Only you can open this.").font(.footnote).foregroundStyle(Color.muted)
                            }
                        }
                        .disabled(saving)
                    } footer: {
                        Text(isFolder ? "The link shows all packs in this folder and its subfolders, read-only. Recordings, pictures and your highlights are not included." : "The link shows notes, flashcards and questions, read-only. The recording, pictures and your highlights are not included.")
                    }
                    if let link {
                        Section {
                            Text(verbatim: link.absoluteString).font(.footnote.monospaced()).foregroundStyle(Color.inkSoft).lineLimit(2).textSelection(.enabled)
                            ShareLink(item: link, subject: Text(verbatim: name)) { Label("Send link", systemImage: "square.and.arrow.up") }
                            Button("Copy link", systemImage: "doc.on.doc") {
                                UIPasteboard.general.url = link
                                Toasts.shared.show(loc("Share link copied."))
                                dismiss()
                            }
                        }
                    }
                }
            }
            .navigationTitle("Share")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .alert("Turn off the link?", isPresented: $confirmsDisable) {
                Button("Turn off link", role: .destructive) { save(false) }
                Button("Cancel", role: .cancel) {}
            } message: { Text("People who have the link can no longer open it. Sharing again makes a new link.") }
        }
        .presentationDetents([.medium, .large])
        .task { await load() }
        .errorAlert($failure)
        .sensoryFeedback(.success, trigger: isPublic)
    }

    private func load() async {
        do { state = try await APIClient.shared.json("GET", entity.path); error = nil } catch { self.error = .from(error) }
    }
    private func save(_ on: Bool) {
        saving = true
        Task {
            do {
                let answer = try await APIClient.shared.json("PUT", entity.path, body: ["access_scope": on ? "public" : "private"])
                withAnimation { state = answer }
            } catch { failure = .from(error) }
            saving = false
        }
    }
}

/// How many cards of this pack to do per day.
struct PackGoalSheet: View {
    var pack: LibraryPackDetail
    var stats: LibraryCardStats?
    var examDate: String
    var onSaved: () -> Void
    @State private var goal: Int
    @State private var enabled: Bool
    @Environment(\.dismiss) private var dismiss

    init(pack: LibraryPackDetail, stats: LibraryCardStats?, examDate: String, onSaved: @escaping () -> Void) {
        self.pack = pack; self.stats = stats; self.examDate = examDate; self.onSaved = onSaved
        _goal = State(initialValue: pack.summary.dailyGoal ?? 20)
        _enabled = State(initialValue: pack.summary.dailyGoal != nil)
    }
    private var pace: Int? { stats?.recommendedPace(examDate: examDate) }

    var body: some View {
        NavigationStack {
            SurfaceForm {
                Section {
                    Toggle("Goal for this pack", isOn: $enabled.animation())
                    if enabled {
                        HStack {
                            Text("Cards a day")
                            Spacer()
                            TextField("20", value: $goal, format: .number).keyboardType(.numberPad).multilineTextAlignment(.trailing).font(.body.weight(.semibold).monospacedDigit()).frame(width: 64)
                            Stepper("Cards a day", value: $goal, in: LibraryLimits.goal).labelsHidden()
                        }
                    }
                } footer: { Text("Counts next to your overall daily goal. Between 1 and 500 cards.") }
                Section {
                    if let pace {
                        LabeledContent("Pace until \(Format.date(Format.day(examDate)?.timeIntervalSince1970 ?? 0))") { Text(pace == 1 ? "1 card a day" : "\(pace) cards a day") }
                        if pace > 0 { Button("Use this pace") { withAnimation { enabled = true; goal = min(max(pace, 1), 500) } } }
                    } else {
                        Text("Set an exam date on the folder of this pack to see which pace you need.").font(.subheadline).foregroundStyle(Color.muted)
                    }
                }
            }
            .navigationTitle("Daily card goal")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    AsyncButton("Save") {
                        guard !enabled || LibraryLimits.goal.contains(goal) else { throw APIError(message: loc("Pack goals must be between 1 and 500.")) }
                        try await LibraryStore.shared.update(pack.id, ["daily_card_goal": enabled ? JSONValue(goal) : .null])
                        onSaved()
                        dismiss()
                    }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

struct LibraryRenameSheet: View {
    var title: LocalizedStringKey
    @State var name: String
    var save: (String) async throws -> Void
    @FocusState private var focused: Bool
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            SurfaceForm { TextField("Title", text: $name, axis: .vertical).focused($focused).limited($name, to: LibraryLimits.title) }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    AsyncButton("Save") { try await save(name.trimmed.replacingOccurrences(of: "\n", with: " ")); dismiss() }.disabled(name.trimmed.isEmpty)
                }
            }
            .onAppear { focused = true }
        }
        .presentationDetents([.height(220), .medium])
    }
}

/// Chooses a folder from the whole tree. With `moving`, the folder itself and everything below it are left out.
struct FolderPicker: View {
    var title: LocalizedStringKey
    var selection: String
    /// Set when a folder is moved instead of packs.
    var moving: String?
    var choose: (String) async throws -> Void

    @State private var query = ""
    @State private var busy: String?
    @State private var failure: APIError?
    @State private var creates = false
    @Environment(\.dismiss) private var dismiss
    private var store = LibraryStore.shared

    init(title: LocalizedStringKey, selection: String, moving: String? = nil, choose: @escaping (String) async throws -> Void) {
        self.title = title; self.selection = selection; self.moving = moving; self.choose = choose
    }

    private struct Row: Identifiable { var folder: LibraryFolder; var depth: Int; var id: String { folder.id } }
    private var rows: [Row] {
        let hidden = moving.map { store.descendants(of: $0).union([$0]) } ?? []
        var rows: [Row] = [], seen = Set<String>()
        func add(_ parent: String, _ depth: Int) {
            for folder in store.subfolders(of: parent) where !hidden.contains(folder.id) && seen.insert(folder.id).inserted {
                rows.append(Row(folder: folder, depth: depth))
                add(folder.id, depth + 1)
            }
        }
        add("", 0); add("__interviews__", 0); add("__voice_notes__", 0)
        return query.trimmed.isEmpty ? rows : rows.filter { ([$0.folder.name] + $0.folder.details).joined(separator: " ").localizedStandardContains(query.trimmed) }
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Button("New folder", systemImage: "folder.badge.plus") { creates = true }.listRowBackground(Color.surface)
                    row(moving == nil ? loc("No folder") : loc("Top level"), icon: "tray.fill", id: "", depth: 0)
                    if moving != nil { row(loc("Interviews"), icon: LibraryMode.interview.icon, id: "__interviews__", depth: 0) }
                }
                Section { ForEach(rows) { item in row(item.folder.name, icon: "folder.fill", id: item.folder.id, depth: query.isEmpty ? item.depth : 0, detail: detail(item.folder)) } }
            }
            .appBackground()
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .automatic), prompt: "Search folders")
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .disabled(busy != nil)
            .sheet(isPresented: $creates) { FolderForm(folder: nil, parentID: "") { id in pick(id) } }
        }
        .errorAlert($failure)
        .task { await store.start() }
    }

    /// While searching the levels are gone, so the path tells which "Week 1" it is.
    private func detail(_ folder: LibraryFolder) -> String {
        let parents = store.ancestors(of: folder)
        return query.trimmed.isEmpty ? folder.details(outside: parents).joined(separator: " · ") : parents.map(\.name).joined(separator: " › ")
    }

    private func row(_ name: String, icon: String, id: String, depth: Int, detail: String = "") -> some View {
        Button { pick(id) } label: {
            HStack(spacing: 12) {
                Image(systemName: icon).foregroundStyle(Color.brand).frame(width: 26)
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: name).foregroundStyle(Color.ink)
                    if !detail.isEmpty { Text(verbatim: detail).font(.footnote).foregroundStyle(Color.muted) }
                }
                Spacer(minLength: 0)
                if busy == id { ProgressView() } else if selection == id { Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(Color.brand) }
            }
            .padding(.leading, CGFloat(min(depth, 5)) * 20)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .listRowBackground(Color.surface)
        .accessibilityAddTraits(selection == id ? .isSelected : [])
    }

    private func pick(_ id: String) {
        guard id != selection else { dismiss(); return }
        busy = id
        Task {
            do { try await choose(id); dismiss() } catch { failure = .from(error) }
            busy = nil
        }
    }
}

/// Creates or edits a folder with all fields of the website.
struct FolderForm: View {
    var folder: LibraryFolder?
    var parentID: String
    var onSaved: (String) -> Void = { _ in }

    @State private var name = ""
    @State private var course = ""
    @State private var subject = ""
    @State private var semester = ""
    @State private var block = ""
    @State private var hasExam = false
    @State private var exam = Date.now
    @State private var filled = false
    @State private var confirmsDiscard = false
    @FocusState private var focused: Bool
    @Environment(\.dismiss) private var dismiss

    private var fields: JSONValue {
        ["name": .string(name.trimmed), "course": .string(course.trimmed), "subject": .string(subject.trimmed), "semester": .string(semester.trimmed),
         "block": .string(block.trimmed), "exam_date": .string(hasExam ? Format.dayKey(exam) : "")]
    }
    private var original: JSONValue {
        ["name": .string(folder?.name ?? ""), "course": .string(folder?.course ?? ""), "subject": .string(folder?.subject ?? ""), "semester": .string(folder?.semester ?? ""),
         "block": .string(folder?.block ?? ""), "exam_date": .string(folder?.examDate ?? "")]
    }

    var body: some View {
        NavigationStack {
            SurfaceForm {
                Section { TextField("Folder name", text: $name).focused($focused).submitLabel(.done).limited($name, to: LibraryLimits.title) }
                Section("Details") {
                    NamedField("Course", text: $course)
                    NamedField("Subject", text: $subject)
                    NamedField("Semester", text: $semester)
                    NamedField("Block", text: $block)
                }
                Section {
                    Toggle("Exam date", isOn: $hasExam.animation())
                    if hasExam { DatePicker("Date", selection: $exam, displayedComponents: .date) }
                } footer: { Text("Packs in this folder use the date to calculate how many cards you need per day.") }
            }
            .navigationTitle(folder == nil ? (parentID.isEmpty ? "New folder" : "New subfolder") : "Edit folder")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { if filled, fields != original { confirmsDiscard = true } else { dismiss() } } }
                ToolbarItem(placement: .confirmationAction) {
                    AsyncButton("Save") {
                        var body = fields
                        if folder == nil { body["parent_folder_id"] = .string(parentID) }
                        let id = try await LibraryStore.shared.saveFolder(body, id: folder?.id)
                        Toasts.shared.show(folder == nil ? loc("Folder created.") : loc("Folder updated."))
                        dismiss()
                        onSaved(id)
                    }
                    .disabled(name.trimmed.isEmpty)
                }
            }
            .alert("Discard your changes?", isPresented: $confirmsDiscard) { Button("Discard changes", role: .destructive) { dismiss() }; Button("Cancel", role: .cancel) {} }
        }
        .interactiveDismissDisabled(filled && fields != original)
        .onAppear {
            guard !filled else { return }
            if let folder {
                name = folder.name; course = folder.course; subject = folder.subject; semester = folder.semester; block = folder.block
                if let date = Format.day(folder.examDate) { hasExam = true; exam = date }
            } else { focused = true }
            filled = true
        }
    }
}

/// A form in the app's colours.
struct SurfaceForm<Content: View>: View {
    @ViewBuilder var content: () -> Content
    var body: some View { Form { Group(content: content).listRowBackground(Color.surface) }.appBackground() }
}

/// A label with its icon close by. Lists put extra space between the two.
struct TightLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View { HStack(alignment: .firstTextBaseline, spacing: 5) { configuration.icon; configuration.title } }
}

/// A text field that keeps its name when it is filled in.
struct NamedField: View {
    var name: LocalizedStringKey
    @Binding var text: String
    init(_ name: LocalizedStringKey, text: Binding<String>) { self.name = name; _text = text }
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(name).foregroundStyle(Color.muted).frame(width: 92, alignment: .leading).accessibilityHidden(true)
            TextField(name, text: $text, prompt: Text(verbatim: "")).limited($text, to: LibraryLimits.detail).foregroundStyle(Color.ink).accessibilityLabel(name)
        }
    }
}

extension View {
    /// Keeps text within the length the server stores, which counts Unicode scalars.
    func limited(_ text: Binding<String>, to count: Int) -> some View {
        onChange(of: text.wrappedValue) { _, value in if value.unicodeScalars.count > count { text.wrappedValue = String(String.UnicodeScalarView(value.unicodeScalars.prefix(count))) } }
    }
}
