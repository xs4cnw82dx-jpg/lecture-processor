import Foundation

/// An error the user can read. The message comes from the server when it sent one.
nonisolated struct APIError: LocalizedError, Sendable {
    var status = 0
    var code = ""
    var message: String
    var retryAfter: Double?
    var payload: JSONValue = .null
    var errorDescription: String? { message }

    var isOffline: Bool { code == "offline" }
    var isConflict: Bool { status == 409 }
    var needsCredits: Bool { status == 402 }
    var needsRecentSignIn: Bool { code == "recent_authentication_required" }

    static let offline = APIError(code: "offline", message: loc("You appear to be offline. Check your connection and try again."))

    static func from(_ error: Error) -> APIError {
        if let error = error as? APIError { return error }
        if let error = error as? URLError {
            switch error.code {
            case .notConnectedToInternet, .networkConnectionLost, .dataNotAllowed: return .offline
            case .timedOut: return APIError(code: "timeout", message: loc("The server took too long to answer. Please try again."))
            case .cancelled: return APIError(code: "cancelled", message: loc("Cancelled"))
            default: return APIError(code: "network", message: loc("Could not reach Lecture Processor. Please try again."))
            }
        }
        if error is CancellationError { return APIError(code: "cancelled", message: loc("Cancelled")) }
        if error is DecodingError { return APIError(code: "decoding", message: loc("The server sent an answer this app does not understand.")) }
        return APIError(message: error.localizedDescription)
    }
    static func isCancellation(_ error: Error) -> Bool { from(error).code == "cancelled" }
}

nonisolated struct APIResponse: Sendable {
    var data: Data
    var http: HTTPURLResponse
    /// From `Content-Disposition`, for downloads.
    var fileName: String? { http.suggestedFilename }
    func header(_ name: String) -> String? { http.value(forHTTPHeaderField: name) }
}

/// One file inside a multipart upload.
nonisolated struct UploadFile: Sendable {
    var field: String
    var url: URL
    var fileName: String
    var mimeType: String

    init(field: String, url: URL, fileName: String? = nil, mimeType: String? = nil) {
        self.field = field
        self.url = url
        self.fileName = fileName ?? url.lastPathComponent
        self.mimeType = mimeType ?? MIMEType.of(url)
    }
}

/// The JSON API of the website. Paths start with "/", for example "/api/study-packs".
final class APIClient {
    static let shared = APIClient()

    private let session: URLSession
    private let decoder: JSONDecoder
    /// Set by `AuthStore`. `true` asks for a fresh token.
    var tokenProvider: ((Bool) async throws -> String?)?

    init() {
        let configuration = URLSessionConfiguration.default
        configuration.timeoutIntervalForRequest = 60
        configuration.waitsForConnectivity = false
        configuration.httpAdditionalHeaders = ["User-Agent": "LectureProcessor-iOS/1.0", "Accept": "application/json, */*"]
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        session = URLSession(configuration: configuration)
        decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
    }

    // MARK: JSON

    /// Decodes with `convertFromSnakeCase`, so `study_pack_id` fills `studyPackId`.
    func get<T: Decodable>(_ path: String, query: [String: String?] = [:], as type: T.Type = T.self) async throws -> T {
        try decode(await send("GET", path, query: query).data)
    }

    func json(_ method: String = "GET", _ path: String, query: [String: String?] = [:], body: JSONValue? = nil,
              headers: [String: String] = [:], timeout: TimeInterval? = nil) async throws -> JSONValue {
        let response = try await send(method, path, query: query, body: body, headers: headers, timeout: timeout)
        return response.data.isEmpty ? .null : ((try? JSONDecoder().decode(JSONValue.self, from: response.data)) ?? .null)
    }

    @discardableResult
    func send<T: Decodable>(_ method: String, _ path: String, body: JSONValue? = nil, as type: T.Type) async throws -> T {
        try decode(await send(method, path, body: body).data)
    }

    func decode<T: Decodable>(_ data: Data) throws -> T {
        do { return try decoder.decode(T.self, from: data) } catch {
            #if DEBUG
            print("Decoding \(T.self) failed:", error, String(decoding: data.prefix(800), as: UTF8.self))
            #endif
            throw APIError.from(error)
        }
    }

    // MARK: Raw requests

    @discardableResult
    func send(_ method: String, _ path: String, query: [String: String?] = [:], body: JSONValue? = nil,
              headers: [String: String] = [:], timeout: TimeInterval? = nil) async throws -> APIResponse {
        let data = try body.map { try JSONEncoder().encode($0) }
        return try await perform { token in
            var request = Self.request(method, path, query: query, token: token, headers: headers, timeout: timeout)
            if let data {
                request.httpBody = data
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            }
            return try await self.session.data(for: request)
        }
    }

