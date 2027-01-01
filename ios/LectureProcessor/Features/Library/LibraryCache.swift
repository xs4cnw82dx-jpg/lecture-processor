import CryptoKit
import Foundation

/// Library data on this device, in one folder per account.
///
/// `Library/` holds copies of server data and disappears when the account signs out.
/// `LibraryDrafts/` holds work that the server does not have yet. As on the website it stays
/// after signing out, only opens for the same account and expires after 30 days.
nonisolated enum LibraryCache {
    static let maxPacks = 60, maxBytes: Int64 = 40 * 1024 * 1024, draftAge: TimeInterval = 30 * 24 * 3600

    private static func root(_ name: String) -> URL { URL.applicationSupportDirectory.appending(path: name, directoryHint: .isDirectory) }
    private static func key(_ account: String) -> String { SHA256.hash(data: Data(account.utf8)).prefix(12).map { String(format: "%02x", $0) }.joined() }
    private static func file(_ root: URL, _ account: String, _ name: String) -> URL { root.appending(path: "\(key(account))/\(name.pathEscaped).json") }

    // MARK: Copies of server data

    @concurrent static func save(_ value: JSONValue, _ name: String, account: String) async {
        let url = file(root("Library"), account, name)
        write(value, to: url)
        if name.hasPrefix("pack-") { trim(url.deletingLastPathComponent()) }
    }

    @concurrent static func read(_ name: String, account: String) async -> (value: JSONValue, savedAt: Date)? {
        let url = file(root("Library"), account, name)
        guard let data = try? Data(contentsOf: url), let value = JSONValue(json: data) else { return nil }
        let date = (try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
        return (value, date)
    }

    static func remove(_ name: String, account: String) { try? FileManager.default.removeItem(at: file(root("Library"), account, name)) }

    /// Removes the copies of every other account, or of all accounts after signing out.
    static func purge(keeping account: String?) {
        let folder = root("Library"), keep = account.map(key)
        for url in (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? [] where url.lastPathComponent != keep {
            try? FileManager.default.removeItem(at: url)
        }
    }

    /// Drops the packs that were opened longest ago.
    private static func trim(_ folder: URL) {
        let keys: Set<URLResourceKey> = [.contentModificationDateKey, .fileSizeKey]
        let files = ((try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: Array(keys))) ?? [])
            .filter { $0.lastPathComponent.hasPrefix("pack-") }
            .map { url in (url, try? url.resourceValues(forKeys: keys)) }
            .sorted { ($0.1?.contentModificationDate ?? .distantPast) > ($1.1?.contentModificationDate ?? .distantPast) }
        var bytes: Int64 = 0
        for (index, item) in files.enumerated() {
            bytes += Int64(item.1?.fileSize ?? 0)
            if index >= maxPacks || (index > 0 && bytes > maxBytes) { try? FileManager.default.removeItem(at: item.0) }
        }
    }

    // MARK: Unsent work

    /// Writing, reading and removing drafts happens in order, so an older version can never come after a newer one.
    private static let drafting = DispatchQueue(label: "com.lectureprocessor.drafts", qos: .userInitiated)

    /// Waits until the draft is on the disk.
    @discardableResult
    static func saveDraft(_ value: some Encodable, _ name: String, account: String) -> Bool { drafting.sync { write(value, to: file(root("LibraryDrafts"), account, name)) } }

    /// While somebody types. A pack with a thousand items takes too long to do it in between two letters.
    static func saveDraftLater(_ value: some Encodable & Sendable, _ name: String, account: String) async -> Bool {
        await withCheckedContinuation { done in drafting.async { done.resume(returning: write(value, to: file(root("LibraryDrafts"), account, name))) } }
    }

    static func draft<T: Decodable>(_ name: String, account: String, as type: T.Type = T.self) -> T? {
        drafting.sync { try? Data(contentsOf: file(root("LibraryDrafts"), account, name)) }.flatMap { try? JSONDecoder().decode(T.self, from: $0) }
    }

    static func removeDraft(_ name: String, account: String) { drafting.sync { try? FileManager.default.removeItem(at: file(root("LibraryDrafts"), account, name)) } }

    /// Names of drafts with a prefix, after removing expired ones.
    static func drafts(_ prefix: String, account: String) -> [String] {
        let folder = root("LibraryDrafts").appending(path: key(account))
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        return files.compactMap { url in
            if let date = try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate, -date.timeIntervalSinceNow > draftAge {
                try? FileManager.default.removeItem(at: url)
                return nil
            }
            let name = url.deletingPathExtension().lastPathComponent.removingPercentEncoding ?? ""
            return name.hasPrefix(prefix) ? name : nil
        }
    }

    @discardableResult
    private static func write(_ value: some Encodable, to url: URL) -> Bool {
        do {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONEncoder().encode(value).write(to: url, options: .atomic)
            var folder = url.deletingLastPathComponent().deletingLastPathComponent(), values = URLResourceValues()
            values.isExcludedFromBackup = folder.lastPathComponent == "Library"
            try? folder.setResourceValues(values)
            return true
        } catch { return false }
    }
}

/// Clears the copies of an account as soon as it signs out or another account signs in.
enum LibraryAccount {
    private static var watching = false

    static var current: String? { AuthStore.shared.isSignedIn ? AuthStore.shared.account?.uid : nil }

    static func watch() {
        guard !watching else { return }
        watching = true
        check()
    }

    private static func check() {
        let account = withObservationTracking { current } onChange: { Task { @MainActor in check() } }
        LibraryCache.purge(keeping: account)
        LibraryStore.shared.use(account: account)
    }
}
