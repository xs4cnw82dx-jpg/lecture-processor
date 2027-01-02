import SwiftUI

struct RootView: View {
    @Environment(AuthStore.self) private var auth
    @Environment(AppSession.self) private var session
    @Environment(JobCenter.self) private var jobs
    @Environment(Router.self) private var router

    /// Just above the tab bar, and above the add buttons and the timer when they are there.
    private var clearance: CGFloat {
        guard auth.isSignedIn, !Platform.isMac else { return 16 }
        let hasAddButtons = [.today, .upcoming].contains(router.tab) && router.paths[router.tab, default: []].isEmpty && PlannerStore.shared.hasAnyAccess
        return (hasAddButtons ? 130 : 60) + (FocusStore.shared.run != nil ? 52 : 0)
    }

    var body: some View {
        Group {
            switch auth.state {
            case .signedOut: SignInView().windowPage()
            case .unverified(let account): VerifyEmailView(email: account.email).windowPage()
            case .signedIn:
                #if os(macOS)
                MacMain()
                #else
                MainTabs()
                #endif
            }
        }
        .animation(.smooth, value: auth.isSignedIn)
        .overlay { ToastOverlay(clearance: clearance) }
        .task { LibraryAccount.watch() }
        // Today, Planning and the lock screen show the training too, so this does not wait for the Training tab.
        .onReturn { StravaStore.shared.activate(); if session.isAdmin { await WorkoutStore.shared.activate(after: Platform.isMac ? 600 : 60) } }
        // The file can arrive while the app is open.
        .onReceive(NotificationCenter.default.publisher(for: Platform.didBecomeActive)) { _ in RunImport.takeAndTell(); VoiceShelf.shared.takeAndTell(); StudyPackImport.shared.activate(); CardTranslations.shared.activate(); PDFShelf.shared.takeAndTell() }
        .task(id: auth.isSignedIn ? auth.account?.uid : nil) {
            #if DEBUG
            await PreviewLaunch.prepare(auth: auth, router: router)
            #endif
            guard auth.isSignedIn else {
                // Before the first unlock nobody knows yet who is signed in.
                if !auth.isLocked { AccountEnd.clean(router) }
                return
            }
            SpokenMomentStore.shared.activate()
            VoiceNoteStore.shared.activate()
            FocusStore.shared.activate()
            RunStore.shared.activate()
            RunImport.takeAndTell(); VoiceShelf.shared.takeAndTell(); StudyPackImport.shared.activate(); CardTranslations.shared.activate(); PDFShelf.shared.takeAndTell()
            // Before the workouts: one that was finished without a connection goes on to Strava.
            StravaStore.shared.activate()
            WorkoutStore.shared.restore()
            await session.refresh()
            // Today, Planning and the lock screen show the training too, also before that tab was opened.
            if session.isAdmin { await WorkoutStore.shared.activate() }
            await jobs.resume()
            await CreateCenter.current().settle(jobs: jobs, batches: [])
        }
    }
}

/// After signing out nothing of the account stays in sight or goes on.
enum AccountEnd {
    static func clean(_ router: Router) {
        AppSession.shared.reset()
        StravaStore.shared.activate()
        JobCenter.shared.reset()
        router.reset()
        RemoteImageStore.shared.clear()
        AudioPlayer.shared.stop()
        ReaderModel.forget()
        PlanGoalModel.forget()
        BatchListModel.forget()
        AssistantDesk.shared.forget()
        VoiceNoteStore.shared.activate()
        PDFShelf.shared.activate()
        CardTranslations.shared.activate()
        SpokenMomentStore.shared.activate()
        FocusStore.shared.activate()
        RunStore.shared.activate()
        // Nobody else on this phone needs to hear about the training.
        TrainingReminders.shared.update()
    }
}

/// The sheets that can open from every screen.
private struct MainSheets: ViewModifier {
    @Environment(Router.self) private var router
    @Environment(AppSession.self) private var session
    @State private var askedLater = false
    @State private var moments = SpokenMomentStore.shared
    @State private var planner = PlannerSheets.shared
    @State private var runs = RunSheetCenter.shared

