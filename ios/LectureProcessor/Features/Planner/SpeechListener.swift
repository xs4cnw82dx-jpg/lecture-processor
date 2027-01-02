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
    @ObservationIgnored private var observers: [NSObjectProtocol] = []
    /// How often the microphone changed in a row without a word in between.
    @ObservationIgnored private var changes = 0
    @ObservationIgnored private var number = 0
    /// The microphone of the engine was used. Merely asking for it makes macOS wait for an answer about access, with the app standing still.
    @ObservationIgnored private var hasTap = false
    @ObservationIgnored private var isSettled = true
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
        guard await AVAudioApplication.requestRecordPermission() else { return fail(loc("Allow microphone access in Settings to add things by voice."), code: "access") }
        let isAllowed = await withCheckedContinuation { continuation in SFSpeechRecognizer.requestAuthorization { @Sendable status in continuation.resume(returning: status == .authorized) } }
        guard isAllowed else { return fail(loc("Allow speech recognition in Settings to add things by voice."), code: "access") }
        guard state == .starting else { return }
        #if DEBUG
        if let path = UserDefaults.standard.string(forKey: "LPSpeechFile"), AppConfig.usesPreviewServer { return await play(URL(filePath: path)) }
        #endif
        AudioPlayer.shared.makeRoom()
        do {
            try SoundSession.begin(.listening)
            try listen()
            let feed = SpeechFeed { [weak self] level in Task { @MainActor [weak self] in self?.hear(level) } }
            feed.request = request
            self.feed = feed
            hasTap = true
            let input = engine.inputNode, format = input.outputFormat(forBus: 0)
            // During a call the microphone has no format, and iOS closes an app that listens anyway.
            guard format.sampleRate > 0, format.channelCount > 0 else { throw APIError(message: "") }
            input.removeTap(onBus: 0)
            input.installTap(onBus: 0, bufferSize: 1024, format: format, block: feed.block)
            engine.prepare()
            try engine.start()
        } catch { return fail((error as? APIError).map(\.message).flatMap { $0.isEmpty ? nil : $0 } ?? loc("The microphone is not available right now.")) }
        state = .listening
        failures = 0
        AudioRecorder.claim(true)
        ScreenAwake.set("speech", true)
        if isNew {
            stopObserving()
            SoundSession.onInterruption { [weak self] _ in self?.pause() }.map { observers.append($0) }
            observers.append(NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in MainActor.assumeIsolated { self?.changedMicrophone() } })
        }
    }
    /// With AirPods in or out, or another microphone on a Mac, the engine stops by itself and hears nothing more. What was said stays.
    private func changedMicrophone() {
        Task { [weak self] in
            // The new one needs a moment.
            try? await Task.sleep(for: .milliseconds(300))
            guard let self, state == .listening, !engine.isRunning else { return }
            changes += 1
            guard changes < 5 else { return fail(loc("The microphone is not available right now.")) }
            pause()
            await start()
        }
    }
    private func stopObserving() {
        observers.forEach(NotificationCenter.default.removeObserver)
        observers = []
    }

    private func listen() throws {
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: isDutch ? "nl-NL" : "en-US")), recognizer.isAvailable else { throw APIError(message: Self.noRecognition) }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.addsPunctuation = true
        request.taskHint = .dictation
        // Without these "every week" is often heard as "every weak".
        request.contextualStrings = (isDutch ? ["elke week", "iedere week", "elke maandag", "elke dag", "herhaal dit elke week", "wekelijks", "om de week", "een uur van tevoren"] : ["every week", "every single week", "every other week", "repeat every week", "repeat this every week", "every Monday", "every day", "weekly", "remind me an hour before"]) + names.prefix(80)
        // On the phone, unless its model turns out not to work.
        request.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition && failures < 2
        self.request = request
        feed?.request = request
        number += 1
        // What the one before said is finished.
        words.commit()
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
        if isOver { isSettled = true }
        if let said { words.take(said, ends: ends, from: source); waitForSilence() }
        if said?.isEmpty == false { changes = 0 }
        // The recogniser stops by itself after a while. Go on with a new one.
        guard isOver, state == .listening else { return }
        words.commit()
        failures = said?.isEmpty == false ? 0 : failures + 1
        // A silence ends it after about a minute. Stopping at once again and again means that it cannot work now.
        if failures > 4 { return fail(Self.noRecognition) }
        let wait = failures
        Task { [weak self] in
            if wait > 1 { try? await Task.sleep(for: .milliseconds(300 * wait)) }
            guard let self, state == .listening, number == source else { return }
            try? listen()
        }
    }
    private static var noRecognition: String { loc("Speech recognition is not available right now. Check that dictation is on in Settings, or try again with a connection.") }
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
        isSettled = task == nil
        halt()
        // The recogniser still gives its last sentence, a little better than before.
        words.close()
        pauses += 1
    }
    /// Waits for the last sentence after a pause. It takes a moment, and does not always come.
    func settle() async {
        let deadline = Date.now.addingTimeInterval(1.2)
        while !isSettled, state == .paused, Date.now < deadline { try? await Task.sleep(for: .milliseconds(50)) }
    }
    /// Stops for good. The text stays.
    func stop() {
        halt()
        words.commit()
        state = .idle
        silence?.cancel()
        stopObserving()
        SoundSession.end()
    }
    private func halt() {
        if hasTap {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
            hasTap = false
        }
        request?.endAudio()
        task?.finish()
        (request, task, feed) = (nil, nil, nil)
        levels = []
        AudioRecorder.claim(false)
        ScreenAwake.set("speech", false)
    }
    private func fail(_ message: String, code: String = "") {
        halt()
        stopObserving()
        state = .idle
        error = APIError(code: code, message: message)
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
            words.take(said, ends: false, from: number)
            for _ in 0..<3 { hear(.random(in: 0.2...0.95)); try? await Task.sleep(for: .milliseconds(45)) }
        }
        words.commit()
        pauses += 1
    }
    #endif
}

