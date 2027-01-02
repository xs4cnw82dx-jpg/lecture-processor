import Foundation
import Observation

/// The folders and packs of the signed-in account, shared by all library screens.
@Observable
final class LibraryStore {
    static let shared = LibraryStore()

    enum Sort: String, CaseIterable, Identifiable {
        case newest, oldest, title
        var id: String { rawValue }
        var label: String {
            switch self {
            case .newest: loc("Newest first")
            case .oldest: loc("Oldest first")
            case .title: loc("Title")
            }
        }
    }

    private(set) var folders: [LibraryFolder] = []
    private(set) var packs: [LibraryPack] = []
    /// Packs that are part of an active study plan.
    private var membership: Set<String> = []
    /// The plan itself knows best, and changes first.
    var plannedIDs: Set<String> { PlanStore.shared.isLoaded ? PlanStore.shared.packIDs : membership }
    private(set) var hasMore = false
    /// False for a copy from this device, which has no place to continue from.
    var canLoadMore: Bool { hasMore && !cursor.isEmpty }
    private(set) var loaded = false
    private(set) var error: APIError?
    /// Why the next page did not come.
    private(set) var pageError: APIError?
    /// Set while the list on screen comes from this device.
    private(set) var savedAt: Date?
    /// Kept on this device, as the website does in the browser.
    private(set) var pinnedFolderIDs: [String] = []
    var sort: Sort = Sort(rawValue: UserDefaults.standard.string(forKey: "librarySort") ?? "") ?? .newest {
        didSet { UserDefaults.standard.set(sort.rawValue, forKey: "librarySort") }
    }

    private(set) var account: String?
    private var cursor = ""
    private var refreshing: Task<Void, Never>?
    private var loadingPage: Task<Void, Never>?
    private var refreshedAt = Date.distantPast
    private var finishedJobs = 0

    private init() {}

    func use(account next: String?) {
        guard next != account else { return }
        account = next
        refreshing?.cancel()
        loadingPage?.cancel()
        (refreshing, loadingPage) = (nil, nil)
        folders = []; packs = []; membership = []; pinnedFolderIDs = []
        hasMore = false; loaded = false; error = nil; pageError = nil; savedAt = nil; cursor = ""
        refreshedAt = .distantPast
        if let next { pinnedFolderIDs = UserDefaults.standard.stringArray(forKey: "pinnedFolders-\(next)") ?? [] }
    }

    // MARK: Loading

    /// Shows the copy on this device first, then asks the server when the list is not recent.
    /// `jobs` counts the finished jobs: each of them can have made a pack.
    func start(jobs: Int? = nil) async {
        LibraryAccount.watch()
        guard let account else { return }
        if let jobs, jobs != finishedJobs { finishedJobs = jobs; refreshedAt = .distantPast }
        if !loaded, let copy = await LibraryCache.read("list", account: account), !loaded, self.account == account {
            apply(folders: copy.value.folders, packs: copy.value.study_packs, planned: copy.value.pack_ids)
            hasMore = copy.value.has_more.bool
            savedAt = copy.savedAt
            loaded = true
        }
        if savedAt != nil || !loaded || -refreshedAt.timeIntervalSinceNow > (Platform.isMac ? 300 : 30) { await refresh() }
    }

    /// These packs exist. One that is not in the list was made on another screen, so the next start asks the server.
    func expect(_ packIDs: [String]) {
        if packIDs.contains(where: { pack($0) == nil }) { refreshedAt = .distantPast }
    }

    /// Asks the server again. Several screens can ask at the same time and share one request.
    func refresh() async {
        if refreshing == nil { refreshing = Task { await load() } }
        await finishRefreshing()
    }
    /// After a change here. A request that already left can still answer with the old list, so it is replaced.
    func reload() async {
        refreshing?.cancel()
        refreshing = Task { await load() }
        await finishRefreshing()
    }
    private func finishRefreshing() async {
        while let task = refreshing {
            await task.value
            if refreshing == task { refreshing = nil }
        }
    }

