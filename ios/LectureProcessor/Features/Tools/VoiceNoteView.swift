import SwiftUI

/// One voice note: audio, transcript with highlights, and what can be made from it.
struct VoiceNoteView: View {
    var packID: String
    @State private var store = VoiceNoteStore.shared
    @State private var sessions: [VoiceSession] = []
    @State private var hasStudyTools = false
    @State private var loadError: APIError?
    @State private var error: APIError?
    @State private var editing = false
    @State private var recording = false
    @State private var makingTools = false
    @State private var confirmDelete = false
    @State private var history = HighlightHistory()
    @Environment(Router.self) private var router
    @Environment(JobCenter.self) private var jobs

    /// Steps back and forward through the highlights of this visit.
    struct HighlightHistory { var undo: [VoiceHighlights] = [], redo: [VoiceHighlights] = [] }

    var body: some View {
        LoadState(value: store.note(packID), error: loadError, retry: load) { note in
            Screen {
                header(note)
                SpokenMomentCard(note: note)
                VoiceAudioCard(note: note, sessions: sessions)
                ForEach(store.additions(to: packID)) { VoiceQueueRow(item: $0, store: store).card(padding: 14) }
                transcript(note)
                actions(note)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.canvas)
        .navigationTitle("Voice note")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { if let note = store.note(packID) { ToolbarItem(placement: .topBarTrailing) { menu(note) } } }
        .reloads { await load() }
        .task {
            store.activate()
            await load()
            // Notes from the website or from before have not been read for dates yet. They only get the card.
            if let note = store.note(packID), SpokenMomentStore.shared.entries[packID] == nil, note.createdAt > 0 {
                let first = note.transcript.components(separatedBy: "\n---\n").first ?? ""
                SpokenMomentStore.shared.read(first, spokenAt: Date(timeIntervalSince1970: note.createdAt), noteID: packID, title: note.title, asks: false)
            }
            await openForPreview()
        }
        .onChange(of: store.recordings(of: packID).count) { Task { await load() } }
        .onChange(of: toolJob?.status) { _, status in if status == "complete" { Task { await load() } } }
        .sheet(isPresented: $editing) { if let note = store.note(packID) { VoiceNoteEditor(note: note) } }
        .sheet(isPresented: $recording) { VoiceRecorderView(target: store.note(packID)) }
        .sheet(isPresented: $makingTools) { VoiceStudyToolsSheet(packID: packID).presentationDetents([.medium, .large]) }
        .alert("Delete this voice note?", isPresented: $confirmDelete) {
            Button("Delete voice note", role: .destructive, action: delete)
            Button("Cancel", role: .cancel) {}
        } message: { Text("The transcript, its study tools and the audio are deleted, here and on the website.") }
        .errorAlert($error)
    }

    private var toolJob: RuntimeJob? { store.toolJobs[packID].flatMap(jobs.job) }

    // MARK: Parts

    private func header(_ note: VoiceNote) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Button { editing = true } label: {
                Text(verbatim: note.title).font(.app(.title2).bold()).foregroundStyle(Color.ink).multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
            }
            .buttonStyle(.plain)
            .accessibilityHint("Edits title and tags")
            HStack(spacing: 8) {
                Text(verbatim: Format.dateTime(note.createdAt)).font(.app(.subheadline)).foregroundStyle(Color.muted)
                if note.pinned { Badge("Pinned", tone: .brand, icon: "pin.fill") }
                if note.archived { Badge("Archived", icon: "archivebox") }
            }
            FlowLayout(spacing: 6) {
                ForEach(note.tags, id: \.self) { Badge(verbatim: $0, tone: .brand) }
                // The area is larger than the badge, without making the line of tags higher.
                Button { editing = true } label: { Badge(note.tags.isEmpty ? "Add tags" : "Edit tags", icon: "tag").contentShape(.rect.inset(by: -10)) }.buttonStyle(.plain)
            }
        }
    }

    private func transcript(_ note: VoiceNote) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle("Transcript") {
                Menu {
                    Button("Copy", systemImage: "doc.on.doc") { Platform.copy(note.transcript); Toasts.shared.show(loc("Copied")) }
                    ShareLink(item: "\(note.title)\n\n\(note.transcript)") { Label("Share text", systemImage: "square.and.arrow.up") }
                    ShareLink(item: SharedText(text: note.transcript, name: "\(note.title.fileNameSafe).txt"), preview: SharePreview(note.title)) { Label("Share as text file", systemImage: "doc.plaintext") }
                    if let highlights = note.highlights, !highlights.ranges.isEmpty || !history.undo.isEmpty || !history.redo.isEmpty {
                        Section("Highlights") {
                            Button("Undo", systemImage: "arrow.uturn.backward") { step(from: \.undo, to: \.redo, highlights) }.disabled(history.undo.isEmpty)
                            Button("Redo", systemImage: "arrow.uturn.forward") { step(from: \.redo, to: \.undo, highlights) }.disabled(history.redo.isEmpty)
                            Button("Remove all highlights", systemImage: "eraser", role: .destructive) { mark(note) { $0 = VoiceHighlights() } }.disabled(highlights.ranges.isEmpty)
                        }
                    }
                } label: { Image(systemName: "ellipsis").font(.app(.title3)).frame(width: 44, height: 32, alignment: .trailing).contentShape(.rect.inset(by: -6)) }
                .accessibilityLabel("Transcript options")
            }
            if note.transcript.isEmpty { Text("This note has no transcript.").foregroundStyle(Color.muted) } else {
                VoiceTranscriptText(text: note.transcript, highlights: note.highlights ?? VoiceHighlights()) { start, end, color in
                    mark(note) { $0.mark(start, end, color) }
                }
                Text("Select text to highlight it.").font(.app(.footnote)).foregroundStyle(Color.muted)
            }
        }
        .card()
    }

    @ViewBuilder private func actions(_ note: VoiceNote) -> some View {
        if let job = toolJob, job.isActive {
            HStack(spacing: 12) {
                ProgressView()
                VStack(alignment: .leading, spacing: 2) {
                    Text("Making study tools").font(.app(.headline))
                    Text(verbatim: job.stepDescription).font(.app(.footnote)).foregroundStyle(Color.muted)
                }
            }
            .foregroundStyle(Color.ink)
            .card()
        } else if let job = toolJob, !job.isComplete {
            Banner(verbatim: job.error.isEmpty ? loc("The study tools could not be made.") : job.error, tone: .danger, icon: "exclamationmark.triangle.fill") {
                Button("Try again") { store.forgetToolJob(packID); makingTools = true }
            }
        }
        ActionStack {
            if hasStudyTools { NavigationLink(value: Route.pack(packID)) { Text("Study flashcards and questions") }.buttonStyle(.primary) }
            Button(hasStudyTools ? "Make new study tools" : "Make flashcards and questions", systemImage: "rectangle.on.rectangle.angled") { makingTools = true }
                .buttonStyle(.secondary)
                .disabled(note.transcript.isEmpty || toolJob?.isActive == true)
            Button("Add a recording", systemImage: "mic.badge.plus") { recording = true }.buttonStyle(.secondary)
            if !hasStudyTools { NavigationLink(value: Route.pack(packID)) { Label("Open study pack", systemImage: "books.vertical") }.buttonStyle(.secondary) }
        }
    }

    private func menu(_ note: VoiceNote) -> some View {
        Menu {
            Button("Edit title and tags", systemImage: "pencil") { editing = true }
            Button(note.pinned ? "Unpin" : "Pin", systemImage: note.pinned ? "pin.slash" : "pin") {
                change(["pinned": .bool(!note.pinned)]) { $0.pinned.toggle() }
            }
            Button(note.archived ? "Restore" : "Archive", systemImage: note.archived ? "tray.and.arrow.up" : "archivebox") {
                change(["archived": .bool(!note.archived)]) { $0.archived.toggle() }
            }
            Button("Open study pack", systemImage: "books.vertical") { router.open(.pack(packID)) }
            Divider()
            Button("Delete", systemImage: "trash", role: .destructive) { confirmDelete = true }
        } label: { Label("More", systemImage: "ellipsis") }
        .tint(.ink)
    }

    // MARK: Actions

    private func load() async {
        do {
            let pack = try await APIClient.shared.json("GET", "/api/study-packs/\(packID.pathEscaped)")
            guard pack.mode.string == "voice-note" else { throw APIError(message: loc("This study pack is not a voice note.")) }
            store.merge(VoiceNote(pack))
            hasStudyTools = !pack.flashcards.array.isEmpty || !pack.test_questions.array.isEmpty
            sessions = VoiceSession.list(pack: pack, local: store.recordings(of: packID))
            loadError = nil
        } catch {
            let error = APIError.from(error)
            guard error.code != "cancelled" else { return }
            loadError = error
            sessions = VoiceSession.list(pack: .null, local: store.recordings(of: packID))
        }
    }

    private func change(_ changes: JSONValue, _ apply: @escaping (inout VoiceNote) -> Void) {
        Task { do { try await store.change(packID, changes, apply) } catch { self.error = .from(error) } }
    }

    private func mark(_ note: VoiceNote, _ apply: (inout VoiceHighlights) -> Void) {
        let before = note.highlights ?? VoiceHighlights()
        var next = before
        apply(&next)
        guard next != before else { return }
        history.undo.append(before)
        history.redo = []
        saveHighlights(next)
    }
    private func step(from: WritableKeyPath<HighlightHistory, [VoiceHighlights]>, to: WritableKeyPath<HighlightHistory, [VoiceHighlights]>, _ current: VoiceHighlights) {
        guard let next = history[keyPath: from].popLast() else { return }
        history[keyPath: to].append(current)
        saveHighlights(next)
    }
    private func saveHighlights(_ value: VoiceHighlights) {
        Task { do { try await store.saveHighlights(packID, value) } catch { self.error = .from(error) } }
    }

    private func delete() {
        Task {
            do {
                try await store.deleteNote(packID)
                Toasts.shared.show(loc("Voice note deleted"))
                router.close(.voiceNote(packID))
            } catch { self.error = .from(error) }
        }
    }

    private func openForPreview() async {
        #if DEBUG
        switch UserDefaults.standard.string(forKey: "LPVoice") {
        case "edit": editing = true
        case "tools": makingTools = true
        case "make": try? await store.makeStudyTools(packID, features: "both", flashcards: "10", questions: "5")
        case "add": recording = true
        case "addfile":
            Task { if let file = ToolsPreview.files.first, let url = try? await ToolsAudio.importFile(file, into: AudioRecorder.folder) { await store.add(url, addTo: packID) } }
        default: break
        }
        #endif
    }
}

