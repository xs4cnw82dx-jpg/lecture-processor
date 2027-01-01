#if os(macOS)
import ServiceManagement
import SwiftUI
import UserNotifications

@main
struct ManagementMacApp: App {
    @NSApplicationDelegateAdaptor private var delegate: AppDelegate
    @AppStorage(MacSettings.menuBar) private var showsMenuBar = true

    init() {
        // Before anything else reads its files.
        MacInbox.take()
        AppLanguage.saved.activate()
        AppSession.shared.restore()
    }

    var body: some Scene {
        Window("Management", id: MacWindow.main) {
            RootView().appSurroundings().macSurroundings()
                .frame(minWidth: 760, minHeight: 500)
                .onOpenURL { AppDelegate.router.open($0) }
        }
        .defaultSize(width: 1180, height: 780)
        .commands { MacCommands() }

        Window("Focus timer", id: MacWindow.focus) { MacFocusWindow().appSurroundings().macSurroundings() }
            .defaultSize(width: 420, height: 700)
            .defaultPosition(.topTrailing)
            .defaultLaunchBehavior(.suppressed)
            .commandsRemoved()

        Settings { MacSettings().appSurroundings().macSurroundings() }

        MenuBarExtra(isInserted: $showsMenuBar) { MacMenuBar().appSurroundings().macSurroundings() } label: { MacMenuBarLabel() }
            .menuBarExtraStyle(.window)
    }
}

enum MacWindow { static let main = "main", focus = "focus" }

extension View {
    func macSurroundings() -> some View { font(.app(.body)).formStyle(.grouped) }
    /// The looks of controls on a page or in a sheet. They are set there and not for the whole window, because they are not for its toolbar.
    func contentControls() -> some View { macSurroundings().buttonStyle(MacContentButtonStyle()).menuStyle(.button).menuIndicator(.hidden).textFieldStyle(.plain) }
}

private extension View {
    /// Keeps buttons at the bottom clear of the edge of the window.
    func page() -> some View { contentControls().safeAreaPadding(.bottom, 6) }
}

/// A button without a style of its own is coloured text, as on the phone. macOS would put a grey frame around each of them.
struct MacContentButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    @State private var isHovered = false
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(configuration.role == .destructive ? AnyShapeStyle(Tone.danger.ink) : AnyShapeStyle(.tint))
            .contentShape(.rect)
            .opacity(isEnabled ? configuration.isPressed ? 0.55 : isHovered ? 0.8 : 1 : 0.4)
            .onHover { isHovered = $0 }
    }
}

/// Lists and forms in the middle of a wide window, with lines that stay readable.
struct MacColumn: ViewModifier {
    static let width: CGFloat = 880
    @State private var margin: CGFloat = 0
    func body(content: Content) -> some View {
        content
            .scrollContentBackground(.hidden)
            .contentMargins(.horizontal, margin, for: .scrollContent)
            .onGeometryChange(for: CGFloat.self) { max(0, ($0.size.width - Self.width) / 2) } action: { margin = $0 }
            .background(Color.canvas)
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    static let router = Router()

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSWindow.allowsAutomaticWindowTabbing = false
        UNUserNotificationCenter.current().delegate = self
        FocusStore.shared.activate()
        #if DEBUG
        // Tests work in the background, without an icon in the Dock.
        if Platform.isTesting || UserDefaults.standard.string(forKey: "LPShot") != nil { NSApplication.shared.setActivationPolicy(.accessory) }
        MacPreview.start()
        #endif
        Task(priority: .background) { await TemporaryFiles.clean() }
    }
    func applicationDidBecomeActive(_ notification: Notification) {
        MacInbox.take(onlyNew: true)
        AppReturn.run()
    }
    /// The timer goes on in the menu bar when the window is closed.
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { !UserDefaults.standard.bool(forKey: MacSettings.menuBar, or: true) }

    /// A recording is only whole when it was ended, so quitting asks first.
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard AudioRecorder.isBusy else { return .terminateNow }
        let alert = NSAlert()
        alert.messageText = loc("You are still recording")
        alert.informativeText = loc("Finish the recording before you quit, otherwise the end can be lost.")
        alert.addButton(withTitle: loc("Keep recording"))
        alert.addButton(withTitle: loc("Quit anyway"))
        return alert.runModal() == .alertFirstButtonReturn ? .terminateCancel : .terminateNow
    }
}

extension UserDefaults {
    func bool(forKey key: String, or other: Bool) -> Bool { object(forKey: key) as? Bool ?? other }
}

// MARK: Places

/// What the sidebar opens. The screens are those of the phone; only the way to them differs.
enum MacPlace: Hashable {
    case today, upcoming, study, library, plan, progress, create, training, runs, runPlan, voiceNotes, document, image, address, transcriber, downloader, credits, help, admin
    case folder(String)