    private func load() async {
        guard let account else { return }
        do {
            async let folderAnswer = APIClient.shared.json("GET", "/api/study-folders")
            async let planAnswer = try? APIClient.shared.json("GET", "/api/study-plan/membership")
            var page = try await Self.page(after: "")
            var rows = page.study_packs.array
            // Keeps the rows that were already loaded on screen.
            let wanted = min(packs.count, 500)
            while page.has_more.bool, rows.count < wanted {
                page = try await Self.page(after: page.next_cursor.string)
                rows += page.study_packs.array
            }
            let folders = try await folderAnswer.folders, planned = await planAnswer?.pack_ids ?? JSONValue(Array(membership))
            guard self.account == account, !Task.isCancelled else { return }
            apply(folders: folders, packs: .array(rows), planned: planned)
            hasMore = page.has_more.bool
            cursor = page.next_cursor.string
            error = nil
            pageError = nil
            savedAt = nil
            loaded = true
            refreshedAt = .now
            await LibraryCache.save(["folders": folders, "study_packs": .array(rows), "pack_ids": planned, "has_more": .bool(hasMore)], "list", account: account)
            await LibraryOutbox.sendAll(account: account)
        } catch {
            guard self.account == account, !APIError.isCancellation(error) else { return }
            self.error = .from(error)
        }
    }

    private static func page(after cursor: String) async throws -> JSONValue {
        try await APIClient.shared.json("GET", "/api/study-packs", query: ["limit": String(LibraryLimits.pageSize), "after": cursor.isEmpty ? nil : cursor])
    }

    private func apply(folders: JSONValue, packs: JSONValue, planned: JSONValue) {
        self.folders = folders.array.map(LibraryFolder.init)
        var seen = Set<String>()
        self.packs = packs.array.map(LibraryPack.init).filter { !$0.id.isEmpty && seen.insert($0.id).inserted }
        membership = Set(planned.strings)
        let known = Set(self.folders.map(\.id))
        if pinnedFolderIDs.contains(where: { !known.contains($0) }) { pinnedFolderIDs.removeAll { !known.contains($0) }; savePins() }
    }

    func loadMore() async {
        if loadingPage == nil {
            guard canLoadMore else { return }
            loadingPage = Task { await loadPage() }
        }
        guard let task = loadingPage else { return }
        await task.value
        if loadingPage == task { loadingPage = nil }
    }

    private func loadPage() async {
        let start = cursor, account = account
        pageError = nil
        do {
            let page = try await Self.page(after: start)
            // A refresh in the meantime has its own place to continue from.
            guard self.account == account, cursor == start, !Task.isCancelled else { return }
            let known = Set(packs.map(\.id))
            packs += page.study_packs.array.map(LibraryPack.init).filter { !known.contains($0.id) }
            hasMore = page.has_more.bool
            cursor = page.next_cursor.string
        } catch { if self.account == account, !APIError.isCancellation(error) { pageError = .from(error) } }
    }

    /// The numbers and contents of folders, search and sorting by title need the whole library.
    func loadAll() async {
        while canLoadMore, !Task.isCancelled {
            let place = cursor
            await loadMore()
            if cursor == place { return }
        }
    }

    // MARK: Reading

    func folder(_ id: String) -> LibraryFolder? { folders.first { $0.id == id } }
    func pack(_ id: String) -> LibraryPack? { packs.first { $0.id == id } }

    func subfolders(of parentID: String) -> [LibraryFolder] {
        let known = Set(folders.map(\.id)).union(["", "__interviews__", "__voice_notes__"])
        return folders
            // A folder whose parent no longer exists shows at the top.
            .filter { $0.parentID == parentID || (parentID.isEmpty && !known.contains($0.parentID)) }
            .sorted { left, right in
                let pins = (pinnedFolderIDs.firstIndex(of: left.id) ?? .max, pinnedFolderIDs.firstIndex(of: right.id) ?? .max)
                if pins.0 != pins.1 { return pins.0 < pins.1 }
                if left.sortOrder != right.sortOrder { return left.sortOrder < right.sortOrder }
                if left.createdAt != right.createdAt { return left.createdAt > right.createdAt }
                return left.name.localizedStandardCompare(right.name) == .orderedAscending
            }
    }

    func descendants(of id: String) -> Set<String> {
        var found = Set<String>(), queue = [id]
        while let next = queue.popLast() {
            for child in folders where child.parentID == next && found.insert(child.id).inserted { queue.append(child.id) }
        }
        return found
    }

