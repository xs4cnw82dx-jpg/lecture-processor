import SwiftUI

/// The library, or one folder of it. `nil` is the root of the Library tab.
struct LibraryView: View {
    var folderID: String?

    @State private var rootScope = LibraryScope.all
    @State private var query = ""
    @State private var pdfHits: [PDFHit] = []
    @State private var selection = Set<String>()
    /// Rows that are chosen in the list of a Mac. One of them is open next to it.
    @State private var chosen = Set<Route>()
    @State private var editMode = EditMode.inactive
    @State private var sheet: LibrarySheet?
    @State private var packsToDelete: [String] = []
    @State private var confirmsPacks = false
    @State private var folderToDelete: LibraryFolder?
    @State private var confirmsFolder = false
    @State private var showsAllFolders = false
    @State private var failure: APIError?
    @State private var busy = false
    /// The name stays in the bar while a deleted folder closes.
    @State private var lastName = ""
    @Environment(Router.self) private var router
    @Environment(JobCenter.self) private var jobs
    private var store = LibraryStore.shared
    private var home = HomeModel.shared

    init(folderID: String?) {
        self.folderID = folderID
        LibraryAccount.watch()
    }

    private var isRoot: Bool { folderID == nil }
    private var scope: LibraryScope { isRoot ? rootScope : LibraryScope(folderID) }
    private var folder: LibraryFolder? { if case .folder(let id) = scope { store.folder(id) } else { nil } }
    private var searching: Bool { !query.trimmed.isEmpty }
    private var editing: Bool { editMode.isEditing }

    private var folders: [LibraryFolder] {
        if searching {
            let inside = folder.map { store.descendants(of: $0.id) }
            return store.folders.filter { (inside?.contains($0.id) ?? isRoot) && ([$0.name] + $0.details).haveWords(of: query) }
        }
        return scope == .unorganized ? [] : store.subfolders(of: scope.parentID)
    }

    private var packs: [LibraryPack] {
        let found: [LibraryPack]
        if searching, isRoot { found = store.packs.filter { $0.matches(query) } }
        else if searching, let folder {
            let ids = store.descendants(of: folder.id).union([folder.id])
            found = store.packs.filter { ids.contains($0.folderID) && $0.matches(query) }
        } else { found = store.packs.filter { scope.contains($0) && $0.matches(query) } }
        let sorted = store.sorted(found)
        return scope == .voiceNotes ? sorted.filter(\.pinned) + sorted.filter { !$0.pinned && !$0.archived } + sorted.filter { !$0.pinned && $0.archived } : sorted
    }

    /// A folder on the website also lists the packs of its subfolders.
    private var nestedPacks: [LibraryPack] {
        guard !searching, let folder else { return [] }
        return store.sorted(store.packs(inside: folder.id).filter { $0.folderID != folder.id })
    }

    var body: some View {
        page
            .alert(deleteTitle, isPresented: $confirmsPacks) {
                let ids = packsToDelete
                Button(ids.count == 1 ? "Delete pack" : "Delete \(ids.count) packs", role: .destructive) { delete(ids) }
                Button("Cancel", role: .cancel) {}
            } message: { deleteMessage }
            .alert("Delete folder “\(folderToDelete?.name ?? "")”?", isPresented: $confirmsFolder, presenting: folderToDelete) { folder in
                Button("Delete folder", role: .destructive) { delete(folder) }
                Button("Cancel", role: .cancel) {}
            } message: { _ in Text("Your study packs and progress are kept. Packs move to Unorganized and subfolders move up one level.") }
            .errorAlert($failure)
            .sensoryFeedback(.selection, trigger: selection.count)
    }

    private var deleteMessage: Text {
        let hasPDFs = packsToDelete.contains { !PDFShelf.shared.files(of: $0).isEmpty }
        return hasPDFs ? Text("Notes, PDFs, cards, questions, progress and recordings are removed. The PDFs with your marks are only on this device. This cannot be undone.") : Text("Notes, cards, questions, progress and recordings are removed. This cannot be undone.")
    }
    private func delete(_ ids: [String]) {
        run { try await store.delete(ids); finishEditing(); chosen = []; ids.forEach { router.close(.pack($0)) }; Toasts.shared.show(ids.count == 1 ? loc("Study pack deleted.") : loc("Study packs deleted.")) }
    }
    private func delete(_ folder: LibraryFolder) {
        run {
            try await store.deleteFolder(folder.id)
            Toasts.shared.show(loc("Folder deleted. Your study packs are kept."))
            // Also when it was opened more than once, for example from a pack.
            if folder.id == folderID { router.close(.folder(folder.id)) }
        }
    }

    @ViewBuilder private var sections: some View {
        if !editing {
            if isRoot, !searching { processing }
            notices
            if isRoot, !searching { scopes }
            folderSection
        }
        packSection
        if !editing { pdfSection }
    }
    private var list: some View {
        #if os(iOS)
        // Only while selecting: with a selection, a list opens every folder link twice, and Back then needs two taps.
        List(selection: editing ? $selection : nil) { sections }
        #else
        RouteList(chosen: $chosen) { sections }
        #endif
    }

