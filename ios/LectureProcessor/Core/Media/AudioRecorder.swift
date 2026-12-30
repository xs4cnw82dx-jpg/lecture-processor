import AVFoundation
import Observation
import SwiftUI
import UIKit

/// Records also while the phone is locked. Files stay in Documents/Recordings until they are
/// deleted, so an upload that fails loses nothing. The format is .aac because, unlike .m4a, it
/// stays readable when the app or the phone stops in the middle of a recording.
@Observable
final class AudioRecorder {
    enum State { case idle, recording, paused }
    private(set) var state = State.idle
    private(set) var elapsed = 0.0
    /// 0...1, for a level meter.
    private(set) var level = 0.0
    private(set) var levels: [Double] = []
    private var recorder: AVAudioRecorder?
    private var timer: Task<Void, Never>?
    private var interruption: NSObjectProtocol?

    static var folder: URL {
        let url = URL.documentsDirectory.appending(path: "Recordings")
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    func start(name: String = "Recording") async throws {
        guard state == .idle else { return }
        guard await AVAudioApplication.requestRecordPermission() else {
            throw APIError(message: loc("Allow microphone access in Settings to record."))
        }
        AudioPlayer.shared.pause()
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothHFP])
        try session.setActive(true)
        let stamp = Date.now.formatted(.verbatim("\(year: .defaultDigits)-\(month: .twoDigits)-\(day: .twoDigits) \(hour: .twoDigits(clock: .twentyFourHour, hourCycle: .zeroBased)).\(minute: .twoDigits).\(second: .twoDigits)", timeZone: .current, calendar: .current))
        let url = Self.folder.appending(path: "\(name.fileNameSafe) \(stamp).aac")
        let recorder = try AVAudioRecorder(url: url, settings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 44_100, AVNumberOfChannelsKey: 1,
            AVEncoderBitRateKey: 64_000, AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
        ])
        recorder.isMeteringEnabled = true
        guard recorder.record() else { throw APIError(message: loc("The microphone is not available right now.")) }
        self.recorder = recorder
        state = .recording
        elapsed = 0
        levels = []
        ScreenAwake.set("recording", true)
        interruption = NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
            let type = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init)
            MainActor.assumeIsolated { if type == .began { self?.pause() } }
        }
        timer = Task { [weak self] in
            while !Task.isCancelled {
                self?.tick()
                try? await Task.sleep(for: .milliseconds(80))
            }
        }
    }

    func pause() { guard state == .recording else { return }; recorder?.pause(); state = .paused; level = 0 }
    func resume() {
        guard state == .paused else { return }
        try? AVAudioSession.sharedInstance().setActive(true)
        if recorder?.record() == true { state = .recording }
    }

    /// Ends the recording and returns the file.
    func finish() -> URL? {
        guard state != .idle, let recorder else { return nil }
        recorder.stop()
        let url = recorder.url
        end()
        return url
    }

    func discard() {
        guard let url = finish() else { return }
        try? FileManager.default.removeItem(at: url)
    }

    private func end() {
        timer?.cancel()
        recorder = nil
        state = .idle
        level = 0
        interruption.map(NotificationCenter.default.removeObserver)
        interruption = nil
        ScreenAwake.set("recording", false)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func tick() {
        guard state == .recording, let recorder else { return }
        recorder.updateMeters()
        elapsed = recorder.currentTime
        level = min(1, max(0, Double(recorder.averagePower(forChannel: 0) + 50) / 50))
        levels.append(level)
        if levels.count > 60 { levels.removeFirst() }
    }
}

/// Recording controls in a sheet. Calls `onFinish` with the recorded file.
struct RecorderSheet: View {
    var name: String
    var onFinish: (URL) -> Void
    @State private var recorder = AudioRecorder()
    @State private var error: APIError?
    @State private var confirmDiscard = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            VStack(spacing: 28) {
                Spacer()
                LevelMeter(levels: recorder.levels).frame(height: 90)
                Text(verbatim: Format.duration(recorder.elapsed)).font(.system(size: 54, weight: .light).monospacedDigit()).contentTransition(.numericText())
                Text(recorder.state == .recording ? "Recording. You can lock your phone." : recorder.state == .paused ? "Paused" : "Ready to record")
                    .font(.subheadline).foregroundStyle(Color.muted)
                Spacer()
                HStack(spacing: 36) {
                    if recorder.state != .idle {
                        Button(recorder.state == .paused ? "Resume" : "Pause", systemImage: recorder.state == .paused ? "play.fill" : "pause.fill") {
                            recorder.state == .paused ? recorder.resume() : recorder.pause()
                        }
                        .labelStyle(.iconOnly).font(.title2).frame(width: 60, height: 60).background(Color.surfaceSoft, in: .circle)
                    }
                    Button(recorder.state == .idle ? "Start recording" : "Finish recording", systemImage: recorder.state == .idle ? "mic.fill" : "stop.fill", action: main)
                        .labelStyle(.iconOnly).font(.title).foregroundStyle(.white).frame(width: 84, height: 84)
                        .background(Color(light: 0xD92D20, dark: 0xE5484D), in: .circle)
                }
                .padding(.bottom, 24)
            }
            .padding(.horizontal)
            .frame(maxWidth: .infinity)
            .background(Color.canvas)
            .navigationTitle("Record")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { if recorder.state == .idle { dismiss() } else { recorder.pause(); confirmDiscard = true } }
                }
            }
            .alert("Discard this recording?", isPresented: $confirmDiscard) {
                Button("Discard recording", role: .destructive) { recorder.discard(); dismiss() }
                Button("Keep recording", role: .cancel) { recorder.resume() }
            }
            .errorAlert($error)
        }
        .interactiveDismissDisabled(recorder.state != .idle)
    }

    private func main() {
        if recorder.state == .idle {
            Task { do { try await recorder.start(name: name) } catch { self.error = .from(error) } }
        } else if let url = recorder.finish() {
            onFinish(url)
            dismiss()
        }
    }
}

struct LevelMeter: View {
    var levels: [Double]
    var body: some View {
        GeometryReader { geometry in
            HStack(alignment: .center, spacing: 3) {
                ForEach(0..<60, id: \.self) { index in
                    let offset = index - (60 - levels.count)
                    let level = levels.indices.contains(offset) ? levels[offset] : 0
                    Capsule().fill(level > 0 ? Color.brand : .line).frame(height: max(4, geometry.size.height * level))
                }
            }
            .frame(maxHeight: .infinity)
        }
        .accessibilityHidden(true)
    }
}
