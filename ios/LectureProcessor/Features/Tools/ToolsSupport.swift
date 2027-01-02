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

    /// A list that cannot be read is copied next to it first, because the next save writes over it.
    static func list<T: Decodable>(of type: T.Type, from url: URL) -> [T] {
        if let list = read([T].self, from: url) { return list }
        if FileManager.default.fileExists(atPath: url.path) { try? FileManager.default.copyItem(at: url, to: url.deletingPathExtension().appendingPathExtension("unreadable-\(Int(Date.now.timeIntervalSince1970)).json")) }
        return []
    }

    static func write(_ value: some Encodable, to url: URL) throws {
        try JSONEncoder().encode(value).write(to: url, options: .atomic)
    }
}

/// Sends the newest value for an id, one request at a time, because the last one that arrives counts.
final class NewestSaver<Value> {
    private var waiting: [String: Value] = [:]
    private var busy: Set<String> = []
    func isBusy(_ id: String) -> Bool { busy.contains(id) }

    /// Comes back at once when a request for this id is on its way. That one also sends what came later.
    func save(_ value: Value, for id: String, send: (Value) async throws -> Void) async throws {
        waiting[id] = value
        guard busy.insert(id).inserted else { return }
        defer { busy.remove(id); waiting[id] = nil }
        while let next = waiting.removeValue(forKey: id) { try await send(next) }
    }
}

/// Recordings for voice notes and the transcriber.
enum ToolsAudio {
    nonisolated static let types: [UTType] = UTType.recordings + [.quickTimeMovie]

    /// Copies a picked file into a folder, as something that the server takes.
    static func importFile(_ source: URL, into folder: URL) async throws -> URL {
        let name = source.deletingPathExtension().lastPathComponent.fileNameSafe
        return try await AudioImport.take(source) { freeURL(folder, name, $0) }
    }

    nonisolated static func bytes(_ url: URL) -> Int64 {
        Int64((try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int) ?? 0)
    }

    static func seconds(_ url: URL) async -> Double {
        let seconds = (try? await AVURLAsset(url: url).load(.duration))?.seconds ?? 0
        return seconds.isFinite ? seconds : 0
    }

    nonisolated private static func freeURL(_ folder: URL, _ name: String, _ ext: String) -> URL {
        var url = folder.appending(path: "\(name).\(ext)"), number = 2
        while FileManager.default.fileExists(atPath: url.path) {
            url = folder.appending(path: "\(name) \(number).\(ext)")
            number += 1
        }
        return url
    }
}

/// Downloads lecture videos with progress. The system goes on with them while the app is in the background.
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

/// A chip to choose what is shown, with how many there are and the colour that belongs to it. It looks as the chips on the page of a pack.
struct CountChip: View {
    var title: Text
    var count: Int?
    var dot: Color?
    var selected: Bool
    var body: some View {
        HStack(spacing: 6) {
            // A pale ring keeps the colour visible on the blue of a chosen chip.
            if let dot { Circle().fill(dot).frame(width: 9, height: 9).overlay { if selected { Circle().strokeBorder(.white, lineWidth: 1.5).padding(-1.5) } } }
            title.lineLimit(1)
            if let count { Text(verbatim: "\(count)").monospacedDigit().opacity(0.7) }
        }
        .font(.app(.subheadline).weight(.semibold))
        .foregroundStyle(selected ? .white : Color.inkSoft)
        .padding(.horizontal, 14).frame(minHeight: Metrics.chip)
        .background(selected ? Color.brandFill : .surface, in: .capsule)
        .overlay(Capsule().strokeBorder(selected ? .clear : Color.line))
        .frame(minHeight: Metrics.chipArea)
        .contentShape(.rect)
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