    private var page: some View {
        list
        .listStyle(.insetGrouped)
        .listSectionSpacing(18)
        .contentMargins(.top, 8, for: .scrollContent)
        .appBackground()
        .reorders($editMode)
        .overlay { emptyState }
        #if os(iOS)
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: prompt)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(editing)
        .toolbar { toolbar }
        #else
        .safeAreaInset(edge: .top, spacing: 0) {
            MacListHeader(title: title, search: $query, prompt: prompt, back: folder.map { folder in { router.openFromList(store.ancestors(of: folder).last.map { .folder($0.id) } ?? .library) } }) {
                if busy { ProgressView().controlSize(.small) }
                addMenu
                if let folder { Menu("More", systemImage: "ellipsis") { folderActions(folder) } }
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { if chosenPacks.count > 1 { chosenBar } }
        .onDeleteCommand { if !chosenPacks.isEmpty { askToDelete(chosenPacks) } }
        #endif
        .hidesTabBar(editing)
        .reloads { async let list: Void = store.refresh(), due: Void = home.load(); _ = await (list, due) }
        .task { await store.start(jobs: jobs.finishedCount); applyDebugState() }
        .task { if !home.isLoaded { await home.load() } }
        .task(id: query) {
            guard query.trimmed.count >= 2, !PDFShelf.shared.files.isEmpty else { pdfHits = []; return }
            try? await Task.sleep(for: .milliseconds(250))
            if Task.isCancelled { return }
            let inside = folder.map { folder in Set(store.packs(inside: folder.id).map(\.id)) }, found = await PDFShelf.shared.search(query, in: inside)
            if !Task.isCancelled { withAnimation(.snappy) { pdfHits = found } }
        }
        // Counts and contents of folders are only right with the whole library.
        .task(id: store.canLoadMore) { if store.canLoadMore, searching || store.sort == .title || !store.folders.isEmpty { await store.loadAll() } }
        .onChange(of: searching || store.sort == .title) { _, needsAll in if needsAll { Task { await store.loadAll() } } }
        .onChange(of: folder?.name, initial: true) { _, name in if let name { lastName = name } }
        .onChange(of: jobs.finishedCount) { Task { await store.reload() } }
        .onChange(of: store.packs) { selection.formIntersection(store.packs.map(\.id)) }
        .sheet(item: $sheet) { LibrarySheetView(sheet: $0, created: open, moved: finishEditing) }
    }

    private var prompt: LocalizedStringKey { isRoot ? PDFShelf.shared.files.isEmpty ? "Search title, course or subject" : "Search packs and in PDFs" : "Search in this folder" }

    #if os(macOS)
    private var chosenPacks: [String] { chosen.compactMap { if case .pack(let id) = $0 { id } else { nil } } }
    private var chosenBar: some View {
        HStack(spacing: 8) {
            Text("\(chosenPacks.count) selected").font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink)
            Spacer()
            Button("Move", systemImage: "folder") { sheet = .move(chosenPacks) }
            Button("Delete", systemImage: "trash", role: .destructive) { askToDelete(chosenPacks) }
        }
        .buttonStyle(.bordered).disabled(busy)
        .padding(.horizontal, 14).frame(height: 46).background(Color.canvas).overlay(alignment: .top) { Rectangle().fill(Color.line).frame(height: 1) }
    }
    #endif

    private var title: String {
        if editing { return selection.isEmpty ? loc("Select packs") : loc("\(selection.count) selected") }
        if isRoot { return loc("Library") }
        switch scope {
        case .all: return loc("Library")
        case .unorganized: return loc("Unorganized")
        case .interviews: return loc("Interviews")
        case .voiceNotes: return loc("Voice notes")
        case .folder: return folder?.name ?? lastName
        }
    }

    private var deleteTitle: String {
        guard packsToDelete.count == 1 else { return loc("Delete \(packsToDelete.count) study packs?") }
        return loc("Delete “\(store.pack(packsToDelete[0])?.displayTitle ?? "")”?")
    }

    // MARK: Sections

