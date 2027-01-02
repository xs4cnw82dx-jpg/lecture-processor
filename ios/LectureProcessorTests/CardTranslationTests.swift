import Foundation
import Testing
@testable import LectureProcessor

/// Dutch texts over English cards. The texts here are made up.
@Suite(.serialized) struct CardTranslationTests {
    private let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
    private var defaults: UserDefaults { UserDefaults(suiteName: root.lastPathComponent)! }

    private func put(_ texts: [[String]: [String]]) throws {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let file = ["texts": Dictionary(uniqueKeysWithValues: texts.map { (CardTranslations.key($0.key), $0.value) })]
        try JSONEncoder().encode(file).write(to: root.appending(path: "incoming.json"))
    }
    private func shelf(_ texts: [[String]: [String]], account: String = "me") async throws -> CardTranslations {
        try put(texts)
        let shelf = CardTranslations(root: root, defaults: defaults)
        #expect(await shelf.load(account) == texts.count)
        return shelf
    }

    /// The Mac makes the same keys when it writes the file.
    @Test func keysAreTheSameAsOnTheMac() {
        #expect(CardTranslations.key(["What is a tendon? ", " A cord."]) == "4114c728866cfc67")
        #expect(CardTranslations.key(["Café?", "één", "B", ""]) == "d0e358c0776ed2cf")
    }

    @Test func dutchComesFirstAndTheChoiceIsKept() async throws {
        let shelf = try await shelf([["Cat", "An animal"]: ["Kat", "Een dier"]])
        let card = LibraryCard(["front": "Cat", "back": "An animal"]), other = LibraryCard(["front": "Cat", "back": "Another animal"])
        #expect(shelf.language == .dutch)
        #expect(shelf.shown(card).front == "Kat" && shelf.shown(card).back == "Een dier")
        // A card that was changed says what it says now.
        #expect(shelf.shown(other) == other)
        shelf.language = .english
        #expect(shelf.shown(card) == card)
        #expect(CardTranslations(root: root, defaults: defaults).language == .english)
    }

    @Test func aNewFileAddsTextsAndKeepsYourOwn() async throws {
        let first = try await shelf([["Cat", "1"]: ["Kat", "1"], ["Dog", "2"]: ["Hont", "2"]])
        try first.keep(["Hond ", "2"], for: ["Dog", "2"])
        #expect(first.dutch(["Dog", "2"]) == ["Hond", "2"])
        let second = try await shelf([["Cow", "3"]: ["Koe", "3"], ["Dog", "2"]: ["Hondd", "2"]])
        #expect(second.dutch(["Cat", "1"]) == ["Kat", "1"] && second.dutch(["Cow", "3"]) == ["Koe", "3"] && second.dutch(["Dog", "2"]) == ["Hond", "2"])
        #expect(!FileManager.default.fileExists(atPath: root.appending(path: "incoming.json").path))
        // Somebody else on this phone does not get them, and gets nothing twice.
        #expect(await second.load("me") == nil)
        #expect(await second.load("other") == 0)
        #expect(second.dutch(["Cat", "1"]) == nil)
        #expect(await second.load("") == nil)
        #expect(await second.load("me") == 0)
        #expect(second.dutch(["Dog", "2"]) == ["Hond", "2"])
    }

