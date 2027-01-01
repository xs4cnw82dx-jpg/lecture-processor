import AVFoundation
import SwiftUI
import UniformTypeIdentifiers

/// Files that belong to the tools of one account. They stay on this device.
nonisolated enum ToolsStorage {
    /// Application Support/Tools/<account>/<name>
    static func folder(_ uid: String, _ name: String = "") -> URL {
        var url = URL.applicationSupportDirectory.appending(path: "Tools").appending(path: uid.fileNameSafe)
        if !name.isEmpty { url.append(path: name) }
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    static func read<T: Decodable>(_ type: T.Type, from url: URL) -> T? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        if T.self == JSONValue.self { return JSONValue(json: data) as? T }
        return try? JSONDecoder().decode(type, from: data)
    }

    static func write(_ value: some Encodable, to url: URL) throws {
        try JSONEncoder().encode(value).write(to: url, options: .atomic)
    }
}

/// What the server accepts for recordings, and conversion of other formats the phone can read.
enum ToolsAudio {
    nonisolated static let extensions: Set<String> = ["mp3", "m4a", "wav", "aac", "ogg", "flac", "webm", "mp4"]
    nonisolated static let maxBytes: Int64 = 500 * 1024 * 1024
    nonisolated static let types: [UTType] = UTType.recordings + [.quickTimeMovie]

    /// Copies a picked file into a folder. Formats the server rejects become .m4a.
    static func importFile(_ source: URL, into folder: URL) async throws -> URL {
        let scoped = source.startAccessingSecurityScopedResource()
        defer { if scoped { source.stopAccessingSecurityScopedResource() } }
        let name = source.deletingPathExtension().lastPathComponent.fileNameSafe
        let ext = source.pathExtension.lowercased()
        let supported = extensions.contains(ext)
        let target = freeURL(folder, name, supported ? ext : "m4a")
        if supported {
            try await copy(source, to: target)
        } else {
            guard let export = AVAssetExportSession(asset: AVURLAsset(url: source), presetName: AVAssetExportPresetAppleM4A) else {
                throw APIError(message: loc("This audio format is not supported. Use MP3, M4A, WAV, AAC, OGG, FLAC, WEBM or MP4."))
            }
            do { try await export.export(to: target, as: .m4a) } catch {
                try? FileManager.default.removeItem(at: target)
                throw APIError(message: loc("This audio format is not supported. Use MP3, M4A, WAV, AAC, OGG, FLAC, WEBM or MP4."))
            }
        }
        let size = bytes(target)
        guard size > 0, size <= maxBytes else {
            try? FileManager.default.removeItem(at: target)
            throw APIError(message: size == 0 ? loc("This recording is empty.") : loc("Audio must be 500 MB or smaller."))
        }
        return target
    }

    nonisolated static func bytes(_ url: URL) -> Int64 {
        Int64((try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int) ?? 0)
    }

    static func seconds(_ url: URL) async -> Double {
        let seconds = (try? await AVURLAsset(url: url).load(.duration))?.seconds ?? 0
        return seconds.isFinite ? seconds : 0
    }

    @concurrent nonisolated private static func copy(_ source: URL, to target: URL) async throws {
        try FileManager.default.copyItem(at: source, to: target)
    }

    private static func freeURL(_ folder: URL, _ name: String, _ ext: String) -> URL {
        var url = folder.appending(path: "\(name).\(ext)"), number = 2
        while FileManager.default.fileExists(atPath: url.path) {
            url = folder.appending(path: "\(name) \(number).\(ext)")
            number += 1
        }
        return url
    }
}

/// Downloads large files straight to disk with progress. `APIClient.download` keeps the
/// whole answer in memory, which is too much for lecture videos.
@MainActor
final class ToolsDownloader: NSObject, URLSessionDownloadDelegate {
    static let shared = ToolsDownloader()
    private struct Pending {
        var target: URL
        var progress: ((Double) -> Void)?
        var continuation: CheckedContinuation<(URL?, HTTPURLResponse, Data), Error>
        var result: Result<(URL?, HTTPURLResponse, Data), Error>?
    }
    private var pending: [Int: Pending] = [:]

    private lazy var session: URLSession = {
        let configuration = AppConfig.usesPreviewServer ? URLSessionConfiguration.default : .background(withIdentifier: "com.lectureprocessor.tool-downloads")
        configuration.isDiscretionary = false
        // Only used while the app lives, so iOS does not need to start the app for it.
        configuration.sessionSendsLaunchEvents = false
        configuration.httpAdditionalHeaders = ["User-Agent": "LectureProcessor-iOS/1.0"]
        return URLSession(configuration: configuration, delegate: self, delegateQueue: .main)
    }()

