#if os(macOS)
import SwiftUI

// The window: the sidebar, and next to it a page, or a list with what is open from it.

// MARK: Places

/// What the sidebar opens. The screens are those of the phone; only the way to them differs.
enum MacPlace: Hashable {
    case today, upcoming, study, library, plan, progress, create, training, runs, runPlan, voiceNotes, reader, transcriber, downloader, credits, exportData, help, admin
    case folder(String)

    var tab: AppTab {
        switch self {
        case .today: .today
        case .upcoming: .upcoming
        case .study, .library, .plan, .progress, .create, .folder: .study
        case .training, .runs, .runPlan: .training
        default: .more
        }
    }
    /// The first page. Nil for the first screen of a tab.
    var route: Route? {
        switch self {
        case .today, .upcoming, .study, .training: nil
        case .library: .library
        case .plan: .plan
        case .progress: .progress
        case .create: .createHub
        case .runs: .runs
        case .runPlan: .runPlan
        case .voiceNotes: .voiceNotes
        case .reader: .reader(ReaderSource(rawValue: UserDefaults.standard.string(forKey: "readerSource") ?? "") ?? .document)
        case .transcriber: .transcriber
        case .downloader: .lectureDownloader
        case .credits: .credits
        case .exportData: .exportData
        case .help: .help
        case .admin: .admin
        case .folder(let id): .folder(id)
        }
    }
    /// A list stays in sight next to what is opened from it.
    var hasList: Bool { switch self { case .library, .folder, .voiceNotes: true; default: false } }

    var title: LocalizedStringKey {
        switch self {
        case .today: "Today"
        case .upcoming: "Planning"
        case .study: "Overview"
        case .library: "Library"
        case .plan: "Study plan"
        case .progress: "Progress"
        case .create: "New study material"
        case .training: "Gym"
        case .runs: "Running"
        case .runPlan: "Running plan"
        case .voiceNotes: "Voice notes"
        case .reader: "Reader"
        case .transcriber: "Transcriber"
        case .downloader: "Lecture downloader"
        case .credits: "Credits"
        case .exportData: "Export data"
        case .help: "Help"
        case .admin: "Admin"
        case .folder: "Folder"
        }
    }
    var icon: String {
        switch self {
        case .today: "\(Calendar.current.component(.day, from: .now)).calendar"
        case .upcoming: "calendar"
        case .study: "graduationcap"
        case .library: "books.vertical"
        case .plan: "calendar.badge.checkmark"
        case .progress: "chart.line.uptrend.xyaxis"
        case .create: "plus.square.on.square"
        case .training: "dumbbell"
        case .runs: "figure.run"
        case .runPlan: "flag.checkered"
        case .voiceNotes: "waveform"
        case .reader: "doc.text.magnifyingglass"
        case .transcriber: "text.bubble"
        case .downloader: "arrow.down.circle"
        case .credits: "circle.hexagongrid"
        case .exportData: "square.and.arrow.up"
        case .help: "questionmark.circle"
        case .admin: "chart.bar.xaxis"
        case .folder: "folder"
        }
    }
}

extension Route {
    /// The place of which this is the first page.
    fileprivate var place: MacPlace? {
        switch self {
        case .library: .library
        case .plan: .plan
        case .progress: .progress
        case .createHub: .create
        case .runs: .runs
        case .runPlan: .runPlan
        case .voiceNotes: .voiceNotes
        case .reader: .reader
        case .transcriber: .transcriber
        case .lectureDownloader: .downloader
        case .credits: .credits
        case .exportData: .exportData
        case .help: .help
        case .admin: .admin
        default: nil
        }
    }
    /// Where a page belongs that was opened from somewhere else, such as a pack from the overview.
    fileprivate var home: MacPlace? {
        switch self {
        case .folder, .pack, .editPack, .pdf, .interviewCoding, .sharedStudy: .library
        case .create, .job, .batch, .batchList, .batchDetail: .create
        case .planGoal: .plan
        case .voiceNote, .voiceFolder, .listenNote: .voiceNotes
        case .purchaseHistory: .credits
        case .page: .help
        default: nil
        }
    }
    /// A page that is a list itself. It takes the place of the list it was opened from.
    var isList: Bool { switch self { case .library, .folder, .voiceNotes, .voiceFolder: true; default: false } }
    /// Needs the width of the window, so the list makes room.
    var isWide: Bool { switch self { case .pdf, .interviewCoding, .editPack, .study: true; default: false } }
    /// Studying has the window to itself.
    var isStudying: Bool { if case .study = self { true } else { false } }
}

