import Foundation

/// Talks to the Messages API of Anthropic or the Responses API of OpenAI. The history is only ever added to:
/// both providers check that earlier turns come back unchanged, and it keeps the conversation cheap through caching.
nonisolated struct AssistantClient: Sendable {
    var provider: AssistantProvider
    var model: String
    var key: String
    var system: String
    var tools: [AssistantTool]
    var searchesWeb: Bool

    // MARK: History

    func message(_ text: String, files: [AssistantFile] = []) -> JSONValue {
        let parts: [JSONValue] = files.map { file in
            let data = file.data.base64EncodedString()
            switch provider {
            case .claude: return ["type": file.isPDF ? "document" : "image", "source": ["type": "base64", "media_type": .string(file.type), "data": .string(data)]]
            case .chatGPT: return file.isPDF ? ["type": "input_file", "filename": .string(file.name), "file_data": .string("data:application/pdf;base64,\(data)")] : ["type": "input_image", "image_url": .string("data:\(file.type);base64,\(data)"), "detail": "high"]
            }
        }
        return ["role": "user", "content": .array(parts + [["type": provider == .claude ? "text" : "input_text", "text": .string(text)]])]
    }

    /// Every call gets an answer, all in one message.
    func results(_ results: [(call: AssistantCall, output: String, isError: Bool)]) -> [JSONValue] {
        switch provider {
        case .claude:
            [["role": "user", "content": .array(results.map { result in
                var block: JSONValue = ["type": "tool_result", "tool_use_id": .string(result.call.id), "content": .string(result.output)]
                if result.isError { block["is_error"] = true }
                return block
            })]]
        case .chatGPT: results.map { ["type": "function_call_output", "call_id": .string($0.call.id), "output": .string($0.output)] }
        }
    }

    // MARK: Request

    func body(_ history: [JSONValue]) -> JSONValue {
        switch provider {
        case .claude:
            var list: [JSONValue] = tools.map { ["name": .string($0.name), "description": .string($0.description), "input_schema": $0.parameters, "eager_input_streaming": true] }
            if searchesWeb { list.append(["type": "web_search_20260318", "name": "web_search", "max_uses": 5]) }
            var body: JSONValue = [
                "model": .string(model), "max_tokens": 32_000, "stream": true, "cache_control": ["type": "ephemeral"],
                "system": [["type": "text", "text": .string(system), "cache_control": ["type": "ephemeral"]]],
                "tools": .array(list), "messages": .array(history), "output_config": ["effort": "medium"],
            ]
            if usesFallback { body["fallbacks"] = "default" }
            return body
        case .chatGPT:
            var list: [JSONValue] = tools.map { ["type": "function", "name": .string($0.name), "description": .string($0.description), "parameters": $0.parameters, "strict": false] }
            if searchesWeb { list.append(["type": "web_search"]) }
            // Nothing is stored at OpenAI, so the reasoning travels along in the history.
            return ["model": .string(model), "instructions": .string(system), "input": .array(history), "tools": .array(list), "stream": true, "store": false, "reasoning": ["effort": "medium"], "max_output_tokens": 32_000]
        }
    }
    /// When a safety filter stops an answer, Anthropic lets another Claude model finish it. Haiku does not have this.
    private var usesFallback: Bool { provider == .claude && !model.contains("haiku") }

    func send(_ history: [JSONValue], onEvent: @escaping @Sendable (AssistantEvent) async -> Void) async throws -> AssistantTurn {
        var request = provider.request(provider == .claude ? "v1/messages" : "v1/responses", key: key)
        request.httpMethod = "POST"
        request.httpBody = try JSONEncoder().encode(body(history))
        if usesFallback { request.setValue("server-side-fallback-2026-07-01", forHTTPHeaderField: "anthropic-beta") }
        var attempt = 0, hasStarted = false
        while true {
            do {
                let (bytes, response) = try await URLSession.shared.bytes(for: request)
                guard let http = response as? HTTPURLResponse else { throw APIError(message: loc("The server sent an invalid answer.")) }
                guard http.statusCode == 200 else {
                    var data = Data()
                    for try await byte in bytes { data.append(byte); if data.count > 100_000 { break } }
                    throw provider.error(http, data)
                }
                var reader = AssistantReader(provider: provider)
                for try await line in bytes.lines {
                    try Task.checkCancellation()
                    guard line.hasPrefix("data:"), let value = try? JSONDecoder().decode(JSONValue.self, from: Data(line.dropFirst(5).utf8)) else { continue }
                    if let event = try reader.take(value) { hasStarted = true; await onEvent(event) }
                }
                return try reader.finish()
            } catch let error as APIError where attempt < 2 && !hasStarted && [429, 500, 502, 503, 504, 529].contains(error.status) && error.code != "insufficient_quota" {
                // Only as long as nothing was shown yet, or the answer would appear twice.
                attempt += 1
                try await Task.sleep(for: .seconds(min(20, error.retryAfter ?? Double(attempt) * 2)))
            }
        }
    }
}

