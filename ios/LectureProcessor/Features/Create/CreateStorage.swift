import AVFoundation
import Foundation
import UniformTypeIdentifiers

/// A file that belongs to a draft. The path is relative, because iOS moves the app's folder on every update.
nonisolated struct CreateFile: Codable, Hashable, Sendable {
    var name: String
    /// `<id>/<name>` in the account's files, or a name in Documents/Recordings.
    var path: String
    var isRecording = false
    var size: Int64
    var duration: Double?
}

nonisolated enum CreateFileKind: Sendable {
    case slides, audio, text

    /// The extensions that the server accepts.
    var accepted: Set<String> {
        switch self {
        case .slides: ["pdf", "pptx"]
        case .audio: ["mp3", "m4a", "wav", "aac", "ogg", "flac", "webm", "mp4"]
        case .text: ["txt"]
        }
    }
    /// Apple formats that the server refuses and videos of which only the sound is needed.
    static let convertible: Set<String> = ["mp4", "mov", "m4v", "qt", "qta", "caf", "aif", "aiff", "aifc", "m4b", "3gp", "3g2", "amr"]

    var maxBytes: Int64 {
        switch self {
        case .slides: 50 << 20
        case .audio: 500 << 20
        case .text: 2 << 20
        }
    }
    var types: [UTType] {
        switch self {
        case .slides: UTType.slides
        case .audio: UTType.recordings + [.quickTimeMovie, .movie]
        case .text: [.plainText]
        }
    }
    var invalidMessage: String {
        switch self {
        case .slides: loc("Choose a PDF or PPTX file.")
        case .audio: loc("Choose an audio file: MP3, M4A, WAV, AAC, OGG, FLAC, WEBM or MP4.")
        case .text: loc("Choose a .txt file.")
        }
    }
    func accepts(_ url: URL) -> Bool {
        let suffix = url.pathExtension.lowercased()
        return accepted.contains(suffix) || (self == .audio && Self.convertible.contains(suffix))
    }
}

