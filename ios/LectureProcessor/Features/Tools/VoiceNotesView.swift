import SwiftUI

/// All voice notes, with one tap to record a new one. With a folder only what is in it.
struct VoiceNotesView: View {
    var folderID: String?
    init(folderID: String? = nil) { self.folderID = folderID }

    private enum Filter: String, CaseIterable { case all, pinned, pending, archived }

    @State private var store = VoiceNoteStore.shared
    @State private var shelf = VoiceShelf.shared
    @State private var asksFolder = false
    @State private var asksRename = false
    @State private var asksDeleteFolder = false
    @State private var folderName = ""
    /// A note, or a folder, on its way to another folder.
    @State private var moving: Moving?
    @State private var removing: ListenNote?
    @State private var search = ""
    /// Where the words of the search are said, by spoken note.
    @State private var said: [String: ListenText.Sentence] = [:]
    /// Notes with the words of the search in their transcript. Looked up after typing, because all transcripts together are long.
    @State private var written: Set<String> = []
    @State private var isListening = false
    @State private var filter = Filter.all
    @State private var tag = ""
    @State private var recording = false
    @State private var picking = false
    @State private var importing = false
    @State private var showSettings = false
    @State private var deleting: VoiceNote?
    @State private var discarding: VoiceRecording?
    @State private var error: APIError?
    /// Rows that are chosen in the list of a Mac.
    @State private var chosen = Set<Route>()
    @Environment(Router.self) private var router

    private enum Moving: Identifiable {
        case note(String), folder(String)
        var id: String { switch self { case .note(let id), .folder(let id): id } }
    }