/// Where you are: a place, its first page, and what is open on top of that. `base + open` is the path of the router.
struct MacSpot: Equatable {
    var place: MacPlace
    /// The first page, when it is in the path. It is not for the start of a tab, or when something was opened from another place.
    var base: [Route] = []
    var open: [Route] = []
    /// Going back leaves this place again.
    var isFromElsewhere = false

    /// For a place with a list: the list that is shown, and the pages next to it.
    var list: Route? { place.hasList ? (place.route.map { [$0] + open } ?? open).last(where: \.isList) : nil }
    var detail: [Route] { open.lastIndex(where: \.isList).map { Array(open[($0 + 1)...]) } ?? open }
    /// What stands next to the list. A page that needs the width lies over both, and what is opened from a page as well.
    var beside: Route? { detail.first.flatMap { $0.isWide ? nil : $0 } }
    var over: [Route] { beside == nil ? detail : Array(detail.dropFirst()) }
    fileprivate var lists: [Route] { Array(open.dropLast(detail.count)) }

    /// Something lies on top of the first page. What is open next to a list does not count.
    var isDeep: Bool { place.hasList ? !lists.isEmpty || !over.isEmpty : !open.isEmpty }
    /// - Parameter isNarrow: The page stands in the place of its list, so going back shows the list again.
    func canGoBack(isNarrow: Bool = false) -> Bool { place.hasList ? !over.isEmpty || (isNarrow || isFromElsewhere) && !detail.isEmpty || detail.isEmpty && !lists.isEmpty : !open.isEmpty }
}

/// How a list and what is open from it share the window.
@Observable
final class MacRoom {
    static let shared = MacRoom()
    /// There is only room for one of the two.
    var isNarrow = false
    nonisolated static func isNarrow(_ room: Double) -> Bool { room < 700 }
    /// The width of the list. Both it and the page next to it stay readable.
    nonisolated static func list(_ width: Double, in room: Double) -> Double { min(max(width, 260), max(260, min(520, room - 420))) }
}

extension Router {
    var spot: MacSpot {
        let path = paths[tab] ?? []
        let start: MacPlace = switch tab { case .today: .today; case .upcoming: .upcoming; case .study: .study; case .training: .training; case .more: .voiceNotes }
        guard let first = path.first else { return MacSpot(place: start) }
        if let place = first.place { return MacSpot(place: place, base: [first], open: Array(path.dropFirst())) }
        // A folder that is pinned has a row of its own.
        if case .folder(let id) = first, LibraryStore.shared.pinnedFolderIDs.contains(id) { return MacSpot(place: .folder(id), base: [first], open: Array(path.dropFirst())) }
        if let home = first.home, home.tab == tab { return MacSpot(place: home, open: path, isFromElsewhere: !first.isList) }
        return MacSpot(place: start, open: path)
    }
    var place: MacPlace { spot.place }

    func show(_ place: MacPlace) { show(place.tab, place.route) }

    /// The screens on top of the place itself. `spot` is what the window showed when it made this stack: a stack that leaves still reports
    /// that it is empty, and by then the path belongs to another place.
    func stack(of spot: MacSpot) -> Binding<[Route]> {
        Binding { self.spot.place == spot.place ? self.spot.open : spot.open } set: { new in
            let now = self.spot
            guard now.place == spot.place, now.open != new else { return }
            self.paths[now.place.tab] = now.base + new
        }
    }
    /// The pages that lie over the list and what stands next to it.
    func detailStack(of spot: MacSpot) -> Binding<[Route]> {
        Binding { self.spot.place == spot.place ? self.spot.over : spot.over } set: { new in
            let now = self.spot
            guard now.place == spot.place, now.over != new else { return }
            self.paths[now.place.tab] = now.base + now.lists + (now.beside.map { [$0] } ?? []) + new
        }
    }
    /// Opens a page next to the list, in place of what stands there. Another list takes the place of the list.
    func openFromList(_ route: Route) {
        let now = spot, base = now.base.isEmpty ? now.place.route.map { [$0] } ?? [] : now.base
        // The page changes at once. Sliding is for going deeper.
        var still = Transaction()
        still.disablesAnimations = true
        withTransaction(still) { paths[now.place.tab] = route == now.place.route ? [route] : route.isList ? (now.place.tab == .study ? [.library] : base) + (route == .library ? [] : [route]) : base + now.lists + [route] }
    }
    var canGoBack: Bool { spot.canGoBack(isNarrow: MacRoom.shared.isNarrow) }
    func goBack() { if canGoBack { _ = paths[tab]?.popLast() } }
}

