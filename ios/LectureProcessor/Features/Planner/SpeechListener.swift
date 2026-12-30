import AVFoundation
import Observation
import Speech

/// Live speech to text. Recognition runs on the phone when it can, so the sound does not leave it.
@Observable
final class SpeechListener {
    enum State: Equatable { case idle, starting, listening, paused }
    private(set) var state = State.idle
    private(set) var error: APIError?
    /// What was said so far.
    var text: String { words.text }
    private(set) var levels: [Double] = []
    /// Counts up when someone stops talking for a moment.
    private(set) var pauses = 0
    private(set) var isDutch = AppLanguage.current.language.languageCode?.identifier == "nl"

    private var words = SpeechText()
    @ObservationIgnored private let engine = AVAudioEngine()
    @ObservationIgnored private var request: SFSpeechAudioBufferRecognitionRequest?
    @ObservationIgnored private var task: SFSpeechRecognitionTask?
    @ObservationIgnored private var feed: SpeechFeed?
    @ObservationIgnored private var silence: Task<Void, Never>?
    @ObservationIgnored private var interruption: NSObjectProtocol?
    @ObservationIgnored private var number = 0
    /// How often recognition stopped in a row without hearing anything.
    @ObservationIgnored private var failures = 0
    /// Names that recognition should expect, such as those of lists.
    @ObservationIgnored var names: [String] = []

    func start() async {
        guard state == .idle || state == .paused else { return }
        let isNew = state == .idle
        state = .starting
        error = nil
        #if DEBUG
        if let sample = UserDefaults.standard.string(forKey: "LPSpeech"), AppConfig.usesPreviewServer { return await speak(sample) }
        #endif
        guard await AVAudioApplication.requestRecordPermission() else { return fail(loc("Allow microphone access in Settings to add things by voice.")) }
        let isAllowed = await withCheckedContinuation { continuation in SFSpeechRecognizer.requestAuthorization { @Sendable status in continuation.resume(returning: status == .authorized) } }
        guard isAllowed else { return fail(loc("Allow speech recognition in Settings to add things by voice.")) }
        guard state == .starting else { return }
        #if DEBUG
        if let path = UserDefaults.standard.string(forKey: "LPSpeechFile"), AppConfig.usesPreviewServer { return await play(URL(filePath: path)) }
        #endif
        AudioPlayer.shared.pause()
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .measurement, options: [.duckOthers, .allowBluetoothHFP])
            try session.setActive(true, options: .notifyOthersOnDeactivation)
            try listen()
            let feed = SpeechFeed { [weak self] level in Task { @MainActor [weak self] in self?.hear(level) } }
            feed.request = request
            self.feed = feed
            let input = engine.inputNode
            input.removeTap(onBus: 0)
            input.installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0), block: feed.block)
            engine.prepare()
            try engine.start()
        } catch { return fail(loc("The microphone is not available right now.")) }
        state = .listening
        failures = 0
        ScreenAwake.set("speech", true)
        if isNew {
            interruption = NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] _ in MainActor.assumeIsolated { self?.pause() } }
        }
    }

    private func listen() throws {
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: isDutch ? "nl-NL" : "en-US")), recognizer.isAvailable else { throw APIError(message: "") }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.addsPunctuation = true
        request.taskHint = .dictation
        request.contextualStrings = Array(names.prefix(80))
        // On the phone, unless its model turns out not to work.
        request.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition && failures < 2
        self.request = request
        feed?.request = request
        number += 1
        let current = number
        task = recognizer.recognitionTask(with: request) { @Sendable [weak self] result, error in
            let words = result?.bestTranscription.formattedString, ends = result?.isFinal == true || result?.speechRecognitionMetadata != nil, isOver = result?.isFinal == true || error != nil
            #if DEBUG
            if let error, UserDefaults.standard.string(forKey: "LPSpeechFile") != nil { NSLog("LPHEARD error %@", "\(error)") }
            #endif
            Task { @MainActor [weak self] in self?.take(words, ends: ends, isOver: isOver, from: current) }
        }
    }

    /// Takes over a new version of what is being said.
    private func take(_ said: String?, ends: Bool, isOver: Bool, from source: Int) {
        guard source == number, state != .idle else { return }
        #if DEBUG
        if UserDefaults.standard.string(forKey: "LPSpeechFile") != nil { NSLog("LPHEARD %@ ends=%d over=%d", said ?? "-", ends ? 1 : 0, isOver ? 1 : 0) }
        #endif
        if let said { words.take(said, ends: ends); waitForSilence() }
        // The recogniser stops by itself after a while. Go on with a new one.
        guard isOver, state == .listening else { return }
        words.commit()
        failures = said?.isEmpty == false ? 0 : failures + 1
        // A silence ends it after about a minute. Stopping at once again and again means that it cannot work now.
        if failures > 4 { return fail(loc("Speech recognition is not available right now. Check that dictation is on in Settings, or try again with a connection.")) }
        let wait = failures
        Task { [weak self] in
            if wait > 1 { try? await Task.sleep(for: .milliseconds(300 * wait)) }
            guard let self, state == .listening, number == source else { return }
            try? listen()
        }
    }
    private func waitForSilence() {
        silence?.cancel()
        silence = Task { [weak self] in
            try? await Task.sleep(for: .seconds(1.4))
            if !Task.isCancelled { self?.pauses += 1 }
        }
    }
    private func hear(_ level: Double) {
        guard state == .listening else { return }
        levels.append(level)
        if levels.count > 42 { levels.removeFirst() }
    }

    func pause() {
        guard state == .listening else { return }
        state = .paused
        halt()
        words.commit()
        pauses += 1
    }
    /// Stops for good. The text stays.
    func stop() {
        halt()
        words.commit()
        state = .idle
        silence?.cancel()
        interruption.map(NotificationCenter.default.removeObserver)
        interruption = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
    private func halt() {
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        request?.endAudio()
        task?.finish()
        (request, task, feed) = (nil, nil, nil)
        levels = []
        ScreenAwake.set("speech", false)
    }
    private func fail(_ message: String) {
        halt()
        state = .idle
        error = APIError(message: message)
    }

    func setDutch(_ value: Bool) async {
        guard value != isDutch else { return }
        let wasListening = state == .listening
        if wasListening { pause() }
        isDutch = value
        if wasListening { await start() }
    }

    #if DEBUG
    /// Gives a recording to the recogniser at the speed of someone who talks, to hear what it does with pauses.
    private func play(_ url: URL) async {
        guard let file = try? AVAudioFile(forReading: url), (try? listen()) != nil else { return fail("LPSpeechFile") }
        state = .listening
        while state == .listening, let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.processingFormat.sampleRate / 10)), (try? file.read(into: buffer)) != nil, buffer.frameLength > 0 {
            request?.append(buffer)
            try? await Task.sleep(for: .milliseconds(100))
        }
        try? await Task.sleep(for: .seconds(2))
        pause()
    }
    /// Says a sentence word by word, for tests without a microphone.
    private func speak(_ sample: String) async {
        state = .listening
        var said = ""
        for word in sample.split(separator: " ") {
            guard state == .listening else { return }
            said += (said.isEmpty ? "" : " ") + word
            words.take(said, ends: false)
            for _ in 0..<3 { hear(.random(in: 0.2...0.95)); try? await Task.sleep(for: .milliseconds(45)) }
        }
        words.commit()
        pauses += 1
    }
    #endif
}