/// Puts a streamed answer together, for both providers.
nonisolated struct AssistantReader {
    var provider: AssistantProvider
    private var turn = AssistantTurn()
    private var blocks: [Int: JSONValue] = [:]
    private var pieces: [Int: String] = [:]
    private var stop = ""
    private var isComplete = false

    init(provider: AssistantProvider) { self.provider = provider }

    mutating func take(_ value: JSONValue) throws -> AssistantEvent? { provider == .claude ? try takeClaude(value) : try takeOpenAI(value) }

    private mutating func takeClaude(_ value: JSONValue) throws -> AssistantEvent? {
        let index = value.index.int
        switch value.type.string {
        case "message_start": read(value.message.usage)
        case "content_block_start":
            blocks[index] = value.content_block
            pieces[index] = ""
            switch value.content_block.type.string {
            case "tool_use": return .calling(value.content_block.name.string)
            case "server_tool_use": return .searching
            case "text": if let text = value.content_block.text.stringOrNil { return .text(text) }
            default: break
            }
        case "content_block_delta":
            let delta = value.delta
            switch delta.type.string {
            case "text_delta":
                add(delta.text.string, to: "text", of: index)
                return .text(delta.text.string)
            case "input_json_delta": pieces[index, default: ""] += delta.partial_json.string
            case "thinking_delta": add(delta.thinking.string, to: "thinking", of: index)
            case "signature_delta": add(delta.signature.string, to: "signature", of: index)
            case "citations_delta":
                let before = blocks[index]?.citations.array ?? []
                blocks[index]?["citations"] = .array(before + [delta.citation])
            default: break
            }
        case "content_block_stop":
            guard let block = blocks[index], ["tool_use", "server_tool_use"].contains(block.type.string) else { return nil }
            let raw = pieces[index] ?? "", input = raw.isEmpty ? block.input : try? JSONDecoder().decode(JSONValue.self, from: Data(raw.utf8))
            // What was not JSON goes back as an empty input; the result explains what was wrong.
            blocks[index]?["input"] = input ?? [:]
            if block.type.string == "tool_use" { turn.calls.append(AssistantCall(id: block.id.string, name: block.name.string, input: input, raw: raw)) }
        case "message_delta":
            stop = value.delta.stop_reason.string
            read(value.usage)
        case "message_stop": isComplete = true
        case "error": throw APIError(status: value.error.type.string == "overloaded_error" ? 529 : 500, code: value.error.type.string, message: loc("\(provider.name) is busy or out of order right now. Try again in a moment."))
        default: break
        }
        return nil
    }
    private mutating func add(_ text: String, to field: String, of index: Int) {
        let before = blocks[index]?[field].string ?? ""
        blocks[index]?[field] = .string(before + text)
    }
    /// Later counts replace earlier ones; they are totals.
    private mutating func read(_ usage: JSONValue) {
        if let value = usage.input_tokens.intOrNil { turn.usage.input = value }
        if let value = usage.cache_read_input_tokens.intOrNil { turn.usage.cached = value }
        if let value = usage.cache_creation_input_tokens.intOrNil { turn.usage.written = value }
        if let value = usage.output_tokens.intOrNil { turn.usage.output = value }
    }

    private mutating func takeOpenAI(_ value: JSONValue) throws -> AssistantEvent? {
        switch value.type.string {
        case "response.output_text.delta": return .text(value.delta.string)
        case "response.output_item.added":
            if value.item.type.string == "function_call" { return .calling(value.item.name.string) }
            if value.item.type.string == "web_search_call" { return .searching }
        case "response.completed", "response.incomplete":
            isComplete = true
            let response = value.response
            turn.history = response.output.array
            for item in response.output.array where item.type.string == "function_call" {
                let raw = item.arguments.string
                turn.calls.append(AssistantCall(id: item.call_id.string, name: item.name.string, input: try? JSONDecoder().decode(JSONValue.self, from: Data(raw.utf8)), raw: raw))
            }
            let cached = response.usage.input_tokens_details.cached_tokens.int
            turn.usage = AssistantUsage(input: max(0, response.usage.input_tokens.int - cached), cached: cached, output: response.usage.output_tokens.int)
            let refused = response.output.array.contains { $0.content.array.contains { $0.type.string == "refusal" } } || response.incomplete_details.reason.string == "content_filter"
            stop = refused ? "refusal" : value.type.string == "response.incomplete" ? "max_tokens" : turn.calls.isEmpty ? "end_turn" : "tool_use"
        case "response.failed", "error":
            let code = value.response.error.code.stringOrNil ?? value.code.string
            throw APIError(status: code == "rate_limit_exceeded" ? 429 : 500, code: code, message: loc("\(provider.name) is busy or out of order right now. Try again in a moment."))
        default: break
        }
        return nil
    }

    mutating func finish() throws -> AssistantTurn {
        guard isComplete else { throw APIError(code: "network", message: loc("The answer was cut off. Check your connection and try again.")) }
        if provider == .claude {
            let content = blocks.sorted { $0.key < $1.key }.map(\.value).filter { !($0.type.string == "text" && $0.text.string.isEmpty) }
            if !content.isEmpty { turn.history = [["role": "assistant", "content": .array(content)]] }
        }
        turn.end = switch stop {
        case "tool_use": .tools
        case "pause_turn": .resume
        case "max_tokens", "model_context_window_exceeded": .tooLong
        case "refusal": .refused
        default: .done
        }
        // A call that was cut off half-way must not run.
        if turn.end != .tools { turn.calls = [] }
        return turn
    }
}
