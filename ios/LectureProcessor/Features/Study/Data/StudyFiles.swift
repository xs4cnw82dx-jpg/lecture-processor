import Foundation

/// JSON files of one account on this device. Writes happen in order on a background
/// queue; a read waits for writes that are still running.
nonisolated final class StudyFiles: Sendable {
    private static let queue = DispatchQueue(label: "com.lectureprocessor.study-files", qos: .utility)
    private let folder: URL

    /// - Parameter keep: progress must survive; copies of server data may be removed by the system.
    init(uid: String, keep: Bool) {
        let root = keep ? URL.applicationSupportDirectory : URL.cachesDirectory
        folder = root.appending(path: "Study").appending(path: uid.pathEscaped)
    }

    func read<Value: Decodable>(_ name: String, as type: Value.Type = Value.self) -> Value? {
        let url = url(name)
        guard let data = Self.queue.sync(execute: { try? Data(contentsOf: url) }) else { return nil }
        if Value.self == JSONValue.self { return JSONValue(json: data) as? Value }
        return try? JSONDecoder().decode(Value.self, from: data)
    }
    /// Without reading it. A pack can be a few hundred kilobytes.
    func has(_ name: String) -> Bool {
        let path = url(name).path(percentEncoded: false)
        return Self.queue.sync { FileManager.default.fileExists(atPath: path) }
    }
    func write<Value: Encodable>(_ name: String, _ value: @escaping @Sendable () -> Value) {
        let url = url(name), folder = folder
        Self.queue.async {
            guard let data = try? JSONEncoder().encode(value()) else { return }
            try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try? data.write(to: url, options: .atomic)
        }
    }
    func remove(_ name: String) {
        let url = url(name)
        Self.queue.async { try? FileManager.default.removeItem(at: url) }
    }
    /// Names that start with a prefix, without the extension.
    func names(prefix: String) -> [String] {
        Self.queue.sync { (try? FileManager.default.contentsOfDirectory(atPath: folder.path(percentEncoded: false))) ?? [] }
            .filter { $0.hasPrefix(prefix) && $0.hasSuffix(".json") }
            .map { String($0.dropLast(5)) }
            .map { $0.removingPercentEncoding ?? $0 }
    }
    /// Waits until everything is on disk.
    static func finishWriting() { queue.sync {} }

    private func url(_ name: String) -> URL { URL(filePath: folder.path(percentEncoded: false) + "/" + name.pathEscaped + ".json") }
}

extension StudyDevice {
    /// The id under which this phone counts. It has to stay the same, because an account can have 32 of them, and it
    /// must not reach a second phone through a backup, because two phones with one id would lose each other's counts.
    nonisolated static func current() -> String {
        let folder = URL.applicationSupportDirectory.appending(path: "Study"), file = folder.appending(path: "device")
        let data = Keychain.read("study-device") ?? (try? Data(contentsOf: file))
        if let id = data.flatMap({ String(data: $0, encoding: .utf8) }), isValid(id) { return id }
        let id = "ios_" + UUID().uuidString.lowercased()
        Keychain.write(Data(id.utf8), for: "study-device")
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? Data(id.utf8).write(to: file, options: .atomic)
        var url = file, values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? url.setResourceValues(values)
        return id
    }
}