    @ViewBuilder private var processing: some View {
        if !jobs.active.isEmpty {
            Section {
                ForEach(jobs.active) { job in
                    HStack(spacing: 12) {
                        ProgressView().frame(width: 40, height: 40).background(Color.brandSoft, in: .rect(cornerRadius: 11))
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: job.title.isEmpty ? LibraryMode(job.mode).label : job.title).font(.app(.body).weight(.semibold)).lineLimit(2)
                            Text(verbatim: job.stepDescription.isEmpty ? loc("Still processing on the server") : job.stepDescription).font(.app(.footnote)).foregroundStyle(Color.muted).lineLimit(2)
                        }
                    }
                    .opens(.job(job.id))
                }
                .listRowBackground(Color.row)
            } header: { SectionHeader("Processing now") }
        }
    }

    @ViewBuilder private var notices: some View {
        Group {
            // A section of its own, because the first and last row of a section get other corners.
            if let savedAt = store.savedAt, let error = store.error {
                Section { Banner("\(error.isOffline ? loc("You are offline.") : error.message) This is the copy from \(Format.dateTime(savedAt.timeIntervalSince1970)).", tone: .warning, icon: "wifi.slash") { AsyncButton("Try again") { await store.refresh() }.buttonStyle(.roomy) } }
            } else if let error = store.error, store.loaded {
                Section { Banner(verbatim: error.message, tone: .warning, icon: "exclamationmark.triangle.fill") { AsyncButton("Try again") { await store.refresh() }.buttonStyle(.roomy) } }
            }
            if let folder, folder.pendingBatches > 0 { Section { Banner(folder.pendingBatches == 1 ? "This folder fills when the running batch finishes." : "This folder fills when \(folder.pendingBatches) running batches finish.", icon: "moon.stars.fill") } }
            if let folder, !searching {
                let parents = store.ancestors(of: folder), details = folder.details(outside: parents), exam = Format.day(folder.examDate)
                if !parents.isEmpty || !details.isEmpty || exam != nil {
                    VStack(alignment: .leading, spacing: 4) {
                        if !parents.isEmpty { LibraryPathRow(folders: parents) { router.goUp(to: $0.map { .folder($0.id) } ?? .library) } }
                        if !details.isEmpty || exam != nil {
                            FlowLayout(spacing: 8) {
                                if !details.isEmpty { Text(verbatim: details.joined(separator: " · ")).font(.app(.subheadline)).foregroundStyle(Color.muted) }
                                if let exam { Badge("Exam \(Format.date(exam.timeIntervalSince1970))", tone: .warning, icon: "calendar") }
                            }
                            .padding(.bottom, 6)
                        }
                    }
                    .padding(.horizontal, 6)
                }
            }
        }
        .listRowInsets(EdgeInsets())
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
    }

    private var scopes: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    chip("All packs", "books.vertical", .all)
                    chip("Unorganized", "tray", .unorganized)
                    chip("Interviews", "person.2.wave.2", .interviews)
                }
                .padding(.trailing, 28)
            }
            .onChange(of: rootScope) { _, scope in withAnimation(.snappy) { proxy.scrollTo(scope, anchor: .center) } }
        }
        // The row ends before the screen does, so the chips fade out instead of being cut off.
        .mask { HStack(spacing: 0) { Rectangle(); LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing).frame(width: 28) } }
        .listRowInsets(EdgeInsets())
        .listRowBackground(Color.clear)
    }
    private func chip(_ title: LocalizedStringKey, _ icon: String, _ value: LibraryScope) -> some View {
        Button { withAnimation(.snappy) { rootScope = value } } label: { ChipLabel(title, icon: icon, selected: rootScope == value) }
            .buttonStyle(.plain)
            .id(value)
            .accessibilityAddTraits(rootScope == value ? .isSelected : [])
    }

    @ViewBuilder private var folderSection: some View {
        let folders = folders, due = dueCounts, limit = isRoot && !showsAllFolders && !searching ? 5 : folders.count
        if !folders.isEmpty {
            Section {
                ForEach(folders.prefix(limit)) { folder in
                    let inside = store.packs(inside: folder.id)
                    FolderRow(folder: folder, parents: store.ancestors(of: folder), showsPath: searching, count: inside.count, due: inside.reduce(0) { $0 + (due[$1.id] ?? 0) }, pinned: store.pinnedFolderIDs.contains(folder.id))
                        .opens(.folder(folder.id))
                        .contextMenu { folderActions(folder) }
                        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                            Button("Delete", systemImage: "trash") { askToDelete(folder) }.tint(.deleteFill)
                            Button("Edit", systemImage: "pencil") { sheet = .folder(folder, parent: folder.parentID) }.tint(.brandFill)
                        }
                        .swipeActions(edge: .leading) {
                            Button(store.pinnedFolderIDs.contains(folder.id) ? "Unpin" : "Pin", systemImage: store.pinnedFolderIDs.contains(folder.id) ? "pin.slash" : "pin") { withAnimation { store.togglePin(folder.id) } }.tint(.laterFill)
                        }
                }
                if limit < folders.count { Button("Show all \(folders.count) folders") { withAnimation(.snappy) { showsAllFolders = true } } }
            } header: {
                SectionHeader(isRoot || searching ? "Folders" : "Subfolders") {
                    if !searching { Button { sheet = .folder(nil, parent: scope.parentID) } label: { HeaderIcon(isRoot ? "New folder" : "New subfolder", icon: "folder.badge.plus") } }
                }
            }
            .listRowBackground(Color.row)
        }
    }

    /// Cards that are due per pack, the same numbers as on the study page and the page of the pack.
    private var dueCounts: [String: Int] { Dictionary((home.due ?? []).map { ($0.id, $0.count) }, uniquingKeysWith: { first, _ in first }) }

    @ViewBuilder private var packSection: some View {
        let packs = packs, nested = nestedPacks
        if !packs.isEmpty {
            Section {
                rows(packs)
                if store.canLoadMore, nested.isEmpty { more }
            } header: {
                SectionHeader(isRoot || searching ? "Packs" : "In this folder", detail: "\(packs.count)\(store.hasMore ? "+" : "")") {
                    if !editing { sortMenu }
                }
            }
            .listRowBackground(Color.row)
        }
        if !nested.isEmpty {
            Section {
                rows(nested, showsFolder: true)
                if store.canLoadMore { more }
            } header: { SectionHeader("In subfolders", detail: "\(nested.count)\(store.hasMore ? "+" : "")") }
            .listRowBackground(Color.row)
        }
    }

    /// Words in the text of PDFs, with where they are.
    @ViewBuilder private var pdfSection: some View {
        if searching, !pdfHits.isEmpty {
            Section {
                ForEach(pdfHits.prefix(30)) { hit in PDFHitRow(hit: hit).opens(.pdf(hit.fileID, query: query.trimmed, page: hit.page)) }
            } header: { SectionHeader("In your PDFs", detail: "\(pdfHits.count)") }
            .listRowBackground(Color.row)
        }
    }

    @ViewBuilder private var more: some View {
        if let error = store.pageError {
            Banner(verbatim: error.message, tone: .warning, icon: "wifi.slash") { AsyncButton("Try again") { await store.loadAll() }.buttonStyle(.roomy) }.listRowInsets(EdgeInsets()).selectionDisabled()
        } else { ProgressView().frame(maxWidth: .infinity, minHeight: 44).id(store.packs.count).task { await store.loadMore() }.selectionDisabled() }
    }

    private func rows(_ packs: [LibraryPack], showsFolder: Bool? = nil) -> some View {
        let due = dueCounts, planned = store.plannedIDs
        return ForEach(packs) { pack in
            PackRow(pack: pack, planned: planned.contains(pack.id), due: due[pack.id] ?? 0, place: showsFolder ?? (isRoot || searching) ? store.folder(pack.folderID).map { (store.ancestors(of: $0) + [$0]).map(\.name).joined(separator: " › ") } : nil)
                .opens(.pack(pack.id))
                .contextMenu { packActions(pack) }
                .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                    Button("Delete", systemImage: "trash") { askToDelete([pack.id]) }.tint(.deleteFill)
                    Button("Move", systemImage: "folder") { sheet = .move([pack.id]) }.tint(.brandFill)
                }
                .swipeActions(edge: .leading) {
                    if pack.cardCount + pack.questionCount > 0 { Button("Learn", systemImage: "graduationcap") { study(pack, .learn) }.tint(.brandFill) }
                }
        }
    }

    // MARK: Actions

    @ViewBuilder private func packActions(_ pack: LibraryPack) -> some View {
        if pack.cardCount + pack.questionCount > 0 {
            Section {
                Button("Learn", systemImage: StudyPanel.icon(.learn)) { study(pack, .learn) }
                if pack.cardCount > 0 { Button("Flashcards", systemImage: StudyPanel.icon(.flashcards)) { study(pack, .flashcards) } }
                if pack.questionCount > 0 { Button("Practice test", systemImage: StudyPanel.icon(.test)) { study(pack, .test) } }
            }
        } else if pack.kind == .interview {
            Button("Code interview", systemImage: "highlighter") { router.open(.interviewCoding(packID: pack.id)) }
        }
        Section {
            Button("Edit", systemImage: "square.and.pencil") { sheet = .edit(pack.id) }
            Button("Rename", systemImage: "pencil") { sheet = .rename(pack) }
            Button("Move to folder", systemImage: "folder") { sheet = .move([pack.id]) }
            Button("Share", systemImage: "person.crop.circle.badge.plus") { sheet = .share(.pack(pack.id), pack.displayTitle) }
            // On a Mac a click with ⌘ does this.
            if !Platform.isMac { Button("Select", systemImage: "checkmark.circle") { withAnimation { editMode = .active; selection = [pack.id] } } }
        }
        Section { Button("Delete pack", systemImage: "trash", role: .destructive) { askToDelete([pack.id]) } }
    }

    @ViewBuilder private func folderActions(_ folder: LibraryFolder) -> some View {
        // Inside the folder the plus does this.
        if folder.id != folderID {
            Section {
                Button("New pack here", systemImage: "plus") { sheet = .newPack(folder.id) }
                Button("New subfolder", systemImage: "folder.badge.plus") { sheet = .folder(nil, parent: folder.id) }
            }
        }
        Section {
            Button("Edit folder", systemImage: "pencil") { sheet = .folder(folder, parent: folder.parentID) }
            Button("Move folder", systemImage: "folder") { sheet = .moveFolder(folder) }
            Button("Share", systemImage: "person.crop.circle.badge.plus") { sheet = .share(.folder(folder.id), folder.name) }
            let pinned = store.pinnedFolderIDs.contains(folder.id)
            Button(pinned ? "Unpin" : "Pin", systemImage: pinned ? "pin.slash" : "pin") { withAnimation { store.togglePin(folder.id) } }
        }
        Section { Button("Delete folder", systemImage: "trash", role: .destructive) { askToDelete(folder) } }
    }

    private func study(_ pack: LibraryPack, _ mode: StudyRequest.Mode) { router.open(.study(StudyRequest(packIDs: [pack.id], mode: mode))) }

    private var sortMenu: some View {
        Menu {
            Picker("Sort", selection: Binding(get: { store.sort }, set: { store.sort = $0 })) { ForEach(LibraryStore.Sort.allCases) { Text(verbatim: $0.label).tag($0) } }
        } label: { HeaderIcon("Sort", icon: "arrow.up.arrow.down") }
    }

    private var addMenu: some View {
        Menu("Add", systemImage: "plus") {
            Section {
                Button("New study pack", systemImage: "square.and.pencil") { sheet = .newPack(scope.packFolderID) }
                Button("New from a lecture", systemImage: "waveform") { router.show(.study, .create(.lectureNotes)) }
                Button("Import CSV", systemImage: "tablecells") { sheet = .importCSV(scope.packFolderID) }
            }
            Section { Button(isRoot ? "New folder" : "New subfolder", systemImage: "folder.badge.plus") { sheet = .folder(nil, parent: scope.parentID) } }
            Section { Button("Open share link", systemImage: "link") { sheet = .openLink } }
        }
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        if editing {
            ToolbarItem(placement: .topBarLeading) {
                let all = Set((packs + nestedPacks).map(\.id))
                Button(selection == all ? "Deselect all" : "Select all") { selection = selection == all ? [] : all }.tint(.ink)
            }
            ToolbarItem(placement: .topBarTrailing) { ConfirmButton(action: finishEditing) }
            ToolbarItemGroup(placement: .bottomBar) {
                Button("Move", systemImage: "folder") { sheet = .move(Array(selection)) }.disabled(selection.isEmpty || busy)
                Spacer()
                Button("Delete", systemImage: "trash", role: .destructive) { askToDelete(Array(selection)) }.disabled(selection.isEmpty || busy)
            }
        } else {
            ToolbarItemGroup(placement: .topBarTrailing) {
                addMenu.tint(.ink)
                // Deleting or moving on a slow connection.
                if busy { ProgressView().accessibilityLabel("Saving…") }
                Menu("More", systemImage: "ellipsis") {
                    Button("Select packs", systemImage: "checkmark.circle") { withAnimation { editMode = .active } }.disabled(packs.isEmpty && nestedPacks.isEmpty)
                    if let folder { folderActions(folder) }
                    if scope == .voiceNotes { Button("Open Voice notes", systemImage: "mic") { router.show(.more, .voiceNotes) } }
                }.tint(.ink)
            }
        }
    }

    private func askToDelete(_ ids: [String]) { packsToDelete = ids; confirmsPacks = true }
    private func askToDelete(_ folder: LibraryFolder) { folderToDelete = folder; confirmsFolder = true }

    private func finishEditing() { withAnimation { editMode = .inactive; selection = [] } }

    private func open(_ id: String) {
        // Lets the sheet close first; a push during the dismissal gets lost.
        Task { try? await Task.sleep(for: .milliseconds(350)); router.openOnce(.pack(id)) }
    }

    private func run(_ action: @escaping () async throws -> Void) {
        busy = true
        Task {
            do { try await action() } catch { failure = .from(error) }
            busy = false
        }
    }

    // MARK: Empty

    @ViewBuilder private var emptyState: some View {
        if !store.loaded {
            if let error = store.error {
                LoadState(value: Bool?.none, error: error, retry: { await store.refresh() }) { _ in EmptyView() }
            } else { ProgressView().controlSize(.large).accessibilityLabel("Loading") }
        } else if packs.isEmpty, nestedPacks.isEmpty, folders.isEmpty, !searching || pdfHits.isEmpty {
            // The pack can still be on a page that is not loaded yet.
            if store.canLoadMore, let error = store.pageError { LoadState(value: Bool?.none, error: error, retry: { await store.loadAll() }) { _ in EmptyView() } }
            else if store.canLoadMore, store.error == nil { ProgressView().controlSize(.large).accessibilityLabel("Loading") }
            else if searching { ContentUnavailableView.search(text: query) } else if isRoot, scope == .all, store.packs.isEmpty {
                EmptyState("No study packs yet", message: "Make one from a lecture recording and slides, or write it yourself.", icon: "books.vertical") {
                    VStack(spacing: 10) {
                        Button("Upload a lecture") { router.show(.study, .create(.lectureNotes)) }.buttonStyle(.primary)
                        Button("Write a study pack") { sheet = .newPack("") }.buttonStyle(.secondary)
                        Button("Import CSV") { sheet = .importCSV("") }.buttonStyle(.secondary)
                        AsyncButton("Try a demo pack") { open(try await LibraryDemo.create()) }.padding(.top, 6)
                    }
                    .frame(maxWidth: 320)
                }
            } else {
                switch scope {
                case .interviews: EmptyState("No interviews yet", message: "Transcribe a recording to code and quote it here.", icon: LibraryMode.interview.icon) { Button("Transcribe an interview") { router.show(.study, .create(.interview)) }.buttonStyle(.primaryCompact) }
                case .voiceNotes: EmptyState("No voice notes yet", message: "Record a thought and get it back as text.", icon: LibraryMode.voiceNote.icon) { Button("Open Voice notes") { router.show(.more, .voiceNotes) }.buttonStyle(.primaryCompact) }
                case .unorganized: EmptyState("Everything is in a folder", message: "Packs without a folder show here.", icon: "tray")
                case .folder where folder == nil && !lastName.isEmpty: EmptyView() // Closing after it was deleted.
                case .folder where folder == nil: EmptyState("This folder is gone", message: "It was deleted. Its packs are in Unorganized.", icon: "folder.badge.questionmark")
                case .all, .folder: EmptyState("This folder is empty", message: "Add a new pack, or move packs here from the library.", icon: "folder") {
                    Button("New study pack") { sheet = .newPack(scope.packFolderID) }.buttonStyle(.primaryCompact)
                    Button("New subfolder") { sheet = .folder(nil, parent: scope.parentID) }
                }
                }
            }
        }
    }

    private func applyDebugState() {
        #if DEBUG
        // "tab/library/<state>"
        switch LibraryDebug.state.components(separatedBy: "=").first {
        case "select": editMode = .active; selection = Set(packs.prefix(2).map(\.id))
        case "interviews": rootScope = .interviews
        case "voice": rootScope = .voiceNotes
        case "search": query = LibraryDebug.state.components(separatedBy: "=").last ?? ""
        case "newfolder": sheet = .folder(store.folders.first, parent: "")
        case "move": sheet = .move(packs.prefix(1).map(\.id))
        case "import": sheet = .importCSV("")
        case "link": sheet = .openLink
        case "newpack": sheet = .newPack("")
        case "offline":
            APIClient.shared.tokenProvider = { _ in throw APIError.offline }
            store.use(account: nil)
            store.use(account: LibraryAccount.current)
            Task { await store.start() }
        default: break
        }
        #endif
    }
}

