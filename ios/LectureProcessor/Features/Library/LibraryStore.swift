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
    private(set) var plannedIDs: Set<String> = []
    private(set) var hasMore = false
    /// False for a copy from this device, which has no place to continue from.
    var canLoadMore: Bool { hasMore && !cursor.isEmpty }
    private(set) var loaded = false
    private(set) var loadingMore = false
    private(set) var error: APIError?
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
    private var refreshedAt = Date.distantPast

    private init() {}

    func use(account next: String?) {
        guard next != account else { return }
        account = next
        refreshing?.cancel()
        refreshing = nil
        folders = []; packs = []; plannedIDs = []; pinnedFolderIDs = []
        hasMore = false; loaded = false; loadingMore = false; error = nil; savedAt = nil; cursor = ""
        refreshedAt = .distantPast
        if let next { pinnedFolderIDs = UserDefaults.standard.stringArray(forKey: "pinnedFolders-\(next)") ?? [] }
    }

    // MARK: Loading

    /// Shows the copy on this device first, then asks the server when the list is not recent.
    func start() async {
        LibraryAccount.watch()
        guard let account else { return }
        if !loaded, let copy = await LibraryCache.read("list", account: account), !loaded, self.account == account {
            apply(folders: copy.value.folders, packs: copy.value.study_packs, planned: copy.value.pack_ids)
            hasMore = copy.value.has_more.bool
            savedAt = copy.savedAt
            loaded = true
        }
        if savedAt != nil || !loaded || -refreshedAt.timeIntervalSinceNow > 30 { await refresh() }
    }

    func refresh() async {
        if let refreshing { return await refreshing.value }
        let task = Task { await load() }
        refreshing = task
        await task.value
        if refreshing == task { refreshing = nil }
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
            let folders = try await folderAnswer.folders, planned = await planAnswer?.pack_ids ?? JSONValue(Array(plannedIDs))
            guard self.account == account, !Task.isCancelled else { return }
            apply(folders: folders, packs: .array(rows), planned: planned)
            hasMore = page.has_more.bool
            cursor = page.next_cursor.string
            error = nil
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
        plannedIDs = Set(planned.strings)
        let known = Set(self.folders.map(\.id))
        if pinnedFolderIDs.contains(where: { !known.contains($0) }) { pinnedFolderIDs.removeAll { !known.contains($0) }; savePins() }
    }

    func loadMore() async {
        guard canLoadMore, !loadingMore, let account else { return }
        loadingMore = true
        defer { loadingMore = false }
        do {
            let page = try await Self.page(after: cursor)
            guard self.account == account else { return }
            let known = Set(packs.map(\.id))
            packs += page.study_packs.array.map(LibraryPack.init).filter { !known.contains($0.id) }
            hasMore = page.has_more.bool
            cursor = page.next_cursor.string
        } catch { Toasts.shared.show(error) }
    }

    /// Search and sorting by title need the whole library.
    func loadAll() async {
        while canLoadMore, !Task.isCancelled {
            let count = packs.count
            await loadMore()
            if packs.count == count { return }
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

    func path(of folder: LibraryFolder) -> String {
        var names = [folder.name], parent = folder.parentID, guardCount = 0
        while let next = self.folder(parent), guardCount < 20 { names.insert(next.name, at: 0); parent = next.parentID; guardCount += 1 }
        return names.joined(separator: " / ")
    }

    // MARK: Folders

    /// Creates a folder, or changes it when `id` is given.
    @discardableResult
    func saveFolder(_ fields: JSONValue, id: String?) async throws -> String {
        let answer = if let id { try await APIClient.shared.json("PATCH", LibraryAPI.folder(id), body: fields) } else { try await APIClient.shared.json("POST", "/api/study-folders", body: fields) }
        await refresh()
        return id ?? answer.folder_id.string
    }

    func deleteFolder(_ id: String) async throws {
        _ = try await APIClient.shared.json("DELETE", LibraryAPI.folder(id))
        pinnedFolderIDs.removeAll { $0 == id }
        savePins()
        await refresh()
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
        await refresh()
    }

    /// Changes fields that are not part of the learning content, such as the title.
    func update(_ id: String, _ fields: JSONValue) async throws {
        _ = try await APIClient.shared.json("PATCH", LibraryAPI.pack(id), body: fields)
        await refresh()
    }

    /// Deletes packs one by one, as the website does. Reports how far it came when one fails.
    func delete(_ ids: [String]) async throws {
        for id in ids {
            do { _ = try await APIClient.shared.json("DELETE", LibraryAPI.pack(id)) } catch let error as APIError where error.status == 404 || error.payload.deleted.bool {
                // Already gone. With `deleted` the server still has to clean up its media.
            }
            packs.removeAll { $0.id == id }
            if AudioPlayer.shared.sourceID == id { AudioPlayer.shared.stop() }
            if let account {
                LibraryCache.remove("pack-\(id)", account: account)
                LibraryCache.removeDraft("pack-\(id)", account: account)
                LibraryCache.removeDraft("highlights-\(id)", account: account)
            }
        }
        await refresh()
    }

    /// Shows a saved edit at once, before the next refresh.
    func replace(_ pack: LibraryPack) {
        if let index = packs.firstIndex(where: { $0.id == pack.id }) { packs[index] = pack } else { packs.insert(pack, at: 0) }
        Task { await refresh() }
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

    /// Sends the pending highlights of one pack. Newer changes made meanwhile stay pending.
    static func send(_ packID: String) async throws {
        while let payload = pending(packID) {
            do {
                _ = try await APIClient.shared.json("PATCH", LibraryAPI.pack(packID), body: ["notes_highlights": payload.ranges.isEmpty ? .null : payload.json])
            } catch let error as APIError where [400, 403, 404].contains(error.status) {
                if pending(packID) == payload { discard(packID) }
                throw error
            }
            if pending(packID) == payload { discard(packID) }
        }
    }

    /// Sends what was highlighted offline, unless the website has newer highlights.
    static func sendAll(account: String) async {
        for draft in LibraryCache.drafts("highlights-", account: account) {
            let id = String(draft.dropFirst("highlights-".count))
            guard let payload = pending(id), let answer = try? await APIClient.shared.json("GET", LibraryAPI.pack(id)) else { continue }
            let pack = LibraryPackDetail(answer)
            if !NotesHighlights.isCompatible(payload.baseKey, packID: id, notes: pack.notes) || (pack.highlights?.updatedAt ?? 0) > payload.updatedAt { discard(id) } else { try? await send(id) }
        }
    }
}