/// Drafts and their files, separate for every account on this phone.
nonisolated struct CreateStorage: Sendable {
    /// The largest request the server accepts, for all files together.
    static let maxRequestBytes: Int64 = 560 << 20

    let root: URL
    private var files: URL { root.appending(path: "files") }
    private var drafts: URL { root.appending(path: "drafts") }

    init(account uid: String) {
        var folder = URL.applicationSupportDirectory.appending(path: "Create")
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        // Copies of files the user still has. They would only make the backup larger.
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? folder.setResourceValues(values)
        root = folder.appending(path: uid.isEmpty ? "guest" : uid.fileNameSafe)
        for folder in [files, drafts] { try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true) }
    }

    func url(_ file: CreateFile, recordings: URL) -> URL { (file.isRecording ? recordings : files).appending(path: file.path) }

    // MARK: Drafts

    func read<T: Decodable>(_ key: String, as type: T.Type = T.self) -> T? {
        (try? Data(contentsOf: drafts.appending(path: "\(key).json"))).flatMap { try? JSONDecoder().decode(T.self, from: $0) }
    }
    func write<T: Encodable>(_ value: T, key: String) {
        guard let data = try? JSONEncoder().encode(value) else { return }
        try? data.write(to: drafts.appending(path: "\(key).json"), options: .atomic)
    }
    func delete(_ key: String) { try? FileManager.default.removeItem(at: drafts.appending(path: "\(key).json")) }

    /// The rest of the keys that start with the prefix.
    func keys(prefix: String) -> [String] {
        ((try? FileManager.default.contentsOfDirectory(atPath: drafts.path)) ?? []).filter { $0.hasPrefix(prefix) && $0.hasSuffix(".json") }
            .map { String($0.dropFirst(prefix.count).dropLast(5)) }
    }

    /// Deletes files that no draft refers to and submissions of more than a week ago.
    func cleanUp() {
        let manager = FileManager.default
        var references = ""
        for url in (try? manager.contentsOfDirectory(at: drafts, includingPropertiesForKeys: [.contentModificationDateKey])) ?? [] {
            let changed = (try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .now
            if url.lastPathComponent.hasPrefix("sent-"), changed.timeIntervalSinceNow < -7 * 86_400 { try? manager.removeItem(at: url); continue }
            references += (try? String(contentsOf: url, encoding: .utf8)) ?? ""
        }
        for folder in (try? manager.contentsOfDirectory(at: files, includingPropertiesForKeys: nil)) ?? []
        where !references.contains(folder.lastPathComponent) { try? manager.removeItem(at: folder) }
    }

    // MARK: Files

    /// Copies a picked file into the app, checks it and converts formats that the server refuses.
    @concurrent
    func add(_ source: URL, as kind: CreateFileKind) async throws -> CreateFile {
        guard kind.accepts(source) else { throw APIError(message: kind.invalidMessage) }
        let scoped = source.startAccessingSecurityScopedResource()
        defer { if scoped { source.stopAccessingSecurityScopedResource() } }
        let id = UUID().uuidString
        let folder = files.appending(path: id)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        do {
            var target = folder.appending(path: source.lastPathComponent)
            let suffix = source.pathExtension.lowercased()
            var converted = false
            if kind == .audio, CreateFileKind.convertible.contains(suffix) {
                let output = target.deletingPathExtension().appendingPathExtension("m4a")
                converted = await Self.extractAudio(from: source, to: output)
                if converted { target = output } else if !kind.accepted.contains(suffix) { throw APIError(message: loc("The sound of this file cannot be read. Export it as M4A or MP3 and try again.")) }
            }
            if !converted { try Self.copy(source, to: target) }
            let size = Int64((try? target.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
            guard size > 0 else { throw APIError(message: loc("This file is empty.")) }
            guard size <= kind.maxBytes else { throw APIError(message: loc("“\(source.lastPathComponent)” is larger than \(Format.bytes(kind.maxBytes)).")) }
            if kind == .slides, !Self.looksLikeSlides(target) { throw APIError(message: loc("“\(source.lastPathComponent)” is not a readable PDF or PPTX file.")) }
            return CreateFile(name: target.lastPathComponent, path: "\(id)/\(target.lastPathComponent)", size: size,
                              duration: kind == .audio ? await Self.duration(target) : nil)
        } catch {
            try? FileManager.default.removeItem(at: folder)
            throw error
        }
    }

    @concurrent
    static func recording(_ url: URL) async -> CreateFile {
        CreateFile(name: url.lastPathComponent, path: url.lastPathComponent, isRecording: true,
                   size: Int64((try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0), duration: await duration(url))
    }

    @concurrent
    static func duration(_ url: URL) async -> Double? {
        guard let seconds = try? await AVURLAsset(url: url).load(.duration).seconds, seconds.isFinite, seconds > 0 else { return nil }
        return seconds
    }

    private static func copy(_ source: URL, to target: URL) throws {
        var failure: Error?, coordination: NSError?
        NSFileCoordinator().coordinate(readingItemAt: source, options: .withoutChanges, error: &coordination) { url in
            do { try FileManager.default.copyItem(at: url, to: target) } catch { failure = error }
        }
        if let error = failure ?? coordination { throw error }
    }

    private static func extractAudio(from source: URL, to target: URL) async -> Bool {
        guard let export = AVAssetExportSession(asset: AVURLAsset(url: source), presetName: AVAssetExportPresetAppleM4A) else { return false }
        do { try await export.export(to: target, as: .m4a); return true } catch {
            try? FileManager.default.removeItem(at: target)
            return false
        }
    }

    private static func looksLikeSlides(_ url: URL) -> Bool {
        guard let handle = try? FileHandle(forReadingFrom: url), let head = try? handle.read(upToCount: 1024) else { return false }
        try? handle.close()
        return url.pathExtension.lowercased() == "pdf" ? head.range(of: Data("%PDF".utf8)) != nil : head.starts(with: Data("PK".utf8))
    }
}