/// Puts the pieces from the recogniser together. Each piece replaces the one before it, until a sentence ends.
///
/// A recogniser says things more than once. When it is stopped it gives its last sentence again, and some versions of iOS
/// repeat everything since the start after each sentence. Those words are already here, so they replace what they repeat.
nonisolated struct SpeechText: Equatable {
    private struct Piece: Equatable { var text: String; var source: Int }
    private var pieces: [Piece] = []
    private var partial = ""
    private var source = 0
    /// The recogniser was stopped: what still comes is about words that were already said.
    private var isClosed = false
    var text: String {
        let all = (pieces.map(\.text) + [partial]).filter { !$0.isEmpty }.joined(separator: " ")
        // The sign of a pause only means something between two pieces.
        return all.hasSuffix("…") ? String(all.dropLast()) : all
    }

    /// `source` is the number of the recogniser.
    mutating func take(_ said: String, ends: Bool, from source: Int = 0) {
        if source != self.source { commit(); self.source = source; isClosed = false }
        if !said.isEmpty, partial.isEmpty || isClosed {
            let own = pieces.reversed().prefix { $0.source == source }.reversed().map(\.text) + (partial.isEmpty ? [] : [partial])
            // The longest one goes first, but only counts when it fits best: a short sentence before it is not part of what comes again.
            let fits = stride(from: own.count, through: 1, by: -1).map { (count: $0, score: Self.likeness(said, own.suffix($0).joined(separator: " "))) }
            if let score = fits.map(\.score).max(), score >= 0.7, let count = fits.first(where: { $0.score == score })?.count {
                pieces.removeLast(count - (partial.isEmpty ? 0 : 1))
                partial = ""
            } else if isClosed {
                // Only the last words again.
                if Self.isEnd(said, of: own.joined(separator: " ")) { return }
                if Self.words(partial).count <= Self.words(said).count { partial = "" } else { commit() }
            }
        } else if !partial.isEmpty, isRestart(said) { commit() }
        if !said.isEmpty { partial = said }
        if ends { commit() }
    }
    /// After a silence some versions of iOS begin again with an empty text. What was there stays.
    private func isRestart(_ said: String) -> Bool {
        guard said.count + 12 < partial.count else { return false }
        // Nobody takes back a whole sentence: one word after many is the start of the next one, also when it is the same word.
        return said.isEmpty || !partial.lowercased().hasPrefix(said.lowercased().prefix(8)) || Self.words(said).count <= 2 && Self.words(partial).count >= 5
    }
    mutating func commit() {
        guard !partial.isEmpty else { return }
        // A pause is not the end of a sentence. `PlannerReader` decides from the words whether something new begins.
        if let last = partial.last, last.isLetter || last.isNumber { partial += "…" }
        pieces.append(Piece(text: partial, source: source))
        partial = ""
    }
    mutating func close() { isClosed = true }

    private static let numbers = ["one": "1", "two": "2", "three": "3", "four": "4", "five": "5", "six": "6", "seven": "7", "eight": "8", "nine": "9", "ten": "10", "eleven": "11", "twelve": "12", "een": "1", "één": "1", "twee": "2", "drie": "3", "vier": "4", "vijf": "5", "zes": "6", "zeven": "7", "acht": "8", "negen": "9", "tien": "10", "elf": "11", "twaalf": "12"]
    private static func words(_ text: String) -> [String] { text.lowercased().replacing("’", with: "'").split { !$0.isLetter && !$0.isNumber && $0 != "'" }.map { numbers[String($0)] ?? String($0) } }
    /// What makes two sentences with the same words different things: the day and the time.
    private static func moments(_ words: some Sequence<String>) -> Set<String> { Set(words.filter { $0.allSatisfy(\.isNumber) || PlannerReader.namesDay($0) }) }

    /// Whether `said` is `before` once more, perhaps corrected and with more words behind it.
    static func isAgain(_ said: String, _ before: String) -> Bool { likeness(said, before) >= 0.7 }
    /// The part of the words that is the same, from 0 to 1.
    private static func likeness(_ said: String, _ before: String) -> Double {
        let old = words(before), new = words(said)
        guard !old.isEmpty, !new.isEmpty else { return 0 }
        let start = Array(new.prefix(old.count + 2)), found = same(old, start)
        guard moments(old).isSubset(of: moments(start)) else { return 0 }
        return Double(found.count) / Double(max(old.count, found.end))
    }
    private static func isEnd(_ said: String, of before: String) -> Bool {
        let new = words(said), end = Array(words(before).suffix(new.count + 1))
        return !new.isEmpty && same(new, end).count * 10 >= new.count * 8
    }
    /// How many words two sentences have in common, in the same order, and how far into the second one they go.
    private static func same(_ first: [String], _ second: [String]) -> (count: Int, end: Int) {
        var row = [Int](repeating: 0, count: second.count + 1)
        for word in first {
            var diagonal = 0
            for index in second.indices {
                let above = row[index + 1]
                row[index + 1] = word == second[index] ? diagonal + 1 : max(above, row[index])
                diagonal = above
            }
        }
        let count = row.last ?? 0
        return (count, row.firstIndex(of: count) ?? 0)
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