// MARK: - Rows

struct ChipLabel: View {
    var title: LocalizedStringKey
    var icon: String
    var selected: Bool
    init(_ title: LocalizedStringKey, icon: String, selected: Bool) { self.title = title; self.icon = icon; self.selected = selected }
    var body: some View {
        HStack(spacing: 6) {
            // A list next to a page is narrow.
            if !Platform.isMac { Image(systemName: icon).imageScale(.small) }
            Text(title)
        }
        .font(.app(.subheadline).weight(Platform.isMac ? .medium : .semibold))
        .foregroundStyle(selected ? .white : Color.inkSoft)
        .padding(.horizontal, Platform.isMac ? 11 : 14).frame(minHeight: Metrics.chip)
        .background(selected ? Color.brandFill : .surface, in: .capsule)
        .overlay(Capsule().strokeBorder(selected ? .clear : Color.line))
        .frame(minHeight: Metrics.chipArea)
        .contentShape(.rect)
    }
}

private struct SectionHeader<Trailing: View>: View {
    var title: LocalizedStringKey
    var detail: String
    var trailing: Trailing
    init(_ title: LocalizedStringKey, detail: String = "", @ViewBuilder trailing: () -> Trailing = { EmptyView() }) { self.title = title; self.detail = detail; self.trailing = trailing() }
    var body: some View {
        HStack(alignment: .center, spacing: 8) {
            Text(title).font(Platform.isMac ? .app(.headline) : .app(.title3).bold()).foregroundStyle(Color.ink)
            if !detail.isEmpty { Text(verbatim: detail).font(.app(.subheadline).monospacedDigit()).foregroundStyle(Color.muted) }
            Spacer()
            trailing.font(.app(.body).weight(.medium)).foregroundStyle(Color.brand)
        }
        .textCase(nil)
        .listRowInsets(EdgeInsets(top: 6, leading: 4, bottom: 8, trailing: 0))
    }
}

