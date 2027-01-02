import Foundation
import Testing
@testable import LectureProcessor

struct AssistantReaderTests {
    private func read(_ provider: AssistantProvider, _ events: [JSONValue]) throws -> AssistantTurn {
        var reader = AssistantReader(provider: provider)
        for event in events { _ = try reader.take(event) }
        return try reader.finish()
    }

    /// The next request has to contain exactly what came in, thinking included.
    @Test func keepsTheAnswerOfClaudeForTheNextRequest() throws {
        let turn = try read(.claude, [
            ["type": "message_start", "message": ["usage": ["input_tokens": 100, "cache_read_input_tokens": 900]]],
            ["type": "content_block_start", "index": 0, "content_block": ["type": "thinking", "thinking": "", "signature": ""]],
            ["type": "content_block_delta", "index": 0, "delta": ["type": "signature_delta", "signature": "abc"]],
            ["type": "content_block_stop", "index": 0],
            ["type": "content_block_start", "index": 1, "content_block": ["type": "text", "text": ""]],
            ["type": "content_block_delta", "index": 1, "delta": ["type": "text_delta", "text": "Ik kijk "]],
            ["type": "content_block_delta", "index": 1, "delta": ["type": "text_delta", "text": "even."]],
            ["type": "content_block_stop", "index": 1],
            ["type": "content_block_start", "index": 2, "content_block": ["type": "tool_use", "id": "toolu_1", "name": "get_planning", "input": [:]]],
            ["type": "content_block_delta", "index": 2, "delta": ["type": "input_json_delta", "partial_json": "{\"from\": \"2026-12-30\", "]],
            ["type": "content_block_delta", "index": 2, "delta": ["type": "input_json_delta", "partial_json": "\"to\": \"2027-01-06\"}"]],
            ["type": "content_block_stop", "index": 2],
            ["type": "message_delta", "delta": ["stop_reason": "tool_use"], "usage": ["output_tokens": 50]], ["type": "message_stop"],
        ])
        #expect(turn.end == .tools && turn.calls.map(\.name) == ["get_planning"] && turn.calls.first?.input?.to.string == "2027-01-06")
        #expect(turn.history == [["role": "assistant", "content": [
            ["type": "thinking", "thinking": "", "signature": "abc"], ["type": "text", "text": "Ik kijk even."],
            ["type": "tool_use", "id": "toolu_1", "name": "get_planning", "input": ["from": "2026-12-30", "to": "2027-01-06"]],
        ]]])
        #expect(turn.usage == AssistantUsage(input: 100, cached: 900, output: 50))
    }

    @Test func runsNoToolThatWasCutOff() throws {
        let events: [JSONValue] = [
            ["type": "content_block_start", "index": 0, "content_block": ["type": "tool_use", "id": "toolu_1", "name": "propose_changes", "input": [:]]],
            ["type": "content_block_delta", "index": 0, "delta": ["type": "input_json_delta", "partial_json": "{\"changes\": [{\"action\": \"del"]],
            ["type": "content_block_stop", "index": 0],
        ]
        let cut = try read(.claude, events + [["type": "message_delta", "delta": ["stop_reason": "max_tokens"]], ["type": "message_stop"]])
        #expect(cut.calls.isEmpty && cut.end == .tooLong)
        let refused = try read(.claude, events + [["type": "message_delta", "delta": ["stop_reason": "refusal"]], ["type": "message_stop"]])
        #expect(refused.calls.isEmpty && refused.end == .refused)
        // The connection broke before the end.
        #expect(throws: APIError.self) { try read(.claude, events) }
    }

    @Test func readsToolCallsOfOpenAI() throws {
        let call: JSONValue = ["type": "function_call", "id": "fc_1", "call_id": "call_1", "name": "search_items", "arguments": "{\"query\": \"tandarts\"}"], reasoning: JSONValue = ["type": "reasoning", "id": "rs_1", "encrypted_content": "xyz"]
        let turn = try read(.chatGPT, [["type": "response.completed", "response": ["output": [reasoning, call], "usage": ["input_tokens": 1000, "input_tokens_details": ["cached_tokens": 800], "output_tokens": 20]]]])
        #expect(turn.end == .tools && turn.history == [reasoning, call] && turn.calls.first?.input?.query.string == "tandarts")
        #expect(turn.usage == AssistantUsage(input: 200, cached: 800, output: 20))
    }
}