/// Puts the pieces from the recogniser together. Each piece replaces the one before it, until a sentence ends.
nonisolated struct SpeechText: Equatable {
    private var finished = ""
    private var partial = ""
    var text: String { [finished, partial].filter { !$0.isEmpty }.joined(separator: " ") }

    mutating func take(_ said: String, ends: Bool) {
        // After a silence some versions of iOS begin again with an empty text. What was there stays.
        if said.count + 12 < partial.count, !partial.lowercased().hasPrefix(said.lowercased().prefix(8)) || said.isEmpty { commit() }
        if !said.isEmpty { partial = said }
        if ends { commit() }
    }
    mutating func commit() {
        guard !partial.isEmpty else { return }
        finished = text
        // A pause is not the end of a sentence. `PlannerReader` decides from the words whether something new begins.
        if let last = finished.last, last.isLetter || last.isNumber { finished += "…" }
        partial = ""
    }
}

/// Hands the sound from the audio thread to the recogniser.
private nonisolated final class SpeechFeed: @unchecked Sendable {
    private let lock = NSLock()
    private var current: SFSpeechAudioBufferRecognitionRequest?
    private let level: @Sendable (Double) -> Void
    var request: SFSpeechAudioBufferRecognitionRequest? {
        get { lock.withLock { current } }
        set { lock.withLock { current = newValue } }
    }
    init(level: @escaping @Sendable (Double) -> Void) { self.level = level }

    var block: AVAudioNodeTapBlock {
        { [self] buffer, _ in
            request?.append(buffer)
            guard let samples = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return }
            var sum: Float = 0
            for index in stride(from: 0, to: Int(buffer.frameLength), by: 4) { sum += samples[index] * samples[index] }
            let power = 10 * log10(max(1e-7, sum / Float(buffer.frameLength / 4)))
            level(min(1, max(0, Double(power + 52) / 42)))
        }
    }
}