    private var asksLanguage: Bool {
        #if DEBUG
        // Screenshot runs show the screen they ask for.
        if UserDefaults.standard.bool(forKey: "LPAutoSignIn"), !UserDefaults.standard.bool(forKey: "LPWelcome") { return false }
        #endif
        return session.loaded && !session.onboardingCompleted && !askedLater
    }

    func body(content: Content) -> some View {
        @Bindable var router = router
        @Bindable var desk = AssistantDesk.shared
        content
            .sheet(item: $runs.editing) { RunEditor($0) }
            .sheet(item: $planner.sheet) { sheet in
                switch sheet {
                case .add(let draft): QuickAddView(draft).standsAlone()
                case .edit(let item): PlannerEditor(PlannerDraft(item))
                case .voice: VoiceAddView().standsAlone(height: 620)
                case .recent: PlannerRecentView()
                case .undated: PlannerUndatedView()
                }
            }
            .sheet(item: $moments.prompt) { SpokenMomentSheet(prompt: $0) }
            .sheet(isPresented: $router.isShowingAssistant) { AssistantView() }
            .sheet(item: $desk.job) { AssistantHandoffSheet(job: $0) }
            .sheet(isPresented: .constant(asksLanguage)) { WelcomeView { askedLater = true } }
    }
}

extension View {
    func mainSheets() -> some View { modifier(MainSheets()) }
}

#if os(iOS)
struct MainTabs: View {
    @Environment(Router.self) private var router
    @Environment(JobCenter.self) private var jobs
    @Environment(AppSession.self) private var session
    /// The number in the icon of Today. Nothing else draws the tabs again at midnight.
    @State private var day = Calendar.current.component(.day, from: .now)

    private var showsFocusBar: Bool { FocusStore.shared.run != nil && !router.isShowingFocus }

    var body: some View {
        @Bindable var router = router
        TabView(selection: $router.tab) {
            Tab("Today", systemImage: "\(day).calendar", value: AppTab.today) { stack(.today) { TodayView() } }
            Tab("Planning", systemImage: "calendar", value: AppTab.upcoming) { stack(.upcoming) { UpcomingView() } }
            Tab("Study", systemImage: "graduationcap.fill", value: AppTab.study) { stack(.study) { StudyHubView() } }
                .badge(jobs.active.count)
            // The training log belongs to the owner of the website.
            if session.isAdmin { Tab("Training", systemImage: "dumbbell.fill", value: AppTab.training) { stack(.training) { WorkoutView() } } }
            Tab("More", systemImage: "square.grid.2x2.fill", value: AppTab.more) { stack(.more) { MoreView() } }
        }
        .focusBar(isShown: showsFocusBar)
        // At midnight and in another time zone. An app that was asleep gets it when it opens.
        .onReceive(NotificationCenter.default.publisher(for: Platform.dayChanged)) { _ in day = Calendar.current.component(.day, from: .now) }
        .fullScreenCover(isPresented: $router.isShowingFocus) { FocusView() }
        .mainSheets()
    }

