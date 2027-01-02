import AVFoundation
import Observation
import SwiftUI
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
    /// Why it could not go on after a pause. A message of the app would appear behind the sheet.
    var problem: APIError?
    /// Something records or listens now. Other sound has to wait, because it would take the microphone away.
    private(set) static var isBusy = false
    static func claim(_ isBusy: Bool) { Self.isBusy = isBusy }

    private var name = ""
    /// A form waits for it, which does not know the file before the end.
    private var isForForm = false
    /// The sheet closed while the system asked for the microphone.
    private var isGone = false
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

    func start(name: String = "Recording", isForForm: Bool = false) async throws {
        guard state == .idle else { return }
        isGone = false
        guard await AVAudioApplication.requestRecordPermission() else {
            throw APIError(message: loc("Allow microphone access in Settings to record."))
        }
        // A second tap while iOS was asking.
        guard state == .idle, !isGone else { return }
        AudioPlayer.shared.makeRoom()
        (self.name, self.isForForm) = (name, isForForm)
        (parts, earlier, resumes, elapsed, levels) = ([], 0, false, 0, [])
        do { try record() } catch {
            SoundSession.end()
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
        let interruption = SoundSession.onInterruption { [weak self] change in
            if case .began = change { self?.interrupted() } else { self?.goOn() }
        }
        if let interruption { observers.append(interruption) }
        // Not every interruption tells when it is over.
        observe(Platform.didBecomeActive) { recorder, _ in recorder.goOn() }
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
        try SoundSession.begin(.recording)
        let stamp = Date.now.formatted(.verbatim("\(year: .defaultDigits)-\(month: .twoDigits)-\(day: .twoDigits) \(hour: .twoDigits(clock: .twentyFourHour, hourCycle: .zeroBased)).\(minute: .twoDigits).\(second: .twoDigits)", timeZone: .current, calendar: .current))
        let part = parts.isEmpty ? "" : " (\(parts.count + 1))"
        let recorder = try AVAudioRecorder(url: Self.folder.appending(path: "\(name.fileNameSafe) \(stamp)\(part).aac"), settings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 44_100, AVNumberOfChannelsKey: 1,
            AVEncoderBitRateKey: 64_000, AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
        ])
        recorder.isMeteringEnabled = true
        guard recorder.record() else { throw APIError(message: loc("The microphone is not available right now.")) }
        self.recorder = recorder
        if isForForm { InterruptedRecording.keep(parts + [recorder.url]) }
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
                try SoundSession.resume()
                // The file is still open after a pause of the user, but the recorder can refuse.
                if !recorder.record() { close(); try record() }
            } else { try record() }
            state = .recording
            resumes = false
            Self.forgetReminder()
        } catch { problem = .from(error) }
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

    /// Nobody looks at this recorder any more, so it does not start either.
    func leave() -> URL? {
        isGone = true
        return finish()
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
        if isForForm { InterruptedRecording.forget() }
        Self.claim(false)
        Self.forgetReminder()
        ScreenAwake.set("recording", false)
        SoundSession.end()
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

/// The recording for a form that was busy when the app stopped. It is on disk, but the form never heard of it.
/// Voice notes find theirs back by themselves.
enum InterruptedRecording {
    private static let key = "interruptedRecording"
    static func keep(_ files: [URL], in defaults: UserDefaults = .standard) { defaults.set(files.map(\.lastPathComponent), forKey: key) }
    static func forget(in defaults: UserDefaults = .standard) { defaults.removeObject(forKey: key) }
    /// Its parts, without what was deleted or never got any sound. Empty while the app records.
    static func files(in folder: URL = AudioRecorder.folder, from defaults: UserDefaults = .standard) -> [URL] {
        guard !AudioRecorder.isBusy else { return [] }
        return (defaults.stringArray(forKey: key) ?? []).map { folder.appending(path: $0) }.filter { ((try? $0.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) > 0 }
    }
}

/// Offers the recording that was interrupted. It stays in the folder when somebody does not want it here.
struct InterruptedRecordingBanner: View {
    @Binding var files: [URL]
    var use: (URL) -> Void
    var body: some View {
        if let first = files.first {
            Banner("The app stopped while you were recording “\(first.deletingPathExtension().lastPathComponent)”. The recording is still here.", tone: .warning, icon: "waveform") {
                HStack(spacing: 20) {
                    Button("Use it") { if let url = AudioRecorder.join(files) { use(url) }; leave() }
                    Button("Hide", action: leave)
                }
            }
        }
    }
    private func leave() { InterruptedRecording.forget(); files = [] }
}

/// Recording controls in a sheet. Calls `onFinish` with the recorded file.
struct RecorderSheet: View {
    var name: String
    var onFinish: (URL) -> Void
    @State private var recorder = AudioRecorder()
    @State private var failure: APIError?
    @State private var confirmDiscard = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.verticalSizeClass) private var height

    var body: some View {
        NavigationStack {
            Group { if let failure { RecorderProblem(error: failure, retry: start) } else { controls } }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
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
            .errorAlert($recorder.problem)
        }
        .interactiveDismissDisabled(recorder.state != .idle)
        // A notification or another screen can close this one.
        .onDisappear { if let url = recorder.leave() { onFinish(url) } }
    }

    private var controls: some View {
        // In landscape the meter and the buttons stand side by side.
        let layout = height == .compact ? AnyLayout(HStackLayout(spacing: 48)) : AnyLayout(VStackLayout(spacing: 24))
        return layout {
            VStack(spacing: height == .compact ? 12 : 24) {
                Spacer(minLength: 0)
                LevelMeter(levels: recorder.levels).frame(height: height == .compact ? 60 : 96)
                RecorderTime(recorder: recorder)
                Text(recorder.state == .recording ? "Recording. You can lock your phone." : recorder.state == .paused ? "Paused" : "Ready to record").font(.app(.subheadline)).foregroundStyle(Color.muted)
                Spacer(minLength: 0)
            }
            RecorderButtons(recorder: recorder, start: start) { if let url = recorder.finish() { onFinish(url); dismiss() } }
        }
        .padding(.horizontal, 24)
        .padding(.vertical, height == .compact ? 8 : 20)
        .frame(maxWidth: height == .compact ? 760 : 520)
    }

    private func start() {
        failure = nil
        Task { do { try await recorder.start(name: name, isForForm: true) } catch { failure = .from(error) } }
    }
}

// MARK: Parts of both recorders

struct RecorderTime: View {
    var recorder: AudioRecorder
    var body: some View {
        Text(verbatim: Format.duration(recorder.elapsed)).font(.system(size: 56, weight: .light).monospacedDigit()).foregroundStyle(Color.ink)
            .accessibilityLabel("Recording time").accessibilityValue(Text(verbatim: Format.duration(recorder.elapsed)))
    }
}

struct RecorderButtons: View {
    var recorder: AudioRecorder
    /// Nil for a recorder that starts by itself.
    var start: (() -> Void)?
    var finish: () -> Void
    var body: some View {
        HStack(spacing: 40) {
            if let start, recorder.state == .idle {
                main("Start recording", "mic.fill", start)
            } else {
                Button(recorder.state == .paused ? "Resume" : "Pause", systemImage: recorder.state == .paused ? "mic.fill" : "pause.fill") {
                    recorder.state == .paused ? recorder.resume() : recorder.pause()
                }
                .labelStyle(.iconOnly).font(.app(.title2)).foregroundStyle(Color.ink).buttonStyle(AreaButtonStyle(width: 64, height: 64)).background(Color.surfaceSoft, in: .circle).overlay(Circle().strokeBorder(Color.line))
                main("Finish recording", "checkmark", finish).disabled(recorder.state == .idle)
            }
        }
    }
    private func main(_ title: LocalizedStringKey, _ icon: String, _ action: @escaping () -> Void) -> some View {
        Button(title, systemImage: icon, action: action)
            .labelStyle(.iconOnly).font(.app(.title).weight(.semibold)).foregroundStyle(.white).buttonStyle(AreaButtonStyle(width: 88, height: 88)).background(Color.brandFill, in: .circle)
    }
}

/// In place of the recorder when it could not start, mostly because the app may not use the microphone.
struct RecorderProblem: View {
    var error: APIError
    var retry: () -> Void
    @Environment(\.openURL) private var openURL
    var body: some View {
        ContentUnavailableView {
            Label("Cannot record", systemImage: "mic.slash")
        } description: { Text(error.message) } actions: {
            Button("Open Settings") { if let url = Platform.settings { openURL(url) } }.buttonStyle(.primaryCompact)
            Button("Try again", action: retry)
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
