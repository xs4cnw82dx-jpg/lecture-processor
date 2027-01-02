import SwiftUI

/// Starts recording as soon as it opens. The finished file goes to the queue before the sheet closes.
struct VoiceRecorderView: View {
    /// Set to add the recording to an existing note.
    var target: VoiceNote?
    /// Said after recording, when the recording does not appear on the page behind the sheet.
    var whereItIs: String?
    @State private var recorder = AudioRecorder()
    @State private var store = VoiceNoteStore.shared
    @State private var failure: APIError?
    @State private var confirmDiscard = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.verticalSizeClass) private var height

    var body: some View {
        NavigationStack {
            Group { if let failure { RecorderProblem(error: failure) { self.failure = nil; Task { await start() } } } else { controls } }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color.canvas)
                .navigationTitle(target == nil ? "New voice note" : "Add to note")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        CloseButton("Cancel") { if recorder.state == .idle { dismiss() } else { recorder.pause(); confirmDiscard = true } }
                    }
                }
                .alert("Discard this recording?", isPresented: $confirmDiscard) {
                    Button("Discard recording", role: .destructive) { recorder.discard(); dismiss() }
                    Button("Keep recording", role: .cancel) { recorder.resume() }
                }
                .errorAlert($recorder.problem)
        }
        .interactiveDismissDisabled(recorder.state != .idle)
        .sensoryFeedback(.impact, trigger: recorder.state)
        .task { await start() }
        // A notification or another screen can close this one. What was recorded is then kept as well.
        .onDisappear { store.isRecorderActive = false; keep(recorder.leave()) }
    }

    private var controls: some View {
        // In landscape the meter and the buttons stand side by side.
        let layout = height == .compact ? AnyLayout(HStackLayout(spacing: 48)) : AnyLayout(VStackLayout(spacing: 24))
        return layout {
            meter
            VStack(spacing: 24) {
                RecorderButtons(recorder: recorder) { keep(recorder.finish()) }
                CreditCostView(actions: ["voice_note"], close: { dismiss() }).fixedSize(horizontal: height == .compact, vertical: false)
            }
        }
        .padding(.horizontal, 24)
        .padding(.vertical, height == .compact ? 8 : 20)
        .frame(maxWidth: height == .compact ? 760 : 520)
    }

    private var meter: some View {
        VStack(spacing: height == .compact ? 12 : 24) {
            if let target { Text(verbatim: target.title).font(.app(.headline)).foregroundStyle(Color.ink).multilineTextAlignment(.center).lineLimit(2) }
            Spacer(minLength: 0)
            LevelMeter(levels: recorder.levels).frame(height: height == .compact ? 60 : 96)
            RecorderTime(recorder: recorder)
            Text(recorder.state == .paused ? "Paused" : "Recording. You can lock your phone.").font(.app(.subheadline)).foregroundStyle(Color.muted)
            Spacer(minLength: 0)
        }
    }

    private func start() async {
        guard recorder.state == .idle else { return }
        store.activate()
        store.isRecorderActive = true
        do { try await recorder.start(name: VoiceNoteStore.recordingName) } catch { failure = .from(error) }
    }

    private func keep(_ file: URL?) {
        guard let url = file else { return }
        let target = target?.id
        Task { await store.add(url, addTo: target) }
        Toasts.shared.show(store.isOnline ? whereItIs ?? loc("Saved. Transcription started.") : loc("Saved on this device. Transcription starts when you are online."))
        dismiss()
    }
}
