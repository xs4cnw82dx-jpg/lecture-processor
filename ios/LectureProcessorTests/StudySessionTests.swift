import Foundation
import Testing
@testable import LectureProcessor

/// What a session does between the first and the last answer. Nothing here needs the website; planned sessions are in `LibraryServerTests`.
@Suite("Study sessions", .serialized)
struct StudySessionTests {
    private var store: StudyProgressStore { .shared }
    /// Questions have "a" as the right answer.
    private func open(_ id: String, _ mode: StudyRequest.Mode, cards: Int, questions: Int) async -> StudySessionModel {
        store.activate()
        clean(id)
        let cards: [JSONValue] = (0..<cards).map { ["front": .string("Card \($0)"), "back": .string("Answer \($0)")] }
        let questions: [JSONValue] = (0..<questions).map { ["question": .string("Question \($0)"), "options": ["a", "b", "c", "d"], "answer": "a", "explanation": ""] }
        SessionPackLoader.keep(["study_pack_id": .string(id), "title": "Test", "content_revision": "1", "flashcards": .array(cards), "test_questions": .array(questions)], in: store.cache)
        let model = StudySessionModel(StudyRequest(packIDs: [id], mode: mode))
        await model.load()
        return model
    }
    private func clean(_ id: String) {
        store.releaseHeld()
        store.forget(id)
        for mode in StudyMode.allCases { store.files.remove("place-\(id)-\(mode.rawValue)") }
    }
    private func seen(_ id: String, _ item: String) -> Int { store.state(id, item)?.counters.seen ?? 0 }

    /// It used to open flashcards without any card, and say that the pack has none.
    @Test func questionsThatWentWrongInLearnComeBackAsATest() async {
        let id = "test-learn-missed", model = await open(id, .learn, cards: 1, questions: 3)
        defer { clean(id) }
        var asked = Set<String>()
        for _ in 0..<20 {
            guard case .studying = model.phase, let step = model.learn.current else { break }
            if step.task == .question {
                // Every question wrong the first time.
                model.choose(asked.insert(step.id).inserted ? "b" : "a")
                model.continueLearning()
            } else { model.continueLearning(knewIt: true) }
        }
        guard case .summary = model.phase else { Issue.record("The round did not end"); return }
        #expect(model.summary.missed.count == 3 && model.missedToRepeat.ids.count == 3)
        model.repeatMissed()
        guard case .studying = model.phase else { Issue.record("The questions do not come back"); return }
        #expect(model.mode == .test && Set(model.test.order) == asked)
    }

    @Test func cardsThatWentWrongInLearnComeBackAsFlashcards() async {
        let id = "test-learn-cards", model = await open(id, .learn, cards: 2, questions: 1)
        defer { clean(id) }
        var asked = Set<String>()
        for _ in 0..<20 {
            guard case .studying = model.phase, let step = model.learn.current else { break }
            let isFirst = asked.insert(step.id).inserted
            if step.task == .question { model.choose(isFirst ? "b" : "a"); model.continueLearning() } else { model.continueLearning(knewIt: !isFirst) }
        }
        // The button tells how many there are, and that is without the question.
        #expect(model.summary.missed.count == 3 && model.missedToRepeat.ids.count == 2)
        model.repeatMissed()
        #expect(model.mode == .flashcards && model.flashcards.order.count == 2)
    }

    /// Who sees the answer and stops has answered.
    @Test func aQuestionInLearnCountsWhenItIsAnswered() async throws {
        let id = "test-learn-question", model = await open(id, .learn, cards: 0, questions: 3)
        defer { clean(id) }
        let item = String(try #require(model.learn.current).id.dropFirst(id.count + 1))
        model.choose("a")
        store.releaseHeld()
        #expect(seen(id, item) == 1)
        model.continueLearning()
        store.releaseHeld()
        #expect(seen(id, item) == 1 && store.state(id, item)?.lastAction?.isCorrect == true)
    }

    /// Questions have no date on which they are due, so the test goes on with the cards that have. It used to say that the pack has no questions.
    @Test func onlyDueCardsDuringATest() async {
        let id = "test-only-due", model = await open(id, .test, cards: 3, questions: 3)
        defer { clean(id) }
        store.review(id, "fc_1", .retry)
        store.releaseHeld()
        #expect(model.mode == .test && model.test.order.count == 3)
        model.onlyDue = true
        model.begin(.test, fresh: true)
        guard case .studying = model.phase else { Issue.record("The session stopped"); return }
        #expect(model.mode == .flashcards && model.flashcards.order == [id + "/fc_1"])
    }
}
