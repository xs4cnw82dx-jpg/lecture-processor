import SwiftUI

/// Studies one pack, everything that is due, or a session from the plan.
struct StudySessionView: View {
    var request: StudyRequest
    @State private var model: StudySessionModel
    @State private var showsSettings = false
    @State private var showsCards = false
    @Environment(\.dismiss) private var dismiss

    init(request: StudyRequest) {
        self.request = request
        _model = State(initialValue: StudySessionModel(request))
    }

    var body: some View {
        content
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color.canvas)
            .navigationTitle(Platform.isMac ? barTitle : "")
            .subtitle(model.title)
            .navigationBarTitleDisplayMode(.inline)
            // Swiping a card to the right must not go back, so the session has its own close button.
            .navigationBarBackButtonHidden()
            .hidesTabBar()
            .toolbar { toolbar }
            .task {
                guard case .loading = model.phase else { return }
                await model.load()
                #if DEBUG
                await runLaunchSteps()
                #endif
            }
            .onDisappear { model.leave() }
            .onLeaving { model.becameInactive() } back: { model.becameActive() }
            .sheet(isPresented: $showsSettings) { StudySettingsView(model: model) }
            .sheet(isPresented: $showsCards) { StudyCardListView(model: model) }
    }

    @ViewBuilder private var content: some View {
        switch model.phase {
        case .loading: ProgressView().controlSize(.large).accessibilityLabel("Loading")
        case .failed(let error): LoadState<Void, EmptyView>(value: nil, error: error, retry: { await model.load() }) { _ in EmptyView() }
        case .intro: if let planned = model.planned { PlannedIntroView(model: model, planned: planned) }
        case .empty(let reason): emptyState(reason)
        case .unavailable:
            EmptyState("Study session unavailable", message: "This planned session is no longer available. Choose another session in your plan.", icon: "calendar.badge.exclamationmark") {
                Button("Close") { dismiss() }.buttonStyle(.primaryCompact)
            }
        case .studying: studying
        case .summary: StudySummaryView(model: model) { dismiss() }
        }
    }

    @ViewBuilder private var studying: some View {
        VStack(spacing: 0) {
            if let planned = model.planned { PlannedBar(planned: planned, onReload: { await model.load() }, onFinish: {
                try await model.finishPlanned()
                if planned.isFinished { model.conclude() }
            }) }
            Group {
                switch model.mode {
                case .flashcards: FlashcardsView(model: model)
                case .test: PracticeTestView(model: model)
                case .write: WriteView(model: model)
                case .match: MatchView(model: model)
                case .learn: if model.planned == nil { LearnView(model: model) } else { PlannedMixView(model: model) }
                case .notes: StudyNotesView(model: model)
                }
            }
            .disabled(!(model.planned?.acceptsAnswers ?? true))
            .overlay { if let planned = model.planned, planned.isResting, !planned.isFinished { BreakView(planned: planned) } }
        }
    }

    @ViewBuilder private func emptyState(_ reason: StudySessionModel.Empty) -> some View {
        switch reason {
        case .caughtUp: EmptyState("All caught up", message: "No cards that you studied before are due today.", icon: "checkmark.circle") { closeButton }
        case .noCards: EmptyState("No flashcards", message: "This pack has no flashcards yet. Add them in the pack editor.", icon: "rectangle.on.rectangle.slash") { closeButton }
        case .noQuestions: EmptyState("No practice questions", message: "This pack has no practice questions yet. Add them in the pack editor.", icon: "questionmark.circle") { closeButton }
        case .noNotes: EmptyState("No notes", message: "This pack has no notes to read.", icon: "book") { closeButton }
        case .tooFewCards: EmptyState("Not enough cards", message: "Match needs at least 6 cards.", icon: "square.grid.2x2") { closeButton }
        }
    }
    @ViewBuilder private var closeButton: some View {
        if model.mode != .flashcards, model.isAvailable(.flashcards) {
            Button("Study flashcards") { model.begin(.flashcards) }.buttonStyle(.primaryCompact)
            Button("Close") { dismiss() }
        } else { Button("Close") { dismiss() }.buttonStyle(.primaryCompact) }
    }

    /// Also with the result, which shows the cards to repeat.
    private var showsLanguage: Bool {
        switch model.phase {
        case .studying: model.mode != .notes && model.hasTranslations
        case .summary: !model.summary.missed.isEmpty && model.hasTranslations
        default: false
        }
    }

    private var barTitle: String {
        guard case .studying = model.phase else { return loc("Study") }
        return model.mode == .learn && model.planned != nil ? loc("Planned mix") : model.mode.name
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            CloseButton { dismiss() }
        }
        #if os(iOS)
        ToolbarItem(placement: .principal) {
            VStack(spacing: 1) {
                if case .studying = model.phase { Text(verbatim: barTitle).font(.app(.subheadline).weight(.semibold)) }
                if !model.packs.isEmpty { Text(verbatim: model.title).font(.app(.caption)).foregroundStyle(Color.muted).lineLimit(1) }
            }
            .foregroundStyle(Color.ink)
            .accessibilityElement(children: .combine)
        }
        #endif
        if showsLanguage { ToolbarItem(placement: .topBarTrailing) { CardLanguageSwitch { model.languageChanged() } } }
        if case .studying = model.phase {
            ToolbarItem(placement: .topBarTrailing) {
                Menu("Options", systemImage: "ellipsis") {
                    Button("Study settings", systemImage: "slider.horizontal.3") { showsSettings = true }
                    if model.mode == .flashcards { Button("Card list", systemImage: "list.bullet") { showsCards = true } }
                    if model.planned == nil { Button("Start over", systemImage: "arrow.counterclockwise") { model.begin(model.mode, fresh: true) } }
                }.tint(.ink)
                .labelStyle(.iconOnly)
            }
        }
    }
}

