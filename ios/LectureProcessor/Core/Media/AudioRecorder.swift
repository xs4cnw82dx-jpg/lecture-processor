import AVFoundation
import Observation
import SwiftUI
import UIKit
import UserNotifications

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
    /// Something records or listens now. Other sound has to wait, because it would take the microphone away.
    private(set) static var isBusy = false
    static func claim(_ isBusy: Bool) { Self.isBusy = isBusy }

    private var name = ""
    private var recorder: AVAudioRecorder?
    /// Files that iOS closed at an interruption. Recording on in one of those could write over it, so every part has its own file until the end.
    private var parts: [URL] = []
    private var earlier = 0.0
    /// It was recording when a call or another app came in between, so it goes on by itself.
    private var resumes = false
    private var timer: Task<Void, Never>?
    private var observers: [NSObjectProtocol] = []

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
        // A second tap while iOS was asking.
        guard state == .idle else { return }
        AudioPlayer.shared.makeRoom()
        self.name = name
        (parts, earlier, resumes, elapsed, levels) = ([], 0, false, 0, [])
        do { try record() } catch {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            throw error
        }
        state = .recording
        Self.claim(true)
        ScreenAwake.set("recording", true)
        func observe(_ name: Notification.Name, _ action: @escaping (AudioRecorder, Notification) -> Void) {
            observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
                nonisolated(unsafe) let note = note
                MainActor.assumeIsolated { if let self { action(self, note) } }
            })
        }
        observe(AVAudioSession.interruptionNotification) { recorder, note in
            switch (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init) {
            case .began: recorder.interrupted()
            case .ended: recorder.goOn()
            default: break
            }
        }
        // Not every interruption tells when it is over.
        observe(UIApplication.didBecomeActiveNotification) { recorder, _ in recorder.goOn() }
        timer = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                tick()
                try? await Task.sleep(for: .milliseconds(80))
            }
        }
    }

    /// Starts a new file, or the next part of the recording.
    private func record() throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothHFP])
        // A call that is only ringing does not stop the recording.
        try? session.setPrefersNoInterruptionsFromSystemAlerts(true)
        try session.setActive(true)
        let stamp = Date.now.formatted(.verbatim("\(year: .defaultDigits)-\(month: .twoDigits)-\(day: .twoDigits) \(hour: .twoDigits(clock: .twentyFourHour, hourCycle: .zeroBased)).\(minute: .twoDigits).\(second: .twoDigits)", timeZone: .current, calendar: .current))
        let part = parts.isEmpty ? "" : " (\(parts.count + 1))"
        let recorder = try AVAudioRecorder(url: Self.folder.appending(path: "\(name.fileNameSafe) \(stamp)\(part).aac"), settings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 44_100, AVNumberOfChannelsKey: 1,
            AVEncoderBitRateKey: 64_000, AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
        ])
        recorder.isMeteringEnabled = true
        guard recorder.record() else { throw APIError(message: loc("The microphone is not available right now.")) }
        self.recorder = recorder
    }

    func pause() {
        resumes = false
        guard state == .recording else { return }
        recorder?.pause()
        state = .paused
        level = 0
    }
    func resume() {
        guard state == .paused else { return }
        do {
            if let recorder {
                try AVAudioSession.sharedInstance().setActive(true)
                // The file is still open after a pause of the user, but the recorder can refuse.
                if !recorder.record() { close(); try record() }
            } else { try record() }
            state = .recording
            resumes = false
            Self.forgetReminder()
        } catch { Toasts.shared.show(error) }
    }

    /// A call, an alarm or another app took the microphone, or the recorder stopped by itself.
    private func interrupted() {
        guard state != .idle else { return }
        if state == .recording { resumes = true }
        close()
        state = .paused
        level = 0
        if resumes { Self.remind() }
    }
    private func goOn() { if resumes, state == .paused { resume() } }
    private func close() {
        guard let recorder else { return }
        recorder.stop()
        parts.append(recorder.url)
        self.recorder = nil
        earlier = elapsed
    }

    /// Ends the recording and returns the file.
    func finish() -> URL? {
        guard state != .idle else { return nil }
        close()
        let url = Self.join(parts)
        end()
        return url
    }

    func discard() {
        guard let url = finish() else { return }
        try? FileManager.default.removeItem(at: url)
    }

    /// In this format a file is a row of loose pieces of sound, so a part with the same settings can stand right behind another.
    nonisolated static func join(_ parts: [URL]) -> URL? {
        guard let first = parts.first else { return nil }
        guard parts.count > 1, let output = try? FileHandle(forWritingTo: first) else { return first }
        defer { try? output.close() }
        for part in parts.dropFirst() {
            guard let input = try? FileHandle(forReadingFrom: part), let end = try? output.seekToEnd() else { continue }
            defer { try? input.close() }
            do {
                while let chunk = try input.read(upToCount: 1 << 20), !chunk.isEmpty { try output.write(contentsOf: chunk) }
                try FileManager.default.removeItem(at: part)
            } catch {
                // With a full disk the part stays as a file of its own, so nothing is lost.
                try? output.truncate(atOffset: end)
                break
            }
        }
        return first
    }

    private func end() {
        timer?.cancel()
        recorder = nil
        state = .idle
        level = 0
        parts = []
        resumes = false
        observers.forEach(NotificationCenter.default.removeObserver)
        observers = []
        Self.claim(false)
        Self.forgetReminder()
        ScreenAwake.set("recording", false)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func tick() {
        guard state == .recording, let recorder else { return }
        // Something else took the sound over without telling, or the disk is full.
        guard recorder.isRecording else { interrupted(); return }
        recorder.updateMeters()
        elapsed = earlier + recorder.currentTime
        level = min(1, max(0, Double(recorder.averagePower(forChannel: 0) + 50) / 50))
        levels.append(level)
        if levels.count > 60 { levels.removeFirst() }
    }

    // MARK: Reminder

    /// Says so on the lock screen when a recording has been standing still for a while.
    private static let reminderID = "recording-paused"
    private static func remind() {
        let content = UNMutableNotificationContent()
        content.title = loc("Your recording is paused")
        content.body = loc("Open the app to go on. What you recorded is kept.")
        content.sound = .default
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: reminderID, content: content, trigger: UNTimeIntervalNotificationTrigger(timeInterval: 20, repeats: false)))
    }
    private static func forgetReminder() {
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: [reminderID])
        center.removeDeliveredNotifications(withIdentifiers: [reminderID])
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
                    CloseButton("Cancel") { if recorder.state == .idle { dismiss() } else { recorder.pause(); confirmDiscard = true } }
                }
            }
            .alert("Discard this recording?", isPresented: $confirmDiscard) {
                Button("Discard recording", role: .destructive) { recorder.discard(); dismiss() }
                Button("Keep recording", role: .cancel) { recorder.resume() }
            }
            .errorAlert($error)
        }
        .interactiveDismissDisabled(recorder.state != .idle)
        // A notification or another screen can close this one.
        .onDisappear { if let url = recorder.finish() { onFinish(url) } }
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