    private func stack<Content: View>(_ tab: AppTab, @ViewBuilder root: () -> Content) -> some View {
        NavigationStack(path: router.binding(tab)) {
            root().navigationDestination(for: Route.self) { RouteView(route: $0) }
        }
        .focusBarInset(isShown: showsFocusBar)
    }
}
#endif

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
        if defaults.bool(forKey: "LPStrava") {
            // The Strava of the preview server, without the page in the browser.
            StravaStore.shared.activate()
            StravaStore.shared.signIn = { url, _ in
                let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
                func value(_ name: String) -> String { items.first { $0.name == name }?.value ?? "" }
                return URL(string: "\(value("redirect_uri"))?code=preview-code&state=\(value("state"))") ?? url
            }
            if !StravaStore.shared.isConnected { try? await StravaStore.shared.connect(clientID: "123", secret: "preview-secret") }
        }
        #if os(macOS)
        // Never the real calendar: these only exist in memory.
        PlannerStore.shared.pretend()
        #elseif targetEnvironment(simulator)
        if defaults.bool(forKey: "LPPlannerSample") { await PlannerStore.shared.fillSample() }
        #endif
        guard let value = defaults.string(forKey: "LPRoute"), !value.isEmpty else { return }
        // Wait for the reset that follows a sign-in.
        try? await Task.sleep(for: .milliseconds(400))
        await go(value, router: router)
    }

    static func go(_ value: String, router: Router) async {
        let defaults = UserDefaults.standard
        let parts = value.components(separatedBy: "/")
        let id = parts.count > 1 ? parts[1] : ""
        func number<T: RawRepresentable>(_ type: T.Type) -> T? where T.RawValue == String { T(rawValue: id) }
        switch parts[0] {
        case "tab": router.show(AppTab(rawValue: id) ?? .today)
        case "add": router.show(.today); PlannerSheets.shared.add()
        case "moments":
            // What was said in a voice note, as if it was just transcribed.
            let said = defaults.string(forKey: "LPSaid") ?? "Morgen om acht uur afspraak in het Amsterdam UMC."
            router.show(.more, .voiceNotes)
            // The store starts empty right after signing in.
            Task { try? await Task.sleep(for: .seconds(1)); SpokenMomentStore.shared.prompt = .init(noteID: "sample", noteTitle: "Afspraken", moments: SpokenDateReader(reference: .now).moments(in: said)) }
        case "assistant": router.show(AppTab(rawValue: id) ?? .today); router.openAssistant(from: AppTab(rawValue: id) ?? .today)
        case "voice": router.show(.today); PlannerSheets.shared.sheet = .voice
        case "recent": router.show(.upcoming); PlannerSheets.shared.sheet = .recent
        case "undated": router.show(.upcoming); PlannerSheets.shared.sheet = .undated
        case "library": router.show(.study, .library)
        case "plan": router.show(.study, .plan)
        case "new": router.show(.study, .createHub)
        case "folder": router.show(.study, .folder(id))
        case "pack": router.show(.study, .pack(id))
        case "edit": router.show(.study, .editPack(id.isEmpty ? nil : id))
        case "coding": router.show(.study, .interviewCoding(packID: id))
        case "shared": router.show(.study, .sharedStudy(token: id))
        case "study": router.show(.study, .study(StudyRequest(packIDs: id.isEmpty ? [] : [id], mode: StudyRequest.Mode(rawValue: parts.last ?? "") ?? .flashcards)))
        case "goal": router.show(.study, .planGoal(id.isEmpty ? nil : id))
        case "progress": router.show(.study, .progress)
        case "focus": router.openFocus()
        case "create": router.show(.study, .create(number(CreateMode.self) ?? .lectureNotes))
        case "job": router.show(.study, .job(id))
        case "batch": router.show(.study, .batch(number(BatchMode.self) ?? .lectureNotes, instant: parts.last == "instant"))
        case "batches": router.show(.study, .batchList)
        case "batchdetail": router.show(.study, .batchDetail(id, instant: parts.last == "instant"))
        case "voicenotes": router.show(.more, .voiceNotes)
        case "voicenote": router.show(.more, .voiceNote(id))
        case "voicefolder": router.show(.more, .voiceFolder(id))
        case "pdf": PDFShelf.shared.activate(); router.show(.study, .pdf(id))
        case "listen": router.show(.more, .listenNote(id))
        case "reader": router.show(.more, .reader(number(ReaderSource.self) ?? .document))
        case "transcriber": router.show(.more, .transcriber)
        case "downloader": router.show(.more, .lectureDownloader)
        case "workout": router.show(.training)
        case "runs": router.show(.training, .runs)
        case "runplan": router.show(.training, .runPlan)
        case "job-out": Task { try? await Task.sleep(for: .seconds(1)); AssistantDesk.shared.job = AssistantJob.all(training: true).first { $0.id == id } }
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
