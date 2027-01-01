import SwiftUI

/// Starts recording as soon as it opens. The finished file goes to the queue before the sheet closes.
struct VoiceRecorderView: View {
    /// Set to add the recording to an existing note.
    var target: VoiceNote?
    @State private var recorder = AudioRecorder()
    @State private var store = VoiceNoteStore.shared
    @State private var failure: APIError?
    @State private var confirmDiscard = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.verticalSizeClass) private var height

    var body: some View {
        NavigationStack {
            Group { if let failure { denied(failure) } else { controls } }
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
                    Button("Continue recording", role: .cancel) { recorder.resume() }
                }
        }
        .interactiveDismissDisabled(recorder.state != .idle)
        .sensoryFeedback(.impact, trigger: recorder.state)
        .task { await start() }
        // A notification or another screen can close this one. What was recorded is then kept as well.
        .onDisappear { store.isRecorderActive = false; finish() }
    }

    private var controls: some View {
        // In landscape the meter and the buttons stand side by side.
        let layout = height == .compact ? AnyLayout(HStackLayout(spacing: 48)) : AnyLayout(VStackLayout(spacing: 24))
        return layout {
            meter
            VStack(spacing: 24) {
                buttons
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
            Text(verbatim: Format.duration(recorder.elapsed)).font(.system(size: 56, weight: .light).monospacedDigit()).foregroundStyle(Color.ink)
                .accessibilityLabel("Recording time").accessibilityValue(Text(verbatim: Format.duration(recorder.elapsed)))
            Text(recorder.state == .paused ? "Paused" : "Recording. You can lock your phone.").font(.app(.subheadline)).foregroundStyle(Color.muted)
            Spacer(minLength: 0)
        }
    }

    private var buttons: some View {
        HStack(spacing: 40) {
            Button(recorder.state == .paused ? "Resume" : "Pause", systemImage: recorder.state == .paused ? "mic.fill" : "pause.fill") {
                recorder.state == .paused ? recorder.resume() : recorder.pause()
            }
            .labelStyle(.iconOnly).font(.app(.title2)).foregroundStyle(Color.ink).buttonStyle(AreaButtonStyle(width: 64, height: 64)).background(Color.surfaceSoft, in: .circle).overlay(Circle().strokeBorder(Color.line))
            Button("Finish recording", systemImage: "checkmark", action: finish)
                .labelStyle(.iconOnly).font(.app(.title).weight(.semibold)).foregroundStyle(.white).buttonStyle(AreaButtonStyle(width: 88, height: 88)).background(Color.brandFill, in: .circle)
        }
        .buttonStyle(.plain)
        .disabled(recorder.state == .idle)
    }

    private func denied(_ error: APIError) -> some View {
        ContentUnavailableView {
            Label("Cannot record", systemImage: "mic.slash")
        } description: { Text(error.message) } actions: {
            Button("Open Settings") { if let url = Platform.settings { openURL(url) } }.buttonStyle(.primaryCompact)
            Button("Try again") { failure = nil; Task { await start() } }
        }
    }

    private func start() async {
        guard recorder.state == .idle else { return }
        store.activate()
        store.isRecorderActive = true
        do { try await recorder.start(name: VoiceNoteStore.recordingName) } catch { failure = .from(error) }
    }

    private func finish() {
        guard let url = recorder.finish() else { return }
        let target = target?.id
        Task { await store.add(url, addTo: target) }
        Toasts.shared.show(store.isOnline ? loc("Saved. Transcription started.") : loc("Saved on this device. Transcription starts when you are online."))
        dismiss()
    }
}