/// An icon in a header that reacts in its whole square, not only on the lines of the icon.
private struct HeaderIcon: View {
    var title: LocalizedStringKey
    var icon: String
    init(_ title: LocalizedStringKey, icon: String) { self.title = title; self.icon = icon }
    var body: some View { Label(title, systemImage: icon).labelStyle(.iconOnly).frame(width: 48, height: 44, alignment: .trailing).padding(.trailing, 8).contentShape(.rect).padding(.vertical, -2) }
}

/// The folders around the open one. Every name opens its folder.
private struct LibraryPathRow: View {
    var folders: [LibraryFolder]
    /// Nil opens the library itself.
    var open: (LibraryFolder?) -> Void
    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 4) {
                step(Text("Library")) { open(nil) }
                ForEach(folders) { folder in
                    Image(systemName: "chevron.right").font(.app(.caption2).weight(.semibold)).foregroundStyle(Color.muted).accessibilityHidden(true)
                    step(Text(verbatim: folder.name)) { open(folder) }
                }
            }
        }
        // A long path shows its end: the folder just above this one.
        .defaultScrollAnchor(.trailing, for: .initialOffset)
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
    }
    private func step(_ name: Text, action: @escaping () -> Void) -> some View {
        Button(action: action) { name.font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.brand).lineLimit(1).frame(minWidth: 24, minHeight: 44).contentShape(.rect) }.buttonStyle(.plain)
    }
}

