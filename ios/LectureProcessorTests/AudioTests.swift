import AVFoundation
import Testing
@testable import LectureProcessor

/// Needs microphone access: `xcrun simctl privacy <device> grant microphone com.lectureprocessor.ios`.
@Suite(.serialized, .enabled(if: AVAudioApplication.shared.recordPermission == .granted))
struct AudioTests {
    private func record(_ seconds: Double, whileRecording: (URL) throws -> Void = { _ in }) async throws -> URL {
        let recorder = AudioRecorder()
        let before = Set(try files())
        try await recorder.start(name: "Test")
        try await Task.sleep(for: .seconds(seconds))
        let current = try #require(Set(try files()).subtracting(before).first)
        try whileRecording(current)
        let url = try #require(recorder.finish())
        #expect(url.lastPathComponent == current.lastPathComponent)
        return url
    }
    private func files() throws -> [URL] { try FileManager.default.contentsOfDirectory(at: AudioRecorder.folder, includingPropertiesForKeys: nil) }
    private func length(_ url: URL) async throws -> Double {
        try await AVURLAsset(url: url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true]).load(.duration).seconds
    }

    @Test func recordingSurvivesASuddenStop() async throws {
        let copy = FileManager.default.temporaryDirectory.appending(path: "\(UUID().uuidString).aac")
        // The copy is what is on disk when the app is killed: the recorder never closed it.
        let url = try await record(4) { try FileManager.default.copyItem(at: $0, to: copy) }
        defer { try? FileManager.default.removeItem(at: url) }
        let partial = try await length(copy), complete = try await length(url)
        #expect(partial > 1)
        #expect(complete > 3 && complete < 6)
        #expect(MIMEType.of(url) == "audio/aac")
    }

    #if os(iOS)
    /// iOS closes the file at an interruption, so the recording goes on in another one.
    @Test func recordingGoesOnAfterACall() async throws {
        func post(_ type: AVAudioSession.InterruptionType) { NotificationCenter.default.post(name: AVAudioSession.interruptionNotification, object: nil, userInfo: [AVAudioSessionInterruptionTypeKey: type.rawValue]) }
        let recorder = AudioRecorder(), before = Set(try files())
        try await recorder.start(name: "Test")
        try await Task.sleep(for: .seconds(2))
        post(.began)
        #expect(recorder.state == .paused)
        try await Task.sleep(for: .milliseconds(300))
        post(.ended)
        #expect(recorder.state == .recording)
        try await Task.sleep(for: .seconds(2))
        #expect(recorder.elapsed > 3)
        // Paused by hand, it waits for the user.
        recorder.pause()
        post(.began)
        post(.ended)
        #expect(recorder.state == .paused)
        recorder.resume()
        try await Task.sleep(for: .seconds(1))
        let url = try #require(recorder.finish()), new = Set(try files().map(\.lastPathComponent)).subtracting(before.map(\.lastPathComponent))
        defer { try? FileManager.default.removeItem(at: url) }
        #expect(new == [url.lastPathComponent])
        #expect(try await length(url) > 4)
        #expect(!AudioRecorder.isBusy)
    }
    #endif

    /// The lock screen and the beep of the rest timer must not take the microphone away.
    @Test func nothingPlaysDuringARecording() async throws {
        let old = try await record(1)
        AudioPlayer.shared.load(old, id: "test", title: "Test")
        defer { AudioPlayer.shared.stop(); try? FileManager.default.removeItem(at: old) }
        let recorder = AudioRecorder()
        try await recorder.start(name: "Test")
        AudioPlayer.shared.play()
        WorkoutRestTimer.shared.playSound(volume: 0.1)
        #expect(!AudioPlayer.shared.isPlaying)
        try await Task.sleep(for: .seconds(2))
        #expect(recorder.state == .recording && recorder.elapsed > 1)
        recorder.discard()
        AudioPlayer.shared.play()
        #expect(AudioPlayer.shared.isPlaying)
    }

    #if os(iOS)
    @Test func aSpokenNoteGoesOnAfterAnotherAppSpoke() async throws {
        let url = try await record(3)
        defer { AudioPlayer.shared.stop(); try? FileManager.default.removeItem(at: url) }
        func post(_ type: AVAudioSession.InterruptionType, resumes: Bool = false) {
            NotificationCenter.default.post(name: AVAudioSession.interruptionNotification, object: nil, userInfo: [AVAudioSessionInterruptionTypeKey: type.rawValue, AVAudioSessionInterruptionOptionKey: resumes ? AVAudioSession.InterruptionOptions.shouldResume.rawValue : 0])
        }
        AudioPlayer.shared.load(url, id: "test", title: "Test")
        AudioPlayer.shared.play()
        post(.began)
        #expect(!AudioPlayer.shared.isPlaying)
        post(.ended, resumes: true)
        #expect(AudioPlayer.shared.isPlaying)
        AudioPlayer.shared.pause()
        post(.began)
        post(.ended, resumes: true)
        #expect(!AudioPlayer.shared.isPlaying)
    }
    #endif

    @Test func playerFinishesLoadingAndKnowsTheLength() async throws {
        let url = try await record(2)
        defer { AudioPlayer.shared.stop(); try? FileManager.default.removeItem(at: url) }
        AudioPlayer.shared.load(url, id: "test", title: "Test")
        for _ in 0..<50 where AudioPlayer.shared.isLoading { try await Task.sleep(for: .milliseconds(100)) }
        #expect(!AudioPlayer.shared.isLoading)
        #expect(AudioPlayer.shared.error == nil)
        #expect(AudioPlayer.shared.duration > 1)
        AudioPlayer.shared.play()
        try await Task.sleep(for: .seconds(1))
        #expect(AudioPlayer.shared.currentTime > 0.2)
    }

    @Test func playerReportsAFileItCannotPlay() async throws {
        let url = FileManager.default.temporaryDirectory.appending(path: "\(UUID().uuidString).mp3")
        try Data("not audio".utf8).write(to: url)
        AudioPlayer.shared.load(url, id: "broken", title: "Broken")
        for _ in 0..<50 where AudioPlayer.shared.isLoading { try await Task.sleep(for: .milliseconds(100)) }
        #expect(!AudioPlayer.shared.isLoading && AudioPlayer.shared.error != nil)
        AudioPlayer.shared.stop()
    }
}
