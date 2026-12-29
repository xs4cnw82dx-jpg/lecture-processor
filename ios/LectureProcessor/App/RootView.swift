import SwiftUI

struct RootView: View {
    @Environment(AuthStore.self) private var auth
    @Environment(AppSession.self) private var session
    @Environment(JobCenter.self) private var jobs
    @Environment(Router.self) private var router

    var body: some View {
        Group {
            switch auth.state {
            case .signedOut: SignInView()
            case .unverified(let account): VerifyEmailView(email: account.email)
            case .signedIn: MainTabs()
            }
        }
        .animation(.smooth, value: auth.isSignedIn)
        .overlay { ToastOverlay() }
        .task { LibraryAccount.watch() }
        .task(id: auth.account?.uid) {
            #if DEBUG
            await PreviewLaunch.prepare(auth: auth, router: router)
            #endif
            guard auth.isSignedIn else {
                session.reset()
                jobs.reset()
                router.reset()
                RemoteImageStore.shared.clear()
                AudioPlayer.shared.stop()
                VoiceNoteStore.shared.activate()
                SpokenMomentStore.shared.activate()
                FocusStore.shared.activate()
                return
            }
            SpokenMomentStore.shared.activate()
            VoiceNoteStore.shared.activate()
            FocusStore.shared.activate()
            await session.refresh()
            await jobs.resume()
        }
    }
}

struct MainTabs: View {
    @Environment(Router.self) private var router
    @Environment(JobCenter.self) private var jobs
    @Environment(AppSession.self) private var session
    @State private var askedLater = false
    @State private var moments = SpokenMomentStore.shared

    private var showsFocusBar: Bool { FocusStore.shared.run != nil && !router.isShowingFocus }

    private var asksLanguage: Bool {
        #if DEBUG
        // Screenshot runs show the screen they ask for.
        if UserDefaults.standard.bool(forKey: "LPAutoSignIn"), !UserDefaults.standard.bool(forKey: "LPWelcome") { return false }
        #endif
        return session.loaded && !session.onboardingCompleted && !askedLater
    }

    var body: some View {
        @Bindable var router = router
        TabView(selection: $router.tab) {
            Tab("Home", systemImage: "house.fill", value: AppTab.home) { stack(.home) { HomeView() } }
            Tab("Library", systemImage: "books.vertical.fill", value: AppTab.library) { stack(.library) { LibraryView(folderID: nil) } }
            Tab("Create", systemImage: "plus.circle.fill", value: AppTab.create) { stack(.create) { CreateHubView() } }
                .badge(jobs.active.count)
            Tab("Plan", systemImage: "calendar", value: AppTab.plan) { stack(.plan) { PlanView() } }
            Tab("More", systemImage: "ellipsis.circle.fill", value: AppTab.more) { stack(.more) { MoreView() } }
        }
        .focusBar(isShown: showsFocusBar)
        .sheet(item: $moments.prompt) { SpokenMomentSheet(prompt: $0) }
        .sheet(isPresented: .constant(asksLanguage)) { WelcomeView { askedLater = true } }
    }

    private func stack<Content: View>(_ tab: AppTab, @ViewBuilder root: () -> Content) -> some View {
        NavigationStack(path: router.binding(tab)) {
            root().navigationDestination(for: Route.self) { RouteView(route: $0) }
        }
        .focusBarInset(isShown: showsFocusBar)
    }
}

#if DEBUG
/// Lets a test build open one screen directly on the preview server:
/// `-LPBaseURL http://127.0.0.1:5199 -LPRoute pack/<id> -LPAutoSignIn YES`
enum PreviewLaunch {
    private static var done = false
    static func prepare(auth: AuthStore, router: Router) async {
        guard AppConfig.usesPreviewServer, !done else { return }
        done = true
        let defaults = UserDefaults.standard
        if defaults.bool(forKey: "LPAutoSignIn"), !auth.isSignedIn {
            try? await auth.signIn(email: "student@example.edu", password: "preview-only")
        }
        guard let value = defaults.string(forKey: "LPRoute"), !value.isEmpty else { return }
        // Wait for the reset that follows a sign-in.
        try? await Task.sleep(for: .milliseconds(400))
        let parts = value.components(separatedBy: "/")
        let id = parts.count > 1 ? parts[1] : ""
        func number<T: RawRepresentable>(_ type: T.Type) -> T? where T.RawValue == String { T(rawValue: id) }
        switch parts[0] {
        case "tab": router.show(AppTab(rawValue: id) ?? .home)
        case "folder": router.show(.library, .folder(id))
        case "pack": router.show(.library, .pack(id))
        case "edit": router.show(.library, .editPack(id.isEmpty ? nil : id))
        case "coding": router.show(.library, .interviewCoding(packID: id))
        case "shared": router.show(.library, .sharedStudy(token: id))
        case "study": router.show(.library, .study(StudyRequest(packIDs: id.isEmpty ? [] : [id], mode: StudyRequest.Mode(rawValue: parts.last ?? "") ?? .flashcards)))
        case "goal": router.show(.plan, .planGoal(id.isEmpty ? nil : id))
        case "progress": router.show(.plan, .progress)
        case "focus": router.show(.home, .focus)
        case "create": router.show(.create, .create(number(CreateMode.self) ?? .lectureNotes))
        case "job": router.show(.create, .job(id))
        case "batch": router.show(.create, .batch(number(BatchMode.self) ?? .lectureNotes, instant: parts.last == "instant"))
        case "batches": router.show(.create, .batchList)
        case "batchdetail": router.show(.create, .batchDetail(id, instant: parts.last == "instant"))
        case "tools": router.show(.more, .tools)
        case "voicenotes": router.show(.create, .voiceNotes)
        case "voicenote": router.show(.create, .voiceNote(id))
        case "reader": router.show(.more, .reader(number(ReaderSource.self) ?? .document))
        case "transcriber": router.show(.more, .transcriber)
        case "downloader": router.show(.more, .lectureDownloader)
        case "workout": router.show(.more, .workout)
        case "credits": router.show(.more, .credits)
        case "purchases": router.show(.more, .purchaseHistory)
        case "settings": router.show(.more, .settings)
        case "export": router.show(.more, .exportData)
        case "admin": router.show(.more, .admin)
        case "help": router.show(.more, .help)
        case "page": router.show(.more, .page(number(InfoPage.self) ?? .faq))
        default: break
        }
    }
}
#endif
