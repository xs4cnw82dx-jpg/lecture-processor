import SwiftUI
import UserNotifications

@main
struct LectureProcessorApp: App {
    @UIApplicationDelegateAdaptor private var delegate: AppDelegate
    @State private var auth = AuthStore.shared
    @State private var session = AppSession.shared
    @State private var jobs = JobCenter.shared
    @State private var router = AppDelegate.router
    @Environment(\.scenePhase) private var scenePhase

    init() {
        AppLanguage.saved.activate()
        AppSession.shared.restore()
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(auth)
                .environment(session)
                .environment(jobs)
                .environment(router)
                .environment(\.locale, session.language.locale)
                .preferredColorScheme(session.colorScheme)
                .tint(.brand)
                .toggleStyle(BrandToggleStyle())
                .onOpenURL { router.open($0) }
                .onChange(of: scenePhase) { _, phase in
                    guard phase == .active, auth.isSignedIn else { return }
                    FocusStore.shared.settle()
                    Task { await jobs.resume() }
                }
        }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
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

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions { [.banner, .sound] }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let info = response.notification.request.content.userInfo
        let pack = info["pack"] as? String, job = info["job"] as? String, tab = info["tab"] as? String, isFocus = info["focus"] != nil
        await MainActor.run {
            if isFocus { Self.router.openFocus() } else if let pack { Self.router.show(.study, .pack(pack)) } else if let job { Self.router.show(.study, .job(job)) } else if let tab { Self.router.show(notification: tab) }
        }
    }
}
