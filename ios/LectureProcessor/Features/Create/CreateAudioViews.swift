import SwiftUI
import UniformTypeIdentifiers

/// The ways to add a recording.
enum CreateAudioAction: String, Identifiable, CaseIterable {
    case file, record, recordings, link
    var id: String { rawValue }
    var title: LocalizedStringKey {
        switch self {
        case .file: "Choose a file"
        case .record: "Record now"
        case .recordings: "Recordings"
        case .link: "From a link"
        }
    }
    var icon: String {
        switch self {
        case .file: "folder.fill"
        case .record: "mic.fill"
        case .recordings: "waveform"
        case .link: "link"
        }
    }
    static func available(link: Bool) -> [CreateAudioAction] { allCases.filter { link || $0 != .link } }
}

/// Presents the picker, the recorder, the list of recordings and the link form for one slot.
struct CreateAudioActions: ViewModifier {
    var slot: CreateAudioSlot
    var recordingName: String
    @Binding var action: CreateAudioAction?

    func body(content: Content) -> some View {
        content
            .takesFiles(CreateFileKind.audio.types) { slot.choose($0[0]) }
            .fileImporter(isPresented: Binding(get: { action == .file }, set: { if !$0, action == .file { action = nil } }), allowedContentTypes: CreateFileKind.audio.types) { result in
                switch result {
                case .success(let url): slot.choose(url)
                case .failure(let error): slot.problem = APIError.from(error).message
                }
            }
            .sheet(item: Binding(get: { action == .file ? nil : action }, set: { action = $0 })) { action in
                switch action {
                case .record: RecorderSheet(name: recordingName) { slot.useRecording($0) }
                case .recordings: CreateRecordingsSheet { slot.useRecording($0) }
                case .link: CreateLinkSheet(slot: slot)
                case .file: EmptyView()
                }
            }
    }
}

/// The recording of a form: four ways to add one, or the chosen audio with a player.
struct CreateAudioPicker: View {
    var slot: CreateAudioSlot
    var recordingName: String
    var allowsLink = true
    @State private var action: CreateAudioAction?
    @State private var listening = false
    @State private var interrupted: [URL] = []

    private var choices: [CreateAudioAction] { CreateAudioAction.available(link: allowsLink) }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if slot.audio == nil, slot.activity == nil, !interrupted.isEmpty { InterruptedRecordingBanner(files: $interrupted) { slot.useRecording($0) } }
            if let activity = slot.activity {
                HStack(spacing: 12) {
                    ProgressView().frame(width: 40, height: 40)
                    Text(verbatim: activity).font(.app(.subheadline))
                    Spacer(minLength: 0)
                    Button("Stop") { slot.stop() }.font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.brand).buttonStyle(AreaButtonStyle(width: 44, height: 44))
                }
            } else if let audio = slot.audio {
                chosen(audio)
            } else {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 132), spacing: 10)], spacing: 10) {
                    ForEach(choices) { item in
                        Button { action = item } label: {
                            Label(item.title, systemImage: item.icon)
                                .font(.app(.subheadline).weight(.semibold))
                                .frame(maxWidth: .infinity, minHeight: 48)
                                .padding(.horizontal, 6)
                                .foregroundStyle(Color.brand)
                                .background(Color.brandSoft, in: .rect(cornerRadius: Metrics.smallRadius))
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            if slot.audio == nil, slot.activity == nil, slot.problem == nil, !slot.address.trimmed.isEmpty {
                Banner("The audio of this link is not imported yet.", tone: .warning, icon: "link") {
                    HStack(spacing: 20) {
                        Button("Import audio") { slot.importLink() }
                        Button("Change the link") { action = .link }
                    }
                }
            }
            if let problem = slot.problem {
                Banner(verbatim: problem, tone: .danger, icon: "exclamationmark.triangle.fill") {
                    if !slot.address.isEmpty { Button("Try the link again") { action = .link } }
                }
            }
        }
        .modifier(CreateAudioActions(slot: slot, recordingName: recordingName, action: $action))
        .onChange(of: slot.audio) { listening = false }
        .onAppear { interrupted = InterruptedRecording.files() }
        #if DEBUG
        .onAppear { if let sheet = CreateDemo.sheet { action = sheet } }
        #endif
    }

    private func chosen(_ audio: CreateAudio) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            CreateFileRow(icon: audio.link == nil ? "waveform" : "link", name: audio.name, detail: audio.detail) {
                Menu("Recording options", systemImage: "ellipsis") {
                    Button(listening ? "Hide the player" : "Listen", systemImage: "play.circle") { listening.toggle() }
                    CreateShareAudioButton(slot: slot)
                    Menu("Replace", systemImage: "arrow.triangle.2.circlepath") {
                        ForEach(choices) { item in Button(item.title, systemImage: item.icon) { action = item } }
                    }
                    Button("Remove", systemImage: "trash", role: .destructive) { slot.remove() }
                }
            }
            if listening { AudioPlayerBar(id: slot.playerID, title: audio.name, length: audio.file?.duration ?? 0) { try await slot.playableURL() } }
            if let link = audio.link { CreateExpiryNote(link: link) { slot.forgetImport(); slot.importLink() } }
            if audio.file?.isRecording == true { Text("The recording stays on this phone until you delete it.").font(.app(.footnote)).foregroundStyle(Color.muted) }
        }
    }
}