#if DEBUG
extension StudySessionView {
    /// Lets a screenshot start in a given state: -LPStudySteps "start,flip,rate:good,answer,settings".
    fileprivate func runLaunchSteps() async {
        guard AppConfig.usesPreviewServer, let steps = UserDefaults.standard.string(forKey: "LPStudySteps") else { return }
        for step in steps.split(separator: ",").map(String.init) {
            try? await Task.sleep(for: .milliseconds(120))
            let value = step.split(separator: ":").last.map(String.init) ?? ""
            switch step.split(separator: ":").first {
            case "start": try? await model.startPlanned(StudyMode(rawValue: value) ?? .learn, timer: .countdown)
            case "wait": try? await Task.sleep(for: .seconds(Double(value) ?? 1))
            case "flip": model.flip()
            case "rate": model.rate(ReviewAction(rawValue: value) ?? .good)
            case "answer": model.answerForScreenshot(correct: value != "wrong")
            case "next": model.nextForScreenshot()
            case "type": model.write.draft = value
            case "check": model.checkWriting()
            case "mode": model.begin(StudyMode(rawValue: value) ?? .flashcards)
            case "end": model.conclude()
            case "all": await model.answerEverything()
            case "finish": try? await model.finishPlanned()
            case "settings": showsSettings = true
            case "cards": showsCards = true
            default: break
            }
        }
    }
}
#endif

/// Position in the session, above the work itself.
struct StudyProgressHeader<Label: View>: View {
    var position: Int
    var total: Int
    var label: Label
    /// As wide as what stands below it.
    var width: CGFloat = Platform.isMac ? Metrics.readableWidth : .infinity
    var body: some View {
        VStack(spacing: 6) {
            HStack {
                Text("\(min(position, total)) of \(total)").monospacedDigit()
                Spacer()
                label
            }
            .font(.app(.footnote).weight(.medium))
            .foregroundStyle(Color.muted)
            ProgressView(value: Double(min(position, total)), total: Double(max(1, total))).tint(.brand).accessibilityHidden(true)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .frame(maxWidth: width).frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }
}

/// Buttons that stay reachable at the bottom of a study screen.
struct StudyBottomBar<Content: View>: View {
    @ViewBuilder var content: () -> Content
    var body: some View {
        VStack(spacing: 10, content: content)
            .frame(maxWidth: Metrics.readableWidth)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity)
    }
}

/// Reads the notes of a pack.
struct StudyNotesView: View {
    var model: StudySessionModel
    var body: some View {
        Screen {
            // The same reader as on the page of the pack.
            NotesTextPane(text: model.packs.first?.notes ?? "")
        }
        .staysOnWhileReading()
        .safeAreaInset(edge: .bottom) {
            if model.planned == nil {
                StudyBottomBar { Button("Finish reading") { model.conclude() }.buttonStyle(.primary).key(.return, loc("Return")) }.background(Color.canvas)
            }
        }
    }
}