    /// Saves the file as `target`. Errors carry the server's message.
    func download(_ path: String, headers: [String: String] = [:], to target: URL, progress: ((Double) -> Void)? = nil) async throws {
        do {
            var token = try await APIClient.shared.tokenProvider?(false)
            var answer = try await run(path, token: token, headers: headers, target: target, progress: progress)
            if answer.1.statusCode == 401, token != nil {
                token = try await APIClient.shared.tokenProvider?(true)
                answer = try await run(path, token: token, headers: headers, target: target, progress: progress)
            }
            guard answer.0 != nil else {
                let payload = JSONValue(json: answer.2) ?? .null
                throw APIError(status: answer.1.statusCode, code: payload.error_code.string, message: payload.error.stringOrNil ?? loc("Could not download this file. Please try again."), payload: payload)
            }
        } catch { throw APIError.from(error) }
    }

    private func run(_ path: String, token: String?, headers: [String: String], target: URL, progress: ((Double) -> Void)?) async throws -> (URL?, HTTPURLResponse, Data) {
        var request = URLRequest(url: AppConfig.webURL(path))
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        let task = session.downloadTask(with: request)
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                pending[task.taskIdentifier] = Pending(target: target, progress: progress, continuation: continuation)
                task.resume()
            }
        } onCancel: { task.cancel() }
    }

    nonisolated func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        let id = downloadTask.taskIdentifier
        MainActor.assumeIsolated {
            guard totalBytesExpectedToWrite > 0 else { return }
            pending[id]?.progress?(Double(totalBytesWritten) / Double(totalBytesExpectedToWrite))
        }
    }

    nonisolated func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        let id = downloadTask.taskIdentifier, response = downloadTask.response
        // The file disappears when this method returns, so it moves now.
        MainActor.assumeIsolated {
            guard let item = pending[id] else { return }
            pending[id]?.result = Result {
                guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
                guard (200..<300).contains(http.statusCode) else { return (nil, http, (try? Data(contentsOf: location)) ?? Data()) }
                try? FileManager.default.removeItem(at: item.target)
                try FileManager.default.moveItem(at: location, to: item.target)
                return (item.target, http, Data())
            }
        }
    }

    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let id = task.taskIdentifier
        MainActor.assumeIsolated {
            guard let item = pending.removeValue(forKey: id) else { return }
            if let result = item.result { item.continuation.resume(with: result) } else { item.continuation.resume(throwing: error ?? URLError(.badServerResponse)) }
        }
    }
}

/// Output language with the free text option of the website.
struct ToolsLanguagePicker: View {
    var title: LocalizedStringKey
    @Binding var language: String
    @Binding var custom: String
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(title).font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink)
                Spacer()
                Picker(title, selection: $language) {
                    ForEach(OutputLanguage.options, id: \.key) { option in
                        if option.key == "other" { Text("Other").tag(option.key) } else { Text(verbatim: option.name).tag(option.key) }
                    }
                }
                .labelsHidden()
                .tint(.brand)
            }
            if language == "other" {
                TextField("For example: Italian", text: $custom).textInputAutocapitalization(.words).autocorrectionDisabled().toolsField()
                    .accessibilityLabel("Custom output language")
            }
        }
    }
    static func isComplete(_ language: String, _ custom: String) -> Bool { language != "other" || !custom.trimmed.isEmpty }
}

extension View {
    /// A text field on a card.
    func toolsField() -> some View {
        padding(.horizontal, 12).padding(.vertical, 11)
            .background(Color.surfaceSoft, in: .rect(cornerRadius: Metrics.smallRadius))
            .overlay(RoundedRectangle(cornerRadius: Metrics.smallRadius).strokeBorder(Color.line))
    }
}

/// Text that belongs to a finished export, written to a file for the share sheet.
enum ToolsTextFile {
    static func write(_ text: String, name: String) throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appending(path: name.fileNameSafe)
        try Data(text.utf8).write(to: url)
        return url
    }
}

/// Text that becomes a file only when it is really shared. A menu makes its share button at every redraw.
nonisolated struct SharedText: Transferable {
    var text: String
    var name: String
    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(exportedContentType: .plainText) { shared in SentTransferredFile(try await ToolsTextFile.write(shared.text, name: shared.name)) }
    }
}

#if DEBUG
/// Test input for the preview server: `-LPToolFile /path/on/the/mac -LPToolRun YES`.
enum ToolsPreview {
    static var files: [URL] { (UserDefaults.standard.string(forKey: "LPToolFile") ?? "").split(separator: ",").map { URL(fileURLWithPath: String($0)) } }
    static var address: String? { UserDefaults.standard.string(forKey: "LPToolURL") }
    static var starts: Bool { UserDefaults.standard.bool(forKey: "LPToolRun") }
}
#endif