    var body: some View {
        RouteList(chosen: $chosen) {
            if !store.isOnline { offline }
            if filter == .all, search.isEmpty, tag.isEmpty { foldersSection }
            if filter == .all, tag.isEmpty { spokenSection }
            if folderID == nil, filter == .all || filter == .pending, !queue.isEmpty { queueSection }
            if filter != .pending { notesSections }
        }
        .listStyle(.insetGrouped)
        .appBackground()
        .overlay { emptyState }
        #if os(iOS)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Title, transcript or tag")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { filterMenu.tint(.ink) }
            ToolbarItem(placement: .topBarTrailing) { if importing { ProgressView().accessibilityLabel("Importing") } else { moreMenu.tint(.ink) } }
        }
        // The last note can scroll out from under the button.
        .contentMargins(.bottom, folderID == nil ? 84 : 0, for: .scrollContent)
        .overlay(alignment: .bottomTrailing) { if folderID == nil { FloatingVoiceButton("Record a voice note") { recording = true }.floatingButtons() } }
        #else
        .safeAreaInset(edge: .top, spacing: 0) {
            MacListHeader(title: title, search: $search, prompt: "Title, transcript or tag", back: folderID.map { id in { router.openFromList(shelf.folder(id)?.parentID.map(Route.voiceFolder) ?? .voiceNotes) } }) {
                if importing { ProgressView().controlSize(.small) }
                filterMenu
                moreMenu
            }
        }
        // The same button at the same place as on Today and Planning.
        .toolbar { ToolbarItem(placement: .primaryAction) { Button("Record a voice note", systemImage: "waveform") { recording = true }.help("Record a voice note") } }
        #endif
        .task(id: [search, "\(store.notes.count)"]) {
            guard search.trimmed.count > 1 else { (said, written) = ([:], []); isListening = false; return }
            isListening = true
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
            let found = shelf.notes.isEmpty ? [:] : await shelf.find(search), inText = await VoiceNote.find(search.trimmed, in: store.notes)
            guard !Task.isCancelled else { return }
            withAnimation(.snappy) { (said, written) = (found, inText) }
            isListening = false
        }
        .reloads { await store.refresh(); store.work() }
        .task {
            shelf.activate(); shelf.follow()
            await store.open()
            if folderID == nil { openForPreview() }
        }
        // Notes that were recorded on another device. On a Mac this list stays open for days.
        .onReturn { await store.open() }
        .sheet(isPresented: $recording) { VoiceRecorderView(whereItIs: whereItIs) }
        .sheet(isPresented: $showSettings) { VoiceSettingsView() }
        .fileImporter(isPresented: $picking, allowedContentTypes: ToolsAudio.types) { result in Task { await importFile(result) } }
        .takesFiles(ToolsAudio.types) { urls in Task { for url in urls { await importFile(.success(url)) } } }
        .alert("Delete this voice note?", isPresented: isShown($deleting), presenting: deleting) { note in
            Button("Delete voice note", role: .destructive) { delete(note) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in Text("The transcript, its study tools and the audio are deleted, here and on the website.") }
        .alert("Delete this recording?", isPresented: isShown($discarding), presenting: discarding) { item in
            Button("Delete recording", role: .destructive) { store.deleteRecording(item.id) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in Text("It has not been transcribed yet and only exists on this device.") }
        .errorAlert($error)
        .modifier(folderDialogs)
    }

    // MARK: Folders

    private var spoken: [ListenNote] {
        guard !search.trimmed.isEmpty else { return shelf.notes(in: folderID) }
        // Searching looks in the folders below as well.
        let tree = folderID.map(shelf.tree)
        return shelf.notes.filter { note in (note.matches(search.trimmed) || said[note.id] != nil) && (tree == nil || shelf.place(of: note.id).map { tree!.contains($0) } == true) }.sorted { ($0.order, $0.title) < ($1.order, $1.title) }
    }

    @ViewBuilder private var foldersSection: some View {
        let folders = shelf.folders(in: folderID)
        if !folders.isEmpty {
            Section {
                ForEach(folders) { folder in
                    VoiceFolderRow(folder: folder, summary: shelf.summary(folder.id, voiceNotes: store.visibleNotes)).opens(.voiceFolder(folder.id))
                        .listRowBackground(Color.row)
                        .contextMenu {
                            if let first = shelf.first(in: folder.id) { Button("Play folder", systemImage: "play.fill") { shelf.play(first) } }
                            if shelf.hasStarted(in: folder.id) { Button("Reset all players", systemImage: "arrow.counterclockwise") { shelf.reset(shelf.ids(inside: folder.id)) } }
                            Button("Move to folder", systemImage: "folder") { moving = .folder(folder.id) }
                        }
                }
            }
        }
    }

    @ViewBuilder private var spokenSection: some View {
        let notes = spoken
        if !notes.isEmpty {
            Section {
                if let folderID, search.isEmpty, notes.count > 1, let next = shelf.upNext(in: folderID) {
                    let isPlaying = shelf.isPlaying(next)
                    Button { shelf.toggle(next) } label: {
                        HStack(spacing: 14) {
                            Image(systemName: isPlaying ? "pause.circle.fill" : "play.circle.fill").font(.system(size: 36)).playSign().contentTransition(.symbolEffect(.replace)).frame(width: 38, height: 38)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(isPlaying ? "Pause" : next.position > 3 ? "Go on listening" : "Play in order").font(.app(.headline))
                                if isPlaying || next.position > 3 { Text(verbatim: next.title).font(.app(.subheadline)).foregroundStyle(Color.muted).lineLimit(1) }
                            }
                            Spacer(minLength: 0)
                        }
                        .foregroundStyle(Color.brand).frame(minHeight: 44).contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .sensoryFeedback(.selection, trigger: isPlaying)
                        .listRowBackground(Color.row)
                }
                ForEach(notes) { note in
                    Group {
                        if !search.trimmed.isEmpty, let sentence = said[note.id] {
                            // The note begins where the words are said.
                            Button { shelf.play(note, from: sentence.start); router.openNext(.listenNote(note.id)) } label: { ListenNoteRow(note: note, sentence: sentence, search: search) }.buttonStyle(.plain)
                                .accessibilityHint("Plays the note from this sentence")
                        } else { ListenNoteRow(note: note).opens(.listenNote(note.id)) }
                    }
                        .listRowBackground(Color.row)
                        .swipeActions {
                            Button("Delete", systemImage: "trash", role: .destructive) { removing = note }.tint(.deleteFill)
                            Button("Move", systemImage: "folder") { moving = .note(note.id) }.tint(.brandFill)
                        }
                        .swipeActions(edge: .leading) {
                            if !note.isDone { Button("Heard", systemImage: "checkmark") { shelf.setDone(note.id, true) }.tint(.doneFill) }
                            if shelf.isStarted(note) { Button("Reset", systemImage: "arrow.counterclockwise") { shelf.reset([note.id]) }.tint(.brandFill) }
                        }
                        .contextMenu {
                            Button(shelf.isPlaying(note) ? "Pause" : "Play", systemImage: shelf.isPlaying(note) ? "pause.fill" : "play.fill") { shelf.toggle(note) }
                            if !note.isDone { Button("Heard", systemImage: "checkmark") { shelf.setDone(note.id, true) } }
                            if shelf.isStarted(note) { Button("Reset player", systemImage: "arrow.counterclockwise") { shelf.reset([note.id]) } }
                            Button("Move to folder", systemImage: "folder") { moving = .note(note.id) }
                            if let pack = note.packID { Button("Open study pack", systemImage: "books.vertical") { router.open(.pack(pack)) } }
                            Button("Delete", systemImage: "trash", role: .destructive) { removing = note }
                        }
                }
            }
        }
    }

    private var folderDialogs: some ViewModifier {
        VoiceFolderDialogs(asksFolder: $asksFolder, asksRename: $asksRename, asksDelete: $asksDeleteFolder, name: $folderName, folderID: folderID, removing: $removing, isMoving: isShown($moving)) {
            if let moving {
                switch moving {
                case .note(let id): VoiceFolderPicker(current: shelf.place(of: id)) { shelf.move([id], to: $0) }
                case .folder(let id): VoiceFolderPicker(current: shelf.folder(id)?.parentID, excluded: shelf.tree(id)) { shelf.moveFolder(id, to: $0) }
                }
            }
        }
    }

    // MARK: Data

    private var queue: [VoiceRecording] { store.pending.filter { $0.title.hasWords(of: search) } }
    private var shown: [VoiceNote] {
        store.visibleNotes.filter { note in
            guard note.archived == (filter == .archived), filter != .pinned || note.pinned, tag.isEmpty || note.tags.contains(tag) else { return false }
            // Without a search or a filter a note is only in its own folder.
            let place = shelf.place(of: note.id)
            if filter == .all, tag.isEmpty, search.trimmed.isEmpty { guard place == folderID else { return false } } else if let folderID { guard place.map(shelf.tree(folderID).contains) == true else { return false } }
            return ([note.title] + note.tags).haveWords(of: search.trimmed) || written.contains(note.id)
        }
        .sorted { $0.createdAt > $1.createdAt }
    }
    private var allTags: [String] { Array(Set(store.visibleNotes.filter { $0.archived == (filter == .archived) }.flatMap(\.tags))).sorted { $0.localizedStandardCompare($1) == .orderedAscending } }

    /// Known when all audio of the note was recorded on this device.
    private func seconds(_ note: VoiceNote) -> Double {
        let recordings = store.recordings(of: note.id)
        return recordings.contains { $0.target == nil } ? recordings.reduce(0) { $0 + $1.seconds } : 0
    }

    // MARK: Sections

    @ViewBuilder private var notesSections: some View {
        let notes = shown, pinned = notes.filter(\.pinned)
        if pinned.isEmpty || filter == .pinned {
            Section { ForEach(notes, content: row) }
        } else {
            Section("Pinned") { ForEach(pinned, content: row) }
            Section("Notes") { ForEach(notes.filter { !$0.pinned }, content: row) }
        }
    }

    private var queueSection: some View {
        Section {
            ForEach(queue) { item in
                VoiceQueueRow(item: item, store: store)
                    .swipeActions { Button("Delete", systemImage: "trash", role: .destructive) { discarding = item }.tint(.deleteFill) }
                    .contextMenu {
                        if item.state == .failed || item.retryAt > 0 { Button("Try again", systemImage: "arrow.clockwise") { store.retry(item.id) } }
                        ShareLink(item: item.url) { Label("Share audio", systemImage: "square.and.arrow.up") }
                        Button("Delete recording", systemImage: "trash", role: .destructive) { discarding = item }
                    }
            }
        } header: { Text("On this device") } footer: { Text("Recordings stay here until their transcript is ready.") }
        .listRowBackground(Color.row)
    }

    private var offline: some View {
        Section {
            Label("You are offline. You can record; transcription starts when you are connected.", systemImage: "wifi.slash")
                .font(.app(.subheadline)).foregroundStyle(Color.inkSoft)
        }
        .listRowBackground(Tone.warning.soft)
    }

    private func row(_ note: VoiceNote) -> some View {
        VoiceNoteRow(note: note, seconds: seconds(note)).opens(.voiceNote(note.id))
            .listRowBackground(Color.row)
            .swipeActions(edge: .leading) {
                Button(note.pinned ? "Unpin" : "Pin", systemImage: note.pinned ? "pin.slash" : "pin") { pin(note) }.tint(.laterFill)
            }
            .swipeActions {
                Button("Delete", systemImage: "trash", role: .destructive) { deleting = note }.tint(.deleteFill)
                Button(note.archived ? "Restore" : "Archive", systemImage: note.archived ? "tray.and.arrow.up" : "archivebox") { archive(note) }.tint(.archiveFill)
            }
            .contextMenu {
                Button(note.pinned ? "Unpin" : "Pin", systemImage: note.pinned ? "pin.slash" : "pin") { pin(note) }
                Button("Move to folder", systemImage: "folder") { moving = .note(note.id) }
                Button("Open study pack", systemImage: "books.vertical") { router.open(.pack(note.id)) }
                ShareLink(item: "\(note.title)\n\n\(note.transcript)") { Label("Share transcript", systemImage: "square.and.arrow.up") }
                Button(note.archived ? "Restore" : "Archive", systemImage: note.archived ? "tray.and.arrow.up" : "archivebox") { archive(note) }
                Button("Delete", systemImage: "trash", role: .destructive) { deleting = note }
            }
    }

    @ViewBuilder private var emptyState: some View {
        let hasSpoken = filter == .all && tag.isEmpty && (!spoken.isEmpty || search.isEmpty && !shelf.folders(in: folderID).isEmpty)
        let empty = (filter == .pending || shown.isEmpty) && (filter != .all && filter != .pending || queue.isEmpty) && !hasSpoken
        if empty {
            if folderID != nil, search.isEmpty, filter == .all, tag.isEmpty { EmptyState("This folder is empty", message: "Hold a note in the list and choose Move to folder.", icon: "folder") }
            else if !store.loaded, store.loadError == nil, filter != .pending { ProgressView().controlSize(.large).accessibilityLabel("Loading") }
            else if !store.loaded, let error = store.loadError, !error.isOffline { LoadState<Never?, EmptyView>(value: nil, error: error, retry: store.refresh) { _ in EmptyView() } }
            else if !search.isEmpty { if !isListening { ContentUnavailableView.search(text: search) } }
            else {
                switch filter {
                case .all:
                    if tag.isEmpty { EmptyState("No voice notes yet", message: "Tap the button with the sound wave and talk. The transcript gets a title and tags.", icon: "waveform") }
                    else { EmptyState("No notes with this tag", message: "Choose another tag in the filter menu.", icon: "tag") }
                case .pinned: EmptyState("Nothing pinned", message: "Swipe a note to the right to keep it at the top.", icon: "pin")
                case .pending: EmptyState("Nothing waiting", message: "Every recording has its transcript.", icon: "checkmark.circle")
                case .archived: EmptyState("No archived notes", message: "Swipe a note to the left to archive it.", icon: "archivebox")
                }
            }
        }
    }

    private var title: String { folderID.flatMap { shelf.folder($0)?.name } ?? loc("Voice notes") }

    private var filterMenu: some View {
        Menu {
            Picker("Show", selection: $filter) {
                Label("All", systemImage: "tray.full").tag(Filter.all)
                Label("Pinned", systemImage: "pin").tag(Filter.pinned)
                Label("Waiting", systemImage: "clock").tag(Filter.pending)
                Label("Archived", systemImage: "archivebox").tag(Filter.archived)
            }
            .pickerStyle(.inline)
            if !allTags.isEmpty {
                Picker("Tag", selection: $tag) {
                    Text("All tags").tag("")
                    ForEach(allTags, id: \.self) { Text(verbatim: $0).tag($0) }
                }
                .pickerStyle(.menu)
            }
        } label: { Label("Filter", systemImage: filter == .all && tag.isEmpty ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill") }
    }

    private var moreMenu: some View {
        Menu("More", systemImage: "ellipsis") {
            if folderID == nil { Button("Import an audio file", systemImage: "square.and.arrow.down") { picking = true } }
            Button("New folder", systemImage: "folder.badge.plus") { folderName = ""; asksFolder = true }
            if let folderID, let folder = shelf.folder(folderID) {
                Button("Rename folder", systemImage: "pencil") { folderName = folder.name; asksRename = true }
                Button("Move folder", systemImage: "folder") { moving = .folder(folderID) }
                Toggle("Go on with the next note", isOn: Binding(get: { shelf.goesOn }, set: { shelf.goesOn = $0 }))
                if shelf.hasStarted(in: folderID) { Button("Reset all players", systemImage: "arrow.counterclockwise") { shelf.reset(shelf.ids(inside: folderID)) } }
                Button("Delete folder", systemImage: "trash", role: .destructive) { asksDeleteFolder = true }
            } else { Button("Settings", systemImage: "gearshape") { showSettings = true } }
        }
    }

    // MARK: Actions

    private func pin(_ note: VoiceNote) {
        Task { do { try await store.change(note.id, ["pinned": .bool(!note.pinned)]) { $0.pinned.toggle() } } catch { self.error = .from(error) } }
    }
    private func archive(_ note: VoiceNote) {
        Task {
            do {
                try await store.change(note.id, ["archived": .bool(!note.archived)]) { $0.archived.toggle() }
                Toasts.shared.show(note.archived ? loc("Voice note restored") : loc("Voice note archived"))
            } catch { self.error = .from(error) }
        }
    }
    private func delete(_ note: VoiceNote) {
        Task { do { try await store.deleteNote(note.id); chosen = []; router.close(.voiceNote(note.id)); Toasts.shared.show(loc("Voice note deleted")) } catch { self.error = .from(error) } }
    }
    /// The queue is only in the main list.
    private var whereItIs: String? { folderID == nil ? nil : loc("Saved in Voice notes. Move the note to this folder when it has its transcript.") }

    private func importFile(_ result: Result<URL, Error>) async {
        importing = true
        defer { importing = false }
        do {
            let source = try result.get(), scoped = source.startAccessingSecurityScopedResource()
            let madeAt = (try? source.resourceValues(forKeys: [.creationDateKey]))?.creationDate
            if scoped { source.stopAccessingSecurityScopedResource() }
            await store.add(try await ToolsAudio.importFile(source, into: AudioRecorder.folder), title: source.deletingPathExtension().lastPathComponent, madeAt: madeAt)
            if let whereItIs { Toasts.shared.show(whereItIs) }
        } catch { if (error as? CocoaError)?.code != .userCancelled { self.error = .from(error) } }
    }

    private func isShown<T>(_ item: Binding<T?>) -> Binding<Bool> { Binding(get: { item.wrappedValue != nil }, set: { if !$0 { item.wrappedValue = nil } }) }

    private func openForPreview() {
        #if DEBUG
        for file in ToolsPreview.files {
            Task { if let url = try? await ToolsAudio.importFile(file, into: AudioRecorder.folder) { await store.add(url) } }
        }
        switch UserDefaults.standard.string(forKey: "LPVoice") {
        case "record": recording = true
        case "settings": showSettings = true
        default: break
        }
        #endif
    }
}

/// The questions about folders, apart from the list so that the compiler can read it.
private struct VoiceFolderDialogs<Picker: View>: ViewModifier {
    @Binding var asksFolder: Bool
    @Binding var asksRename: Bool
    @Binding var asksDelete: Bool
    @Binding var name: String
    var folderID: String?
    @Binding var removing: ListenNote?
    @Binding var isMoving: Bool
    @ViewBuilder var picker: () -> Picker
    @Environment(Router.self) private var router
    private var shelf: VoiceShelf { .shared }

    func body(content: Content) -> some View {
        content
            .sheet(isPresented: $isMoving, content: picker)
            .alert("New folder", isPresented: $asksFolder) {
                TextField("Name", text: $name)
                Button("Make") { if !name.trimmed.isEmpty { shelf.addFolder(name, in: folderID) } }
                Button("Cancel", role: .cancel) {}
            }
            .alert("Rename folder", isPresented: $asksRename) {
                TextField("Name", text: $name)
                Button("Save") { if let folderID { shelf.rename(folderID, name) } }
                Button("Cancel", role: .cancel) {}
            }
            .alert("Delete this folder?", isPresented: $asksDelete) {
                Button("Delete folder", role: .destructive) { if let folderID { shelf.deleteFolder(folderID); router.close(.voiceFolder(folderID)) } }
                Button("Cancel", role: .cancel) {}
            } message: { Text("The notes and folders in it stay and move up one level.") }
            .alert("Delete this spoken note?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing) { note in
                Button("Delete", role: .destructive) { shelf.delete(note); router.close(.listenNote(note.id)) }
                Button("Cancel", role: .cancel) {}
            } message: { _ in Text("The audio and the text are deleted from this device.") }
    }
}

private struct VoiceNoteRow: View {
    var note: VoiceNote
    var seconds: Double
    private var date: String {
        Calendar.current.isDate(Date(timeIntervalSince1970: note.createdAt), equalTo: .now, toGranularity: .year) ? Format.dateTime(note.createdAt) : Format.date(note.createdAt)
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(verbatim: note.title).font(.app(.headline)).lineLimit(2)
                Spacer(minLength: 0)
                if note.pinned { Image(systemName: "pin.fill").font(.app(.caption)).foregroundStyle(Color.brand).accessibilityLabel("Pinned") }
            }
            if !note.transcript.isEmpty { Text(verbatim: note.preview).font(.app(.subheadline)).foregroundStyle(Color.muted).lineLimit(2) }
            HStack(spacing: 6) {
                Text(verbatim: seconds > 0 ? "\(date) · \(Format.duration(seconds))" : date).foregroundStyle(Color.muted).layoutPriority(1)
                Spacer(minLength: 4)
                ForEach(note.tags.prefix(2), id: \.self) { Badge(verbatim: $0) }
                if note.tags.count > 2 { Text(verbatim: "+\(note.tags.count - 2)").foregroundStyle(Color.muted) }
            }
            .font(.app(.caption))
        }
        .foregroundStyle(Color.ink)
        .padding(.vertical, 4)
    }
}

/// A recording that still needs its transcript.
struct VoiceQueueRow: View {
    var item: VoiceRecording
    var store: VoiceNoteStore
    @Environment(Router.self) private var router

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                indicator.frame(width: 32)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: item.title).font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink).lineLimit(2)
                    Text(status).font(.app(.footnote)).foregroundStyle(item.state == .failed || item.needsCredits ? Tone.danger.ink : Color.muted)
                }
                Spacer(minLength: 0)
                if item.seconds > 0 { Text(verbatim: Format.duration(item.seconds)).font(.app(.footnote).monospacedDigit()).foregroundStyle(Color.muted) }
            }
            if item.state == .uploading { ProgressView(value: store.uploadProgress).accessibilityLabel("Upload progress") }
            if !item.possiblePackID.isEmpty {
                HStack {
                    Button("Yes, use that note") { Task { await store.acceptPossibleNote(item.id) } }
                    Button("Send again") { store.retry(item.id) }
                }
                .buttonStyle(.bordered).font(.app(.subheadline).weight(.medium))
            } else if item.needsCredits {
                HStack {
                    Button("Get credits") { router.open(.credits) }
                    Button("Try again") { store.retry(item.id) }
                }
                .buttonStyle(.bordered).font(.app(.subheadline).weight(.medium))
            } else if item.state == .failed {
                Button("Try again", systemImage: "arrow.clockwise") { store.retry(item.id) }.buttonStyle(.bordered).font(.app(.subheadline).weight(.medium))
            }
        }
        .padding(.vertical, 4)
    }

    @ViewBuilder private var indicator: some View {
        switch item.state {
        case .uploading, .checking, .transcribing, .adding: ProgressView()
        case .failed: Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Tone.danger.ink)
        default: Image(systemName: "waveform").foregroundStyle(Color.brand)
        }
    }
    private var status: String {
        switch item.state {
        case .uploading: loc("Uploading")
        case .checking: loc("Checking the last upload")
        case .transcribing: store.step.isEmpty ? loc("Transcribing") : store.step
        case .adding: loc("Adding to the note")
        case .failed: item.error
        default: item.needsCredits ? item.error : !store.isOnline ? loc("Waiting for a connection") : item.error.isEmpty ? loc("Waiting") : item.error
        }
    }
}