    func sorted(_ packs: [LibraryPack]) -> [LibraryPack] {
        switch sort {
        case .newest: packs.sorted { $0.createdAt > $1.createdAt }
        case .oldest: packs.sorted { $0.createdAt < $1.createdAt }
        case .title: packs.sorted { $0.displayTitle.localizedStandardCompare($1.displayTitle) == .orderedAscending }
        }
    }

    /// The folders around a folder, from the top down.
    func ancestors(of folder: LibraryFolder) -> [LibraryFolder] {
        var found: [LibraryFolder] = []
        while let next = self.folder((found.first ?? folder).parentID), next.id != folder.id, !found.contains(where: { $0.id == next.id }) { found.insert(next, at: 0) }
        return found
    }

    /// Packs in a folder and everything below it.
    func packs(inside folderID: String) -> [LibraryPack] {
        let ids = descendants(of: folderID).union([folderID])
        return packs.filter { ids.contains($0.folderID) }
    }

    // MARK: Folders

    // The server has accepted a change when it shows here. The list from the server follows, without waiting for it.

    /// Creates a folder, or changes it when `id` is given.
    @discardableResult
    func saveFolder(_ fields: JSONValue, id: String?) async throws -> String {
        if let id {
            _ = try await APIClient.shared.json("PATCH", LibraryAPI.folder(id), body: fields)
            if let index = folders.firstIndex(where: { $0.id == id }) { folders[index].take(fields) }
            for index in packs.indices where packs[index].folderID == id { packs[index].folderName = folder(id)?.name ?? "" }
            later()
            return id
        }
        let new = try await APIClient.shared.json("POST", "/api/study-folders", body: fields).folder_id.string
        // The place the server gives it: behind sorted folders, and the newest first among the others.
        if !new.isEmpty, folder(new) == nil {
            var folder = LibraryFolder(["folder_id": .string(new), "created_at": .number(Date.now.timeIntervalSince1970), "sort_order": 1_000_000])
            folder.take(fields)
            folders.append(folder)
        }
        later()
        return new
    }

    func deleteFolder(_ id: String) async throws {
        do { _ = try await APIClient.shared.json("DELETE", LibraryAPI.folder(id)) } catch let error as APIError where error.status == 404 {} // Already deleted somewhere else.
        let parent = folder(id)?.parentID ?? ""
        folders.removeAll { $0.id == id }
        for index in folders.indices where folders[index].parentID == id { folders[index].parentID = parent }
        for index in packs.indices where packs[index].folderID == id { packs[index].folderID = ""; packs[index].folderName = "" }
        pinnedFolderIDs.removeAll { $0 == id }
        savePins()
        later()
    }

    /// Stops the running load right away: its answer is from before the change.
    private func later() {
        refreshing?.cancel()
        refreshing = Task { await load() }
        Task { await finishRefreshing() }
    }

    func togglePin(_ id: String) {
        if let index = pinnedFolderIDs.firstIndex(of: id) { pinnedFolderIDs.remove(at: index) } else {
            guard pinnedFolderIDs.count < LibraryLimits.pinnedFolders else {
                Toasts.shared.show(loc("You can pin up to 5 folders. Unpin one first."), error: true)
                return
            }
            pinnedFolderIDs.append(id)
        }
        savePins()
    }
    private func savePins() { if let account { UserDefaults.standard.set(pinnedFolderIDs, forKey: "pinnedFolders-\(account)") } }

    // MARK: Packs

    func move(_ ids: [String], to folderID: String) async throws {
        if ids.count == 1 {
            _ = try await APIClient.shared.json("PATCH", LibraryAPI.pack(ids[0]), body: ["folder_id": .string(folderID)])
        } else {
            for start in stride(from: 0, to: ids.count, by: LibraryLimits.bulkMove) {
                let part = Array(ids[start..<min(start + LibraryLimits.bulkMove, ids.count)])
                _ = try await APIClient.shared.json("PATCH", "/api/study-packs/bulk-folder", body: ["study_pack_ids": JSONValue(part), "folder_id": .string(folderID)])
            }
        }
        let name = folder(folderID)?.name ?? ""
        for index in packs.indices where ids.contains(packs[index].id) { packs[index].folderID = folderID; packs[index].folderName = name }
        later()
    }