    static let all: [MacPlace] = [.today, .upcoming, .study, .library, .plan, .progress, .create, .training, .runs, .runPlan, .voiceNotes, .document, .image, .address, .transcriber, .downloader, .credits, .help, .admin]

    var tab: AppTab {
        switch self {
        case .today: .today
        case .upcoming: .upcoming
        case .study, .library, .plan, .progress, .create, .folder: .study
        case .training, .runs, .runPlan: .training
        default: .more
        }
    }
    /// Nil for the first screen of a tab.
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
        case .document: .reader(.document)
        case .image: .reader(.image)
        case .address: .reader(.url)
        case .transcriber: .transcriber
        case .downloader: .lectureDownloader
        case .credits: .credits
        case .help: .help
        case .admin: .admin
        case .folder(let id): .folder(id)
        }
    }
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
        case .document: "Document Reader"
        case .image: "Image Reader"
        case .address: "URL Reader"
        case .transcriber: "General Transcriber"
        case .downloader: "Lecture Downloader"
        case .credits: "Credits"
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
        case .create: "plus.rectangle.on.folder"
        case .training: "dumbbell"
        case .runs: "figure.run"
        case .runPlan: "flag.checkered"
        case .voiceNotes: "mic"
        case .document: "doc.text.magnifyingglass"
        case .image: "text.viewfinder"
        case .address: "link"
        case .transcriber: "waveform"
        case .downloader: "arrow.down.circle"
        case .credits: "circle.hexagongrid"
        case .help: "questionmark.circle"
        case .admin: "chart.bar.xaxis"
        case .folder: "folder"
        }
    }
}

extension Router {
    /// The place in the sidebar that the open screen belongs to.
    var place: MacPlace {
        let first = paths[tab]?.first
        if let first, let known = MacPlace.all.first(where: { $0.tab == tab && $0.route == first }) { return known }
        if case .folder(let id) = first { return .folder(id) }
        return switch tab { case .today: .today; case .upcoming: .upcoming; case .study: .study; case .training: .training; case .more: .voiceNotes }
    }
    func show(_ place: MacPlace) { show(place.tab, place.route) }

    /// The screens on top of the place itself.
    var stack: Binding<[Route]> {
        let tab = tab, place = place
        return Binding {
            let path = self.paths[tab] ?? []
            return path.first == place.route && place.route != nil ? Array(path.dropFirst()) : path
        } set: { new in
            // The stack that leaves the window empties its path. By then the path belongs to the next one.
            guard self.tab == tab, self.place == place else { return }
            self.paths[tab] = (place.route.map { [$0] } ?? []) + new
        }
    }
    var canGoBack: Bool { !stack.wrappedValue.isEmpty }
    func goBack() { if canGoBack { stack.wrappedValue.removeLast() } }
}

// MARK: Window

struct MacMain: View {
    @Environment(Router.self) private var router
    @Environment(\.openWindow) private var openWindow
    @Environment(\.openSettings) private var openSettings

    var body: some View {
        NavigationSplitView {
            MacSidebar().navigationSplitViewColumnWidth(min: 200, ideal: 225, max: 320)
        } detail: {
            let place = router.place
            SwiftUI.NavigationStack(path: router.stack) {
                MacPlaceView(place: place).page().navigationDestination(for: Route.self) { RouteView(route: $0).id($0).page() }
            }
            // Another place is another stack, without the movement of one screen over the other.
            .id(place)
        }
        .mainSheets()
        .onChange(of: router.isShowingFocus, initial: true) { _, isShown in if isShown { openWindow(id: MacWindow.focus) } }
        .onChange(of: router.paths) { _, paths in
            // Settings are a window of their own on a Mac.
            for (tab, path) in paths where path.last == .settings { router.paths[tab]?.removeLast(); openSettings() }
        }
    }
}

private struct MacPlaceView: View {
    var place: MacPlace
    var body: some View {
        switch place {
        case .today: TodayView()
        case .upcoming: UpcomingView()
        case .study: StudyHubView()
        case .training: WorkoutView()
        default: if let route = place.route { RouteView(route: route) }
        }
    }
}

private struct MacSidebar: View {
    @Environment(Router.self) private var router
    @Environment(AppSession.self) private var session
    @Environment(AuthStore.self) private var auth
    @Environment(JobCenter.self) private var jobs
    @AppStorage("sidebarTools") private var showsTools = true
    private var library: LibraryStore { .shared }

    var body: some View {
        VStack(spacing: 0) {
            places
            footer
        }
        .task { await library.start(jobs: jobs.finishedCount) }
    }

