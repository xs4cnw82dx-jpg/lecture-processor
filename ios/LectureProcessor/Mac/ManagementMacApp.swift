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
        // The training stands on the first screen. Its file is read while the screen is being made.
        if AppSession.shared.isAdmin, let uid = AuthStore.shared.account?.uid { WorkoutDisk(folder: WorkoutDisk.root.appending(path: uid.fileNameSafe)).readAhead() }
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
            .defaultSize(width: 420, height: 740)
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

extension View {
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
            .safeAreaPadding(.horizontal, margin)
            .onGeometryChange(for: CGFloat.self) { max(0, ($0.size.width - Self.width) / 2) } action: { margin = $0 }
            .background(Color.canvas)
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    static let router = Router()
    /// Set by the first view that exists. With it a notification can open a window that was closed.
    static var openWindow: ((String) -> Void)?
    static func show(_ window: String = MacWindow.main) {
        openWindow?(window)
        #if DEBUG
        if UserDefaults.standard.string(forKey: "LPShot") != nil { return }
        #endif
        NSApplication.shared.activate()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSWindow.allowsAutomaticWindowTabbing = false
        UNUserNotificationCenter.current().delegate = self
        FocusStore.shared.activate()
        followAccount()
        #if DEBUG
        // Tests work in the background, without an icon in the Dock.
        if Platform.isTesting || UserDefaults.standard.string(forKey: "LPShot") != nil { NSApplication.shared.setActivationPolicy(.accessory) }
        MacPreview.start()
        #endif
        Task(priority: .background) { await TemporaryFiles.clean() }
    }
    /// Signing out ends everything of the account, also when the window is closed.
    private func followAccount() {
        withObservationTracking { _ = AuthStore.shared.isSignedIn } onChange: {
            Task { @MainActor in
                if !AuthStore.shared.isSignedIn { AccountEnd.clean(Self.router) }
                self.followAccount()
            }
        }
    }
    func applicationDidBecomeActive(_ notification: Notification) {
        MacInbox.take(onlyNew: true)
        AppReturn.run()
    }
    func applicationWillTerminate(_ notification: Notification) { StudyProgressStore.shared.finishForQuit(); VoiceNoteStore.finishWriting() }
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

// MARK: Focus window

/// The timer keeps its own small window, so it can stand next to what you are working on.
private struct MacFocusWindow: View {
    @Environment(Router.self) private var router
    @Environment(AuthStore.self) private var auth
    @AppStorage("focusFloats") private var floats = false
    var body: some View {
        FocusView().contentControls()
            .frame(minWidth: 360, minHeight: 660)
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
extension FocusedValues {
    @Entry var reload: ReloadAction?
    /// Of the list next to the page.
    @Entry var reloadList: ReloadAction?
}
struct MacReloads: ViewModifier {
    var action: ReloadAction
    @Environment(\.isListColumn) private var isListColumn
    func body(content: Content) -> some View { content.focusedSceneValue(\.reload, isListColumn ? nil : action).focusedSceneValue(\.reloadList, isListColumn ? action : nil) }
}

struct MacCommands: Commands {
    @FocusedValue(\.reload) private var reload
    @FocusedValue(\.reloadList) private var reloadList
    @Environment(\.openWindow) private var openWindow
    private var router: Router { AppDelegate.router }
    private var scale: TypeScale { .shared }
    private var focus: FocusStore { .shared }
    private var player: AudioPlayer { .shared }
    private var isSignedIn: Bool { AuthStore.shared.isSignedIn }

    var body: some Commands {
        // Searching in notes and transcripts, and the rest of what belongs in the Edit menu.
        TextEditingCommands()
        CommandGroup(replacing: .newItem) {
            Group {
                Button("New task or appointment…") { go { PlannerSheets.shared.add() } }.keyboardShortcut("n")
                Button("Add by voice…") { go { PlannerSheets.shared.sheet = .voice } }.keyboardShortcut("n", modifiers: [.command, .shift])
                Divider()
                Button("New study pack…") { go { router.show(.study, .editPack(nil)) } }.keyboardShortcut("n", modifiers: [.command, .option])
                Button("New from a lecture…") { go { router.show(.study, .create(.lectureNotes)) } }
            }
            .disabled(!isSignedIn)
        }
        SidebarCommands()
        CommandGroup(before: .sidebar) {
            Button("Reload") { for action in [reload, reloadList] { if let action { Task { await action.run() } } } }.keyboardShortcut("r").disabled(reload == nil && reloadList == nil)
            Divider()
            Button("Bigger text") { scale.grow() }.keyboardShortcut("+").disabled(!scale.canGrow)
            Button("Smaller text") { scale.shrink() }.keyboardShortcut("-").disabled(!scale.canShrink)
            Button("Normal text") { scale.reset() }.keyboardShortcut("0").disabled(scale.isNormal)
            Divider()
        }
        CommandMenu("Go") {
            Group {
                Button("Go back") { go { router.goBack() } }.keyboardShortcut("[").disabled(!router.canGoBack)
                Divider()
                ForEach(Array([MacPlace.today, .upcoming, .study, .library, .plan, .training, .runs, .voiceNotes].filter { AppSession.shared.isAdmin || $0.tab != .training }.enumerated()), id: \.element) { index, place in
                    Button(place == .study ? "Study" : place.title) { go { router.show(place) } }.keyboardShortcut(KeyEquivalent(Character("\(index + 1)")))
                }
                Divider()
                Button("Claude or ChatGPT…") { go { router.openAssistant(from: router.tab) } }.keyboardShortcut("j")
            }
            .disabled(!isSignedIn)
        }
        CommandMenu("Focus") {
            Group {
                Button("Show timer") { router.openFocus() }.keyboardShortcut("t")
                Divider()
                if let run = focus.run {
                    Button(run.isPaused ? "Resume" : "Pause") { run.isPaused ? focus.resume() : focus.pause() }.keyboardShortcut("p", modifiers: [.command, .option])
                    Button("Finish") { focus.stop() }
                } else {
                    Button("Start") { focus.startNow() }.keyboardShortcut("p", modifiers: [.command, .option])
                }
            }
            // Without an account the time would not be kept.
            .disabled(!isSignedIn)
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
            Button("Management Help") { go { router.show(.help) } }.disabled(!isSignedIn)
            Link("Open the help center", destination: AppConfig.productionURL.appending(path: "helpcenter"))
        }
    }
    /// A menu also works when the window was closed. Not behind a sheet: the page under it would change, and what was typed would be gone.
    private func go(_ action: () -> Void) {
        guard !Platform.isCovered else { NSSound.beep(); return }
        openWindow(id: MacWindow.main)
        action()
    }
}

// MARK: Settings

struct MacSettings: View {
    static let menuBar = "menuBar"
    @Environment(AuthStore.self) private var auth
    @AppStorage(MacSettings.menuBar) private var showsMenuBar = true
    @State private var opensAtLogin = SMAppService.mainApp.status == .enabled
    /// The window follows the height of the tab. Larger text needs more than this.
    @State private var height: CGFloat = 240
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
                .scrollBounceBehavior(.basedOnSize)
                .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height > $0.containerSize.height ? $0.contentSize.height + $0.contentInsets.top + $0.contentInsets.bottom : 0 } action: { _, needed in if needed > height { height = min(needed, 560) } }
                .frame(width: 560, height: height)
            }
            if auth.isSignedIn { Tab("Account", systemImage: "person.crop.circle") { NavigationStack { SettingsView().navigationDestination(for: Route.self) { RouteView(route: $0) } }.frame(width: 560, height: 560) } }
        }
        // Messages of a window appear in that window.
        .overlay { ToastOverlay() }
    }
    private func setLogin(_ isOn: Bool) {
        do { if isOn { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() } } catch { Toasts.shared.show(error) }
        opensAtLogin = SMAppService.mainApp.status == .enabled
    }
}
#endif
