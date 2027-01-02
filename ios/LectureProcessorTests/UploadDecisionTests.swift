import Foundation
import Testing
@testable import LectureProcessor

/// Every upload that arrives costs credits, and the server cannot see that two of them are the same.
struct UploadDecisionTests {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private func fate(isSending: Bool = false, answer: UploadAnswer? = nil, job: String? = nil, made: String? = nil, asked: Bool = true, ended seconds: TimeInterval? = 600) -> UploadFate {
        .of(isSending: isSending, answer: answer, job: job, made: made, asked: asked, ended: seconds.map { now.addingTimeInterval(-$0) }, now: now)
    }
    private func answer(_ status: Int, _ body: String = "", wasSent: Bool = true, ago seconds: TimeInterval = 600) -> UploadAnswer {
        UploadAnswer(status: status, body: Data(body.utf8), wasSent: wasSent, date: now.addingTimeInterval(-seconds))
    }

    /// The system still sends it, so what the server knows does not count yet.
    @Test func waitsWhileItIsOnItsWay() {
        #expect(fate(isSending: true) == .sending && fate(isSending: true, asked: false) == .sending)
        #expect(fate(asked: false) == .unknown)
        // The last byte went out a moment ago: the server can still be reading it.
        #expect(fate(ended: 20) == .tooSoon && fate(answer: answer(0, ago: 5)) == .tooSoon)
    }

    @Test func findsWhatArrived() {
        #expect(fate(job: "j") == .job("j") && fate(made: "p") == .made("p"))
        // An answer that came in while the app was closed is certain, also without a connection now.
        #expect(fate(answer: answer(202, #"{"job_id":"k"}"#), job: "j", asked: false) == .job("k"))
        // A proxy that gives up says nothing about the server behind it.
        #expect(fate(answer: answer(502), made: "p") == .made("p"))
    }

