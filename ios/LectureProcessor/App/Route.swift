import SwiftUI

/// Every screen that other screens can open. Values are ids only: each screen loads its own data.
enum Route: Hashable {
    // Library
    case library
    case folder(String)
    case pack(String)
    case editPack(String?)
    case interviewCoding(packID: String)
    case sharedStudy(token: String)
    /// A PDF of a pack, at a page or with words found.
    case pdf(String, query: String? = nil, page: Int? = nil)
    // Studying
    case study(StudyRequest)
    /// A goal to change, or nil for a new one that starts with these packs.
    case planGoal(String?, packIDs: [String] = [])
    case plan
    case progress
    // Create
    case createHub
    case create(CreateMode)
    case job(String)
    case batch(BatchMode, instant: Bool)
    case batchList
    case batchDetail(String, instant: Bool)
    // Tools
    case voiceNotes
    case voiceNote(String)
    case voiceFolder(String)
    case listenNote(String)
    case reader(ReaderSource)
    case transcriber
    case lectureDownloader
    case sharedWorkout(token: String)
    case runs
    case runPlan
    case training(TrainingPage)
    // Account
    case credits
    case purchaseHistory
    case settings
    case exportData
    case admin
    case help
    case page(InfoPage)
}

/// What the Gym and Running pages open.
enum TrainingPage: Hashable { case manage, routines, progress, history, plan, routine(String), occurrence(String), session(WorkoutSession), run(String) }

/// What to study. A planned session carries its id, so the result counts towards the plan.
struct StudyRequest: Hashable {
    enum Mode: String, Hashable, CaseIterable { case flashcards, test, learn, write, match }
    /// One pack, several packs, or none for everything that is due.
    var packIDs: [String]
    var mode: Mode
    var dueOnly = false
    var sessionID: String?
}

enum CreateMode: String, Hashable, CaseIterable, Identifiable {
    case lectureNotes = "lecture-notes", slidesOnly = "slides-only", interview
    var id: String { rawValue }
}

enum BatchMode: String, Hashable, CaseIterable, Identifiable {
    case lectureNotes = "lecture-notes", slidesOnly = "slides-only", interview, audioTranscription = "audio-transcription", textCombine = "text-combine"
    var id: String { rawValue }
}

enum ReaderSource: String, Hashable, CaseIterable { case document, image, url }
enum InfoPage: String, Hashable { case privacy, terms, faq }

/// One place for everything: the day, what is ahead, studying, training, and the rest.
enum AppTab: String, Hashable { case today, upcoming, study, training, more }

/// Navigation state: the selected tab and a path per tab.
@Observable
final class Router {
    var tab: AppTab = .today
    var paths: [AppTab: [Route]] = [:]

    /// Pushes a screen in the current tab.
    func open(_ route: Route) { paths[tab, default: []].append(route) }
    /// The focus timer lies over the tabs, and stays available as a bar while it runs.
    var isShowingFocus = false
    var isShowingAssistant = false
    /// The jobs of this tab come first in the assistant.
    private(set) var assistantTab: AppTab = .today
    func openAssistant(from tab: AppTab) { assistantTab = tab; isShowingAssistant = true }
    func openFocus() {
        #if os(macOS)
        // A window of its own, also when it is open already behind another one. What is open in this one stays.
        AppDelegate.show(MacWindow.focus)
        #else
        // Somebody types or speaks in a sheet, and the round has ended by itself.
        guard PlannerSheets.shared.sheet == nil else { return }
        (isShowingAssistant, AssistantDesk.shared.job) = (false, nil)
        isShowingFocus = true
        #endif
    }
    /// From the lock screen. Nothing may lie over the tabs, because the logging screen cannot open behind it.
    private func openTraining() {
        (PlannerSheets.shared.sheet, AssistantDesk.shared.job, isShowingFocus, isShowingAssistant) = (nil, nil, false, false)
        show(.training)
        if WorkoutStore.shared.active != nil { WorkoutStore.shared.showsLogger = true }
    }
    /// Shows a tab from its start, or with one screen on top.
    func show(_ tab: AppTab, _ route: Route? = nil) {
        paths[tab] = route.map { [$0] } ?? []
        self.tab = tab
    }
    /// Notifications name what they are about. Older ones still use the names of earlier tabs.
    func show(notification name: String) {
        switch name {
        case "plan": show(.study, .plan)
        case "library", "create", "home": show(.study)
        default: show(AppTab(rawValue: name) ?? .today)
        }
    }
    func pop() { _ = paths[tab]?.popLast() }
    func reset() { paths = [:]; tab = .today; (isShowingFocus, isShowingAssistant) = (false, false) }