// MARK: Audio

/// One recording of a note. The server only streams its newest file; older ones play from this device.
struct VoiceSession: Identifiable, Hashable {
    var id: String
    var title: String
    var createdAt: Double
    var seconds = 0.0
    var file: URL?
    var isStreamable = false
    var isPlayable: Bool { file != nil || isStreamable }

    static func list(pack: JSONValue, local: [VoiceRecording]) -> [VoiceSession] {
        var result: [VoiceSession] = [], left = local
        let remote = pack.audio_sessions.array
        for (index, value) in remote.enumerated() {
            var session = VoiceSession(id: value.session_id.string, title: value.title.stringOrNil ?? pack.title.string, createdAt: value.created_at.double)
            session.isStreamable = index == remote.count - 1 && pack.has_audio_playback.bool
            if let match = left.firstIndex(where: { $0.jobID == session.id }) { session.attach(left.remove(at: match)) }
            result.append(session)
        }
        if remote.isEmpty, pack.has_audio_playback.bool, left.isEmpty {
            result.append(VoiceSession(id: pack.study_pack_id.string, title: pack.title.string, createdAt: pack.created_at.double, isStreamable: true))
        }
        for item in left {
            var session = VoiceSession(id: item.jobID.isEmpty ? item.id : item.jobID, title: item.title, createdAt: item.createdAt)
            session.attach(item)
            result.append(session)
        }
        return result.sorted { $0.createdAt < $1.createdAt }
    }