    @Test func aFileThatIsNotCompleteYetWaits() async throws {
        let shelf = try await shelf([["Cat", "1"]: ["Kat", "1"]]), file = root.appending(path: "incoming.json")
        try Data(#"{"texts": {"ab"#.utf8).write(to: file)
        #expect(await shelf.load("me") == 0)
        #expect(shelf.dutch(["Cat", "1"]) == ["Kat", "1"] && FileManager.default.fileExists(atPath: file.path))
        try put([["Dog", "2"]: ["Hond", "2"]])
        #expect(await shelf.load("me") == 1)
        #expect(shelf.dutch(["Dog", "2"]) == ["Hond", "2"])
    }

    /// The website garbles a front such as "Rank the systems". The file can bring the English back.
    @Test func betterEnglishIsShownAsWell() async throws {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let key = CardTranslations.key(["What is Rank the cats?", "Big, small."])
        try JSONEncoder().encode(["texts": [key: ["Zet de katten op volgorde.", "Groot, klein."]], "english": [key: ["Rank the cats.", "Big, small."]]]).write(to: root.appending(path: "incoming.json"))
        let shelf = CardTranslations(root: root, defaults: defaults), card = LibraryCard(["front": "What is Rank the cats?", "back": "Big, small."])
        #expect(await shelf.load("me") == 1)
        #expect(shelf.shown(card).front == "Zet de katten op volgorde.")
        shelf.language = .english
        #expect(shelf.shown(card).front == "Rank the cats.")
        // A file without English leaves it there.
        try put([["Cat", "1"]: ["Kat", "1"]])
        #expect(await shelf.load("me") == 1)
        #expect(shelf.shown(card).front == "Rank the cats.")
    }

    @Test func aTextWithTooFewPartsIsNotUsed() async throws {
        let source = ["Which?", "a", "b", "c", "d", "Because."], shelf = try await shelf([source: ["Welke?", "a", "b"]])
        #expect(shelf.dutch(source) == nil)
    }

    // MARK: Studying

    private static let questions: [JSONValue] = (0..<4).map { ["question": .string("Question \($0)"), "options": ["red", "green", "blue", "white"], "answer": "blue", "explanation": "Because"] }
    private static let cards: [JSONValue] = (0..<8).map { ["front": .string("Front \($0)"), "back": .string("Back \($0)")] }
    private static func texts() -> [[String]: [String]] {
        var texts: [[String]: [String]] = [:]
        for index in 0..<4 { texts[["Question \(index)", "red", "green", "blue", "white", "Because"]] = ["Vraag \(index)", "rood", "groen", "blauw", "wit", "Daarom"] }
        // Two different answers that are the same in Dutch.
        for index in 0..<8 { texts[["Front \(index)", "Back \(index)"]] = ["Voor \(index)", "Achter \(max(1, index))"] }
        return texts
    }
    private func study(_ mode: StudyRequest.Mode, _ id: String, _ shelf: CardTranslations) async -> StudySessionModel {
        let store = StudyProgressStore.shared
        store.activate()
        SessionPackLoader.keep(["study_pack_id": .string(id), "title": "Test", "content_revision": "1", "flashcards": .array(Self.cards), "test_questions": .array(Self.questions)], in: store.cache)
        let model = StudySessionModel(StudyRequest(packIDs: [id], mode: mode), translations: shelf)
        await model.load()
        return model
    }
    /// Also before a test: a run that just ended can be closed before its files are gone.
    private func clean(_ id: String) { StudyProgressStore.shared.forget(id); for mode in ["test", "flashcards", "write"] { StudyProgressStore.shared.files.remove("place-\(id)-\(mode)") } }

    /// An answer counts the same in both languages, also when the language changes halfway or the test goes on later.
    @Test func answersCountInBothLanguages() async throws {
        let shelf = try await shelf(Self.texts()), id = "test-dutch-answers"
        clean(id)
        defer { clean(id) }
        let model = await study(.test, id, shelf)
        #expect(model.hasTranslations)
        func tap(_ option: String) -> SessionQuestion? { let question = model.question(model.test.current); question.map { model.answer($0.onAccount(option)) }; return question }
        let dutch = try #require(tap("blauw"))
        #expect(dutch.text.hasPrefix("Vraag") && dutch.answer == "blauw" && dutch.explanation == "Daarom" && model.testScore == 1)
        shelf.language = .english
        let chosen = try #require(model.test.answers[dutch.id])
        #expect(model.question(dutch.id)?.onScreen(chosen) == "blue" && model.testScore == 1)
        model.nextQuestion()
        #expect(tap("green")?.text.hasPrefix("Question") == true && model.testScore == 1)
        model.savePlace()
        shelf.language = .dutch
        let again = await study(.test, id, shelf)
        #expect(again.test.answers.count == 2 && again.testScore == 1)
        #expect(again.missedQuestions.first.flatMap { again.question($0.id) }?.answer == "blauw")
    }

    @Test func typedAnswersAndChoicesAreInTheLanguageOnScreen() async throws {
        let shelf = try await shelf(Self.texts()), id = "test-dutch-writing"
        clean(id)
        defer { clean(id) }
        let write = await study(.write, id, shelf)
        write.write.draft = write.writeAnswer
        #expect(write.writeAnswer.hasPrefix("Achter"))
        write.checkWriting()
        #expect(write.write.verdict == .correct)

        let learn = await study(.learn, id, shelf)
        for _ in 0..<6 {
            let shown = learn.choices.map { learn.onScreen($0) }, card = try #require(learn.card(learn.learn.current?.id))
            // No two answers look the same, and the right one is among them.
            #expect(shown.count == 4 && Set(shown).count == 4 && shown.contains(card.back))
            #expect(learn.onScreen(learn.choiceAnswer) == card.back)
            learn.choose(learn.choiceAnswer)
            learn.continueLearning()
        }
        #expect(learn.learn.missed.isEmpty)
    }

    /// Tiles that look the same belong together in the language on screen.
    @Test func matchFollowsTheLanguage() async throws {
        let shelf = try await shelf(Self.texts()), id = "test-dutch-match"
        clean(id)
        defer { clean(id) }
        let model = await study(.match, id, shelf)
        func texts() -> Set<String> { Set(model.match.cells.map { String($0.text.prefix(4)) }) }
        #expect(texts() == ["Voor", "Acht"])
        shelf.language = .english
        model.languageChanged()
        #expect(texts() == ["Fron", "Back"])
        for cell in model.match.cells where cell.isFront { _ = model.tapMatch(cell.id); _ = model.tapMatch(cell.cardID + "-back") }
        #expect(model.match.isFinished)
    }

    /// Two cards with the same Dutch answer: either tile is right.
    @Test func theSameWordsOnTwoTiles() {
        var board = MatchBoard(cards: ["a", "b"]) { ["a": ("A", "1"), "b": ("A", "2")][$0] }
        board.reword { ["a": ("A", "x"), "b": ("A", "x")][$0] }
        #expect(board.tap("a-front") == .selected)
        if case .matched = board.tap("b-back") {} else { Issue.record("The tiles look the same") }
    }

    @Test func anEditNeedsAllPartsAndDifferentOptions() {
        var draft = CardTranslationDraft(LibraryQuestion(Self.questions[0]))
        #expect(draft.isComplete && draft.answer == 2 && draft.texts == ["Question 0", "red", "green", "blue", "white", "Because"])
        draft.texts[5] = ""
        #expect(draft.isComplete)
        draft.texts[1] = "Green "
        #expect(!draft.isComplete)
        // The second one of the two says why, and only when something changed closing asks first.
        #expect(draft.texts.indices.filter { draft.problem($0) != nil } == [2] && draft.isChanged && !CardTranslationDraft(LibraryQuestion(Self.questions[0])).isChanged)
        var card = CardTranslationDraft(LibraryCard(Self.cards[0]))
        card.texts[1] = " "
        #expect(!card.isComplete)
    }
}
