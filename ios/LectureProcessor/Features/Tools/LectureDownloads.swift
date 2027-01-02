import Photos
import SwiftUI

/// Prepares a lecture on the server and saves it on this device.
@Observable
final class LectureDownloads {
    enum Kind: String, CaseIterable, Identifiable, Codable { case video, audio, both; var id: String { rawValue } }
    enum Phase: Equatable { case idle, preparing(String), downloading(Double), unpacking, failed(String) }
    struct Item: Identifiable, Hashable {
        var url: URL
        var bytes: Int64
        var date: Date
        var id: URL { url }
        var isVideo: Bool { url.pathExtension == "mp4" }
        var isAudio: Bool { url.pathExtension == "mp3" }
    }
    private struct Job: Codable { var id: String, url: String, kind: Kind }

    var address = "" { didSet { if address != oldValue, !isBusy { forget() } } }
    var kind = Kind.video { didSet { if kind != oldValue, !isBusy { forget() } } }
    private(set) var phase = Phase.idle
    private(set) var items: [Item] = []

    /// Prepared files stay on the server for half an hour, so a broken download can continue.
    private var job: Job?
    private var task: Task<Void, Never>?
    private let folder: URL
    private let jobURL: URL
    private static var stores: [String: LectureDownloads] = [:]

    static var current: LectureDownloads {
        let uid = AuthStore.shared.account?.uid ?? "none"
        if let store = stores[uid] { return store }
        let store = LectureDownloads(uid: uid)
        stores[uid] = store
        return store
    }

    private init(uid: String) {
        folder = URL.cachesDirectory.appending(path: "LectureDownloads").appending(path: uid.fileNameSafe)
        jobURL = ToolsStorage.folder(uid).appending(path: "lecture-download.json")
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        reload()
        if let saved = ToolsStorage.read(Job.self, from: jobURL) {
            (address, kind) = (saved.url, saved.kind)
            job = saved
            // Setting the address above counts as a change and drops the stored job.
            try? ToolsStorage.write(saved, to: jobURL)
            run()
        }
    }

    var isBusy: Bool {
        switch phase {
        case .idle, .failed: false
        default: true
        }
    }
    /// The file is ready or still being made; only the transfer has to be tried again.
    var canContinue: Bool { job != nil }