    private mutating func attach(_ item: VoiceRecording) {
        seconds = item.seconds
        if FileManager.default.fileExists(atPath: item.url.path) { file = item.url }
    }

    /// A file on this device, or a short-lived address on the server.
    func address(packID: String) async throws -> URL {
        if let file { return file }
        let answer = try await APIClient.shared.json("POST", "/api/study-packs/\(packID.pathEscaped)/audio-token")
        return AppConfig.webURL(answer.stream_url.string)
    }
}

private struct VoiceAudioCard: View {
    var note: VoiceNote
    var sessions: [VoiceSession]
    @State private var selected = ""

    private var current: VoiceSession? { sessions.first { $0.id == selected } ?? sessions.first(where: \.isPlayable) }

    var body: some View {
        if let current {
            VStack(alignment: .leading, spacing: 12) {
                SectionTitle(sessions.count > 1 ? "Recordings" : "Recording") {
                    if let file = current.file { ShareLink(item: file) { shareIcon }.accessibilityLabel("Save audio") }
                    else if current.isStreamable { ExportButton(export: download) { shareIcon }.accessibilityLabel("Save audio") }
                }
                if sessions.count > 1 {
                    ForEach(sessions) { session in
                        Button { selected = session.id } label: { row(session, isCurrent: session.id == current.id) }.buttonStyle(.plain).disabled(!session.isPlayable)
                    }
                    Divider()
                }
                if current.isPlayable {
                    AudioPlayerBar(id: "voice-\(current.id)", title: current.title, length: current.seconds) { try await current.address(packID: note.id) }.id(current.id)
                }
                Text(current.file != nil ? "Stored on this device. Server copies are temporary, so save recordings you want to keep." : "Server copies are temporary. Save recordings you want to keep.")
                    .font(.app(.footnote)).foregroundStyle(Color.muted)
            }
            .card()
        } else if !sessions.isEmpty {
            Banner("The audio of this note is no longer available. The transcript stays.", tone: .neutral, icon: "waveform.slash")
        }
    }