    /// Saves the answer of an export or media route as a file with the name the server suggests.
    func download(_ path: String, method: String = "GET", query: [String: String?] = [:], body: JSONValue? = nil,
                  headers: [String: String] = [:], fileName: String? = nil, timeout: TimeInterval = 300) async throws -> URL {
        let data = try body.map { try JSONEncoder().encode($0) }
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let received = folder.appending(path: "received-\(UUID().uuidString)")
        // Straight to disk: exports and media can be larger than memory allows.
        let response = try await perform { token in
            var request = Self.request(method, path, query: query, token: token, headers: headers, timeout: timeout)
            if let data {
                request.httpBody = data
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            }
            let (file, response) = try await self.session.download(for: request)
            guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
                return ((try? Data(contentsOf: file)) ?? Data(), response)
            }
            try? FileManager.default.removeItem(at: received)
            try FileManager.default.moveItem(at: file, to: received)
            return (Data(), response)
        }
        let url = folder.appending(path: (fileName ?? response.fileName ?? "download").fileNameSafe)
        try FileManager.default.moveItem(at: received, to: url)
        return url
    }

    /// Uploads a form with files. The transfer continues while the app is in the background.
    func upload(_ path: String, method: String = "POST", fields: [(String, String)] = [], files: [UploadFile],
                headers: [String: String] = [:], progress: ((Double) -> Void)? = nil) async throws -> JSONValue {
        let body = try await MultipartBody.write(fields: fields, files: files)
        defer { try? FileManager.default.removeItem(at: body.url) }
        let response = try await perform { token in
            var request = Self.request(method, path, token: token, headers: headers, timeout: 3600)
            request.setValue("multipart/form-data; boundary=\(body.boundary)", forHTTPHeaderField: "Content-Type")
            return try await UploadSession.shared.upload(request, from: body.url, progress: progress)
        }
        return (try? JSONDecoder().decode(JSONValue.self, from: response.data)) ?? .null
    }

    /// Sends raw bytes, for routes that do not take a form.
    func sendData(_ method: String, _ path: String, data: Data, contentType: String, headers: [String: String] = [:]) async throws -> APIResponse {
        try await perform { token in
            var request = Self.request(method, path, token: token, headers: headers, timeout: 300)
            request.httpBody = data
            request.setValue(contentType, forHTTPHeaderField: "Content-Type")
            return try await self.session.data(for: request)
        }
    }

    // MARK: Internals

    private static func request(_ method: String, _ path: String, query: [String: String?] = [:], token: String?,
                                headers: [String: String], timeout: TimeInterval?) -> URLRequest {
        var components = URLComponents(url: AppConfig.webURL(path), resolvingAgainstBaseURL: true)!
        let items = query.compactMap { key, value in value.map { URLQueryItem(name: key, value: $0) } }
        if !items.isEmpty { components.queryItems = (components.queryItems ?? []) + items.sorted { $0.name < $1.name } }
        var request = URLRequest(url: components.url!)
        request.httpMethod = method
        if let timeout { request.timeoutInterval = timeout }
        // The token belongs to this website only, never to another host.
        if let token, components.host == AppConfig.baseURL.host { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        return request
    }

    private func perform(_ operation: @escaping (String?) async throws -> (Data, URLResponse)) async throws -> APIResponse {
        do {
            let token = try await tokenProvider?(false)
            var (data, response) = try await operation(token)
            if (response as? HTTPURLResponse)?.statusCode == 401, token != nil {
                let fresh = try await tokenProvider?(true)
                (data, response) = try await operation(fresh)
            }
            guard let http = response as? HTTPURLResponse else { throw APIError(message: loc("The server sent an invalid answer.")) }
            guard (200..<300).contains(http.statusCode) else { throw Self.error(http, data) }
            return APIResponse(data: data, http: http)
        } catch {
            throw APIError.from(error)
        }
    }

    private static func error(_ http: HTTPURLResponse, _ data: Data) -> APIError {
        let payload = (try? JSONDecoder().decode(JSONValue.self, from: data)) ?? .null
        let fallback = switch http.statusCode {
        case 401: loc("Please sign in again.")
        case 403: loc("Your account does not have access to this.")
        case 404: loc("This item is no longer available.")
        case 413: loc("This file is too large to upload.")
        case 429: loc("Too many requests. Please wait a moment.")
        default: loc("Something went wrong. Please try again in a moment.")
        }
        let message = [payload.message, payload.error, payload.error.message].compactMap(\.stringOrNil).first.map(AppLanguage.server) ?? fallback
        let retry = http.value(forHTTPHeaderField: "Retry-After").flatMap(Double.init) ?? payload.retry_after_seconds.doubleOrNil
        let code = payload.error_code.stringOrNil ?? payload.code.stringOrNil ?? payload.status.string
        return APIError(status: http.statusCode, code: code, message: message, retryAfter: retry, payload: payload)
    }
}
