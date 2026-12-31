import AVFoundation
import MediaPlayer
import Observation
import SwiftUI

/// Plays one recording at a time, also in the background and from the lock screen.
@Observable
final class AudioPlayer {
    static let shared = AudioPlayer()

    private(set) var sourceID: String?
    private(set) var title = ""
    private(set) var isPlaying = false
    private(set) var isLoading = false
    private(set) var currentTime = 0.0
    private(set) var duration = 0.0
    private(set) var error: String?
    var rate: Float = UserDefaults.standard.object(forKey: "playbackRate") as? Float ?? 1 {
        didSet {
            UserDefaults.standard.set(rate, forKey: "playbackRate")
            if isPlaying { player.rate = rate }
            updateNowPlaying()
        }
    }

    /// Called while something plays with its id, the time and the length, and when it ends by itself.
    @ObservationIgnored var onTick: ((String, Double, Double) -> Void)?
    @ObservationIgnored var onEnd: ((String) -> Void)?
    /// Two or three presses on a headset. Returns false when there is nothing after or before this recording.
    @ObservationIgnored var onStep: ((_ id: String, _ isForward: Bool) -> Bool)?

    private let player = AVPlayer()
    private var observer: Any?
    private var statusObserver: NSKeyValueObservation?
    private var commandsReady = false
    /// It played when a call or a spoken message of another app came in between, so it goes on by itself.
    private var resumes = false

    private init() {
        observer = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.25, preferredTimescale: 600), queue: .main) { [weak self] time in
            MainActor.assumeIsolated { self?.tick(time.seconds) }
        }
        NotificationCenter.default.addObserver(forName: AVPlayerItem.didPlayToEndTimeNotification, object: nil, queue: .main) { [weak self] note in
            let ended = note.object as? AVPlayerItem
            MainActor.assumeIsolated {
                guard let self, ended === self.player.currentItem else { return }
                self.isPlaying = false
                self.seek(to: 0)
                if let id = self.sourceID { self.onEnd?(id) }
            }
        }
        NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
            let type = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init)
            let options = AVAudioSession.InterruptionOptions(rawValue: note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
            MainActor.assumeIsolated { self?.interrupted(type, mayResume: options.contains(.shouldResume)) }
        }
    }

    private func interrupted(_ type: AVAudioSession.InterruptionType?, mayResume: Bool) {
        if type == .began {
            let wasPlaying = isPlaying
            pause()
            resumes = wasPlaying
        } else if type == .ended {
            if resumes, mayResume { play() }
            resumes = false
        }
    }

    /// Prepares a file or stream. `id` identifies the recording, so screens can tell whether theirs is loaded.
    func load(_ url: URL, id: String, title: String) {
        guard sourceID != id else { return }
        sourceID = id
        self.title = title
        error = nil
        isPlaying = false
        currentTime = 0
        duration = 0
        isLoading = true
        // AAC recordings have no index, so ask for an exact length of files on this device.
        let item = AVPlayerItem(asset: AVURLAsset(url: url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: url.isFileURL]))
        item.audioTimePitchAlgorithm = .timeDomain
        player.replaceCurrentItem(with: item)
        statusObserver = item.observe(\.status, options: [.initial, .new]) { [weak self] item, _ in
            Task { @MainActor [weak self] in self?.statusChanged(item) }
        }
    }

    private func statusChanged(_ item: AVPlayerItem) {
        guard item === player.currentItem, item.status != .unknown else { return }
        isLoading = false
        if item.status == .failed {
            isPlaying = false
            error = loc("This recording cannot be played.")
        } else if item.duration.seconds.isFinite {
            duration = item.duration.seconds
            // It often plays already, and the lock screen needs the length for its bar.
            updateNowPlaying()
        }
    }

    func toggle() { isPlaying ? pause() : play() }
    func play() {
        // Playing would take the microphone away from a recording, also from the lock screen.
        guard let item = player.currentItem, item.status != .failed, !AudioRecorder.isBusy else { return }
        resumes = false
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
        try? AVAudioSession.sharedInstance().setActive(true)
        prepareCommands()
        player.playImmediately(atRate: rate)
        isPlaying = true
        updateNowPlaying()
    }
    func pause() { player.pause(); isPlaying = false; resumes = false; updateNowPlaying() }
    /// Something else needs the sound. The controls on the lock screen go away, because they would only disturb it.
    func makeRoom() { pause(); MPNowPlayingInfoCenter.default().nowPlayingInfo = nil }
    func seek(to seconds: Double) {
        let target = max(0, duration > 0 ? min(seconds, duration) : seconds)
        currentTime = target
        player.seek(to: CMTime(seconds: target, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
        updateNowPlaying()
    }
    func skip(_ seconds: Double) { seek(to: currentTime + seconds) }
    /// To the next or previous recording, or 15 seconds on or back in one that stands alone.
    func step(isForward: Bool) {
        guard let sourceID, onStep?(sourceID, isForward) != true else { return }
        skip(isForward ? 15 : -15)
    }
    func stop() {
        player.pause()
        player.replaceCurrentItem(with: nil)
        statusObserver = nil
        sourceID = nil
        isPlaying = false
        isLoading = false
        resumes = false
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    }

    private func tick(_ seconds: Double) {
        guard seconds.isFinite else { return }
        currentTime = seconds
        if isPlaying, let sourceID { onTick?(sourceID, seconds, duration) }
        if duration == 0, let total = player.currentItem?.duration.seconds, total.isFinite { duration = total; updateNowPlaying() }
    }

    private func updateNowPlaying() {
        guard sourceID != nil else { return }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = [
            MPMediaItemPropertyTitle: title, MPMediaItemPropertyPlaybackDuration: duration,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: currentTime, MPNowPlayingInfoPropertyPlaybackRate: isPlaying ? Double(rate) : 0,
        ]
    }

    private func prepareCommands() {
        guard !commandsReady else { return }
        commandsReady = true
        let center = MPRemoteCommandCenter.shared()
        center.playCommand.addTarget { [weak self] _ in MainActor.assumeIsolated { self?.play() }; return .success }
        center.pauseCommand.addTarget { [weak self] _ in MainActor.assumeIsolated { self?.pause() }; return .success }
        // The button of a headset with a wire.
        center.togglePlayPauseCommand.addTarget { [weak self] _ in MainActor.assumeIsolated { self?.toggle() }; return .success }
        center.skipForwardCommand.preferredIntervals = [15]
        center.skipBackwardCommand.preferredIntervals = [15]
        center.skipForwardCommand.addTarget { [weak self] _ in MainActor.assumeIsolated { self?.skip(15) }; return .success }
        center.skipBackwardCommand.addTarget { [weak self] _ in MainActor.assumeIsolated { self?.skip(-15) }; return .success }
        center.nextTrackCommand.addTarget { [weak self] _ in MainActor.assumeIsolated { self?.step(isForward: true) }; return .success }
        center.previousTrackCommand.addTarget { [weak self] _ in MainActor.assumeIsolated { self?.step(isForward: false) }; return .success }
        center.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let position = (event as? MPChangePlaybackPositionCommandEvent)?.positionTime else { return .commandFailed }
            MainActor.assumeIsolated { self?.seek(to: position) }
            return .success
        }
    }
}