private struct DueCount: View {
    var count: Int
    var body: some View { Text("\(count) due").font(.app(.subheadline).weight(.semibold).monospacedDigit()).foregroundStyle(Tone.violet.ink).lineLimit(1) }
}

/// Facts under the title of a row. A fact that does not fit moves to the next line as a whole, and a point only stands between two on the same line.
private struct Facts<Content: View>: View {
    @ViewBuilder var content: Content
    var body: some View {
        FactLines {
            ForEach(subviews: content) { fact in
                Text(verbatim: "·").foregroundStyle(Color.muted).accessibilityHidden(true)
                fact
            }
        }
        .clipped()
        // The points that are not shown stand far to the left, and the line under a row would begin there.
        .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
    }
}
/// Gets a point and a fact by turns.
private struct FactLines: Layout {
    private static let gap: CGFloat = 6
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize { arrange(subviews, proposal.width ?? .infinity).size }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, place) in zip(subviews, arrange(subviews, bounds.width).places) {
            // A point that is not needed stands outside the row, where nothing is drawn.
            view.place(at: place.map { CGPoint(x: bounds.minX + $0.x, y: bounds.minY + $0.y) } ?? CGPoint(x: bounds.minX - 1000, y: bounds.minY), proposal: ProposedViewSize(width: bounds.width, height: nil))
        }
    }
    private func arrange(_ subviews: Subviews, _ width: CGFloat) -> (places: [CGPoint?], size: CGSize) {
        var places: [CGPoint?] = [], line: [(index: Int, size: ViewDimensions)] = [], x: CGFloat = 0, y: CGFloat = 0, widest: CGFloat = 0
        /// Puts what stands on this line on one baseline.
        func endLine() {
            let base = line.map { $0.size[VerticalAlignment.firstTextBaseline] }.max() ?? 0
            for item in line { places[item.index]?.y = y + base - item.size[VerticalAlignment.firstTextBaseline] }
            y += line.map { base - $0.size[VerticalAlignment.firstTextBaseline] + $0.size.height }.max() ?? 0
            (line, x) = ([], 0)
        }
        for index in stride(from: 0, to: subviews.count - 1, by: 2) {
            let point = subviews[index].dimensions(in: .unspecified), fact = subviews[index + 1].dimensions(in: ProposedViewSize(width: width.isFinite ? width : nil, height: nil))
            let isNext = !line.isEmpty && x + point.width + 2 * Self.gap + fact.width <= width
            if !line.isEmpty, !isNext { endLine(); y += 2 }
            places.append(isNext ? CGPoint(x: x + Self.gap, y: 0) : nil)
            if isNext { line.append((index, point)); x += point.width + 2 * Self.gap }
            places.append(CGPoint(x: x, y: 0))
            line.append((index + 1, fact))
            x += fact.width
            widest = max(widest, x)
        }
        endLine()
        return (places, CGSize(width: min(widest, width), height: y))
    }
}