    private var shareIcon: some View { Image(systemName: "square.and.arrow.up").frame(width: 44, height: 32, alignment: .trailing).contentShape(.rect.inset(by: -6)) }

    private func row(_ session: VoiceSession, isCurrent: Bool) -> some View {
        HStack(spacing: 12) {
            Image(systemName: isCurrent ? "waveform.circle.fill" : session.isPlayable ? "waveform.circle" : "waveform.slash").font(.app(.title3)).foregroundStyle(session.isPlayable ? Color.brand : .muted)
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: session.title).font(.app(.subheadline).weight(isCurrent ? .semibold : .regular)).lineLimit(2)
                Text(verbatim: Format.dateTime(session.createdAt)).font(.app(.caption)).foregroundStyle(Color.muted)
            }
            Spacer(minLength: 0)
            if !session.isPlayable { Text("Not available").font(.app(.caption)).foregroundStyle(Color.muted) }
            else if session.seconds > 0 { Text(verbatim: Format.duration(session.seconds)).font(.app(.caption).monospacedDigit()).foregroundStyle(Color.muted) }
        }
        .foregroundStyle(Color.ink)
        .frame(minHeight: 44)
        .contentShape(.rect)
        .accessibilityAddTraits(isCurrent ? .isSelected : [])
    }

    private func download() async throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appending(path: "\(note.title.fileNameSafe).mp3")
        try await ToolsDownloader.shared.download("/api/study-packs/\(note.id.pathEscaped)/audio?download=1", to: url)
        return url
    }
}

// MARK: Sheets

/// Title and tags. Stays open when saving fails, so nothing typed is lost.
private struct VoiceNoteEditor: View {
    var note: VoiceNote
    @State private var title: String
    @State private var tags: [String]
    @State private var newTag = ""
    @State private var saving = false
    @State private var error: APIError?
    @State private var confirmDiscard = false
    @FocusState private var tagFocused: Bool
    @Environment(\.dismiss) private var dismiss

    init(note: VoiceNote) {
        self.note = note
        _title = State(initialValue: note.title)
        _tags = State(initialValue: note.tags)
    }

    private var allTags: [String] { VoiceNote.cleanTags(tags + newTag.components(separatedBy: ",")) }
    private var hasChanges: Bool { title.trimmed != note.title || allTags != note.tags }