    func reload() {
        let urls = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.creationDateKey, .fileSizeKey])) ?? []
        items = urls.map {
            let values = try? $0.resourceValues(forKeys: [.creationDateKey, .fileSizeKey])
            return Item(url: $0, bytes: Int64(values?.fileSize ?? 0), date: values?.creationDate ?? .now)
        }.sorted { $0.date > $1.date }
    }

    func delete(_ item: Item) {
        try? FileManager.default.removeItem(at: item.url)
        reload()
    }

    func run() {
        guard !isBusy else { return }
        address = address.trimmed
        phase = .preparing(loc("Preparing download…"))
        task = Task {
            do {
                try await prepare()
                phase = .idle
                Toasts.shared.show(loc("Download finished"))
            } catch {
                let error = APIError.from(error)
                if error.code == "cancelled" { phase = .idle; return }
                // A refusal is final; a lost connection is not.
                if (400..<500).contains(error.status), error.status != 429 { forget() }
                // Another reason, such as a full phone, has to be said.
                phase = .failed(job != nil && error.isConnectionProblem ? loc("Could not finish the download. Try again to continue it.") : error.message)
            }
        }
    }

    func cancel() {
        task?.cancel()
        forget()
        phase = .idle
    }

    private func forget() {
        job = nil
        try? FileManager.default.removeItem(at: jobURL)
        if case .failed = phase { phase = .idle }
    }

    private func prepare() async throws {
        if job == nil {
            let answer = try await APIClient.shared.json("POST", "/api/tools/lecture-download", body: ["url": .string(address), "format": .string(kind.rawValue)])
            guard let id = answer.job_id.stringOrNil else { throw APIError(message: loc("Could not download lecture media.")) }
            let job = Job(id: id, url: address, kind: kind)
            self.job = job
            try? ToolsStorage.write(job, to: jobURL)
            phase = .preparing(answer.step_description.stringOrNil.map(AppLanguage.server) ?? loc("Preparing download…"))
        }
        guard let job else { return }
        let path = "/api/tools/lecture-download/\(job.id.pathEscaped)"
        var failures = 0
        while true {
            try Task.checkCancellation()
            let answer: JSONValue
            do { answer = try await APIClient.shared.json("GET", path); failures = 0 } catch {
                // The app was in the background, or the connection was away for a moment. The website goes on meanwhile.
                failures += 1
                guard APIError.from(error).isConnectionProblem, failures < 6 else { throw error }
                try await Task.sleep(for: .seconds(2 * Double(failures)))
                continue
            }
            switch answer.status.string {
            case "error":
                forget()
                throw APIError(message: answer.error.stringOrNil.map(AppLanguage.server) ?? loc("Could not download lecture media."))
            case "complete":
                let token = answer.download_token.string
                guard !token.isEmpty else { throw APIError(message: loc("Could not download lecture media.")) }
                try checkSpace(answer.size_bytes.doubleOrNil ?? 0)
                phase = .downloading(0)
                let target = free(answer.file_name.stringOrNil ?? "lecture.mp4")
                try await ToolsDownloader.shared.download(path + "/file", headers: ["X-Lecture-Download-Token": token], to: target) { self.phase = .downloading($0) }
                forget()
                defer { reload() }
                if target.pathExtension == "zip" { try await unpack(target) }
                return
            case "queued", "starting", "processing":
                phase = .preparing(answer.step_description.stringOrNil.map(AppLanguage.server) ?? loc("Preparing download…"))
            default: throw APIError(message: loc("Could not download lecture media."))
            }
            try await Task.sleep(for: .seconds(1.5))
        }
    }

    /// The website sends video and audio in one ZIP. On a phone two separate files are easier to use.
    private func unpack(_ archive: URL) async throws {
        phase = .unpacking
        let stem = archive.deletingPathExtension().lastPathComponent.replacingOccurrences(of: "lecture-media", with: "lecture")
        do {
            let entries = try await StoredArchive.extract(archive, into: folder) { [stem] in
                $0.hasSuffix(".mp3") ? "\(stem.replacingOccurrences(of: "lecture", with: "lecture-audio")).mp3" : "\(stem.replacingOccurrences(of: "lecture", with: "lecture-video")).mp4"
            }
            guard !entries.isEmpty else { return }
        } catch {
            if APIError.isCancellation(error) { throw error }
            throw APIError(message: loc("The video and the audio could not be taken out of the ZIP. It is in your downloads. Free up space and download it again."))
        }
        try? FileManager.default.removeItem(at: archive)
    }

    private func checkSpace(_ bytes: Double) throws {
        let available = (try? folder.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]).volumeAvailableCapacityForImportantUsage) ?? .max
        if Double(available) < bytes * (kind == .both ? 2.1 : 1.1) {
            throw APIError(message: loc("There is not enough free space for this file (\(Format.bytes(Int64(bytes)))). Free up space and try again."))
        }
    }

    private func free(_ name: String) -> URL { StoredArchive.free(folder, name) }

    static func saveToPhotos(_ item: Item) async throws {
        let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        guard status == .authorized || status == .limited else { throw APIError(message: loc("Allow access to Photos in Settings to save videos there.")) }
        let url = item.url
        do {
            try await PHPhotoLibrary.shared().performChanges { @Sendable in _ = PHAssetChangeRequest.creationRequestForAssetFromVideo(atFileURL: url) }
        } catch { throw APIError(message: loc("Photos could not save this video. Use Share and save it to Files.")) }
    }
}