extension CreateAudioSlot {
    var playerID: String { "\(id)-\(audio?.name ?? "")" }
    func playableURL() async throws -> URL {
        switch audio {
        case .file(let file)?: url(file)
        case .link(let link)?: try await CreateLinkImport.download(link)
        case nil: throw APIError(message: loc("There is no recording to play."))
        }
    }
}

extension CreateAudio {
    var detail: String {
        [Format.bytes(size), file?.duration.map(Format.duration), link == nil ? nil : loc("From a link")].compactMap { $0 }.joined(separator: " · ")
    }
}

/// Saves or sends a copy of the audio.
struct CreateShareAudioButton: View {
    var slot: CreateAudioSlot
    var body: some View {
        if let file = slot.audio?.file {
            ShareLink(item: slot.url(file)) { Label("Save a copy", systemImage: "square.and.arrow.up") }
        } else if slot.audio != nil {
            Button("Save a copy", systemImage: "square.and.arrow.up") {
                Task { do { CreateShare.present(try await slot.playableURL()) } catch { Toasts.shared.show(error) } }
            }
        }
    }
}

/// The share sheet for actions in menus, which close before a SwiftUI sheet can appear.
enum CreateShare {
    static func present(_ url: URL) {
        #if os(macOS)
        MacFiles.save(url)
        #else
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first { $0.activationState == .foregroundActive }
        guard var top = scene?.keyWindow?.rootViewController else { return }
        while let next = top.presentedViewController { top = next }
        let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = top.view
        sheet.popoverPresentationController?.sourceRect = CGRect(x: top.view.bounds.midX, y: top.view.bounds.maxY - 80, width: 1, height: 1)
        top.present(sheet, animated: true)
        #endif
    }
}

struct CreateExpiryNote: View {
    var link: CreateLinkAudio
    var renew: () -> Void
    var body: some View {
        TimelineView(.periodic(from: .now, by: 15)) { _ in
            if link.isExpired {
                Banner("The imported audio has expired.", tone: .warning, icon: "clock.badge.exclamationmark.fill") { Button("Import again", action: renew) }
            } else {
                Text("Available until \(link.expiresAt.formatted(date: .omitted, time: .shortened)). After that it is imported again when you start.")
                    .font(.app(.footnote)).foregroundStyle(Color.muted)
            }
        }
    }
}

