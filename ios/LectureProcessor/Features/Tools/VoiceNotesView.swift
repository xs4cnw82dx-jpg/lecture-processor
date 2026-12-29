import SwiftUI

/// All voice notes, with one tap to record a new one.
struct VoiceNotesView: View {
    private enum Filter: String, CaseIterable { case all, pinned, pending, archived }

    @State private var store = VoiceNoteStore.shared
    @State private var search = ""
    @State private var filter = Filter.all
    @State private var tag = ""
    @State private var recording = false
    @State private var picking = false
    @State private var importing = false
    @State private var showSettings = false
    @State private var deleting: VoiceNote?
    @State private var discarding: VoiceRecording?
    @State private var error: APIError?
    @Environment(Router.self) private var router

    var body: some View {
        List {
            if !store.isOnline { offline }
            if filter == .all || filter == .pending, !queue.isEmpty { queueSection }
            if filter != .pending { notesSections }
        }
        .listStyle(.insetGrouped)
        .appBackground()
        .overlay { emptyState }
        .navigationTitle("Voice notes")
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Title, transcript or tag")
        .toolbar { toolbar }
        .safeAreaInset(edge: .bottom) { VoiceRecordBar(importing: importing, record: { recording = true }, pick: { picking = true }) }
        .refreshable { await store.refresh(); store.work() }
        .task { store.activate(); await store.refresh(); store.work(); openForPreview() }
        .sheet(isPresented: $recording) { VoiceRecorderView() }
        .sheet(isPresented: $showSettings) { VoiceSettingsView() }
        .fileImporter(isPresented: $picking, allowedContentTypes: ToolsAudio.types) { result in Task { await importFile(result) } }
        .alert("Delete this voice note?", isPresented: isShown($deleting), presenting: deleting) { note in
            Button("Delete voice note", role: .destructive) { delete(note) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in Text("The transcript, its study tools and the audio are deleted, here and on the website.") }
        .alert("Delete this recording?", isPresented: isShown($discarding), presenting: discarding) { item in
            Button("Delete recording", role: .destructive) { store.deleteRecording(item.id) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in Text("It has not been transcribed yet and only exists on this device.") }
        .errorAlert($error)
    }

    // MARK: Data

    private var queue: [VoiceRecording] { store.pending.filter { search.isEmpty || $0.title.localizedStandardContains(search) } }
    private var shown: [VoiceNote] {
        store.visibleNotes.filter { note in
            guard note.archived == (filter == .archived), filter != .pinned || note.pinned, tag.isEmpty || note.tags.contains(tag) else { return false }
            return note.matches(search.trimmed)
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
                    .swipeActions { Button("Delete", systemImage: "trash", role: .destructive) { discarding = item }.tint(Tone.danger.ink) }
                    .contextMenu {
                        if item.state == .failed || item.retryAt > 0 { Button("Try again", systemImage: "arrow.clockwise") { store.retry(item.id) } }
                        ShareLink(item: item.url) { Label("Share audio", systemImage: "square.and.arrow.up") }
                        Button("Delete recording", systemImage: "trash", role: .destructive) { discarding = item }
                    }
            }
        } header: { Text("On this device") } footer: { Text("Recordings stay here until their transcript is ready.") }
        .listRowBackground(Color.surface)
    }

    private var offline: some View {
        Section {
            Label("You are offline. You can record; transcription starts when you are connected.", systemImage: "wifi.slash")
                .font(.subheadline).foregroundStyle(Color.inkSoft)
        }
        .listRowBackground(Tone.warning.soft)
    }

    private func row(_ note: VoiceNote) -> some View {
        NavigationLink(value: Route.voiceNote(note.id)) { VoiceNoteRow(note: note, seconds: seconds(note)) }
            .listRowBackground(Color.surface)
            .swipeActions(edge: .leading) {
                Button(note.pinned ? "Unpin" : "Pin", systemImage: note.pinned ? "pin.slash" : "pin") { pin(note) }.tint(.brandFill)
            }
            .swipeActions {
                Button("Delete", systemImage: "trash", role: .destructive) { deleting = note }.tint(Tone.danger.ink)
                Button(note.archived ? "Restore" : "Archive", systemImage: note.archived ? "tray.and.arrow.up" : "archivebox") { archive(note) }.tint(Color(light: 0x5F6B84, dark: 0x5F6B84))
            }
            .contextMenu {
                Button(note.pinned ? "Unpin" : "Pin", systemImage: note.pinned ? "pin.slash" : "pin") { pin(note) }
                Button("Open study pack", systemImage: "books.vertical") { router.open(.pack(note.id)) }
                ShareLink(item: "\(note.title)\n\n\(note.transcript)") { Label("Share transcript", systemImage: "square.and.arrow.up") }
                Button(note.archived ? "Restore" : "Archive", systemImage: note.archived ? "tray.and.arrow.up" : "archivebox") { archive(note) }
                Button("Delete", systemImage: "trash", role: .destructive) { deleting = note }
            }
    }

    @ViewBuilder private var emptyState: some View {
        let empty = (filter == .pending || shown.isEmpty) && (filter != .all && filter != .pending || queue.isEmpty)
        if empty {
            if !store.loaded, store.loadError == nil, filter != .pending { ProgressView().controlSize(.large).accessibilityLabel("Loading") }
            else if !store.loaded, let error = store.loadError, !error.isOffline { LoadState<Never?, EmptyView>(value: nil, error: error, retry: store.refresh) { _ in EmptyView() } }
            else if !search.isEmpty { ContentUnavailableView.search(text: search) }
            else {
                switch filter {
                case .all:
                    if tag.isEmpty { EmptyState("No voice notes yet", message: "Tap the microphone and talk. The transcript gets a title and tags.", icon: "waveform") }
                    else { EmptyState("No notes with this tag", message: "Choose another tag in the filter menu.", icon: "tag") }
                case .pinned: EmptyState("Nothing pinned", message: "Swipe a note to the right to keep it at the top.", icon: "pin")
                case .pending: EmptyState("Nothing waiting", message: "Every recording has its transcript.", icon: "checkmark.circle")
                case .archived: EmptyState("No archived notes", message: "Swipe a note to the left to archive it.", icon: "archivebox")
                }
            }
        }
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            Menu {
                Picker("Show", selection: $filter) {
                    Label("All", systemImage: "tray.full").tag(Filter.all)
                    Label("Pinned", systemImage: "pin").tag(Filter.pinned)
                    Label("Waiting", systemImage: "clock").tag(Filter.pending)
                    Label("Archived", systemImage: "archivebox").tag(Filter.archived)
                }
                if !allTags.isEmpty {
                    Picker("Tag", selection: $tag) {
                        Text("All tags").tag("")
                        ForEach(allTags, id: \.self) { Text(verbatim: $0).tag($0) }
                    }
                    .pickerStyle(.menu)
                }
            } label: { Image(systemName: filter == .all && tag.isEmpty ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill") }
            .accessibilityLabel("Filter")
        }
        ToolbarItem(placement: .topBarTrailing) { Button("Settings", systemImage: "gearshape") { showSettings = true } }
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
        Task { do { try await store.deleteNote(note.id); Toasts.shared.show(loc("Voice note deleted")) } catch { self.error = .from(error) } }
    }
    private func importFile(_ result: Result<URL, Error>) async {
        importing = true
        defer { importing = false }
        do {
            let source = try result.get()
            await store.add(try await ToolsAudio.importFile(source, into: AudioRecorder.folder), title: source.deletingPathExtension().lastPathComponent)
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

/// The record button, within reach of a thumb.
private struct VoiceRecordBar: View {
    var importing: Bool
    var record: () -> Void
    var pick: () -> Void
    var body: some View {
        HStack {
            Button(action: pick) {
                Group { if importing { ProgressView() } else { Image(systemName: "square.and.arrow.down").font(.title3.weight(.medium)) } }
                    .foregroundStyle(Color.brand).frame(width: 52, height: 52).background(Color.surface, in: .circle)
                    .overlay(Circle().strokeBorder(Color.line))
            }
            .disabled(importing)
            .accessibilityLabel("Import an audio file")
            .frame(maxWidth: .infinity)
            Button(action: record) {
                Image(systemName: "mic.fill").font(.title.weight(.semibold)).foregroundStyle(.white).frame(width: 76, height: 76)
                    .background(Color(light: 0xD92D20, dark: 0xE5484D), in: .circle)
                    .shadow(color: .black.opacity(0.18), radius: 10, y: 4)
            }
            .accessibilityLabel("Record a voice note")
            Color.clear.frame(height: 1).frame(maxWidth: .infinity)
        }
        .buttonStyle(.plain)
        .padding(.top, 8)
        .padding(.bottom, 18)
        .frame(maxWidth: 420)
        .frame(maxWidth: .infinity)
        .background { LinearGradient(colors: [.canvas.opacity(0), .canvas.opacity(0.9)], startPoint: .top, endPoint: .bottom).ignoresSafeArea().allowsHitTesting(false) }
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
                Text(verbatim: note.title).font(.headline).lineLimit(2)
                Spacer(minLength: 0)
                if note.pinned { Image(systemName: "pin.fill").font(.caption).foregroundStyle(Color.brand).accessibilityLabel("Pinned") }
            }
            if !note.transcript.isEmpty { Text(verbatim: note.preview).font(.subheadline).foregroundStyle(Color.muted).lineLimit(2) }
            HStack(spacing: 6) {
                Text(verbatim: seconds > 0 ? "\(date) · \(Format.duration(seconds))" : date).foregroundStyle(Color.muted).layoutPriority(1)
                Spacer(minLength: 4)
                ForEach(note.tags.prefix(2), id: \.self) { Badge(verbatim: $0) }
                if note.tags.count > 2 { Text(verbatim: "+\(note.tags.count - 2)").foregroundStyle(Color.muted) }
            }
            .font(.caption)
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
                    Text(verbatim: item.title).font(.subheadline.weight(.semibold)).foregroundStyle(Color.ink).lineLimit(2)
                    Text(status).font(.footnote).foregroundStyle(item.state == .failed || item.needsCredits ? Tone.danger.ink : Color.muted)
                }
                Spacer(minLength: 0)
                if item.seconds > 0 { Text(verbatim: Format.duration(item.seconds)).font(.footnote.monospacedDigit()).foregroundStyle(Color.muted) }
            }
            if item.state == .uploading { ProgressView(value: store.uploadProgress).accessibilityLabel("Upload progress") }
            if !item.possiblePackID.isEmpty {
                HStack {
                    Button("Yes, use that note") { Task { await store.acceptPossibleNote(item.id) } }
                    Button("Send again") { store.retry(item.id) }
                }
                .buttonStyle(.bordered).font(.subheadline.weight(.medium))
            } else if item.needsCredits {
                HStack {
                    Button("Get credits") { router.open(.credits) }
                    Button("Try again") { store.retry(item.id) }
                }
                .buttonStyle(.bordered).font(.subheadline.weight(.medium))
            } else if item.state == .failed {
                Button("Try again", systemImage: "arrow.clockwise") { store.retry(item.id) }.buttonStyle(.bordered).font(.subheadline.weight(.medium))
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
