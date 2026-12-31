import AVFoundation
import Observation
import SwiftUI
import UserNotifications

/// The rest between sets. It counts on the clock, so it stays right while the phone is locked.
@Observable
final class WorkoutRestTimer {
    static let shared = WorkoutRestTimer()

    private(set) var endsAt: Date?
    private(set) var total = 0.0
    /// Increases when a rest ends while the app is open.
    private(set) var completed = 0
    var isRunning: Bool { endsAt != nil }

    @ObservationIgnored private var countdown: Task<Void, Never>?
    @ObservationIgnored private var player: AVAudioPlayer?
    private static let notificationID = "workout-rest"

    private init() {
        // Follows the app instead of a screen, because a rest continues when the logger is closed.
        for (name, active) in [(UIApplication.willResignActiveNotification, false), (UIApplication.didBecomeActiveNotification, true)] {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.appBecame(active: active) }
            }
        }
        // A rest that was running when the app was closed.
        let saved = UserDefaults.standard.double(forKey: "workoutRestEnds")
        guard saved > Date.now.timeIntervalSince1970 else { return }
        total = max(UserDefaults.standard.double(forKey: "workoutRestTotal"), 1)
        endsAt = Date(timeIntervalSince1970: saved)
        run()
    }

    func remaining(at date: Date = .now) -> Double { max(0, endsAt?.timeIntervalSince(date) ?? 0) }

    func start(_ seconds: Int) {
        guard seconds > 0 else { stop(); return }
        total = Double(seconds)
        endsAt = .now.addingTimeInterval(total)
        run()
    }

    func adjust(_ seconds: Double) {
        guard endsAt != nil else { return }
        let left = remaining() + seconds
        guard left > 0 else { stop(); return }
        total = max(total + seconds, left)
        endsAt = .now.addingTimeInterval(left)
        run()
    }

    func stop() {
        countdown?.cancel()
        endsAt = nil
        save()
        cancelNotification()
    }

    private func save() {
        UserDefaults.standard.set(endsAt?.timeIntervalSince1970 ?? 0, forKey: "workoutRestEnds")
        UserDefaults.standard.set(total, forKey: "workoutRestTotal")
    }

    private func run() {
        save()
        // Started from the lock screen: the app is already inactive, so nothing else plans it.
        if UIApplication.shared.applicationState != .active { planNotification() }
        countdown?.cancel()
        countdown = Task {
            for second in [3.0, 2, 1] where remaining() > second {
                // Without a tolerance of its own a sleep of minutes can end seconds late.
                try? await Task.sleep(for: .seconds(remaining() - second), tolerance: .zero)
                guard !Task.isCancelled else { return }
                if UIApplication.shared.applicationState == .active { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
            }
            try? await Task.sleep(for: .seconds(remaining()), tolerance: .zero)
            guard !Task.isCancelled else { return }
            endsAt = nil
            save()
            // In the background the notification does this.
            guard UIApplication.shared.applicationState == .active else { return }
            cancelNotification()
            completed += 1
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            playSound()
        }
    }

    // MARK: Sound

    /// A short tone that is audible over music, also with the ringer off.
    func playSound(volume: Double? = nil) {
        let settings = WorkoutStore.shared.settings
        // A recording would stop. The phone still vibrates.
        guard volume != nil || settings.timerSound, !AudioRecorder.isBusy else { return }
        player = try? AVAudioPlayer(data: Self.tone)
        player?.volume = Float(volume ?? settings.timerVolume)
        if !AudioPlayer.shared.isPlaying {
            let session = AVAudioSession.sharedInstance()
            try? session.setCategory(.playback, options: [.mixWithOthers, .duckOthers])
            try? session.setActive(true)
            Task {
                try? await Task.sleep(for: .seconds(1.2))
                if !AudioPlayer.shared.isPlaying { try? session.setActive(false, options: .notifyOthersOnDeactivation) }
            }
        }
        player?.play()
    }

    /// Two short beeps of 880 Hz as a WAV file.
    private static let tone: Data = {
        let rate = 22_050, count = Int(0.7 * Double(rate))
        var samples = Data(capacity: count * 2)
        for index in 0..<count {
            let time = Double(index) / Double(rate)
            let local = time < 0.35 ? time : time - 0.35
            let envelope = local < 0.22 ? min(1, local / 0.01) * min(1, (0.22 - local) / 0.04) : 0
            let value = Int16(sin(2 * .pi * 880 * time) * envelope * 0.7 * Double(Int16.max))
            withUnsafeBytes(of: value.littleEndian) { samples.append(contentsOf: $0) }
        }
        var file = Data()
        func add(_ text: String) { file.append(contentsOf: text.utf8) }
        func add(_ value: Int, bytes: Int) { withUnsafeBytes(of: UInt32(value).littleEndian) { file.append(contentsOf: $0.prefix(bytes)) } }
        add("RIFF"); add(36 + samples.count, bytes: 4); add("WAVEfmt "); add(16, bytes: 4)
        // PCM, one channel, 16 bits.
        add(1, bytes: 2); add(1, bytes: 2); add(rate, bytes: 4); add(rate * 2, bytes: 4); add(2, bytes: 2); add(16, bytes: 2)
        add("data"); add(samples.count, bytes: 4)
        return file + samples
    }()

    // MARK: Notification

    /// Asks for permission, only after the user turned the notification on. False when it was refused, now or earlier.
    static func allowNotifications() async -> Bool {
        #if DEBUG
        // An unanswered system prompt would cover every app on a shared simulator.
        if UserDefaults.standard.bool(forKey: "LPAutoSignIn") { return false }
        #endif
        return (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])) ?? false
    }

    /// The app announces the end of a rest itself while it is open, so the notification is only planned when it goes away.
    private func appBecame(active: Bool) {
        if active {
            cancelNotification()
            if let endsAt, endsAt <= .now { stop() }
        } else { planNotification() }
    }

    private func planNotification() {
        cancelNotification()
        let left = remaining()
        guard left > 1, WorkoutStore.shared.settings.restNotifications else { return }
        let content = UNMutableNotificationContent()
        content.title = loc("Rest is over")
        // Read now and not at the start of the rest: meanwhile another exercise or weight can be chosen.
        let next = WorkoutLogger.inHandText
        content.body = next.isEmpty ? loc("Your next set is ready.") : next
        content.sound = WorkoutStore.shared.settings.timerSound ? .default : nil
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: left, repeats: false)
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: Self.notificationID, content: content, trigger: trigger))
    }

    private func cancelNotification() {
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: [Self.notificationID])
        center.removeDeliveredNotifications(withIdentifiers: [Self.notificationID])
    }
}