// MARK: Window

struct MacMain: View {
    @Environment(Router.self) private var router
    @Environment(\.openWindow) private var openWindow
    @Environment(\.openSettings) private var openSettings
    @State private var columns = NavigationSplitViewVisibility.all
    /// Studying takes the whole window. After it, and after quitting halfway, the sidebar is as it was.
    @AppStorage("showsSidebar") private var showsSidebar = true

    var body: some View {
        let spot = router.spot, isStudying = spot.open.last?.isStudying ?? false
        NavigationSplitView(columnVisibility: $columns) {
            MacSidebar().navigationSplitViewColumnWidth(min: 200, ideal: 220, max: 300)
        } detail: {
            Group {
                if spot.place.hasList { MacSplit(spot: spot) } else {
                    SwiftUI.NavigationStack(path: router.stack(of: spot)) {
                        MacPlaceView(place: spot.place).page().navigationDestination(for: Route.self) { RouteView(route: $0).id($0).page() }
                    }
                }
            }
            // Another place is another stack, without the movement of one screen over the other.
            .id(spot.place.hasList ? .library : spot.place)
        }
        .mainSheets()
        .onChange(of: isStudying, initial: true) { _, isStudying in withAnimation(.smooth(duration: 0.3)) { columns = isStudying || !showsSidebar ? .detailOnly : .all } }
        .onChange(of: columns) { _, columns in if !isStudying { showsSidebar = columns != .detailOnly } }
        .onAppear { AppDelegate.openWindow = { [openWindow] in openWindow(id: $0) } }
        .onChange(of: router.paths) { _, paths in
            // Settings are a window of their own on a Mac.
            for (tab, path) in paths where path.last == .settings { router.paths[tab]?.removeLast(); openSettings() }
        }
    }
}

private struct MacPlaceView: View {
    var place: MacPlace
    @Environment(Router.self) private var router
    var body: some View {
        switch place {
        case .today: TodayView()
        case .upcoming: UpcomingView()
        case .study: StudyHubView()
        case .training: WorkoutView()
        // The reader has three first pages.
        case .reader: RouteView(route: router.paths[.more]?.first ?? .reader(.document)).id(router.paths[.more]?.first)
        default: if let route = place.route { RouteView(route: route) }
        }
    }
}

/// A list with what is open from it next to it. In a small window one of the two.
private struct MacSplit: View {
    var spot: MacSpot
    @AppStorage("macListWidth") private var width = 320.0
    /// The width when the drag began, and how far it went.
    @State private var drag: (start: Double, by: Double)?
    @State private var room: CGFloat = 1000
    @Environment(Router.self) private var router

    private var isNarrow: Bool { MacRoom.isNarrow(room) }
    private var shown: Double { MacRoom.list(drag.map { $0.start + $0.by } ?? width, in: room) }
    private var showsList: Bool { !isNarrow || spot.detail.isEmpty }

