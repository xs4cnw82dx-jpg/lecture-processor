import Foundation
import UniformTypeIdentifiers

nonisolated enum MIMEType {
    /// The types the server accepts for audio, video, slides and documents.
    static func of(_ url: URL) -> String {
        switch url.pathExtension.lowercased() {
        case "m4a", "mp4a": "audio/mp4"
        case "mp3": "audio/mpeg"
        case "wav": "audio/wav"
        case "aac": "audio/aac"
        case "ogg": "audio/ogg"
        case "flac": "audio/flac"
        case "webm": "audio/webm"
        case "mp4": "video/mp4"
        case "pdf": "application/pdf"
        case "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        case "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        case "md": "text/markdown"
        default: UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        }
    }
}

nonisolated enum MultipartBody {
    /// Streams the form to a temporary file, so a long recording never has to fit in memory.
    @concurrent
    static func write(fields: [(String, String)], files: [UploadFile]) async throws -> (url: URL, boundary: String) {
        let boundary = "lp-\(UUID().uuidString)"
        let url = FileManager.default.temporaryDirectory.appending(path: "upload-\(UUID().uuidString)")
        try checkSpace(for: files)
        FileManager.default.createFile(atPath: url.path, contents: nil)
        do { try fill(url, boundary, fields, files) } catch {
            // Half a copy would keep the last free space of a full disk.
            try? FileManager.default.removeItem(at: url)
            throw error
        }
        return (url, boundary)
    }

    private static func checkSpace(for files: [UploadFile]) throws {
        let needed = files.reduce(Int64(20 << 20)) { $0 + Int64((try? $1.url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) }
        // Not every disk says how much is free. Then 0 means nothing.
        guard let free = try? URL.temporaryDirectory.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]).volumeAvailableCapacityForImportantUsage, free > 0, free < needed else { return }
        throw APIError(message: loc("There is not enough free space for this file (\(Format.bytes(needed))). Free up space and try again."))
    }

    private static func fill(_ url: URL, _ boundary: String, _ fields: [(String, String)], _ files: [UploadFile]) throws {
        let output = try FileHandle(forWritingTo: url)
        defer { try? output.close() }
        func quoted(_ value: String) -> String {
            value.replacingOccurrences(of: "\"", with: "%22").replacingOccurrences(of: "\r", with: "%0D").replacingOccurrences(of: "\n", with: "%0A")
        }
        for (name, value) in fields {
            try output.write(contentsOf: Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(quoted(name))\"\r\n\r\n\(value)\r\n".utf8))
        }
        for file in files {
            try output.write(contentsOf: Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(quoted(file.field))\"; filename=\"\(quoted(file.fileName))\"\r\nContent-Type: \(file.mimeType)\r\n\r\n".utf8))
            let scoped = file.url.startAccessingSecurityScopedResource()
            defer { if scoped { file.url.stopAccessingSecurityScopedResource() } }
            let input = try FileHandle(forReadingFrom: file.url)
            defer { try? input.close() }
            while let chunk = try input.read(upToCount: 1 << 20), !chunk.isEmpty { try output.write(contentsOf: chunk) }
            try output.write(contentsOf: Data("\r\n".utf8))
        }
        try output.write(contentsOf: Data("--\(boundary)--\r\n".utf8))
    }
}

/// How an upload ended while the app was closed, or the answer that came in the meantime.
nonisolated struct UploadAnswer: Codable, Equatable, Sendable {
    /// 0 when there was no answer.
    var status = 0
    var body = Data()
    /// The last byte went out, so the server can have it even when it did not answer.
    var wasSent = true
    var date = Date.now

    var payload: JSONValue { JSONValue(json: body) ?? .null }
    var jobID: String? { (200..<300).contains(status) ? payload.job_id.stringOrNil : nil }
    var error: APIError {
        let message = payload.error.stringOrNil.map(AppLanguage.server) ?? loc("Something went wrong. Please try again in a moment.")
        return APIError(status: status, code: payload.error_code.string, message: message, retryAfter: payload.retry_after_seconds.doubleOrNil, payload: payload)
    }
}

/// What became of an upload without an answer. What is made from it costs credits, and the server cannot see that two uploads
/// are the same one. So as long as it can have arrived the app waits, and at the end only the user may send it again.
nonisolated enum UploadFate: Equatable, Sendable {
    /// The server works on it, or already made something of it.
    case job(String), made(String)
    /// The system goes on sending it.
    case sending
    /// It ended a moment ago, so the server can still be reading it.
    case tooSoon
    /// The server could not be asked.
    case unknown
    /// The server said no, and then it makes nothing.
    case refused(UploadAnswer)
    /// It was cut off, so the server never had all of it. It can be sent again without asking.
    case cutOff
    /// Everything was sent, or that is not known, and the server knows nothing about it.
    case gone

    /// How long the server may take to accept a large file after the last byte.
    static let patience: TimeInterval = 90

    /// - Parameters:
    ///   - isSending: Asked before the rest. An upload that ends in between would be in none of the answers.
    ///   - job: A running job that has to be this one.
    ///   - made: What was made from it in the meantime.
    ///   - asked: Whether the server answered.
    ///   - ended: When the app last heard of it.
    static func of(isSending: Bool, answer: UploadAnswer?, job: String?, made: String?, asked: Bool, ended: Date?, now: Date = .now) -> UploadFate {
        if isSending { return .sending }
        if let job = answer?.jobID ?? job { return .job(job) }
        // The sign-in ran out on the way, so it was never looked at.
        if answer?.status == 401 { return .cutOff }
        if let answer, answer.status >= 400, !isUncertain(answer.error, wasSent: true) { return .refused(answer) }
        if let made { return .made(made) }
        guard asked else { return .unknown }
        if [ended, answer?.date].compactMap({ $0 }).contains(where: { now.timeIntervalSince($0) < patience }) { return .tooSoon }
        return answer?.wasSent == false ? .cutOff : .gone
    }

    /// Whether the server can have accepted an upload that failed: the connection broke after the last byte, or a proxy gave up.
    static func isUncertain(_ error: APIError, wasSent: Bool) -> Bool {
        error.code != "cancelled" && (error.status == 0 ? wasSent : [502, 504, 520, 524].contains(error.status))
    }
}

