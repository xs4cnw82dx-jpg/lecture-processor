import PDFKit
import SwiftUI

/// Marked text in a PDF: one rectangle for each line, in the coordinates of the page.
nonisolated struct PDFMark: Codable, Hashable, Identifiable, Sendable {
    var id = UUID().uuidString
    var page: Int
    var rects: [CGRect]
    var text: String
    var color = NotesHighlightColor.yellow
}

/// A PDF that belongs to a study pack. The file, the marks and the bookmarks are on this device: the website has no place for them.
nonisolated struct PackPDF: Codable, Hashable, Identifiable, Sendable {
    var id = UUID().uuidString
    var packID: String
    var title: String
    var pages: Int
    var addedAt = Date.now.timeIntervalSince1970
    /// Where reading stopped: the page and the height on it.
    var page = 0
    var top: Double?
    var openedAt: Double?
    var bookmarks: [Int] = []
    var marks: [PDFMark] = []
    /// Counts up when a newer file takes the place of this one. Lists from before this have none.
    var version: Int?
}

/// A page where a search found something.
nonisolated struct PDFHit: Hashable, Identifiable, Sendable {
    var fileID: String
    var page: Int
    /// How often the words are in the whole PDF.
    var count: Int
    var snippet: PDFSnippet
    var id: String { "\(fileID)-\(page)" }
}

/// A piece of text around a result.
nonisolated struct PDFSnippet: Hashable, Sendable {
    var before = "", match = "", after = ""

    init(_ text: String, _ range: Range<String.Index>, reach: Int = 45) {
        let from = text.index(range.lowerBound, offsetBy: -reach, limitedBy: text.startIndex) ?? text.startIndex, to = text.index(range.upperBound, offsetBy: reach * 2, limitedBy: text.endIndex) ?? text.endIndex
        func clean(_ part: Substring) -> String { part.split(whereSeparator: \.isWhitespace).joined(separator: " ") }
        var lead = clean(text[from..<range.lowerBound]), tail = clean(text[range.upperBound..<to])
        // Starts and ends with a whole word.
        if from > text.startIndex, let space = lead.firstIndex(of: " ") { lead = "…" + lead[lead.index(after: space)...] }
        if to < text.endIndex, let space = tail.lastIndex(of: " ") { tail = tail[..<space] + "…" }
        before = lead + (range.lowerBound > text.startIndex && text[text.index(before: range.lowerBound)].isWhitespace && !lead.isEmpty ? " " : "")
        match = clean(text[range])
        after = (range.upperBound < text.endIndex && text[range.upperBound].isWhitespace ? " " : "") + tail
    }
}

/// A PDF that is copied only when it is really shared. A menu makes its share button at once, also when nobody opens it.
nonisolated struct SharedPDF: Transferable {
    var id: String
    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(exportedContentType: .pdf) { shared in SentTransferredFile(try await PDFShelf.shared.named(shared.id)) }
    }
}

/// Finds words in the text of pages, without looking at capitals and accents. A line break counts as a space.
nonisolated enum PDFFinder {
    static func flat(_ text: String) -> String {
        // The same length in UTF-16, so a place in it is a place in the page.
        String(decoding: text.utf16.map { [10, 13, 9, 0xA0].contains($0) ? 32 : $0 }, as: UTF16.self)
    }
    static func ranges(of query: String, in flat: String) -> [Range<String.Index>] {
        let query = query.trimmed
        guard !query.isEmpty else { return [] }
        // In a string of Foundation this is ten times faster than in one of Swift, and there are hundreds of pages.
        let text = NSMutableString(string: flat)
        var found: [Range<String.Index>] = [], start = 0
        while start < text.length {
            let hit = text.range(of: query, options: [.caseInsensitive, .diacriticInsensitive], range: NSRange(location: start, length: text.length - start))
            guard hit.location != NSNotFound, hit.length > 0 else { break }
            if let range = Range(hit, in: flat) { found.append(range) }
            start = NSMaxRange(hit)
        }
        return found
    }
    /// The first page with the words, and how often they are in the whole text. When they never stand together, a page that has all of them counts.
    static func hit(_ query: String, in pages: [String], fileID: String) -> PDFHit? {
        var first: (Int, PDFSnippet)?, count = 0
        for (index, text) in pages.enumerated() {
            let found = ranges(of: query, in: text)
            count += found.count
            if first == nil, let range = found.first { first = (index, PDFSnippet(text, range)) }
        }
        if let first { return PDFHit(fileID: fileID, page: first.0, count: count, snippet: first.1) }
        let words = query.split(whereSeparator: \.isWhitespace).map(String.init)
        guard words.count > 1 else { return nil }
        for (index, text) in pages.enumerated() {
            let places = words.map { ranges(of: $0, in: text).first }
            if places.allSatisfy({ $0 != nil }), let range = places[0] { return PDFHit(fileID: fileID, page: index, count: 0, snippet: PDFSnippet(text, range)) }
        }
        return nil
    }
}