    var body: some View {
        HStack(spacing: 0) {
            if showsList, let list = spot.list {
                RouteView(route: list).id(list).page()
                    .environment(\.isListColumn, true)
                    .frame(width: isNarrow ? nil : shown)
                    .frame(maxWidth: isNarrow ? .infinity : nil)
                if !isNarrow { handle }
            }
            if !isNarrow || !spot.detail.isEmpty {
                SwiftUI.NavigationStack(path: router.detailStack(of: spot)) {
                    Group { if let route = spot.beside { RouteView(route: route).id(route).page() } else { MacNothingOpen(place: spot.place) } }
                        .navigationDestination(for: Route.self) { RouteView(route: $0).id($0).page() }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { room = $0; MacRoom.shared.isNarrow = MacRoom.isNarrow($0) }
        .toolbar(removing: .title)
        .toolbar {
            if spot.over.isEmpty, spot.beside != nil, spot.isFromElsewhere || isNarrow {
                ToolbarItem(placement: .navigation) { Button("Go back", systemImage: "chevron.left") { router.goBack() }.help("Go back") }
            }
            // Without a title, the buttons of the page would stand on the left.
            if #available(macOS 26, *) { ToolbarSpacer(.flexible) } else { SwiftUI.ToolbarItem(placement: .principal) { Spacer() } }
        }
    }

    private var handle: some View {
        Rectangle().fill(Color.line).frame(width: 1).ignoresSafeArea()
            .overlay {
                Color.clear.frame(width: 9).contentShape(.rect)
                    .pointerStyle(.columnResize)
                    .gesture(DragGesture(minimumDistance: 1, coordinateSpace: .global).onChanged { drag = (drag?.start ?? shown, $0.translation.width) }.onEnded { _ in width = shown; drag = nil })
            }
            .zIndex(1)
    }
}

private struct MacNothingOpen: View {
    var place: MacPlace
    var body: some View {
        Group {
            if place == .voiceNotes { ContentUnavailableView("Nothing open", systemImage: "waveform", description: Text("Choose a note in the list, or record a new one.")) }
            else { ContentUnavailableView("Nothing open", systemImage: "books.vertical", description: Text("Choose a study pack in the list.")) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.canvas)
    }
}

// MARK: List column

extension Color {
    /// Behind a chosen row. Pale, because the texts and icons in the rows keep their own colours.
    static let chosenRow = Color(light: 0xCFDDFF, dark: 0x33456F)
}

extension EnvironmentValues {
    /// The list of a place, with what is open from it on its right.
    @Entry var isListColumn = false
    /// The rows that are chosen in a `RouteList`.
    @Entry var chosenRows = Set<Route>()
}

/// The top of a list column: the search field and what can be done with the list. Its name stands above it, in the bar of the window.
struct MacListHeader<Buttons: View>: View {
    var title: String
    @Binding var search: String
    var prompt: LocalizedStringKey
    var back: (() -> Void)?
    @ViewBuilder var buttons: () -> Buttons
    @Environment(Router.self) private var router

    var body: some View {
        HStack(spacing: 2) {
            if let back { Button("Go back", systemImage: "chevron.left", action: back).padding(.trailing, 4) }
            // With a page open, ⌘F searches in that page.
            MacSearchField(text: $search, prompt: prompt, modifiers: router.spot.detail.isEmpty ? .command : [.command, .option])
            .padding(.trailing, 4)
            buttons().menuStyle(.button).menuIndicator(.hidden).fixedSize()
        }
        .labelStyle(.iconOnly).buttonStyle(MacIconButtonStyle())
        .padding(.leading, back == nil ? 16 : 8).padding(.trailing, 8).padding(.top, 2).padding(.bottom, 10)
        .background(Color.canvas)
        .toolbar { MacBarTitle(title: title) }
    }
}

struct MacSearchField: View {
    @Binding var text: String
    var prompt: LocalizedStringKey
    /// Typing goes here as soon as it appears.
    var startsHere = false
    var modifiers: EventModifiers = .command
    @FocusState private var isSearching: Bool
    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass").foregroundStyle(Color.muted)
            TextField(prompt, text: $text).textFieldStyle(.plain).focused($isSearching)
                .onKeyPress(.escape) {
                    guard !text.isEmpty || !startsHere else { return .ignored }
                    if text.isEmpty { isSearching = false } else { text = "" }
                    return .handled
                }
            if !text.isEmpty { Button("Clear", systemImage: "xmark.circle.fill") { text = "" }.labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(Color.muted) }
        }
        .font(.app(.body))
        .padding(.horizontal, 9).frame(height: 30)
        .background(Color.primary.opacity(0.06), in: .rect(cornerRadius: 8))
        .overlay { if isSearching { RoundedRectangle(cornerRadius: 8).strokeBorder(Color.brand.opacity(0.6), lineWidth: 2) } }
        .background { Button("Search") { isSearching = true }.keyboardShortcut("f", modifiers: modifiers).opacity(0).accessibilityHidden(true) }
        .onAppear { if startsHere { isSearching = true } }
    }
}

/// The name of a list, large and without the glass of a button around it.
struct MacBarTitle: ToolbarContent {
    var title: String
    var body: some ToolbarContent {
        if #available(macOS 26, *) { item.sharedBackgroundVisibility(.hidden) } else { item }
    }
    private var item: some ToolbarContent {
        SwiftUI.ToolbarItem(placement: .navigation) { Text(verbatim: title).font(.app(.title3).bold()).foregroundStyle(Color.ink).lineLimit(1).fixedSize().padding(.horizontal, 4).accessibilityAddTraits(.isHeader) }
    }
}

/// A button with only a picture, which lights up under the mouse.
struct MacIconButtonStyle: ButtonStyle {
    var size: CGFloat = 28
    @State private var isHovered = false
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.app(.body).weight(.medium)).foregroundStyle(Color.inkSoft)
            .frame(width: size, height: size)
            .background(Color.primary.opacity(configuration.isPressed ? 0.14 : isHovered ? 0.07 : 0), in: .rect(cornerRadius: 7))
            .contentShape(.rect).opacity(isEnabled ? 1 : 0.4)
            .onHover { isHovered = $0 }
    }
}

