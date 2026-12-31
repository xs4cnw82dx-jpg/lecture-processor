import Foundation
import Testing
@testable import LectureProcessor

struct VoiceShelfTests {
    private func shelf(_ account: String = "test") -> (VoiceShelf, URL) {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString), shelf = VoiceShelf(root: root)
        shelf.load(account)
        return (shelf, root)
    }
    /// Puts a manifest with audio in the folder where notes arrive.
    private func deliver(_ shelf: VoiceShelf, _ notes: [(id: String, folder: String?, order: Int)], missing: String? = nil) throws {
        let audio = shelf.incoming.appending(path: "audio")
        try FileManager.default.createDirectory(at: audio, withIntermediateDirectories: true)
        for note in notes where note.id != missing { try Data("sound".utf8).write(to: audio.appending(path: note.id + ".m4a")) }
        let value: JSONValue = ["folders": [["id": "years", "name": "Physiotherapy"], ["id": "b1", "name": "Block 1.1", "parent_id": "years"]],
                                "notes": .array(notes.map { ["id": .string($0.id), "title": .string("Note " + $0.id), "about": "About it", "file": .string($0.id + ".m4a"), "seconds": 600, "order": JSONValue($0.order), "folder_id": $0.folder.map { .string($0) } ?? .null,
                                                             "paragraphs": [[[0, "First."], [2.5, "Second."]], [[5, "Third."]]]] })]
        try JSONEncoder().encode(value).write(to: shelf.incoming.appending(path: "manifest.json"))
    }

    @Test func theButtonOfAFolderPausesAndGoesOn() async throws {
        let (shelf, root) = shelf()
        defer { AudioPlayer.shared.stop(); try? FileManager.default.removeItem(at: root) }
        try deliver(shelf, [("a", "b1", 1), ("b", "b1", 2)])
        #expect(await shelf.takeIncoming() == 2)
        #expect(shelf.upNext(in: "b1")?.id == "a")
        // The second note was chosen by hand: then the button is about that one.
        let first = try #require(shelf.note("a")), second = try #require(shelf.note("b"))
        shelf.toggle(second)
        #expect(shelf.upNext(in: "b1")?.id == "b" && shelf.isPlaying(second) && !shelf.isPlaying(first))
        shelf.toggle(try #require(shelf.upNext(in: "b1")))
        #expect(!AudioPlayer.shared.isPlaying && shelf.upNext(in: "b1")?.id == "b")
    }

    /// In its last words a note is as good as heard, so it starts again from the beginning.
    @Test func goesOnWhereItStopped() async throws {
        let (shelf, root) = shelf()
        defer { try? FileManager.default.removeItem(at: root) }
        try deliver(shelf, [("a", "b1", 1)])
        #expect(await shelf.takeIncoming() == 1)
        func start(after time: Double) -> Double? { shelf.remember("listen-a", time, 600); return shelf.note("a")?.start }
        #expect(start(after: 2) == 0 && start(after: 120) == 120 && start(after: 595) == 0)
        #expect(shelf.note("a")?.isDone == true)
        // A better version goes on at about the same place.
        shelf.setDone("a", false)
        #expect(start(after: 300) == 300)
        try deliver(shelf, [("a", "b1", 1)])
        #expect(await shelf.takeIncoming() == 1)
        #expect(shelf.note("a")?.position == 300 && shelf.note("a")?.isDone == false)
    }

    @Test func takesNotesOverWithTheirFolders() async throws {
        let (shelf, root) = shelf()
        defer { try? FileManager.default.removeItem(at: root) }
        try deliver(shelf, [("b", "b1", 2), ("a", "b1", 1), ("loose", nil, 0)])
        #expect(await shelf.takeIncoming() == 3)
        #expect(shelf.folders(in: nil).map(\.name) == ["Physiotherapy"] && shelf.folders(in: "years").map(\.name) == ["Block 1.1"])
        #expect(shelf.notes(in: "b1").map(\.id) == ["a", "b"] && shelf.notes(in: nil).map(\.id) == ["loose"])
        #expect(shelf.summary("years", voiceNotes: []) == (2, 1200, 2))
        let note = try #require(shelf.note("a"))
        #expect(FileManager.default.fileExists(atPath: shelf.audio(note).path) && !FileManager.default.fileExists(atPath: shelf.incoming.path))
        let text = shelf.text(note)
        #expect(text.plain == "First. Second.\n\nThird.")
        #expect(text.place(at: 0).map { [$0.paragraph, $0.sentence] } == [0, 0] && text.place(at: 3).map { [$0.paragraph, $0.sentence] } == [0, 1] && text.place(at: 99).map { [$0.paragraph, $0.sentence] } == [1, 0])
        // It is there after a restart, and not for another account.
        let again = VoiceShelf(root: root)
        again.load("test")
        #expect(again.notes(in: "b1").count == 2)
        again.load("other")
        #expect(again.notes.isEmpty && again.folders.isEmpty)
    }

    /// The cable can be pulled out halfway. Then nothing is lost and it waits for the rest.
    @Test func waitsUntilEveryFileIsThere() async throws {
        let (shelf, root) = shelf()
        defer { try? FileManager.default.removeItem(at: root) }
        try deliver(shelf, [("a", nil, 1), ("b", nil, 2)], missing: "b")
        #expect(await shelf.takeIncoming() == 0 && shelf.notes.isEmpty)
        try Data("sound".utf8).write(to: shelf.incoming.appending(path: "audio/b.m4a"))
        #expect(await shelf.takeIncoming() == 2 && shelf.notes.count == 2)
    }

    @Test func aPlayerCanBeReset() async throws {
        let (shelf, root) = shelf()
        defer { try? FileManager.default.removeItem(at: root) }
        try deliver(shelf, [("a", "b1", 1), ("b", "b1", 2), ("c", nil, 3)])
        await shelf.takeIncoming()
        shelf.remember(VoiceShelf.playerPrefix + "a", 240, 600)
        shelf.setDone("b", true); shelf.setDone("c", true)
        #expect(shelf.note("a")?.position == 240 && shelf.hasStarted(in: "years") && shelf.summary("years", voiceNotes: []).left == 1)
        shelf.reset(shelf.ids(inside: "years"))
        #expect(shelf.notes(in: "b1").allSatisfy { !shelf.isStarted($0) && $0.position == 0 } && !shelf.hasStarted(in: "years"))
        #expect(shelf.note("c")?.isDone == true)
        // It is still reset after a restart.
        let again = VoiceShelf(root: root)
        again.load("test")
        #expect(again.summary("years", voiceNotes: []).left == 2)
    }

    /// The packs were added first and the recordings came later. The note still opens its pack, also after a restart in between.
    @Test func aNoteFindsThePackThatWasThereFirst() async throws {
        let (shelf, root) = shelf()
        defer { try? FileManager.default.removeItem(at: root) }
        shelf.link("a", packID: "pack-1")
        #expect(shelf.notes.isEmpty)
        let again = VoiceShelf(root: root)
        again.load("test")
        try deliver(again, [("a", "b1", 1), ("b", "b1", 2)])
        #expect(await again.takeIncoming() == 2)
        #expect(again.note("a")?.packID == "pack-1" && again.note("b")?.packID == nil)
        again.link("b", packID: "pack-2")
        #expect(again.note("b")?.packID == "pack-2")
    }

    /// A better version of a note keeps what was heard, its pack and the folder the user chose.
    @Test func aNewVersionKeepsItsPlace() async throws {
        let (shelf, root) = shelf()
        defer { try? FileManager.default.removeItem(at: root) }
        try deliver(shelf, [("a", "b1", 1)])
        await shelf.takeIncoming()
        let own = shelf.addFolder("Exam", in: nil)
        shelf.move(["a"], to: own.id)
        shelf.setDone("a", true)
        shelf.link("a", packID: "pack")
        shelf.rename("b1", "First block")
        try deliver(shelf, [("a", "b1", 1)])
        await shelf.takeIncoming()
        #expect(shelf.notes.count == 1 && shelf.place(of: "a") == own.id && shelf.note("a")?.isDone == true && shelf.note("a")?.packID == "pack" && shelf.folder("b1")?.name == "First block")
    }

    @Test func foldersCanBeMovedAndDeleted() {
        let (shelf, root) = shelf()
        defer { try? FileManager.default.removeItem(at: root) }
        let top = shelf.addFolder(" Study ", in: nil), block = shelf.addFolder("Block", in: top.id), deep = shelf.addFolder("Deep", in: block.id)
        shelf.move(["note"], to: block.id)
        #expect(shelf.outline.map(\.depth) == [0, 1, 2] && shelf.tree(top.id).count == 3 && top.name == "Study")
        // Not into itself or into something below it.
        shelf.moveFolder(top.id, to: deep.id)
        #expect(shelf.folder(top.id)?.parentID == nil)
        // What is in it moves up.
        shelf.deleteFolder(block.id)
        #expect(shelf.place(of: "note") == top.id && shelf.folder(deep.id)?.parentID == top.id)
        shelf.deleteFolder(top.id)
        #expect(shelf.place(of: "note") == nil && shelf.folders(in: nil).map(\.id) == [deep.id])
    }

    @Test func listeningGoesOnWhereItStopped() async throws {
        let (shelf, root) = shelf()
        defer { try? FileManager.default.removeItem(at: root) }
        try deliver(shelf, [("a", "b1", 1), ("b", "b1", 2)])
        await shelf.takeIncoming()
        shelf.remember("listen-a", 120, 600)
        #expect(shelf.note("a")?.position == 120 && shelf.note("a")?.isDone == false && shelf.first(in: "b1")?.id == "a")
        shelf.remember("voice-a", 300, 600)
        #expect(shelf.note("a")?.position == 120)
        shelf.remember("listen-a", 592, 600)
        #expect(shelf.note("a")?.isDone == true && shelf.first(in: "b1")?.id == "b" && shelf.next(after: shelf.note("a")!)?.id == "b" && shelf.next(after: shelf.note("b")!) == nil)
    }

    /// Words in any order. A sentence with all of them goes before a paragraph in which they are spread.
    @Test func findsWhatIsSaid() {
        let text = ListenText(paragraphs: [[.init(start: 0, text: "Load makes a tendon stronger."), .init(start: 4, text: "It takes months.")], [.init(start: 9, text: "A muscle adapts in weeks, a tendon in months.")]])
        #expect(text.find("months tendon")?.start == 9 && text.find("stronger MONTHS")?.start == 0 && text.find("takes")?.start == 4)
        #expect(text.find("tendon bone") == nil && ListenText().find("tendon") == nil)
    }

    @Test func findsNotesByWhatIsSaid() async throws {
        let (shelf, root) = shelf()
        defer { try? FileManager.default.removeItem(at: root) }
        try deliver(shelf, [("a", "b1", 1), ("b", nil, 2)])
        await shelf.takeIncoming()
        #expect(await shelf.find("second").mapValues(\.start) == ["a": 2.5, "b": 2.5])
        #expect(await shelf.find("fourth").isEmpty)
        // Gone from the list is gone from the search.
        shelf.delete(try #require(shelf.note("a")))
        #expect(await shelf.find("third").mapValues(\.start) == ["b": 5])
    }

    /// Looking something up does not lose the place where listening stopped, until somebody goes on listening from there.
    @Test func lookingUpASentenceKeepsThePlace() async throws {
        let (shelf, root) = shelf()
        defer { AudioPlayer.shared.stop(); try? FileManager.default.removeItem(at: root) }
        try deliver(shelf, [("a", "b1", 1)])
        await shelf.takeIncoming()
        shelf.remember("listen-a", 400, 600)
        shelf.play(try #require(shelf.note("a")), from: 100)
        shelf.remember("listen-a", 130, 600)
        #expect(shelf.note("a")?.position == 400)
        shelf.remember("listen-a", 161, 600)
        #expect(shelf.note("a")?.position == 161)
        // Only the last sentence was looked up: that is not the whole note.
        shelf.play(try #require(shelf.note("a")), from: 580)
        shelf.remember("listen-a", 595, 600)
        shelf.ended("listen-a")
        #expect(shelf.note("a")?.position == 161 && shelf.note("a")?.isDone == false)
    }

    /// Two presses on a headset is the next note of the folder, three the one before. Other recordings have no neighbours.
    @Test func aHeadsetGoesToTheNextNote() async throws {
        let (shelf, root) = shelf()
        defer { AudioPlayer.shared.stop(); try? FileManager.default.removeItem(at: root) }
        try deliver(shelf, [("a", "b1", 1), ("b", "b1", 2), ("c", nil, 3)])
        await shelf.takeIncoming()
        shelf.remember("listen-a", 120, 600)
        shelf.play(try #require(shelf.note("b")))
        AudioPlayer.shared.step(isForward: false)
        #expect(shelf.isPlaying(try #require(shelf.note("a"))))
        AudioPlayer.shared.step(isForward: true)
        #expect(shelf.isPlaying(try #require(shelf.note("b"))))
        // The last one of the folder stays.
        AudioPlayer.shared.step(isForward: true)
        #expect(shelf.isPlaying(try #require(shelf.note("b"))))
        #expect(!shelf.step(from: "voice-a", isForward: true))
    }

    @Test func refusesPacksThatDoNotFit() {
        let good: JSONValue = ["folders": [["id": "f", "name": "Block"]], "packs": [["id": "p", "title": "Pain", "folder_id": "f", "flashcards": [["front": "a", "back": "b"]], "test_questions": []]]]
        #expect(StudyPackImport.isUsable(good))
        for pack in [["id": "p", "title": "Pain", "folder_id": "x", "flashcards": [["front": "a", "back": "b"]]], ["id": "p", "title": "Pain", "folder_id": "f"], ["id": "", "title": "Pain", "flashcards": [["front": "a", "back": "b"]]]] as [JSONValue] {
            var bad = good
            bad["packs"] = [pack]
            #expect(!StudyPackImport.isUsable(bad))
        }
    }
}