/// One chosen file with its actions.
struct CreateFileRow<Trailing: View>: View {
    var icon: String
    var name: String
    var detail: String
    @ViewBuilder var trailing: () -> Trailing
    var body: some View {
        HStack(spacing: 12) {
            IconTile(icon: icon, tone: .success)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: name).font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink).lineLimit(2).truncationMode(.middle)
                Text(verbatim: detail).font(.app(.caption)).foregroundStyle(Color.muted)
            }
            .accessibilityElement(children: .combine)
            Spacer(minLength: 0)
            trailing().labelStyle(.iconOnly).font(.app(.title3)).foregroundStyle(Color.muted).menuStyle(.button).buttonStyle(AreaButtonStyle(width: 44, height: 44))
        }
    }
}

// MARK: Lecture links

struct CreateLinkSheet: View {
    @Bindable var slot: CreateAudioSlot
    @FocusState private var focused: Bool
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Screen {
                VStack(alignment: .leading, spacing: 12) {
                    Text("Address of the recording").font(.app(.headline))
                    TextField("https://…/index.m3u8", text: $slot.address, axis: .vertical).wrapsOnly()
                        .lineLimit(1...4)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($focused)
                        .padding(12)
                        .background(Color.surfaceSoft, in: .rect(cornerRadius: Metrics.smallRadius))
                    HStack {
                        PasteButton(payloadType: String.self) { texts in
                            guard let text = texts.first?.trimmed, !text.isEmpty else { return }
                            Task { slot.address = text }
                        }
                        .labelStyle(.titleAndIcon)
                        Spacer()
                        if !slot.address.isEmpty { Button("Clear") { slot.address = "" }.foregroundStyle(Color.brand).buttonStyle(AreaButtonStyle(width: 44, height: 44)) }
                    }
                    if let problem = slot.problem { Banner(verbatim: problem, tone: .danger, icon: "exclamationmark.triangle.fill") }
                    Button("Import audio", action: start).buttonStyle(.primary).disabled(slot.address.trimmed.isEmpty)
                }
                .card()
                VStack(alignment: .leading, spacing: 10) {
                    Text("How to find the address").font(.app(.headline))
                    Text("You need a computer for this. Send the address to your phone and paste it here.").foregroundStyle(Color.muted)
                    step(1, "Open the lecture recording in a browser and press play.")
                    step(2, "Open the developer tools: Cmd + Option + I on a Mac, Ctrl + Shift + I on Windows.")
                    step(3, "Open Network and filter on index.m3u8. Reload the page and press play again if nothing appears.")
                    step(4, "Copy the address of the index.m3u8 request.")
                    Link(destination: URL(string: "https://youtu.be/Sz3W9l8J1q0")!) { Label("Watch the Brightspace walkthrough", systemImage: "play.rectangle.fill") }
                        .fontWeight(.semibold).frame(minHeight: 44)
                }
                .font(.app(.subheadline))
                .card()
            }
            .navigationTitle("Import from a link")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { dismiss() } } }
            .onAppear { focused = slot.address.isEmpty }
        }
    }

    private func start() {
        slot.importLink()
        dismiss()
    }

    private func step(_ number: Int, _ text: LocalizedStringKey) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(verbatim: "\(number)").font(.app(.caption).bold().monospacedDigit()).foregroundStyle(Color.brand)
                .frame(width: 22, height: 22).background(Color.brandSoft, in: .circle)
            Text(text)
        }
        .accessibilityElement(children: .combine)
    }
}

// MARK: Recordings on this phone

struct CreateRecordingsSheet: View {
    struct Item: Identifiable {
        var url: URL
        var date: Date
        var size: Int64
        var duration: Double?
        var id: String { url.lastPathComponent }
    }

    var onPick: (URL) -> Void
    @State private var items: [Item]?
    @State private var deleting: Item?
    @State private var error: APIError?
    @State private var center = CreateCenter.current()
    private var player = AudioPlayer.shared
    @Environment(\.dismiss) private var dismiss

    init(onPick: @escaping (URL) -> Void) { self.onPick = onPick }

