import AVFoundation

/// Who may use the speaker and the microphone. Only iOS makes apps agree on that: on a Mac sounds simply mix, so there it does nothing.
enum SoundSession {
    enum Purpose { case playback, recording, listening, signal }
    enum Interruption { case began, ended(mayResume: Bool) }

    static func begin(_ purpose: Purpose) throws {
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        switch purpose {
        case .playback:
            try? session.setCategory(.playback, mode: .spokenAudio)
            try? session.setActive(true)
        case .recording:
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothHFP])
            // A call that is only ringing does not stop the recording.
            try? session.setPrefersNoInterruptionsFromSystemAlerts(true)
            try session.setActive(true)
        case .listening:
            try session.setCategory(.playAndRecord, mode: .measurement, options: [.duckOthers, .allowBluetoothHFP])
            try session.setActive(true, options: .notifyOthersOnDeactivation)
        case .signal:
            try? session.setCategory(.playback, options: [.mixWithOthers, .duckOthers])
            try? session.setActive(true)
        }
        #endif
    }

    /// Goes on with what was begun, after a pause.
    static func resume() throws {
        #if os(iOS)
        try AVAudioSession.sharedInstance().setActive(true)
        #endif
    }

    static func end() {
        #if os(iOS)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        #endif
    }

    /// A call, an alarm or another app takes the sound, and gives it back.
    static func onInterruption(_ action: @escaping @MainActor (Interruption) -> Void) -> NSObjectProtocol? {
        #if os(iOS)
        NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { note in
            let type = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init)
            let options = AVAudioSession.InterruptionOptions(rawValue: note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
            MainActor.assumeIsolated {
                switch type {
                case .began: action(.began)
                case .ended: action(.ended(mayResume: options.contains(.shouldResume)))
                default: break
                }
            }
        }
        #else
        nil
        #endif
    }
}