struct AssistantToolTests {
    private func hour(_ value: Double) -> Date { Calendar.current.startOfDay(for: .now).addingTimeInterval(value * 3600) }

    @Test func toolDescriptionsAreComplete() {
        let tools = AssistantTools.all(training: true)
        #expect(tools.count == 15 && AssistantTools.all(training: false).count == 9)
        #expect(tools.allSatisfy { !$0.name.isEmpty && !$0.description.isEmpty && $0.parameters.type.string == "object" })
        #expect(AssistantTools.changing.isSubset(of: Set(tools.map(\.name))))
    }

    @Test func findsWhatIsFree() {
        let free = AssistantTools.free(in: DateInterval(start: hour(9), end: hour(17)), busy: [DateInterval(start: hour(12), end: hour(13)), DateInterval(start: hour(8), end: hour(10)), DateInterval(start: hour(12.5), end: hour(14)), DateInterval(start: hour(20), end: hour(21))])
        #expect(free == [DateInterval(start: hour(10), end: hour(12)), DateInterval(start: hour(14), end: hour(17))])
        #expect(AssistantTools.free(in: DateInterval(start: hour(9), end: hour(10)), busy: [DateInterval(start: hour(8), end: hour(12))]).isEmpty)
    }

    @Test func readsNewItems() throws {
        let tools = AssistantTools()
        let changes = try tools.changes(["changes": [
            ["action": "create", "kind": "appointment", "title": "Overleg", "date": "2027-01-04", "time": "23:30", "duration_minutes": 60, "location": "Coffee Company"],
            ["action": "create", "kind": "task", "title": "Verslag", "date": "2027-01-05", "priority": 1, "repeat": "weekly"],
        ]])
        let first = try #require(changes[0].draft), second = try #require(changes[1].draft)
        #expect(first.kind == .event && first.minutes == 60 && first.place?.name == "Coffee Company" && Format.dayKey(first.end!) == "2027-01-05")
        #expect(second.kind == .task && !second.hasTime && second.priority == .high && second.repeats == .init(frequency: .weekly))
    }

    /// The model gets to hear what is wrong with each change, and nothing reaches the user half finished.
    @Test(arguments: [
        ["action": "create", "title": "Zonder datum", "kind": "appointment"], ["action": "create", "title": "X", "date": "morgen"], ["action": "create", "title": "X", "date": "2027-01-04", "time": "25:00"],
        ["action": "delete", "ref": "t99"], ["action": "destroy", "ref": "t1"], ["action": "create", "title": "X", "time": "10:00"],
    ] as [JSONValue]) func refusesWhatIsNotClear(_ change: JSONValue) {
        #expect(throws: APIError.self) { try AssistantTools().changes(["changes": [change]]) }
    }

    @Test func questionsNeedARightAnswer() {
        let tools = AssistantTools()
        #expect(throws: APIError.self) { try tools.pack(["title": "X", "questions": [["question": "Q", "options": ["a", "b", "c", "d"], "answer": "e"]]]) }
        #expect(throws: APIError.self) { try tools.pack(["title": "X"]) }
        #expect(throws: Never.self) { try tools.pack(["title": "X", "questions": [["question": "Q", "options": ["a", "b", "c", "d"], "answer": "b"]]]) }
    }

    @Test func findsThePlanInAPastedAnswer() {
        let answer = "Hier is je plan. Let op {dit} niet.\n```json\n{\"summary\": \"Week {vol}\", \"changes\": [{\"action\": \"create\", \"title\": \"A \\\"b\\\" }\"}]}\n```\nSucces!"
        #expect(AssistantHandoff.json(in: answer)?.summary.string == "Week {vol}")
        #expect(AssistantHandoff.json(in: "Geen plan, {alleen tekst}") == nil)
    }