/// The PDFs of all study packs on this device.
@Observable
final class PDFShelf {
    static let shared = PDFShelf()

    private nonisolated struct Saved: Codable { var files: [PackPDF] = [] }
    private var saved = Saved()
    @ObservationIgnored private var uid = ""
    @ObservationIgnored private let root: URL
    /// The text by page, for searching in everything at once.
    @ObservationIgnored private var texts: [String: [String]] = [:]

    init(root: URL = URL.applicationSupportDirectory.appending(path: "PDF")) { self.root = root }

    var files: [PackPDF] { saved.files }
    func files(of packID: String) -> [PackPDF] { saved.files.filter { $0.packID == packID }.sorted { ($0.addedAt, $0.title) < ($1.addedAt, $1.title) } }
    func file(_ id: String) -> PackPDF? { saved.files.first { $0.id == id } }

    func activate() { load(AuthStore.shared.isSignedIn ? AuthStore.shared.account?.uid ?? "" : "") }
    func load(_ account: String) {
        guard account != uid else { return }
        uid = account
        texts = [:]
        saved = Saved()
        guard !uid.isEmpty else { return }
        if let value = ToolsStorage.read(Saved.self, from: list) { saved = value } else if FileManager.default.fileExists(atPath: list.path) {
            // Marks and bookmarks are nowhere else, so a list that cannot be read is kept instead of written over.
            try? FileManager.default.moveItem(at: list, to: home.appending(path: "list-unreadable-\(Int(Date.now.timeIntervalSince1970)).json"))
        }
    }
    private var home: URL { folder(root.appending(path: uid.fileNameSafe)) }
    private var list: URL { home.appending(path: "list.json") }
    private func folder(_ url: URL) -> URL {
        if !FileManager.default.fileExists(atPath: url.path) { try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true) }
        return url
    }
    func url(_ id: String) -> URL { folder(home.appending(path: "files")).appending(path: id.fileNameSafe + ".pdf") }
    func textFile(_ id: String) -> URL { text(id) }
    private func text(_ id: String) -> URL { folder(home.appending(path: "text")).appending(path: id.fileNameSafe + ".json") }
    /// The white margins of the pages, worked out when a PDF is opened for the first time.
    func margins(_ id: String) -> URL { folder(home.appending(path: "margins")).appending(path: id.fileNameSafe + ".json") }

    private func save() { if !uid.isEmpty { try? ToolsStorage.write(saved, to: list) } }
    func update(_ id: String, _ change: (inout PackPDF) -> Void) {
        guard let index = saved.files.firstIndex(where: { $0.id == id }) else { return }
        change(&saved.files[index])
        save()
    }

    // MARK: Adding and removing

    /// Puts a copy of a PDF with a pack. A newer version with the same id keeps the marks, the bookmarks and the place.
    @discardableResult
    func add(_ source: URL, packID: String, title: String? = nil, id: String = UUID().uuidString) async throws -> PackPDF {
        guard !uid.isEmpty else { throw APIError(message: loc("Please sign in again.")) }
        let account = uid, target = url(id), staged = target.deletingPathExtension().appendingPathExtension("new")
        let pages = try await Task.detached {
            // The version that is there stays until the new one turns out to be good.
            try? FileManager.default.removeItem(at: staged)
            try FileManager.default.copyItem(at: source, to: staged)
            guard let document = PDFDocument(url: staged) else { try? FileManager.default.removeItem(at: staged); throw APIError(message: loc("This file is not a PDF that can be opened.")) }
            guard !document.isLocked else { try? FileManager.default.removeItem(at: staged); throw APIError(message: loc("This PDF has a password. Save it without one first.")) }
            return (0..<document.pageCount).map { PDFFinder.flat(document.page(at: $0)?.string ?? "") }
        }.value
        guard account == uid else { try? FileManager.default.removeItem(at: staged); throw CancellationError() }
        try? FileManager.default.removeItem(at: target)
        try FileManager.default.moveItem(at: staged, to: target)
        await PDFPictures.shared.forget(target)
        try? ToolsStorage.write(pages, to: text(id))
        texts[id] = pages
        var file = PackPDF(id: id, packID: packID, title: title ?? source.deletingPathExtension().lastPathComponent, pages: pages.count)
        // Asked now and not before the copying: somebody can have read and marked meanwhile.
        if let old = self.file(id) {
            (file.addedAt, file.page, file.top, file.openedAt, file.version) = (old.addedAt, max(0, min(old.page, file.pages - 1)), old.top, old.openedAt, (old.version ?? 0) + 1)
            (file.bookmarks, file.marks) = (old.bookmarks.filter { $0 < file.pages }, old.marks.filter { $0.page < file.pages })
            try? FileManager.default.removeItem(at: margins(id))
        }
        saved.files.removeAll { $0.id == id }
        saved.files.append(file)
        save()
        return file
    }
    func remove(_ id: String) {
        for url in [url(id), text(id), margins(id)] { try? FileManager.default.removeItem(at: url) }
        texts[id] = nil
        saved.files.removeAll { $0.id == id }
        save()
    }
    func removeAll(of packID: String) { files(of: packID).map(\.id).forEach(remove) }

    /// A copy with a name that people can read, for sharing.
    func named(_ id: String) throws -> URL {
        guard let file = file(id) else { throw APIError(message: loc("This file is not a PDF that can be opened.")) }
        let place = FileManager.default.temporaryDirectory.appending(path: "pdf-" + id.fileNameSafe)
        // A copy of an earlier time can be another version.
        try? FileManager.default.removeItem(at: place)
        let target = folder(place).appending(path: file.title.fileNameSafe + ".pdf")
        try FileManager.default.copyItem(at: url(id), to: target)
        return target
    }

    // MARK: Searching

    /// Looks through the text of all PDFs, or of those with these packs. The one with the most results comes first.
    func search(_ query: String, in packIDs: Set<String>? = nil) async -> [PDFHit] {
        let wanted = saved.files.filter { packIDs?.contains($0.packID) ?? true }, known = texts, places = Dictionary(wanted.map { ($0.id, text($0.id)) }, uniquingKeysWith: { first, _ in first }), account = uid
        guard query.trimmed.count >= 2, !wanted.isEmpty else { return [] }
        let (hits, read) = await Self.look(for: query, in: wanted.map(\.id), known: known, places: places)
        if account == uid { texts.merge(read) { old, _ in old } }
        let titles = Dictionary(wanted.map { ($0.id, $0.title) }, uniquingKeysWith: { first, _ in first })
        // A subject in the title is what people look for first.
        func rank(_ hit: PDFHit) -> Int { hit.count + (titles[hit.fileID]?.hasWords(of: query) == true ? 10_000 : 0) }
        return hits.sorted { (rank($0), titles[$1.fileID] ?? "") > (rank($1), titles[$0.fileID] ?? "") }
    }

    /// Away from the main thread, but still part of the search on screen: that one stops with the next letter.
    @concurrent private nonisolated static func look(for query: String, in ids: [String], known: [String: [String]], places: [String: URL]) async -> ([PDFHit], [String: [String]]) {
        var read: [String: [String]] = [:], hits: [PDFHit] = []
        for id in ids {
            if Task.isCancelled { break }
            let pages = known[id] ?? places[id].flatMap { ToolsStorage.read([String].self, from: $0) } ?? []
            if known[id] == nil { read[id] = pages }
            if let hit = PDFFinder.hit(query, in: pages, fileID: id) { hits.append(hit) }
        }
        return (hits, read)
    }

    // MARK: From the Mac

    /// The folder where PDFs arrive over the cable: `manifest.json` with `files` (`id`, `pack_id`, `title`, `file`), and `files/`.
    var incoming: URL { root.appending(path: "incoming") }

    /// Takes over PDFs. When something did not arrive yet, everything stays for the next time.
    @discardableResult
    func takeIncoming() async -> Int {
        guard !uid.isEmpty else { return 0 }
        let source = incoming, account = uid, manifest = source.appending(path: "manifest.json")
        guard let value = ToolsStorage.read(JSONValue.self, from: manifest) else { return 0 }
        let rows = value.files.array
        func place(_ row: JSONValue) -> URL { source.appending(path: "files").appending(path: row.file.string) }
        guard !rows.isEmpty, rows.allSatisfy({ !$0.id.string.isEmpty && !$0.pack_id.string.isEmpty && FileManager.default.fileExists(atPath: place($0).path) }) else { return 0 }
        var count = 0
        for (index, row) in rows.enumerated() {
            guard account == uid else { return count }
            let isNew = file(row.id.string) == nil
            guard let added = try? await add(place(row), packID: row.pack_id.string, title: row.title.string, id: row.id.string) else { continue }
            // In the order of the list.
            if isNew { update(added.id) { $0.addedAt += Double(index) / 1000 } }
            count += 1
        }
        try? FileManager.default.removeItem(at: source)
        return count
    }
    func takeAndTell() {
        activate()
        guard !isTaking, FileManager.default.fileExists(atPath: incoming.path) else { return }
        isTaking = true
        Task {
            let count = await takeIncoming()
            isTaking = false
            if count > 0 { Toasts.shared.show(count == 1 ? loc("1 PDF added") : loc("\(count) PDFs added")) }
        }
    }
    @ObservationIgnored private var isTaking = false
}
