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