    @Test func readsAPastedAnswerAndSkipsWhatIsWrong() async throws {
        let pack: JSONValue = ["title": "Hart", "flashcards": [["front": "Voor", "back": "Achter"]]]
        let answer: JSONValue = ["summary": "Twee dingen", "study_pack": pack, "changes": [["action": "create", "kind": "task", "title": "Lezen", "date": "2027-01-04"], ["action": "create", "title": "Fout", "date": "morgen"]]]
        let text = String(decoding: try JSONEncoder().encode(answer), as: UTF8.self)
        let found = try await AssistantHandoff.proposal(in: "Zo gedaan:\n```json\n\(text)\n```")
        #expect(found.summary == "Twee dingen" && found.changes.map(\.title) == ["Lezen", "Hart"] && found.leftOut == 1)
        await #expect(throws: APIError.self) { try await AssistantHandoff.proposal(in: "Alleen tekst") }
    }

    /// The clipboard still holds the job when the answer was not copied. Its examples tick off and delete real items.
    @Test func theCopiedJobIsNeverAnAnswer() async throws {
        for job in AssistantJob.all(training: true) {
            let text = await AssistantHandoff.text(job.prompt, with: job.handoff)
            #expect(AssistantHandoff.json(in: text) == nil, "\(job.id)")
            await #expect(throws: APIError.self) { try await AssistantHandoff.proposal(in: text) }
        }
        // A whole conversation: the job, and then the answer.
        let job = await AssistantHandoff.text("Plan mijn week", with: [.planning])
        let found = try await AssistantHandoff.proposal(in: job + "\n\nPrima!\n```json\n{\"summary\": \"Klaar\", \"changes\": [{\"action\": \"create\", \"title\": \"Lezen\"}]}\n```")
        #expect(found.changes.map(\.title) == ["Lezen"] && found.summary == "Klaar")
    }

    /// One slip in the text must not cost the whole answer.
    @Test(arguments: [
        "{“summary”: “Klaar”, “changes”: [{“action”: “create”, “title”: “Lezen”}]}",
        "{\u{A0}\"summary\":\u{A0}\"Klaar\", \"changes\": [{\"action\": \"create\", \"title\": \"Lezen\"}]}",
        "{\"summary\": \"Klaar\", // kort\n \"changes\": [{\"action\": \"create\", \"title\": \"Lezen\"}]}",
        "{\"summary\": \"Klaar\", \"changes\": [{\"action\": \"create\", \"title\": \"Lezen\", \"notes\": \"een\ntwee\"}]}",
        "{\"summary\": \"Klaar\", \"changes\": [{\"action\": \"create\", \"title\": \"Eerst\"}]} Verbeterd: {\"changes\": [{\"action\": \"create\", \"title\": \"Lezen\"}]}",
    ]) func readsAnAnswerWithASlip(_ text: String) async throws {
        let found = try await AssistantHandoff.proposal(in: text)
        #expect(found.changes.map(\.title) == ["Lezen"] && found.summary == "Klaar")
    }