    /// Changes fields that are not part of the learning content, such as the title.
    func update(_ id: String, _ fields: JSONValue) async throws {
        _ = try await APIClient.shared.json("PATCH", LibraryAPI.pack(id), body: fields)
        if let title = fields.title.stringOrNil, let index = packs.firstIndex(where: { $0.id == id }) { packs[index].title = title }
        later()
    }

    /// Deletes packs one by one, as the website does. Reports how far it came when one fails.
    func delete(_ ids: [String]) async throws {
        for id in ids {
            do { _ = try await APIClient.shared.json("DELETE", LibraryAPI.pack(id)) } catch let error as APIError where error.status == 404 || error.payload.deleted.bool {
                // Already gone. With `deleted` the server still has to clean up its media.
            }
            packs.removeAll { $0.id == id }
            PDFShelf.shared.removeAll(of: id)
            if AudioPlayer.shared.sourceID == id { AudioPlayer.shared.stop() }
            if let account {
                LibraryCache.remove("pack-\(id)", account: account)
                LibraryCache.removeDraft("pack-\(id)", account: account)
                LibraryCache.removeDraft("highlights-\(id)", account: account)
                LibraryCache.removeDraft(PackProgress.name(id), account: account)
            }
        }
        later()
    }

    /// Shows a saved edit at once, before the next refresh.
    func replace(_ pack: LibraryPack) {
        if let index = packs.firstIndex(where: { $0.id == pack.id }) { packs[index] = pack } else { packs.insert(pack, at: 0) }
        later()
    }
}

/// Highlights that still have to reach the server.
enum LibraryOutbox {
    private static func name(_ packID: String) -> String { "highlights-\(packID)" }

    static func pending(_ packID: String) -> NotesHighlights? {
        LibraryAccount.current.flatMap { LibraryCache.draft(name(packID), account: $0) }
    }
    @discardableResult
    static func store(_ payload: NotesHighlights, packID: String) -> Bool {
        LibraryAccount.current.map { LibraryCache.saveDraft(payload, name(packID), account: $0) } ?? false
    }
    static func discard(_ packID: String) { if let account = LibraryAccount.current { LibraryCache.removeDraft(name(packID), account: account) } }

    /// The last highlights that the server took, by pack.
    private static var accepted: [String: (highlights: NotesHighlights, at: Date)] = [:]
    /// An answer that was asked for before the last highlights arrived still has the older ones.
    static func update(_ answer: inout JSONValue, packID: String, askedAt: Date = .distantPast) {
        guard let (highlights, at) = accepted[packID], at > askedAt, highlights.updatedAt > answer.notes_highlights.updated_at.double,
              NotesHighlights.isCompatible(highlights.baseKey, packID: packID, notes: answer.notes_markdown.string) else { return }
        answer["notes_highlights"] = highlights.ranges.isEmpty ? .null : highlights.json
    }

    /// Sends the pending highlights of one pack. Newer changes made meanwhile stay pending.
    static func send(_ packID: String) async throws {
        while let payload = pending(packID) {
            do {
                _ = try await APIClient.shared.json("PATCH", LibraryAPI.pack(packID), body: ["notes_highlights": payload.ranges.isEmpty ? .null : payload.json])
            } catch let error as APIError where [400, 403, 404].contains(error.status) {
                if pending(packID) == payload { discard(packID) }
                throw error
            }
            accepted[packID] = (payload, .now)
            if pending(packID) == payload { discard(packID) }
        }
    }

    /// Sends what was highlighted offline, unless the website has newer highlights.
    static func sendAll(account: String) async {
        await PackDraft.sendWaitingNotes(account: account)
        await PackProgress.settleAll(account: account)
        for draft in LibraryCache.drafts("highlights-", account: account) {
            let id = String(draft.dropFirst("highlights-".count))
            // Highlights of notes that still wait here belong to those notes.
            guard !PackDraft.hasWaitingNotes(id, account: account), let payload = pending(id), let answer = try? await APIClient.shared.json("GET", LibraryAPI.pack(id)) else { continue }
            let pack = LibraryPackDetail(answer)
            if !NotesHighlights.isCompatible(payload.baseKey, packID: id, notes: pack.notes) || (pack.highlights?.updatedAt ?? 0) > payload.updatedAt { if pending(id) == payload { discard(id) } } else { try? await send(id) }
        }
    }
}
