import Foundation
import UIKit

/// Claude or ChatGPT: the app that jobs are taken to, and its API for someone who adds a key.
nonisolated enum AssistantProvider: String, Codable, CaseIterable, Identifiable, Sendable {
    case claude, chatGPT
    var id: Self { self }
    var name: String { self == .claude ? "Claude" : "ChatGPT" }
    var company: String { self == .claude ? "Anthropic" : "OpenAI" }

    /// Prices are dollars per million tokens, from the providers' price lists of December 2026.
    struct Model: Identifiable, Hashable, Sendable {
        var id: String
        var name: String
        var hint: String
        var input: Double
        var cached: Double
        var output: Double
    }
    var models: [Model] {
        switch self {
        case .claude: [
            .init(id: "claude-opus-5-6", name: "Claude Opus 5.6", hint: loc("Best for planning and larger jobs"), input: 4, cached: 0.2, output: 20),
            .init(id: "claude-sonnet-5-6", name: "Claude Sonnet 5.6", hint: loc("Half the price, still strong"), input: 2, cached: 0.1, output: 10),
            .init(id: "claude-haiku-5-5", name: "Claude Haiku 5.5", hint: loc("Fast and cheap, for simple questions"), input: 0.1, cached: 0.01, output: 0.5),
        ]
        case .chatGPT: [
            .init(id: "gpt-6.2-sol", name: "GPT-6.2 Sol", hint: loc("Good for everyday work and planning"), input: 2, cached: 0.1, output: 10),
            .init(id: "gpt-6.3-astra", name: "GPT-6.3 Astra", hint: loc("For the hardest jobs, four times the price"), input: 8, cached: 0.4, output: 40),
            .init(id: "gpt-6-luna", name: "GPT-6 Luna", hint: loc("Fast and cheap, for simple questions"), input: 0.1, cached: 0.01, output: 0.5),
        ]
        }
    }
    func model(_ id: String?) -> Model { models.first { $0.id == id } ?? models[0] }

    var keyPage: URL { URL(string: self == .claude ? "https://platform.claude.com/settings/keys" : "https://platform.openai.com/api-keys")! }
    var app: URL { URL(string: self == .claude ? "https://claude.ai/new" : "https://chatgpt.com/")! }
    private var base: URL {
        #if DEBUG
        if AppConfig.usesPreviewServer { return AppConfig.baseURL.appending(path: self == .claude ? "preview-anthropic" : "preview-openai") }
        #endif
        return URL(string: self == .claude ? "https://api.anthropic.com" : "https://api.openai.com")!
    }

    // MARK: Key

    private var slot: String { "assistant-key-" + rawValue }
    var key: String? {
        #if DEBUG
        // `-LPKey YES` tries the assistant inside the app; without it the preview works as with a subscription.
        if AppConfig.usesPreviewServer { return UserDefaults.standard.bool(forKey: "LPKey") ? "preview-only" : nil }
        #endif
        return Keychain.read(slot).flatMap { String(data: $0, encoding: .utf8) }
    }
    func save(key: String?) { Keychain.write(key.map { Data($0.utf8) }, for: slot) }

    func request(_ path: String, key: String) -> URLRequest {
        var request = URLRequest(url: base.appending(path: path))
        request.timeoutInterval = 300
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if self == .claude {
            request.setValue(key, forHTTPHeaderField: "x-api-key")
            request.setValue("2026-10-21", forHTTPHeaderField: "anthropic-version")
        } else { request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization") }
        return request
    }

    /// Asks for the list of models, which costs nothing and shows whether the key works.
    func check(key: String) async throws {
        let (data, response) = try await URLSession.shared.data(for: request("v1/models", key: key))
        guard let http = response as? HTTPURLResponse, http.statusCode != 200 else { return }
        throw error(http, data)
    }

    /// Decides on the status and the type of the error, never on the words of the message.
    func error(_ http: HTTPURLResponse, _ data: Data) -> APIError {
        let payload = (try? JSONDecoder().decode(JSONValue.self, from: data)) ?? .null, type = payload.error.type.string, code = payload.error.code.string
        let wait = http.value(forHTTPHeaderField: "Retry-After").flatMap(Double.init)
        let message = switch http.statusCode {
        case 401: loc("\(name) does not accept this API key. Check it in the assistant settings.")
        case 402: loc("Your \(company) account has no credit left. Add credit there and try again.")
        case 403: loc("This API key may not do this. Check its permissions at \(company).")
        case 404: loc("This model is not available for your \(company) account. Choose another one in the settings.")
        case 413: loc("This is too much for one message. Send less at once.")
        case 429 where code == "insufficient_quota" || code == "credit_limit_reached": loc("Your \(company) account has no credit left. Add credit there and try again.")
        case 429: loc("Too many requests at \(company). Wait a moment and try again.")
        case 500...: loc("\(name) is busy or out of order right now. Try again in a moment.")
        default: payload.error.message.stringOrNil ?? loc("\(name) could not handle this request.")
        }
        return APIError(status: http.statusCode, code: type.isEmpty ? code : type, message: message, retryAfter: wait)
    }
}

/// A function the assistant can use. Both providers take the same JSON schema.
nonisolated struct AssistantTool: Sendable {
    var name: String
    var description: String
    var parameters: JSONValue

    static func schema(_ properties: JSONValue, required: [String] = []) -> JSONValue { ["type": "object", "properties": properties, "required": JSONValue(required), "additionalProperties": false] }
}

nonisolated struct AssistantCall: Hashable, Sendable {
    var id: String
    var name: String
    /// Nil when the provider sent something that is not JSON.
    var input: JSONValue?
    var raw = ""
}

nonisolated struct AssistantUsage: Codable, Hashable, Sendable {
    var input = 0, cached = 0, written = 0, output = 0
    static func + (a: Self, b: Self) -> Self { .init(input: a.input + b.input, cached: a.cached + b.cached, written: a.written + b.written, output: a.output + b.output) }
    /// Writing to the cache costs a quarter more than normal input at both providers.
    func dollars(_ model: AssistantProvider.Model) -> Double { (Double(input) * model.input + Double(cached) * model.cached + Double(written) * model.input * 1.25 + Double(output) * model.output) / 1_000_000 }
}

/// One answer of the model.
nonisolated struct AssistantTurn: Sendable {
    enum End: Sendable { case done, tools, resume, tooLong, refused }
    /// Exactly what has to be sent back in the next request.
    var history: [JSONValue] = []
    var text = ""
    var calls: [AssistantCall] = []
    var end = End.done
    var usage = AssistantUsage()
}

nonisolated enum AssistantEvent: Sendable { case text(String), searching, calling(String) }

/// A file the user added to a message.
nonisolated struct AssistantFile: Hashable, Sendable {
    var name: String
    var type: String
    var data: Data
    var isPDF: Bool { type == "application/pdf" }
    /// Large photos cost more and are not read better.
    @MainActor static func image(_ image: UIImage, number: Int) -> AssistantFile? {
        let longest = max(image.size.width, image.size.height) * image.scale, factor = min(1, 1800 / max(1, longest)), size = CGSize(width: image.size.width * image.scale * factor, height: image.size.height * image.scale * factor)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let small = UIGraphicsImageRenderer(size: size, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        return small.jpegData(compressionQuality: 0.85).map { AssistantFile(name: loc("Photo \(number)"), type: "image/jpeg", data: $0) }
    }
}