// MARK: Sidebar

struct MacSidebar: View {
    @Environment(Router.self) private var router
    @Environment(AppSession.self) private var session
    @Environment(AuthStore.self) private var auth
    @Environment(JobCenter.self) private var jobs
    private var library: LibraryStore { .shared }

    var body: some View {
        // The account stands under the list and not on it, because in a low window the rows would run through it.
        VStack(spacing: 0) { places; footer }
            .task { await library.start(jobs: jobs.finishedCount) }
            .onAppear { MacSidebarClicks.follow { let spot = router.spot; if spot.isDeep { router.show(spot.place) } } }
    }

    private var places: some View {
        List(selection: Binding(get: { router.place }, set: { place in if let place { router.show(place) } })) {
            Section {
                row(.today, count: PlannerStore.shared.overdue().count)
                row(.upcoming)
            }
            Section("Study") {
                row(.study)
                row(.library)
                ForEach(library.pinnedFolderIDs.compactMap(library.folder)) { folder in row(.folder(folder.id), name: folder.name, isInside: true) }
                row(.plan)
                row(.progress)
                row(.create, count: jobs.active.count)
            }
            // The training log belongs to the owner of the website.
            if session.isAdmin {
                Section("Training") {
                    row(.training)
                    row(.runs)
                    row(.runPlan)
                }
            }
            Section("Tools") {
                row(.voiceNotes)
                row(.reader)
                row(.transcriber)
                row(.downloader)
            }
        }
        .listStyle(.sidebar)
        .scrollBounceBehavior(.basedOnSize)
    }

    /// The tag comes last: a badge around it hides it from the list, and then clicking the row does nothing.
    private func row(_ place: MacPlace, count: Int = 0, name: String? = nil, isInside: Bool = false) -> some View {
        // No gestures on a row: then the list no longer notices the click.
        Label { if let name { Text(verbatim: name) } else { Text(place.title) } } icon: { MacSidebarIcon(name: place.icon) }
            .lineLimit(1).padding(.leading, isInside ? 14 : 0)
            .badge(count).tag(place)
    }

    private var footer: some View {
        VStack(spacing: 8) {
            MacNowPlaying()
            if FocusStore.shared.run != nil { FocusBar().frame(height: 42).background(Color.primary.opacity(0.06), in: .rect(cornerRadius: 10)) }
            account
        }
        .padding(.horizontal, 10).padding(.top, 6).padding(.bottom, 10)
    }

    private var account: some View {
        Menu {
            Button("Credits", systemImage: "circle.hexagongrid") { router.show(.credits) }
            if session.isAdmin { Button("Admin", systemImage: "chart.bar.xaxis") { router.show(.admin) } }
            Button("Help", systemImage: "questionmark.circle") { router.show(.help) }
            Divider()
            SettingsLink { Label("Settings…", systemImage: "gearshape") }
        } label: {
            HStack(spacing: 9) {
                Text(verbatim: String(session.email.first ?? "?").uppercased()).font(.system(size: 11, weight: .bold)).foregroundStyle(.white).frame(width: 26, height: 26).background(Color.brandFill.gradient, in: .circle).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: session.email.isEmpty ? auth.account?.email ?? "" : session.email).font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.ink).lineLimit(1).truncationMode(.middle)
                    if session.loaded { Text("\(session.credits) credits").font(.app(.caption)).foregroundStyle(Color.muted) }
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.up.chevron.down").font(.app(.caption)).foregroundStyle(Color.muted)
            }
            .contentShape(.rect)
        }
        .menuStyle(.button).menuIndicator(.hidden).buttonStyle(MacRowButtonStyle()).accessibilityLabel("Account")
    }
}

