import SwiftUI

/// Turns one recording into a transcript without saving a study pack.
struct TranscriberView: View {
    @State private var run = ToolRun.named("transcriber")
    @State private var file: URL?
    private static var chosen: URL?
    @State private var language = AppSession.shared.outputLanguage
    @State private var custom = AppSession.shared.outputLanguageCustom
    @State private var recording = false
    @State private var picking = false
    @State private var importing = false
    @State private var interrupted: [URL] = []
    @State private var seconds = 0.0
    @State private var confirmRemove = false
    @State private var error: APIError?
    @Environment(AppSession.self) private var session

    /// A recording made here exists nowhere else, so it is only deleted on request.
    private var isOwnRecording: Bool { file != nil && file?.lastPathComponent == run.draft }

    private func take(_ result: Result<URL, Error>) {
        // A file that is dropped on a result is the next recording. Nothing changes under a run that is busy.
        guard !run.isBusy else { return Toasts.shared.show(loc("Wait until this recording is done."), error: true) }
        Task {
            importing = true
            defer { importing = false }
            do {
                let folder = FileManager.default.temporaryDirectory.appending(path: "transcriber-\(UUID().uuidString)")
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                let next = try await ToolsAudio.importFile(result.get(), into: folder)
                if run.phase == .done { another() }
                file = next
            } catch { if (error as? CocoaError)?.code != .userCancelled { self.error = .from(error) } }
        }
    }

    private func another() { run.clear(); file = nil; run.setDraft("") }

    private func use(_ recording: URL) {
        file = recording
        run.setDraft(recording.lastPathComponent)
    }

    var body: some View {
        Screen {
            Text("Turn a recording into a clear transcript you can read, copy and keep.").foregroundStyle(Color.muted)
            if run.phase == .done {
                ToolRunResult(run: run, title: "Transcript", exportTitle: "General Transcript", exportName: "general-transcript")
                Button("Transcribe another recording", systemImage: "arrow.counterclockwise", action: another).buttonStyle(.secondary)
            } else {
                Group {
                    audio.card()
                    ToolsLanguagePicker(title: "Transcript language", language: $language, custom: $custom).card()
                }
                .disabled(run.isBusy)
                .opacity(run.isBusy ? 0.6 : 1)
                ToolRunError(run: run)
                if run.isBusy { ToolRunProgress(run: run) } else {
                    VStack(alignment: .leading, spacing: 10) {
                        CreditCostView(actions: ["tools_transcription"])
                        Button("Transcribe", action: start)
                            .buttonStyle(.primary)
                            .disabled(file == nil || importing || !ToolsLanguagePicker.isComplete(language, custom) || !session.canAfford(["tools_transcription"]))
                    }
                }
                Text("Keep your original recording. The uploaded audio is deleted after transcription.").font(.app(.footnote)).foregroundStyle(Color.muted)
            }
        }
        .navigationTitle("Transcriber")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $recording) {
            RecorderSheet(name: loc("Transcriber"), onFinish: use)
        }
        .fileImporter(isPresented: $picking, allowedContentTypes: ToolsAudio.types, onCompletion: take)
        .takesFiles(ToolsAudio.types) { take(.success($0[0])) }
        .alert("Delete this recording?", isPresented: $confirmRemove) {
            Button("Delete recording", role: .destructive) {
                if let file { try? FileManager.default.removeItem(at: file) }
                file = nil
                run.setDraft("")
            }
            Button("Cancel", role: .cancel) {}
        } message: { Text("It is only stored on this device.") }
        .errorAlert($error)
        .sensoryFeedback(.success, trigger: run.phase) { $1 == .done }
        .onAppear {
            run.isVisible = true
            interrupted = InterruptedRecording.files()
            let draft = AudioRecorder.folder.appending(path: run.draft)
            if file == nil, !run.draft.isEmpty, FileManager.default.fileExists(atPath: draft.path) { file = draft }
            // The file that was chosen stays when somebody looks at another page in between.
            if file == nil, let chosen = Self.chosen, FileManager.default.fileExists(atPath: chosen.path) { file = chosen }
        }
        .onDisappear { run.isVisible = false; Self.chosen = file }
        #if DEBUG
        .task {
            guard let source = ToolsPreview.files.first, file == nil else { return }
            file = try? await ToolsAudio.importFile(source, into: FileManager.default.temporaryDirectory)
            if ToolsPreview.starts { run.clear(); start() }
        }
        #endif
    }

    @ViewBuilder private var audio: some View {
        VStack(alignment: .leading, spacing: 14) {
            if let file {
                HStack(spacing: 12) {
                    IconTile(icon: "waveform", tone: .success)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: file.lastPathComponent).font(.app(.subheadline).weight(.semibold)).lineLimit(1).truncationMode(.middle)
                        Text(verbatim: Format.bytes(ToolsAudio.bytes(file))).font(.app(.caption)).foregroundStyle(Color.muted)
                    }
                    Spacer(minLength: 0)
                    ShareLink(item: file) { Image(systemName: "square.and.arrow.up").frame(width: 44, height: 44) }.accessibilityLabel("Save a copy")
                    Button("Remove recording", systemImage: "xmark.circle.fill") { if isOwnRecording { confirmRemove = true } else { self.file = nil } }
                        .labelStyle(.iconOnly).font(.app(.title3)).foregroundStyle(Color.muted).buttonStyle(AreaButtonStyle(width: 44, height: 44))
                }
                .foregroundStyle(Color.ink)
                AudioPlayerBar(id: "transcriber-\(file.lastPathComponent)", title: file.lastPathComponent, length: seconds) { file }
                    .task(id: file) { seconds = await ToolsAudio.seconds(file) }
            } else if importing {
                HStack(spacing: 12) { ProgressView(); Text("Preparing audio…").foregroundStyle(Color.muted) }.frame(maxWidth: .infinity, minHeight: 64)
            } else {
                if !interrupted.isEmpty { InterruptedRecordingBanner(files: $interrupted, use: use) }
                HStack(spacing: 10) {
                    Button { recording = true } label: { tile("Record", "mic.fill") }
                    Button { picking = true } label: { tile("Choose a file", "folder.fill") }
                }
                .buttonStyle(.plain)
                Text("MP3, M4A, WAV, AAC, OGG, FLAC, WEBM or MP4, up to 500 MB").font(.app(.footnote)).foregroundStyle(Color.muted)
            }
        }
    }

    private func tile(_ title: LocalizedStringKey, _ icon: String) -> some View {
        VStack(spacing: 8) {
            Image(systemName: icon).font(.app(.title2))
            Text(title).font(.app(.subheadline).weight(.semibold))
        }
        .foregroundStyle(Color.brand)
        .frame(maxWidth: .infinity, minHeight: 88)
        .background(Color.brandSoft, in: .rect(cornerRadius: Metrics.smallRadius))
        .contentShape(.rect)
    }

    private func start() {
        guard let file else { return }
        AudioPlayer.shared.pause()
        run.start(source: file.deletingPathExtension().lastPathComponent, path: "/api/tools/transcribe",
                  fields: [("output_language", language), ("output_language_custom", language == "other" ? custom.trimmed : "")],
                  files: [UploadFile(field: "audio", url: file)])
    }
}