private struct FolderRow: View {
    var folder: LibraryFolder
    var parents: [LibraryFolder]
    /// In search results, where names such as "1.2" say little.
    var showsPath: Bool
    var count: Int
    var due: Int
    var pinned: Bool
    var body: some View {
        HStack(spacing: 12) {
            IconTile(icon: "folder.fill", size: 36)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(verbatim: folder.name).font(.app(.body).weight(.semibold)).foregroundStyle(Color.ink).lineLimit(2)
                    if pinned { Image(systemName: "pin.fill").font(.app(.caption)).foregroundStyle(Color.muted).accessibilityLabel("Pinned") }
                }
                let detail = showsPath && !parents.isEmpty ? parents.map(\.name).joined(separator: " › ") : folder.details(outside: parents).joined(separator: " · ")
                if !detail.isEmpty || due > 0 {
                    Facts {
                        if !detail.isEmpty { Text(verbatim: detail).font(.app(.footnote)).foregroundStyle(Color.muted).lineLimit(1) }
                        if due > 0 { DueCount(count: due) }
                    }
                }
            }
            Spacer(minLength: 0)
            if folder.pendingBatches > 0 { Image(systemName: "moon.stars.fill").font(.app(.footnote)).foregroundStyle(Color.brand).accessibilityLabel("Batch running") }
            Text(verbatim: "\(count)").font(.app(.subheadline).monospacedDigit()).foregroundStyle(Color.muted).accessibilityLabel(LibraryCount.packs(count))
        }
    }
}

