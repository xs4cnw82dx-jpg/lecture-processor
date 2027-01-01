import Foundation

/// The parts of a study pack that a session needs.
nonisolated struct SessionPack: Identifiable, Hashable, Sendable {
    var id: String
    var title: String
    var cards: [SessionCard]
    var questions: [SessionQuestion]
    var notes: String
    /// Changes when cards, questions or notes change. A saved position is only valid for the same content.
    var revision: String

    init(_ value: JSONValue) {
        let id = value.study_pack_id.string
        self.id = id
        title = value.title.stringOrNil ?? loc("Untitled pack")
        let showsPictures = value.pictures_enabled.bool
        cards = value.flashcards.array.enumerated().map { index, card in
            SessionCard(packID: id, index: index, front: card.front.string.trimmed, back: card.back.string.trimmed,
                        pictures: showsPictures ? card.image_ids.strings.prefix(8).filter { $0.wholeMatch(of: /[a-f0-9]{64}/) != nil } : [])
        }
        questions = value.test_questions.array.enumerated().map { index, question in
            SessionQuestion(packID: id, index: index, text: question.question.string.trimmed, options: question.options.strings.filter { !$0.trimmed.isEmpty },
                            answer: question.answer.string, explanation: question.explanation.string.trimmed)
        }
        notes = value.notes_markdown.string
        revision = value.content_revision.string
    }
}

nonisolated struct SessionCard: Identifiable, Hashable, Sendable {
    var packID: String
    var index: Int
    var front: String
    var back: String
    var pictures: [String] = []
    /// The key of its progress in the pack.
    var cardID: String { "fc_\(index)" }
    var id: String { packID + "/" + cardID }
    func picturePath(_ picture: String) -> String { "/api/study-packs/\(packID.pathEscaped)/images/\(picture)" }
}

nonisolated struct SessionQuestion: Identifiable, Hashable, Sendable {
    var packID: String
    var index: Int
    var text: String
    var options: [String]
    var answer: String
    var explanation: String
    /// The options on the account, when the question is shown in another language.
    var accountOptions: [String]?
    var cardID: String { "q_\(index)" }
    var id: String { packID + "/" + cardID }
}

enum SessionPackLoader {
    /// The last copy on this device, to start without waiting.
    static func saved(_ id: String) -> SessionPack? {
        let store = StudyProgressStore.shared
        store.activate()
        return store.cache.read("pack-" + id, as: JSONValue.self).map(SessionPack.init)
    }
    /// Fetches packs that are likely to be studied next.
    static func prepare(_ ids: [String]) async {
        let store = StudyProgressStore.shared
        store.activate()
        for id in ids.prefix(8) where !store.cache.has("pack-" + id) { _ = try? await load(id) }
    }

    /// Loads a pack, or its last copy on this device without a connection.
    static func load(_ id: String) async throws -> SessionPack {
        let store = StudyProgressStore.shared
        store.activate()
        let cache = store.cache, name = "pack-" + id
        do {
            let value = try await APIClient.shared.json("GET", "/api/study-packs/\(id.pathEscaped)")
            keep(value, in: cache)
            return SessionPack(value)
        } catch {
            let error = APIError.from(error)
            if error.status == 404 { cache.remove(name) }
            guard error.status == 0, error.code != "cancelled", let copy = cache.read(name, as: JSONValue.self) else { throw error }
            return SessionPack(copy)
        }
    }

    /// Loads several packs at the same time, in the given order. Packs that were deleted are left out.
    static func load(_ ids: [String]) async throws -> [SessionPack] {
        if ids.count == 1 { return [try await load(ids[0])] }
        var packs: [String: SessionPack] = [:], failure: APIError?
        for start in stride(from: 0, to: ids.count, by: 4) {
            await withTaskGroup(of: (String, Result<SessionPack, APIError>).self) { group in
                for id in ids[start..<min(start + 4, ids.count)] {
                    group.addTask {
                        do { return (id, .success(try await load(id))) } catch { return (id, .failure(.from(error))) }
                    }
                }
                for await (id, result) in group {
                    switch result {
                    case .success(let pack): packs[id] = pack
                    case .failure(let error): if error.status != 404 { failure = error }
                    }
                }
            }
        }
        if packs.isEmpty, let failure { throw failure }
        return ids.compactMap { packs[$0] }
    }

    /// Only what a session needs, so large transcripts do not fill the cache.
    static func keep(_ value: JSONValue, in cache: StudyFiles) {
        let id = value.study_pack_id.string
        guard !id.isEmpty else { return }
        cache.write("pack-" + id) {
            let keys = ["study_pack_id", "title", "flashcards", "test_questions", "notes_markdown", "content_revision", "pictures_enabled"]
            return JSONValue.object(value.object.filter { keys.contains($0.key) })
        }
    }
}