    /// Only an upload that cannot have arrived may go out again by itself.
    @Test func sendsAgainOnlyWhatCannotHaveArrived() {
        #expect(fate() == .gone && fate(answer: answer(504)) == .gone && fate(answer: answer(0)) == .gone)
        #expect(fate(answer: answer(0, wasSent: false)) == .cutOff && fate(answer: answer(401)) == .cutOff)
        guard case .refused(let refusal) = fate(answer: answer(402, #"{"error":"No credits","error_code":"insufficient_credits"}"#)) else { Issue.record("Not refused"); return }
        #expect(refusal.error.needsCredits && refusal.error.message == "No credits")
    }

    @Test func knowsWhichFailuresAreUncertain() {
        func isUncertain(_ status: Int = 0, _ code: String = "", sent: Bool) -> Bool { UploadFate.isUncertain(APIError(status: status, code: code, message: ""), wasSent: sent) }
        #expect(isUncertain(0, "offline", sent: true) && !isUncertain(0, "offline", sent: false))
        #expect(isUncertain(502, sent: false) && isUncertain(504, sent: false))
        #expect(!isUncertain(402, sent: true) && !isUncertain(429, sent: true) && !isUncertain(500, sent: true) && !isUncertain(0, "cancelled", sent: true))
    }

    @Test func anAnswerWaitsForTheNextStart() {
        let name = "test/\(UUID().uuidString)"
        defer { UploadSession.forgetAnswer(to: name) }
        #expect(UploadSession.answer(to: name) == nil)
        let late = UploadAnswer(status: 202, body: Data(#"{"job_id":"x"}"#.utf8))
        UploadSession.keep(late, to: name)
        #expect(UploadSession.answer(to: name)?.jobID == "x")
        UploadSession.forgetAnswer(to: name)
        #expect(UploadSession.answer(to: name) == nil)
    }

    // MARK: Voice notes

    private func recording(_ state: VoiceRecording.State) -> VoiceRecording { VoiceRecording(file: "a.aac", title: "A", state: state) }

    @Test func aVoiceNoteIsCheckedBeforeItGoesOutAgain() {
        var item = recording(.uploading)
        // Cut off halfway: nothing arrived, so it waits for a connection.
        #expect(!item.fail(.offline, wasSent: false, now: 100) && item.state == .waiting && item.retryAt == 130)
        item = recording(.uploading)
        #expect(!item.fail(.offline, wasSent: true, now: 100) && item.state == .checking && item.endedAt == 100 && item.error.isEmpty)
        item = recording(.uploading)
        // The queue goes on with the next one.
        #expect(item.fail(APIError(status: 502, message: "Bad gateway"), wasSent: true, now: 100) && item.state == .checking)
        item = recording(.uploading)
        #expect(!item.fail(APIError(status: 402, message: "No"), wasSent: true, now: 100) && item.state == .waiting && item.needsCredits)
        item = recording(.uploading)
        #expect(!item.fail(APIError(status: 429, message: "Busy", retryAfter: 60), wasSent: true, now: 100) && item.state == .waiting && item.retryAt == 160)
        // A step after the upload stays what it was.
        item = recording(.transcribing)
        #expect(!item.fail(.offline, wasSent: true, now: 100) && item.state == .transcribing)
    }

    @Test func aLostVoiceNoteIsNeverSentWithoutAsking() {
        func settled(_ fate: UploadFate) -> VoiceRecording { var item = recording(.checking); item.settle(fate, title: { "Note " + $0 }, now: 100); return item }
        #expect(settled(.job("j")).state == .transcribing && settled(.job("j")).jobID == "j")
        #expect(settled(.made("p")).state == .failed && settled(.made("p")).possiblePackID == "p" && settled(.made("p")).error.contains("Note p"))
        for fate in [UploadFate.sending, .tooSoon, .unknown] { #expect(settled(fate).state == .checking && settled(fate).retryAt == 115) }
        #expect(settled(.cutOff).state == .waiting)
        #expect(settled(.gone).state == .failed && !settled(.gone).error.isEmpty)
        #expect(settled(.refused(UploadAnswer(status: 400, body: Data(#"{"error":"Invalid audio file"}"#.utf8)))).state == .failed)
    }

    /// A list that was written by the version before this one.
    @Test func readsTheQueueOfAnEarlierVersion() throws {
        let old = #"[{"id":"1","file":"Voice note 2026-12-31 10.00.00.aac","title":"A","createdAt":1,"seconds":2,"bytes":3,"state":"uploading","jobID":"","packID":"","added":false,"error":"","needsCredits":false,"attempts":0,"uploadStartedAt":4,"retryAt":0,"possiblePackID":""}]"#
        let list = try JSONDecoder().decode([VoiceRecording].self, from: Data(old.utf8))
        #expect(list.first?.state == .uploading && list.first?.endedAt == nil)
        let run = try JSONDecoder().decode(ToolRun.Saved.self, from: Data(#"{"jobID":"j","source":"s","output":"","draft":"","startedAt":5}"#.utf8))
        #expect(run.jobID == "j" && run.isUploading == nil)
        let draft = try JSONDecoder().decode(CreateDraft.self, from: Data(#"{"title":" Pain  week 1 ","address":"","tools":{"flashcards":true,"questions":true,"flashcardAmount":"20","questionAmount":"10"},"extras":[],"slides":{"name":"a.pdf","path":"x/a.pdf","isRecording":false,"size":1}}"#.utf8))
        #expect(draft.kind == .slidesOnly && draft.sentTitle == "Pain week 1")
        // The kept form of a batch is not one of a lecture.
        #expect((try? JSONDecoder().decode(CreateDraft.self, from: JSONEncoder().encode(BatchDraft(title: "B")))) == nil)
    }

    /// When it cannot be read, nothing counts as new: that would send and pay every recording again.
    @Test func anUnreadableQueueIsKept() throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString), account = root.appending(path: "me"), file = account.appending(path: "voice-recordings.json")
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: account, withIntermediateDirectories: true)
        #expect(ToolsStorage.list(of: VoiceRecording.self, from: file).isEmpty)
        // From another version: it does not fit, but it does say which files it has.
        try Data(#"[{"file":"Voice note 1.aac"}]"#.utf8).write(to: file)
        #expect(ToolsStorage.list(of: VoiceRecording.self, from: file).isEmpty)
        try Data("[]".utf8).write(to: file)
        #expect(VoiceNoteStore.listedFiles(in: root) == ["Voice note 1.aac"])
        try Data("{broken".utf8).write(to: file)
        #expect(VoiceNoteStore.listedFiles(in: root) == nil)
    }

    /// Archived or deleted while the list was on its way.
    @Test func anOldAnswerDoesNotUndoAChange() {
        func note(_ id: String, archived: Bool = false) -> VoiceNote { VoiceNote(["study_pack_id": .string(id), "title": .string(id), "archived": .bool(archived)]) }
        let shown = VoiceNoteStore.taking([note("a"), note("b"), note("c")], over: [note("a", archived: true), note("c", archived: true)]) { ["a", "b"].contains($0) }
        #expect(shown.map(\.id) == ["a", "c"] && shown.map(\.archived) == [true, false])
    }

    @Test func theNewestHighlightsAreSentLast() async throws {
        let saver = NewestSaver<Int>()
        var sent: [Int] = [], later: Task<Void, Error>?
        try await saver.save(1, for: "a") { value in
            if value == 1 {
                // Two more while the first one is on its way.
                later = Task { try await saver.save(2, for: "a") { _ in Issue.record("Sent at the same time") }; try await saver.save(3, for: "a") { _ in Issue.record("Sent at the same time") } }
                try await later?.value
            }
            sent.append(value)
        }
        #expect(sent == [1, 3] && !saver.isBusy("a"))
        await #expect(throws: APIError.self) { try await saver.save(4, for: "a") { _ in throw APIError.offline } }
        #expect(!saver.isBusy("a"))
    }
}

struct ToolRunTests {
    /// The website keeps a result for half an hour, and iOS stops the app when somebody leaves it.
    @Test func remindsOfAResultAfterLeaving() {
        #expect(ToolRun.reminders(for: .working("Transcribing"), isInFront: false) == [300, 1200])
        #expect(ToolRun.reminders(for: .uploading(0.4), isInFront: false) == [300, 1200, 2400])
        #expect(ToolRun.reminders(for: .working("Transcribing"), isInFront: true).isEmpty)
        for phase in [ToolRun.Phase.idle, .done, .failed("No")] { #expect(ToolRun.reminders(for: phase, isInFront: false).isEmpty) }
    }

    @Test func aFinishedVoiceNoteOpensTheNote() {
        var job = RuntimeJob(id: "j", mode: "voice-note", title: "A")
        #expect(JobCenter.link(of: job) == ["job": "j"])
        job.packID = "p"
        #expect(JobCenter.link(of: job)["voice"] == "p")
        job.mode = "lecture-notes"
        #expect(JobCenter.link(of: job) == ["pack": "p"])
    }

    @Test func fiveImagesFit() { #expect([0, 3, 5, 6].map(ReaderModel.room) == [5, 2, 0, 0]) }
}

struct RecordingFileTests {
    private func folder() throws -> URL {
        let url = URL.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    /// The parts of a recording with a call in between stand behind each other.
    @Test func partsBecomeOneFile() throws {
        let folder = try folder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let parts = ["a", "b", "c"].map { folder.appending(path: $0) }
        for part in parts { try Data(part.lastPathComponent.utf8).write(to: part) }
        let whole = try #require(AudioRecorder.join(parts))
        #expect(try String(contentsOf: whole, encoding: .utf8) == "abc" && FileManager.default.contentsOfDirectory(atPath: folder.path) == ["a"])
    }

    @Test func anInterruptedRecordingIsFoundAgain() throws {
        let folder = try folder(), defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
        defer { try? FileManager.default.removeItem(at: folder) }
        let files = ["Les 1.aac", "Les 1 (2).aac", "Les 1 (3).aac"].map { folder.appending(path: $0) }
        #expect(InterruptedRecording.files(in: folder, from: defaults).isEmpty)
        InterruptedRecording.keep(files, in: defaults)
        try Data("x".utf8).write(to: files[0]); try Data("y".utf8).write(to: files[1]); try Data().write(to: files[2])
        #expect(InterruptedRecording.files(in: folder, from: defaults).map(\.lastPathComponent) == ["Les 1.aac", "Les 1 (2).aac"])
        InterruptedRecording.forget(in: defaults)
        #expect(InterruptedRecording.files(in: folder, from: defaults).isEmpty)
    }

    /// Half a copy of a large recording would keep the last free space.
    @Test func aFailedUploadLeavesNoCopy() async throws {
        let folder = try folder(), good = folder.appending(path: "a.aac"), sound = Data(UUID().uuidString.utf8)
        defer { try? FileManager.default.removeItem(at: folder) }
        // Other tests make uploads at the same time.
        func copies() throws -> [URL] {
            try FileManager.default.contentsOfDirectory(at: .temporaryDirectory, includingPropertiesForKeys: nil).filter { $0.lastPathComponent.hasPrefix("upload-") && (try? Data(contentsOf: $0))?.range(of: sound) != nil }
        }
        try sound.write(to: good)
        await #expect(throws: (any Error).self) { try await MultipartBody.write(fields: [], files: [UploadFile(field: "audio", url: good), UploadFile(field: "pdf", url: folder.appending(path: "gone.pdf"))]) }
        #expect(try copies().isEmpty)
    }

    /// Made with Python: `zipfile.ZipFile(..., 'w', ZIP_STORED)` with lecture-video.mp4 ("VIDEO") and lecture-audio.mp3 ("SOUND").
    private func archive() throws -> Data { try #require(Data(base64Encoded: "UEsDBBQAAAAAAAAAIV6cGJOLBQAAAAUAAAARAAAAbGVjdHVyZS12aWRlby5tcDRWSURFT1BLAwQUAAAAAAAAACFeNAHaDwUAAAAFAAAAEQAAAGxlY3R1cmUtYXVkaW8ubXAzU09VTkRQSwECFAMUAAAAAAAAACFenBiTiwUAAAAFAAAAEQAAAAAAAAAAAAAAgAEAAAAAbGVjdHVyZS12aWRlby5tcDRQSwECFAMUAAAAAAAAACFeNAHaDwUAAAAFAAAAEQAAAAAAAAAAAAAAgAE0AAAAbGVjdHVyZS1hdWRpby5tcDNQSwUGAAAAAAIAAgB+AAAAaAAAAAAA")) }

    @Test func takesBothFilesOutOfTheArchive() async throws {
        let folder = try folder(), zip = folder.appending(path: "a.zip"), out = folder.appending(path: "out")
        defer { try? FileManager.default.removeItem(at: folder) }
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        try archive().write(to: zip)
        let files = try await StoredArchive.extract(zip, into: out) { $0 }
        #expect(files.map(\.lastPathComponent) == ["lecture-video.mp4", "lecture-audio.mp3"])
        #expect(try files.map { try String(contentsOf: $0, encoding: .utf8) } == ["VIDEO", "SOUND"])
    }

    /// Half a video looks like a whole one in the list of downloads.
    @Test func aBrokenArchiveLeavesNothing() async throws {
        let folder = try folder(), zip = folder.appending(path: "a.zip"), out = folder.appending(path: "out")
        defer { try? FileManager.default.removeItem(at: folder) }
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        var data = try archive()
        // The second file no longer begins where the directory says.
        let second = try #require(data.range(of: Data([0x50, 0x4B, 0x03, 0x04]), in: 4..<data.count))
        data.replaceSubrange(second, with: [0, 0, 0, 0])
        try data.write(to: zip)
        await #expect(throws: (any Error).self) { try await StoredArchive.extract(zip, into: out) { $0 } }
        #expect(try FileManager.default.contentsOfDirectory(atPath: out.path).isEmpty)
    }
}

struct TranscriptLayoutTests {
    private func segment(_ start: Int, _ end: Int, _ speaker: String) -> CodingSegment { CodingSegment(["start_offset": .init(start), "end_offset": .init(end), "speaker": .string(speaker), "timestamp": "0:01"]) }

    /// The server counts an emoji as one, and a text view as two.
    @Test func offsetsSurviveAnEmoji() throws {
        let transcript = "Hi 🙂 there\nYes 👍 good", layout = TranscriptLayout(transcript: transcript, segments: [segment(0, 10, "A"), segment(11, 21, "B")])
        let shown = layout.string as NSString
        let there = try #require(layout.selection(shown.range(of: "there"))), good = try #require(layout.selection(shown.range(of: "good")))
        #expect([there.start, there.end] == [5, 10] && [good.start, good.end] == [17, 21] && good.text == "good")
        #expect(layout.ranges(start: good.start, end: good.end).map(shown.substring) == ["good"])
        // Over the heading of the next speaker: two places on screen for one passage.
        let both = try #require(layout.selection(NSUnionRange(shown.range(of: "there"), shown.range(of: "Yes"))))
        #expect([both.start, both.end] == [5, 14] && layout.ranges(start: both.start, end: both.end).map(shown.substring) == ["there", "Yes"])
        // Half an emoji counts as the whole one, and a heading alone is nothing.
        #expect(layout.selection(NSRange(location: shown.range(of: "🙂").location + 1, length: 1))?.text == "🙂")
        #expect(layout.selection(shown.range(of: "B")) == nil)
    }
}