/// Player controls for one recording. `load` gives the address when the user first presses play.
struct AudioPlayerBar: View {
    var id: String
    var title: String
    /// Known before it is loaded.
    var length: Double
    /// Where listening goes on.
    var start: () -> Double
    var load: () async throws -> URL
    private var player = AudioPlayer.shared
    @State private var preparing = false
    @State private var scrub: Double?

    init(id: String, title: String, length: Double = 0, start: @escaping () -> Double = { 0 }, load: @escaping () async throws -> URL) {
        self.id = id
        self.title = title
        self.length = length
        self.start = start
        self.load = load
    }

    private var isCurrent: Bool { player.sourceID == id }

    var body: some View {
        VStack(spacing: 6) {
            HStack(spacing: 18) {
                Button("Back 15 seconds", systemImage: "gobackward.15") { player.skip(-15) }.disabled(!isCurrent)
                Button(isCurrent && player.isPlaying ? "Pause" : "Play", systemImage: isCurrent && player.isPlaying ? "pause.circle.fill" : "play.circle.fill", action: toggle)
                    .font(.system(size: 40))
                    .opacity(preparing || (isCurrent && player.isLoading) ? 0.3 : 1)
                    .overlay { if preparing || (isCurrent && player.isLoading) { ProgressView() } }
                Button("Forward 15 seconds", systemImage: "goforward.15") { player.skip(15) }.disabled(!isCurrent)
                Spacer()
                Menu {
                    Picker("Speed", selection: Binding(get: { player.rate }, set: { player.rate = $0 })) {
                        ForEach([0.75, 1, 1.25, 1.5, 1.75, 2] as [Float], id: \.self) { Text(verbatim: "\($0.formatted())×").tag($0) }
                    }
                } label: { Text(verbatim: "\(player.rate.formatted())×").font(.subheadline.weight(.semibold).monospacedDigit()).frame(minWidth: 44, minHeight: 44) }
                .accessibilityLabel("Playback speed")
            }
            .labelStyle(.iconOnly)
            .font(.title2)
            Slider(value: Binding(get: { scrub ?? (isCurrent ? player.currentTime : start()) }, set: { scrub = $0 }), in: 0...max(1, isCurrent && player.duration > 0 ? player.duration : length)) { editing in
                if !editing, let value = scrub { player.seek(to: value); scrub = nil }
            }
            .disabled(!isCurrent)
            .accessibilityLabel("Position")
            HStack {
                Text(verbatim: Format.duration(scrub ?? (isCurrent ? player.currentTime : start())))
                Spacer()
                if isCurrent && player.duration > 0 || length > 0 { Text(verbatim: Format.duration(isCurrent && player.duration > 0 ? player.duration : length)) }
            }
            .font(.caption.monospacedDigit())
            .foregroundStyle(Color.muted)
            if isCurrent, let error = player.error { Text(error).font(.footnote).foregroundStyle(Tone.danger.ink) }
        }
        .tint(.brand)
    }

    private func toggle() {
        if isCurrent, player.error == nil { player.toggle(); return }
        preparing = true
        Task {
            do {
                let url = try await load()
                if isCurrent { player.stop() }
                let place = start()
                player.load(url, id: id, title: title)
                if place > 3 { player.seek(to: place) }
                player.play()
            } catch { Toasts.shared.show(error) }
            preparing = false
        }
    }
}