    var body: some View {
        NavigationStack {
            Group {
                if let items, items.isEmpty {
                    EmptyState("No recordings yet", message: "Recordings you make in this app appear here.", icon: "waveform")
                } else {
                    List(items ?? []) { item in
                        row(item)
                            .swipeActions { Button("Delete", systemImage: "trash", role: .destructive) { deleting = item }.tint(.deleteFill) }
                            .contextMenu {
                                ShareLink(item: item.url)
                                Button("Delete", systemImage: "trash", role: .destructive) { deleting = item }
                            }
                            .listRowBackground(Color.row)
                    }
                    .appBackground()
                    .overlay { if items == nil { ProgressView() } }
                }
            }
            .background(Color.canvas)
            .navigationTitle("Earlier recordings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { CloseButton { dismiss() } } }
            .alert("Delete this recording?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), presenting: deleting) { item in
                Button("Delete recording", role: .destructive) { delete(item) }
                Button("Cancel", role: .cancel) {}
            } message: { item in
                Text(waits(item) ? "“\(item.id)” still waits for its transcript in Voice notes and is removed there too. You cannot undo this." : center.recordingsInUse.contains(item.id) ? "“\(item.id)” is also removed from the form that uses it. You cannot undo this." : "“\(item.id)” is only on this phone. You cannot undo this.")
            }
            .errorAlert($error)
        }
        .task { items = await Self.load() }
        .onDisappear { if player.sourceID?.hasPrefix("recording-") == true { player.stop() } }
    }

    private func row(_ item: Item) -> some View {
        let playing = player.sourceID == "recording-\(item.id)" && player.isPlaying
        return HStack(spacing: 12) {
            Button {
                player.load(item.url, id: "recording-\(item.id)", title: item.id)
                player.toggle()
            } label: { Label(playing ? "Pause" : "Play", systemImage: playing ? "pause.circle.fill" : "play.circle.fill").playSign() }
            .labelStyle(.iconOnly).font(.app(.title)).buttonStyle(AreaButtonStyle(width: 44, height: 44))
            Button { onPick(item.url); dismiss() } label: {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: (item.id as NSString).deletingPathExtension).font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink)
                        Text(verbatim: [Format.dateTime(item.date.timeIntervalSince1970), item.duration.map(Format.duration), Format.bytes(item.size)].compactMap { $0 }.joined(separator: " · "))
                            .font(.app(.caption)).foregroundStyle(Color.muted)
                    }
                    Spacer()
                    if waits(item) || center.recordingsInUse.contains(item.id) { Badge("In use", tone: .brand) }
                }
                .contentShape(.rect)
            }
        }
        .buttonStyle(.plain)
    }

    private func delete(_ item: Item) {
        if player.sourceID == "recording-\(item.id)" { player.stop() }
        do {
            // The list of voice notes has the same file.
            for recording in VoiceNoteStore.shared.recordings where recording.file == item.id { VoiceNoteStore.shared.deleteRecording(recording.id) }
            if FileManager.default.fileExists(atPath: item.url.path) { try FileManager.default.removeItem(at: item.url) }
            center.forgetRecording(item.id)
            items?.removeAll { $0.id == item.id }
        } catch { self.error = .from(error) }
    }
    private func waits(_ item: Item) -> Bool { VoiceNoteStore.shared.pending.contains { $0.file == item.id } }

    static func load() async -> [Item] {
        let keys: Set<URLResourceKey> = [.contentModificationDateKey, .fileSizeKey]
        var items: [Item] = []
        for url in (try? FileManager.default.contentsOfDirectory(at: AudioRecorder.folder, includingPropertiesForKeys: Array(keys))) ?? [] {
            guard CreateFileKind.audio.accepts(url), let values = try? url.resourceValues(forKeys: keys), (values.fileSize ?? 0) > 0 else { continue }
            items.append(Item(url: url, date: values.contentModificationDate ?? .distantPast, size: Int64(values.fileSize ?? 0), duration: await CreateStorage.duration(url)))
        }
        return items.sorted { $0.date > $1.date }
    }
}
