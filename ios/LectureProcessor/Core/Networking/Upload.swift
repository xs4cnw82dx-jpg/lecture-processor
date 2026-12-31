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
        FileManager.default.createFile(atPath: url.path, contents: nil)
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
        return (url, boundary)
    }
}

/// A background URL session: iOS finishes large uploads after the user leaves the app.
final class UploadSession: NSObject, URLSessionDataDelegate {
    static let shared = UploadSession()

    private struct Pending {
        var data = Data()
        var progress: ((Double) -> Void)?
        var continuation: CheckedContinuation<(Data, URLResponse), Error>
    }
    private var pending: [Int: Pending] = [:]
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
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                pending[task.taskIdentifier] = Pending(progress: progress, continuation: continuation)
                task.resume()
            }
        } onCancel: { task.cancel() }
    }

    /// Whether iOS is still sending something to this address for an earlier run of the app, which nobody here waits for.
    func isStillSending(to path: String) async -> Bool {
        await session.allTasks.contains { pending[$0.taskIdentifier] == nil && $0.state == .running && $0.originalRequest?.url?.path == path }
    }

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
        MainActor.assumeIsolated { pending[id]?.data.append(data) }
    }

    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let id = task.taskIdentifier
        let response = task.response
        MainActor.assumeIsolated {
            guard let item = pending.removeValue(forKey: id) else { return }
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