/// Reads ZIP files whose entries are stored without compression, as the server makes them.
nonisolated enum StoredArchive {
    static func free(_ folder: URL, _ name: String) -> URL {
        let safe = name.fileNameSafe as NSString
        var url = folder.appending(path: safe as String), number = 2
        while FileManager.default.fileExists(atPath: url.path) {
            url = folder.appending(path: "\(safe.deletingPathExtension)-\(number).\(safe.pathExtension)")
            number += 1
        }
        return url
    }

    /// Copies the entries to a folder and gives their new addresses. `name` turns an entry name into a file name.
    /// When it fails nothing is left behind, because half a video looks like a whole one.
    @concurrent
    static func extract(_ archive: URL, into folder: URL, name: @Sendable (String) -> String) async throws -> [URL] {
        let input = try FileHandle(forReadingFrom: archive)
        defer { try? input.close() }
        let size = try input.seekToEnd()
        // The directory of the archive is announced in its last bytes.
        let tailSize = min(size, 65_557)
        try input.seek(toOffset: size - tailSize)
        let tail = [UInt8](try input.readToEnd() ?? Data())
        func number(_ bytes: [UInt8], _ offset: Int, _ count: Int) -> UInt64 {
            (0..<count).reduce(0) { $0 | UInt64(bytes[offset + $1]) << (8 * UInt64($1)) }
        }
        guard tail.count >= 22, let end = stride(from: tail.count - 22, through: 0, by: -1).first(where: { number(tail, $0, 4) == 0x0605_4B50 }) else { throw CocoaError(.fileReadCorruptFile) }
        let count = Int(number(tail, end + 10, 2)), directorySize = Int(number(tail, end + 12, 4)), directoryStart = number(tail, end + 16, 4)
        guard directoryStart != 0xFFFF_FFFF else { throw CocoaError(.fileReadTooLarge) }
        try input.seek(toOffset: directoryStart)
        let directory = [UInt8](try input.read(upToCount: directorySize) ?? Data())
        var offset = 0, result: [URL] = [], isDone = false
        defer { if !isDone { result.forEach { try? FileManager.default.removeItem(at: $0) } } }
        for _ in 0..<count {
            guard offset + 46 <= directory.count, number(directory, offset, 4) == 0x0201_4B50, number(directory, offset + 10, 2) == 0 else { throw CocoaError(.fileReadCorruptFile) }
            let length = number(directory, offset + 20, 4), nameLength = Int(number(directory, offset + 28, 2))
            let extra = Int(number(directory, offset + 30, 2)) + Int(number(directory, offset + 32, 2)), start = number(directory, offset + 42, 4)
            guard offset + 46 + nameLength <= directory.count, length != 0xFFFF_FFFF, start != 0xFFFF_FFFF else { throw CocoaError(.fileReadCorruptFile) }
            let entry = String(decoding: directory[offset + 46..<offset + 46 + nameLength], as: UTF8.self)
            offset += 46 + nameLength + extra
            try input.seek(toOffset: start)
            let header = [UInt8](try input.read(upToCount: 30) ?? Data())
            guard header.count == 30, number(header, 0, 4) == 0x0403_4B50 else { throw CocoaError(.fileReadCorruptFile) }
            try input.seek(toOffset: start + 30 + number(header, 26, 2) + number(header, 28, 2))
            let target = free(folder, name(entry))
            FileManager.default.createFile(atPath: target.path, contents: nil)
            result.append(target)
            let output = try FileHandle(forWritingTo: target)
            defer { try? output.close() }
            var left = length
            while left > 0 {
                guard let chunk = try input.read(upToCount: Int(min(left, 1 << 20))), !chunk.isEmpty else { throw CocoaError(.fileReadCorruptFile) }
                try output.write(contentsOf: chunk)
                left -= UInt64(chunk.count)
            }
        }
        isDone = true
        return result
    }
}
