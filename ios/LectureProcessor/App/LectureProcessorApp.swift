import SwiftUI
import UserNotifications

#if os(iOS)
@main
struct LectureProcessorApp: App {
    @UIApplicationDelegateAdaptor private var delegate: AppDelegate
    @Environment(\.scenePhase) private var scenePhase

    init() {
        AppLanguage.saved.activate()
        AppSession.shared.restore()
        // The training stands on the first screen. Its file is read while the screen is being made.
        if AppSession.shared.isAdmin, let uid = AuthStore.shared.account?.uid { WorkoutDisk(folder: WorkoutDisk.root.appending(path: uid.fileNameSafe)).readAhead() }
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .appSurroundings()
                .onOpenURL { AppDelegate.router.open($0) }
                .onChange(of: scenePhase) { _, phase in
                    guard phase == .active else { return }
                    AppReturn.run()
                }
        }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    static let router = Router()

    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        ActivityCenter.shared.start()
        Task(priority: .background) { await TemporaryFiles.clean() }
        return true
    }

    func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String, completionHandler: @escaping () -> Void) {
        UploadSession.shared.handleBackgroundEvents(completionHandler)
    }
}
#endif

/// What happens every time somebody comes back to the app.
enum AppReturn {
    static func run() {
        guard AuthStore.shared.isSignedIn else { return }
        FocusStore.shared.settle()
        Task { await JobCenter.shared.resume() }
    }
}

private struct AppSurroundings: ViewModifier {
    @State private var auth = AuthStore.shared
    @State private var session = AppSession.shared
    @State private var jobs = JobCenter.shared
    @State private var router = AppDelegate.router
    func body(content: Content) -> some View {
        content
            .environment(auth)
            .environment(session)
            .environment(jobs)
            .environment(router)
            .environment(\.locale, session.language.locale)
            .preferredColorScheme(session.colorScheme)
            .tint(.brand)
            .toggleStyle(BrandToggleStyle())
    }
}

extension View {
    /// What every window of the app needs: the account, the routes, the language and the colours.
    func appSurroundings() -> some View { modifier(AppSurroundings()) }
}

extension AppDelegate: UNUserNotificationCenterDelegate {
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions { [.banner, .sound] }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let info = response.notification.request.content.userInfo
        let tool = info["tool"] as? String, voice = info["voice"] as? String, pack = info["pack"] as? String, job = info["job"] as? String, tab = info["tab"] as? String, isFocus = info["focus"] != nil
        await MainActor.run {
            if isFocus { return Self.router.openFocus() }
            #if os(macOS)
            // The window can be closed while the app goes on in the menu bar.
            Self.show()
            #endif
            // Under the sheet it is open already, such as Training while a workout is on screen.
            if let tab, tool == nil, Platform.isCovered, Self.router.tab.rawValue == tab { return }
            WhenFree.run {
                if let tool, let route = ToolRun.route(tool) { Self.router.show(.more, route) } else if let voice { Self.router.show(.more, .voiceNote(voice)) } else if let pack { Self.router.show(.study, .pack(pack)) } else if let job { Self.router.show(.study, .job(job)) } else if let tab { Self.router.show(notification: tab) }
            }
        }
    }
}

/// Opens what a notification is about as soon as no sheet is open: the page under it would change, and what was typed there would be gone.
enum WhenFree {
    private static var waiting: Task<Void, Never>?
    static func run(isCovered: @escaping () -> Bool = { Platform.isCovered }, _ action: @escaping () -> Void) {
        // Only the last one that was tapped.
        waiting?.cancel()
        guard isCovered() else { return action() }
        waiting = Task {
            while isCovered() {
                try? await Task.sleep(for: .milliseconds(400))
                if Task.isCancelled { return }
            }
            action()
        }
    }
}