    var body: some View {
        NavigationStack {
            Form { Group {
                Section("Title") {
                    TextField("Title", text: $title, axis: .vertical).wrapsOnly().lineLimit(1...3)
                        .onChange(of: title) { _, value in if value.count > 120 { title = String(value.prefix(120)) } }
                }
                Section {
                    if !tags.isEmpty {
                        FlowLayout(spacing: 8) {
                            ForEach(tags, id: \.self) { tag in
                                Button { tags.removeAll { $0 == tag } } label: {
                                    HStack(spacing: 6) { Text(verbatim: tag); Image(systemName: "xmark").font(.app(.caption2).bold()) }
                                        .font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.brand).padding(.horizontal, 12).frame(minHeight: Metrics.chip).background(Color.brandSoft, in: .capsule).frame(minHeight: Metrics.chipArea).contentShape(.rect)
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel(Text("Remove tag \(tag)"))
                            }
                        }
                    }
                    if tags.count < 12 {
                        TextField("Add a tag", text: $newTag).focused($tagFocused).submitLabel(.done).autocorrectionDisabled().textInputAutocapitalization(.never)
                            .onSubmit { addTag(); tagFocused = true }
                            .onChange(of: newTag) { _, value in if value.hasSuffix(",") { addTag() } }
                    }
                } header: { Text("Tags") } footer: { Text("Up to 12 tags.") }
                if !note.instruction.isEmpty { Section("Instruction used") { Text(verbatim: note.instruction).foregroundStyle(Color.muted) } }
            }.listRowBackground(Color.row) }
            .appBackground()
            .navigationTitle("Edit note")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { if hasChanges { confirmDiscard = true } else { dismiss() } } }
                ToolbarItem(placement: .confirmationAction) {
                    ConfirmButton("Save", isBusy: saving, action: save).disabled(title.trimmed.isEmpty || !hasChanges)
                }
            }
            .alert("Discard your changes?", isPresented: $confirmDiscard) { Button("Discard changes", role: .destructive) { dismiss() }; Button("Cancel", role: .cancel) {} }
            .errorAlert($error)
        }
        .interactiveDismissDisabled(hasChanges)
    }

    private func addTag() {
        tags = allTags
        newTag = ""
    }

    private func save() {
        saving = true
        let title = title.trimmed, tags = allTags
        Task {
            do {
                try await VoiceNoteStore.shared.change(note.id, ["title": .string(title), "tags": .init(tags)]) { $0.title = title; $0.tags = tags }
                dismiss()
            } catch { self.error = .from(error) }
            saving = false
        }
    }
}

private struct VoiceStudyToolsSheet: View {
    var packID: String
    @State private var features = "both"
    @State private var flashcards = "20"
    @State private var questions = "10"
    @Environment(AppSession.self) private var session
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form { Group {
                Section {
                    Picker("Make", selection: $features) {
                        Text("Flashcards and questions").tag("both")
                        Text("Flashcards").tag("flashcards")
                        Text("Test questions").tag("test")
                    }
                    if features != "test" { amount("Flashcards", ["10", "20", "30"], $flashcards) }
                    if features != "flashcards" { amount("Test questions", ["5", "10", "15"], $questions) }
                } footer: { Text("What you make replaces the flashcards or questions this note already has.") }
                Section { CreditCostView(actions: ["regenerate_study_tools"], close: { dismiss() }) }
            }.listRowBackground(Color.row) }
            .appBackground()
            .safeAreaInset(edge: .bottom) {
                AsyncButton("Make study tools") {
                    try await VoiceNoteStore.shared.makeStudyTools(packID, features: features, flashcards: flashcards, questions: questions)
                    dismiss()
                }
                .buttonStyle(.primary)
                .disabled(!session.canAfford(["regenerate_study_tools"]))
                .padding(.horizontal, 16).padding(.vertical, 10)
            }
            .navigationTitle("Study tools")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { dismiss() } } }
        }
    }

    private func amount(_ title: LocalizedStringKey, _ options: [String], _ value: Binding<String>) -> some View {
        Picker(title, selection: value) {
            ForEach(options, id: \.self) { Text(verbatim: $0).tag($0) }
            Text("Automatic").tag("auto")
        }
    }
}
