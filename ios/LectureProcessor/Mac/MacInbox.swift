#if os(macOS)
import Foundation

/// Takes over files that were put in `~/Library/Application Support/Management Import/<bundle identifier>`. They go to the same
/// place in the app's own folder: `Runs/incoming.json` there becomes `Runs/incoming.json` here, as the cable does for an iPhone.
/// A copy of what an iPhone keeps works too, as long as the app has nothing of that kind yet.
enum MacInbox {
    static var folder: URL? {
        // Inside the sandbox the home folder is that of the app.
        guard let home = getpwuid(getuid())?.pointee.pw_dir, let id = Bundle.main.bundleIdentifier else { return nil }
        return URL(filePath: String(cString: home), directoryHint: .isDirectory).appending(path: "Library/Application Support/Management Import/\(id)", directoryHint: .isDirectory)
    }

    /// - Parameter onlyNew: While the app is open only files named "incoming" are read, because the stores are already loaded.
    /// - Returns: How many files were taken over.
    @discardableResult
    static func take(from source: URL? = folder, to target: URL = .applicationSupportDirectory, onlyNew: Bool = false) -> Int {
        let files = FileManager.default
        guard let source, files.fileExists(atPath: source.path), let found = files.enumerator(at: source, includingPropertiesForKeys: [.isRegularFileKey], options: [.skipsHiddenFiles]) else { return 0 }
        let root = source.resolvingSymlinksInPath().path(percentEncoded: false)
        var items: [(from: URL, path: String)] = []
        for case let file as URL in found where (try? file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true {
            let path = file.resolvingSymlinksInPath().path(percentEncoded: false)
            guard path.hasPrefix(root) else { continue }
            let place = String(path.dropFirst(root.count)).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            if !onlyNew || place.contains("incoming") { items.append((file, place)) }
        }
        var count = 0
        // A list of files goes last, so what it names is there.
        for item in items.sorted(by: { (isList($0.path) ? 1 : 0, $0.path) < (isList($1.path) ? 1 : 0, $1.path) }) {
            let place = target.appending(path: item.path), isNew = item.path.contains("incoming")
            // What the app has of its own is never written over.
            guard isNew || !files.fileExists(atPath: place.path), files.fileExists(atPath: item.from.path) else { continue }
            do {
                try files.createDirectory(at: place.deletingLastPathComponent(), withIntermediateDirectories: true)
                if isNew { try? files.removeItem(at: place) }
                try files.moveItem(at: item.from, to: place)
                count += 1
            } catch { continue }
        }
        return count
    }
    private static func isList(_ path: String) -> Bool { ["manifest.json", "list.json", "shelf.json"].contains((path as NSString).lastPathComponent) }
}
#endif