    func binding(_ tab: AppTab) -> Binding<[Route]> {
        Binding(get: { self.paths[tab] ?? [] }, set: { self.paths[tab] = $0 })
    }

    /// Links from notifications, `lectureprocessor://` addresses and pasted website links.
    @discardableResult
    func open(_ url: URL) -> Bool {
        var parts = url.pathComponents.filter { $0 != "/" }
        if url.scheme == "lectureprocessor", let host = url.host() { parts.insert(host, at: 0) } else if url.host() != AppConfig.baseURL.host(), url.host() != AppConfig.productionURL.host() { return false }
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        switch parts.first {
        case "shared" where parts.count > 1: show(.study, .sharedStudy(token: parts[1]))
        case "workout-shares" where parts.count > 1:
            // On a phone the page lies in the Training tab, which only the administrator has.
            guard AppSession.shared.isAdmin || Platform.isMac else { Toasts.shared.show(loc("This link only opens with the administrator account."), error: true); break }
            show(.training, .sharedWorkout(token: parts[1]))
        case "study":
            if let pack = query.first(where: { ["pack_id", "pack"].contains($0.name) })?.value { show(.study, .pack(pack)) } else { show(.study, .library) }
        case "pack" where parts.count > 1: show(.study, .pack(parts[1]))
        case "plan", "calendar", "stats": show(.study, .plan)
        case "buy_credits": show(.more, .credits)
        case "dashboard": show(.today)
        case "training" where url.scheme == "lectureprocessor": openTraining()
        case "assistant" where url.scheme == "lectureprocessor": show(.today); openAssistant(from: .today)
        case "voice-add" where url.scheme == "lectureprocessor":
            // It would open behind them.
            (isShowingFocus, isShowingAssistant, AssistantDesk.shared.job) = (false, false, nil)
            show(.today); PlannerSheets.shared.sheet = .voice
        case "focus" where url.scheme == "lectureprocessor": openFocus()
        case "voice-notes": show(.more, .voiceNotes)
        case "voicenote" where parts.count > 1: show(.more, .voiceNote(parts[1]))
        default: return false
        }
        return true
    }
}

struct RouteView: View {
    var route: Route
    var body: some View {
        switch route {
        case .library: LibraryView(folderID: nil)
        case .plan: PlanView()
        case .createHub: CreateHubView()
        case .folder(let id): LibraryView(folderID: id)
        case .pack(let id): PackView(packID: id)
        case .editPack(let id): PackEditorView(packID: id)
        case .interviewCoding(let id): InterviewCodingView(packID: id)
        case .sharedStudy(let token): SharedStudyView(token: token)
        case .study(let request): StudySessionView(request: request)
        case .planGoal(let id, let packs): PlanGoalView(goalID: id, packIDs: packs)
        case .progress: ProgressDashboardView()
        case .create(let mode): CreateView(mode: mode)
        case .job(let id): JobResultView(jobID: id)
        case .batch(let mode, let instant): BatchBuilderView(mode: mode, instant: instant)
        case .batchList: BatchListView()
        case .batchDetail(let id, let instant): BatchDetailView(batchID: id, instant: instant)
        case .voiceNotes: VoiceNotesView()
        case .voiceNote(let id): VoiceNoteView(packID: id)
        case .voiceFolder(let id): VoiceNotesView(folderID: id)
        case .listenNote(let id): ListenNoteView(noteID: id)
        case .pdf(let id, let query, let page): PDFReaderView(fileID: id, query: query, startPage: page).id(id)
        case .reader(let source): ReaderToolView(source: source)
        case .transcriber: TranscriberView()
        case .lectureDownloader: LectureDownloaderView()
        case .sharedWorkout(let token): SharedWorkoutView(token: token)
        case .runs: RunsView()
        case .runPlan: RunPlanView()
        case .training(let page):
            switch page {
            case .manage: WorkoutManageView()
            case .routines: WorkoutRoutinesView()
            case .progress: WorkoutProgressView()
            case .history: WorkoutHistoryView()
            case .plan: WorkoutPlanView()
            case .routine(let id): WorkoutRoutineView(routineID: id)
            case .occurrence(let id): WorkoutOccurrenceView(occurrenceID: id)
            case .session(let session): WorkoutSessionView(session: session)
            case .run(let id): RunDetailView(runID: id)
            }
        case .credits: CreditsView()
        case .purchaseHistory: PurchaseHistoryView()
        case .settings: SettingsView()
        case .exportData: ExportDataView()
        case .admin: AdminView()
        case .help: HelpView()
        case .page(let page): InfoPageView(page: page)
        }
    }
}