/// A background URL session: iOS finishes large uploads after the user leaves the app.
final class UploadSession: NSObject, URLSessionDataDelegate {
    static let shared = UploadSession()
    /// The name of the upload that is made inside `withValue`. With a name its answer is kept when the app is closed before it comes.
    @TaskLocal static var name: String?

    private struct Pending {
        var data = Data()
        var progress: ((Double) -> Void)?
        var continuation: CheckedContinuation<(Data, URLResponse), Error>
    }
    private var pending: [Int: Pending] = [:]
    /// Answers to uploads of an earlier run of the app, as far as they are in.
    private var late: [Int: Data] = [:]
    private var completionHandler: (() -> Void)?

    private lazy var session: URLSession = {
        let configuration = AppConfig.usesPreviewServer
            ? URLSessionConfiguration.default
            : URLSessionConfiguration.background(withIdentifier: "com.lectureprocessor.uploads")
        configuration.isDiscretionary = false
        configuration.sessionSendsLaunchEvents = true
        configuration.timeoutIntervalForResource = 4 * 3600
        configuration.httpAdditionalHeaders = ["User-Agent": "LectureProcessor-iOS/1.0"]
        return URLSession(configuration: configuration, delegate: self, delegateQueue: .main)
    }()

    func upload(_ request: URLRequest, from file: URL, progress: ((Double) -> Void)?) async throws -> (Data, URLResponse) {
        let task = session.uploadTask(with: request, fromFile: file)
        task.taskDescription = Self.name
        if let name = Self.name { Self.forgetAnswer(to: name) }
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                pending[task.taskIdentifier] = Pending(progress: progress, continuation: continuation)
                task.resume()
            }
        } onCancel: { task.cancel() }
    }

    /// Whether iOS is still sending something to this address for an earlier run of the app, which nobody here waits for.
    func isStillSending(to path: String) async -> Bool { await isStillSending { $0.originalRequest?.url?.path == path } }
    func isStillSending(named name: String) async -> Bool { await isStillSending { $0.taskDescription == name } }
    private func isStillSending(_ isIt: (URLSessionTask) -> Bool) async -> Bool {
        await session.allTasks.contains { pending[$0.taskIdentifier] == nil && $0.state == .running && isIt($0) }
    }

    // MARK: Answers that nobody waited for

    private static func file(_ name: String) -> URL {
        let folder = URL.applicationSupportDirectory.appending(path: "Uploads")
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appending(path: name.fileNameSafe + ".json")
    }
    static func keep(_ answer: UploadAnswer, to name: String) { try? JSONEncoder().encode(answer).write(to: file(name), options: .atomic) }
    static func answer(to name: String) -> UploadAnswer? { (try? Data(contentsOf: file(name))).flatMap { try? JSONDecoder().decode(UploadAnswer.self, from: $0) } }
    static func forgetAnswer(to name: String) { try? FileManager.default.removeItem(at: file(name)) }

    func handleBackgroundEvents(_ completion: @escaping () -> Void) {
        completionHandler = completion
        _ = session
    }

    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        let id = task.taskIdentifier
        MainActor.assumeIsolated {
            guard totalBytesExpectedToSend > 0 else { return }
            pending[id]?.progress?(Double(totalBytesSent) / Double(totalBytesExpectedToSend))
        }
    }

    nonisolated func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        let id = dataTask.taskIdentifier
        MainActor.assumeIsolated { if pending[id] == nil { late[id, default: Data()].append(data) } else { pending[id]?.data.append(data) } }
    }

    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let id = task.taskIdentifier
        let response = task.response
        // Only a count halfway proves that something is missing.
        let name = task.taskDescription, sent = task.countOfBytesSent, wasSent = sent <= 0 || sent >= task.countOfBytesExpectedToSend
        MainActor.assumeIsolated {
            guard let item = pending.removeValue(forKey: id) else {
                let body = late.removeValue(forKey: id) ?? Data()
                if let name { Self.keep(UploadAnswer(status: error == nil ? (response as? HTTPURLResponse)?.statusCode ?? 0 : 0, body: body, wasSent: wasSent), to: name) }
                return
            }
            if let error { item.continuation.resume(throwing: error) }
            else if let response { item.continuation.resume(returning: (item.data, response)) }
            else { item.continuation.resume(throwing: URLError(.badServerResponse)) }
        }
    }

    nonisolated func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        MainActor.assumeIsolated {
            completionHandler?()
            completionHandler = nil
        }
    }
}