    private var places: some View {
        List(selection: Binding(get: { router.place }, set: { place in if let place { router.show(place) } })) {
            Section {
                row(.today)
                row(.upcoming)
            }
            Section("Study") {
                row(.study)
                row(.library)
                ForEach(library.pinnedFolderIDs.compactMap(library.folder)) { folder in Label { Text(verbatim: folder.name) } icon: { Image(systemName: "folder") }.padding(.leading, 12).tag(MacPlace.folder(folder.id)) }
                row(.plan)
                row(.progress)
                row(.create).badge(jobs.active.count)
            }
            // The training log belongs to the owner of the website.
            if session.isAdmin {
                Section("Training") {
                    row(.training)
                    row(.runs)
                    row(.runPlan)
                }
            }
            Section("Tools", isExpanded: $showsTools) {
                row(.voiceNotes)
                row(.document)
                row(.image)
                row(.address)
                row(.transcriber)
                row(.downloader)
            }
            Section("Account") {
                row(.credits).badge(session.loaded ? session.credits : 0)
                if session.isAdmin { row(.admin) }
            }
        }
        .listStyle(.sidebar)
    }

    private var footer: some View {
            VStack(spacing: 8) {
                Divider()
                MacNowPlaying()
                if FocusStore.shared.run != nil { FocusBar().frame(height: 42).background(Color.primary.opacity(0.06), in: .rect(cornerRadius: 10)) }
                SettingsLink {
                    HStack(spacing: 8) {
                        Text(verbatim: String(session.email.first ?? "?").uppercased()).font(.system(size: 11, weight: .bold)).foregroundStyle(.white).frame(width: 24, height: 24).background(Color.brandFill.gradient, in: .circle).accessibilityHidden(true)
                        Text(verbatim: session.email.isEmpty ? auth.account?.email ?? "" : session.email).font(.app(.subheadline)).lineLimit(1).truncationMode(.middle)
                        Spacer(minLength: 0)
                        Image(systemName: "gearshape").foregroundStyle(Color.muted)
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain).accessibilityLabel("Settings").padding(.horizontal, 6)
            }
            .padding(.horizontal, 10).padding(.bottom, 10)
    }
    private func row(_ place: MacPlace) -> some View { Label(place.title, systemImage: place.icon).tag(place) }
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

/// The timer keeps its own small window, so it can stand next to what you are working on.
private struct MacFocusWindow: View {
    @Environment(Router.self) private var router
    @Environment(AuthStore.self) private var auth
    @AppStorage("focusFloats") private var floats = false
    var body: some View {
        FocusView().contentControls()
            .frame(minWidth: 360, minHeight: 620)
            .windowLevel(floats)
            .onAppear { router.isShowingFocus = true }
            .onDisappear { router.isShowingFocus = false }
            .toolbar { ToolbarItem(placement: .primaryAction) { Toggle("Keep on top", systemImage: floats ? "pin.fill" : "pin", isOn: $floats).help("Keep this window above all others") } }
    }
}

private extension View {
    func windowLevel(_ floats: Bool) -> some View { background(WindowReader { $0.level = floats ? .floating : .normal }) }
}

/// Gives access to the window around a view.
struct WindowReader: NSViewRepresentable {
    var apply: (NSWindow) -> Void
    final class Reader: NSView {
        var apply: (NSWindow) -> Void = { _ in }
        override func viewDidMoveToWindow() { super.viewDidMoveToWindow(); if let window { apply(window) } }
    }
    func makeNSView(context: Context) -> Reader { Reader() }
    func updateNSView(_ view: Reader, context: Context) { view.apply = apply; if let window = view.window { apply(window) } }
}

// MARK: Menus

struct ReloadAction { var run: @Sendable () async -> Void }
extension FocusedValues { @Entry var reload: ReloadAction? }

struct MacCommands: Commands {
    @FocusedValue(\.reload) private var reload
    @Environment(\.openWindow) private var openWindow
    private var router: Router { AppDelegate.router }
    private var scale: TypeScale { .shared }
    private var focus: FocusStore { .shared }
    private var player: AudioPlayer { .shared }
    private var isSignedIn: Bool { AuthStore.shared.isSignedIn }

    var body: some Commands {
        CommandGroup(replacing: .newItem) {
            Group {
                Button("New task or appointment…") { front(); PlannerSheets.shared.add() }.keyboardShortcut("n")
                Button("Add by voice…") { front(); PlannerSheets.shared.sheet = .voice }.keyboardShortcut("n", modifiers: [.command, .shift])
                Divider()
                Button("New study pack…") { front(); router.show(.study, .editPack(nil)) }.keyboardShortcut("n", modifiers: [.command, .option])
                Button("New from a lecture…") { front(); router.show(.study, .create(.lectureNotes)) }
            }
            .disabled(!isSignedIn)
        }
        SidebarCommands()
        CommandGroup(before: .sidebar) {
            Button("Reload") { if let reload { Task { await reload.run() } } }.keyboardShortcut("r").disabled(reload == nil)
            Divider()
            Button("Bigger text") { scale.grow() }.keyboardShortcut("+").disabled(!scale.canGrow)
            Button("Smaller text") { scale.shrink() }.keyboardShortcut("-").disabled(!scale.canShrink)
            Button("Normal text") { scale.reset() }.keyboardShortcut("0").disabled(scale.isNormal)
            Divider()
        }
        CommandMenu("Go") {
            Group {
                Button("Go back") { router.goBack() }.keyboardShortcut("[").disabled(!router.canGoBack)
                Divider()
                ForEach(Array([MacPlace.today, .upcoming, .study, .library, .plan, .training, .runs, .voiceNotes].filter { AppSession.shared.isAdmin || $0.tab != .training }.enumerated()), id: \.element) { index, place in
                    Button(place == .study ? "Study" : place.title) { front(); router.show(place) }.keyboardShortcut(KeyEquivalent(Character("\(index + 1)")))
                }
                Divider()
                Button("Claude or ChatGPT…") { front(); router.openAssistant(from: router.tab) }.keyboardShortcut("j")
            }
            .disabled(!isSignedIn)
        }
        CommandMenu("Focus") {
            Button("Show timer") { openWindow(id: MacWindow.focus) }.keyboardShortcut("t")
            Divider()
            if let run = focus.run {
                Button(run.isPaused ? "Resume" : "Pause") { run.isPaused ? focus.resume() : focus.pause() }.keyboardShortcut("p", modifiers: [.command, .option])
                Button("Finish") { focus.stop() }
            } else {
                Button("Start") { focus.start() }.keyboardShortcut("p", modifiers: [.command, .option])
            }
        }
        CommandMenu("Playback") {
            Group {
                Button(player.isPlaying ? "Pause" : "Play") { player.toggle() }.keyboardShortcut("k")
                Button("Forward 15 seconds") { player.skip(15) }.keyboardShortcut(.rightArrow, modifiers: [.command, .option])
                Button("Back 15 seconds") { player.skip(-15) }.keyboardShortcut(.leftArrow, modifiers: [.command, .option])
                Divider()
                Picker("Speed", selection: Binding(get: { player.rate }, set: { player.rate = $0 })) { ForEach([0.75, 1, 1.25, 1.5, 1.75, 2] as [Float], id: \.self) { Text(verbatim: "\($0.formatted())×").tag($0) } }
            }
            .disabled(player.sourceID == nil)
        }
        CommandGroup(replacing: .help) {
            Button("Management Help") { front(); router.show(.help) }.disabled(!isSignedIn)
            Link("Open the help center", destination: AppConfig.productionURL.appending(path: "helpcenter"))
        }
    }
    /// A menu also works when the window was closed.
    private func front() { openWindow(id: MacWindow.main) }
}

// MARK: Settings

struct MacSettings: View {
    static let menuBar = "menuBar"
    @Environment(AuthStore.self) private var auth
    @AppStorage(MacSettings.menuBar) private var showsMenuBar = true
    @State private var opensAtLogin = SMAppService.mainApp.status == .enabled
    private var scale: TypeScale { .shared }

    var body: some View {
        TabView {
            Tab("This Mac", systemImage: "macwindow") {
                Form {
                    Section {
                        Toggle("Show in the menu bar", isOn: $showsMenuBar)
                        Toggle("Open at login", isOn: Binding(get: { opensAtLogin }, set: setLogin))
                    } footer: { Text("The menu bar shows the focus timer and what is next today, also when the window is closed.") }
                    Section {
                        LabeledContent("Text size") {
                            HStack {
                                Button("Smaller text", systemImage: "textformat.size.smaller") { scale.shrink() }.disabled(!scale.canShrink)
                                Text(verbatim: "\(Int((scale.factor * 100).rounded()))%").monospacedDigit().frame(width: 48)
                                Button("Bigger text", systemImage: "textformat.size.larger") { scale.grow() }.disabled(!scale.canGrow)
                            }
                            .labelStyle(.iconOnly)
                        }
                    }
                }
            }
            if auth.isSignedIn { Tab("Account", systemImage: "person.crop.circle") { NavigationStack { SettingsView().navigationDestination(for: Route.self) { RouteView(route: $0) } } } }
        }
        .frame(width: 560, height: 560)
    }
    private func setLogin(_ isOn: Bool) {
        do { if isOn { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() } } catch { Toasts.shared.show(error) }
        opensAtLogin = SMAppService.mainApp.status == .enabled
    }
}
#endif