private struct PackRow: View {
    var pack: LibraryPack
    var planned: Bool
    var due: Int
    /// The folders it is in, for lists that show more than one folder.
    var place: String?
    private var meta: String { place ?? pack.details.joined(separator: " · ") }
    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            IconTile(icon: pack.kind.icon, tone: pack.kind.tone, size: 36)
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: pack.displayTitle).font(.app(.body).weight(.semibold)).foregroundStyle(Color.ink).lineLimit(3)
                Facts {
                    let counts = pack.counts
                    HStack(spacing: 6) {
                        if pack.pinned { Image(systemName: "pin.fill").accessibilityLabel("Pinned") }
                        if planned { Image(systemName: "calendar").foregroundStyle(Tone.success.ink).accessibilityLabel("In study plan") }
                        Text(verbatim: counts[0])
                    }
                    if counts.count > 1 { Text(verbatim: counts[1]) }
                    if due > 0 { DueCount(count: due) }
                }
                .font(.app(.subheadline)).foregroundStyle(Color.inkSoft)
                if !meta.isEmpty { Text(verbatim: meta).font(.app(.footnote)).foregroundStyle(Color.muted).lineLimit(1) }
                if !pack.tags.isEmpty { Text(verbatim: pack.tags.map { "#\($0)" }.joined(separator: " ")).font(.app(.footnote)).foregroundStyle(Color.muted).lineLimit(1) }
                if pack.archived { Badge("Archived", icon: "archivebox") }
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Sheets

enum LibrarySheet: Identifiable {
    case newPack(String), edit(String), folder(LibraryFolder?, parent: String), moveFolder(LibraryFolder), move([String]), rename(LibraryPack)
    case share(LibraryShareSheet.Entity, String), importCSV(String), openLink
    var id: String { String(describing: self) }
}

private struct LibrarySheetView: View {
    var sheet: LibrarySheet
    var created: (String) -> Void
    var moved: () -> Void
    private var store = LibraryStore.shared
    init(sheet: LibrarySheet, created: @escaping (String) -> Void, moved: @escaping () -> Void) { self.sheet = sheet; self.created = created; self.moved = moved }

    var body: some View {
        switch sheet {
        case .newPack(let folder): NavigationStack { PackEditorView(packID: nil, start: .folder(folder), onCreated: created) }
        case .edit(let id): NavigationStack { PackEditorView(packID: id) }
        case .folder(let folder, let parent): FolderForm(folder: folder, parentID: parent)
        case .moveFolder(let folder):
            FolderPicker(title: "Move folder", selection: folder.parentID, moving: folder.id) { parent in
                try await store.saveFolder(["parent_folder_id": .string(parent)], id: folder.id)
                Toasts.shared.show(loc("Folder moved."))
            }
        case .move(let ids):
            FolderPicker(title: "Move to folder", selection: ids.count == 1 ? store.pack(ids[0])?.folderID ?? "" : "-") { folder in
                try await store.move(ids, to: folder)
                moved()
                Toasts.shared.show(ids.count == 1 ? loc("Study pack moved.") : loc("\(ids.count) study packs moved."))
            }
        case .rename(let pack): LibraryRenameSheet(title: "Rename pack", name: pack.title) { try await store.update(pack.id, ["title": .string($0)]) }
        case .share(let entity, let name): LibraryShareSheet(entity: entity, name: name)
        case .importCSV(let folder): CSVImportSheet(target: .library(folderID: folder), created: created)
        case .openLink: OpenShareLinkSheet()
        }
    }
}

/// The website's demo pack (study-builder.js).
enum LibraryDemo {
    static func create() async throws -> String {
        let answer = try await APIClient.shared.json("POST", "/api/study-packs", body: payload)
        await LibraryStore.shared.reload()
        return answer.study_pack_id.string
    }
    private static let payload: JSONValue = [
        "title": "Demo Pack: Active Recall Basics", "course": "Study Skills", "subject": "Active Recall", "semester": "Demo", "block": "Starter",
        "notes_markdown": """
        # Active Recall Starter Notes

        ## What active recall means

        Active recall is studying by forcing yourself to retrieve information from memory instead of rereading notes.

        ## Quick method

        1. Read a short section.
        2. Hide the notes.
        3. Write or say what you remember.
        4. Check gaps and repeat.

        ## Spaced repetition link

        Use increasing review intervals to revisit material before you forget it. Keep difficult cards in shorter intervals.
        """,
        "flashcards": [
            ["front": "What is active recall?", "back": "A study method where you retrieve information from memory instead of passively rereading."],
            ["front": "What should you do immediately after reading a short section?", "back": "Hide the notes and try to recall the key points from memory."],
            ["front": "Why combine active recall with spaced repetition?", "back": "It improves long-term retention by reviewing just before forgetting."],
            ["front": "What should you do after checking recall mistakes?", "back": "Correct the gaps and test yourself again."],
        ],
        "test_questions": [
            ["question": "Which action best matches active recall?", "options": ["Highlighting without testing", "Rereading the same paragraph", "Explaining the topic from memory", "Copying slides word-for-word"], "answer": "Explaining the topic from memory", "explanation": "Active recall focuses on retrieval practice."],
            ["question": "What is the main goal of spaced repetition?", "options": ["Study once for a long time", "Review right before forgetting", "Memorize only definitions", "Avoid testing"], "answer": "Review right before forgetting", "explanation": "Spacing review sessions strengthens memory efficiently."],
            ["question": "After a failed recall attempt, what should you do next?", "options": ["Skip the topic", "Check notes and retry", "Only read summaries", "Delete the card"], "answer": "Check notes and retry", "explanation": "Feedback plus another recall attempt closes the memory gap."],
        ],
    ]
}