    @Test func readsTimesAndRepeatsAsPeopleWriteThem() throws {
        #expect([ "09:00", "9:00", "9.30 uur", "09:00-10:30", "24:00", "7"].map { AssistantTools.clock($0).map { "\($0.hour):\($0.minute)" } ?? "-" } == ["9:0", "9:0", "9:30", "9:0", "24:0", "7:0"])
        #expect(["2:00 PM", "12:15 am", "12 p.m.", "9 AM", "9u30", "09:00:00"].map { AssistantTools.clock($0).map { "\($0.hour):\($0.minute)" } ?? "-" } == ["14:0", "0:15", "12:0", "9:0", "9:30", "9:0"])
        #expect(["25:00", "12:75", "straks", "", "9:5", "13 pm", "2027-01-09T14:00"].allSatisfy { AssistantTools.clock($0) == nil })
        func made(_ change: JSONValue) throws -> PlannerDraft { try #require(try AssistantTools().changes(["changes": [change]]).first?.draft) }
        let late = try made(["action": "create", "kind": "appointment", "title": "Feest", "date": "2027-01-09", "time": "20:00", "end_time": "24:00", "repeat": "Biweekly"])
        #expect(late.minutes == 240 && late.repeats == .init(frequency: .weekly, interval: 2))
        #expect(throws: APIError.self) { try made(["action": "create", "title": "X", "date": "2027-01-04", "repeat": "soms"]) }
    }

    @Test func aWrongEndDoesNotCostTheRepeat() async throws {
        let answer: JSONValue = ["summary": "S", "changes": [["action": "create", "kind": "appointment", "title": "Les", "date": "2027-01-04", "time": "09:00", "end_time": "laat", "repeat": "weekly"]]]
        let draft = try #require(try await AssistantHandoff.proposal(in: String(decoding: try JSONEncoder().encode(answer), as: UTF8.self)).changes.first?.draft)
        #expect(draft.repeats?.frequency == .weekly && draft.hasTime)
    }

    @Test func readsAnAnswerWithoutChanges() async throws {
        let found = try await AssistantHandoff.proposal(in: "Alles past goed.\n```json\n{\"summary\": \"Houd dit gewicht aan\", \"changes\": []}\n```")
        #expect(found.changes.isEmpty && found.summary == "Houd dit gewicht aan" && found.leftOut == 0)
        // A block with changes goes before one without.
        let both = try await AssistantHandoff.proposal(in: "{\"summary\": \"Niets\", \"changes\": []} {\"summary\": \"Iets\", \"changes\": [{\"action\": \"create\", \"title\": \"Lezen\"}]}")
        #expect(both.changes.map(\.title) == ["Lezen"])
    }

    @Test func aWrongDetailDoesNotCostTheWholeLine() async throws {
        let answer: JSONValue = [
            "changes": [["action": "create", "kind": "task", "title": "Lezen", "date": "2027-01-04", "list": "Bestaat niet", "repeat": "weekly"]],
            "study_pack": ["title": "Hart", "flashcards": [["front": "Voor", "back": "Achter"]], "questions": [
                ["question": "Goed", "options": ["a", "b", "c", "d"], "answer": "a", "explanation": ""], ["question": "Fout", "options": ["a", "b"], "answer": "z", "explanation": ""],
            ]],
        ]
        let found = try await AssistantHandoff.proposal(in: String(decoding: try JSONEncoder().encode(answer), as: UTF8.self))
        #expect(found.changes.count == 2 && found.leftOut == 1)
        // The task keeps its repeat and goes to the usual list.
        #expect(found.changes.first?.draft?.repeats?.frequency == .weekly && found.changes.first?.draft?.listID == nil)
        guard case .pack(let pack) = found.changes.last?.action else { Issue.record("No pack"); return }
        #expect(pack.test_questions.array.count == 1 && pack.flashcards.array.count == 1)
    }

    /// Each job copies what it needs, and asks for an answer the app can read.
    @Test func copiesWhatAJobNeeds() async {
        let cards = await AssistantHandoff.text("Maak kaarten over: het hart", with: [.cards])
        #expect(cards.contains("study_pack") && !cards.contains("My planning") && cards.hasPrefix("Maak kaarten over: het hart"))
        let review = await AssistantHandoff.text("Terugblik", with: [.planning, .past, .focus])
        #expect(review.contains("My focus time") && review.contains("from last week") && !review.contains("My gym training"))
        // A photo of an example calendar late in the evening is no reason to do nothing.
        let photo = await AssistantHandoff.text("Lees dit", with: [.planning, .file])
        #expect(photo.contains(AssistantHandoff.fileRules) && !review.contains(AssistantHandoff.fileRules))
        #expect(AssistantJob.all(training: true).allSatisfy { !$0.handoff.isEmpty })
    }

    /// Somebody else signs in: no conversation, no open proposal and no job that waits for an answer.
    @Test func nothingStaysAfterSigningOut() async {
        let desk = AssistantDesk.shared, model = AssistantModel.shared
        await model.paste("{\"summary\": \"Klaar\", \"changes\": [{\"action\": \"create\", \"title\": \"Lezen\"}]}")
        desk.set(AssistantWaiting(title: "Week", provider: "Claude", date: .now))
        desk.job = AssistantJob.gym
        #expect(!model.isEmpty && desk.current != nil)
        desk.forget()
        #expect(model.isEmpty && desk.current == nil && desk.job == nil)
    }

    @Test func countsCosts() {
        let model = AssistantProvider.claude.model("claude-opus-5-6")
        #expect(abs(AssistantUsage(input: 1_000_000, cached: 1_000_000, written: 1_000_000, output: 100_000).dollars(model) - (4 + 0.2 + 5 + 2)) < 0.0001)
    }
}