/// White on the blue of the row that is chosen.
private struct MacSidebarIcon: View {
    var name: String
    @Environment(\.backgroundProminence) private var prominence
    var body: some View { Image(systemName: name).foregroundStyle(prominence == .increased ? .white : Color.brand) }
}

/// A list says nothing when the row that is chosen already is clicked again. In the sidebar that goes back to the first page.
private enum MacSidebarClicks {
    private static var monitor: Any?
    static func follow(_ again: @escaping () -> Void) {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = NSEvent.addLocalMonitorForEvents(matching: .leftMouseDown) { event in
            var view = event.window?.contentView?.superview?.hitTest(event.locationInWindow)
            while let current = view, !(current is NSOutlineView) { view = current.superview }
            if let list = view as? NSOutlineView, list.effectiveStyle == .sourceList, list.selectedRow >= 0, list.row(at: list.convert(event.locationInWindow, from: nil)) == list.selectedRow { Task { again() } }
            return event
        }
    }
}

/// A row that lights up under the mouse.
struct MacRowButtonStyle: ButtonStyle {
    @State private var isHovered = false
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.padding(.horizontal, 6).padding(.vertical, 5)
            .background(Color.primary.opacity(configuration.isPressed ? 0.1 : isHovered ? 0.06 : 0), in: .rect(cornerRadius: 8))
            .contentShape(.rect).onHover { isHovered = $0 }
    }
}

/// What plays, on every screen.
private struct MacNowPlaying: View {
    private var player: AudioPlayer { .shared }
    var body: some View {
        if player.sourceID != nil {
            HStack(spacing: 8) {
                Button(player.isPlaying ? "Pause" : "Play", systemImage: player.isPlaying ? "pause.fill" : "play.fill") { player.toggle() }.labelStyle(.iconOnly).buttonStyle(AreaButtonStyle(width: 26, height: 26))
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: player.title).font(.app(.subheadline).weight(.medium)).lineLimit(1)
                    ProgressView(value: min(player.currentTime, max(player.duration, 1)), total: max(player.duration, 1)).controlSize(.mini)
                }
                Button("Close", systemImage: "xmark") { player.stop() }.labelStyle(.iconOnly).font(.app(.caption2)).foregroundStyle(Color.muted).buttonStyle(AreaButtonStyle(width: 20, height: 26))
            }
            .padding(.horizontal, 8).frame(height: 46).background(Color.primary.opacity(0.06), in: .rect(cornerRadius: 10))
        }
    }
}


// MARK: Chosen rows

/// Takes the blue bar of macOS off the chosen row. The texts and icons in these rows have colours of their own, which cannot be read on it.
struct MacOwnSelection: NSViewRepresentable {
    final class Finder: NSView {
        override func viewDidMoveToWindow() { super.viewDidMoveToWindow(); Task { self.apply() } }
        func apply() {
            func table(_ view: NSView) -> NSTableView? { (view as? NSTableView) ?? view.subviews.lazy.compactMap(table).first }
            var around = superview
            while let current = around {
                if let found = table(current) { if found.effectiveStyle != .sourceList { found.selectionHighlightStyle = .none }; return }
                around = current.superview
            }
        }
    }
    func makeNSView(context: Context) -> Finder { Finder() }
    func updateNSView(_ view: Finder, context: Context) { view.apply() }
}

struct MacOpens: ViewModifier {
    var route: Route
    @Environment(\.chosenRows) private var chosen
    @State private var isHovered = false
    func body(content: Content) -> some View {
        let isChosen = chosen.contains(route)
        content
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(.rect)
            .background { RoundedRectangle(cornerRadius: 8).fill(isChosen ? Color.chosenRow : Color.primary.opacity(isHovered ? 0.04 : 0)).padding(.horizontal, -8).padding(.vertical, -4) }
            .onHover { isHovered = $0 }
            .tag(route)
    }
}
#endif
