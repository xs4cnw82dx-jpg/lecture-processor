import Foundation
import Observation

/// One study session: what is studied, in which mode, and where the answers go.
@Observable
final class StudySessionModel {
    enum Phase { case loading, failed(APIError), intro, empty(Empty), studying, summary, unavailable }
    enum Empty { case caughtUp, noCards, noQuestions, noNotes, tooFewCards }
    struct Summary {
        var answered = 0
        var correct = 0
        var missed: [String] = []
    }
    /// The place in one mode, valid for one version of the pack.
    private struct Saved<Deck: Codable>: Codable { var revision: String; var deck: Deck }

    let request: StudyRequest
    private(set) var phase = Phase.loading
    private(set) var mode: StudyMode
    private(set) var packs: [SessionPack] = []
    private(set) var planned: PlannedSession?
    private(set) var summary = Summary()
    private(set) var isStarting = false
    var settings = StudySettings()
    /// Only cards that were studied before and are due. Always on without chosen packs.
    var onlyDue: Bool

    var isFlipped = false
    private(set) var flashcards = FlashcardDeck(order: [])
    private(set) var test = TestDeck(order: [])
    var write = WriteDeck(order: [])
    private(set) var match = MatchBoard(cards: [])
    private(set) var learn = LearnDeck(cards: [], questions: [], canChoose: false)
    /// Answers to choose from in learn mode, and the chosen one.
    private(set) var choices: [String] = []
    private(set) var choice: String?
    /// The question of the planned mix that was just answered. It stays on screen until "Continue".
    private var answeredItem: PlannedRun.Item?
    /// Rounds of a planned test or of writing before this one: what went wrong comes back in a new round.
    private var earlier = (answered: 0, correct: 0)
    private(set) var matchSeconds = 0.0
    private(set) var bestTimes: [Double] = []

    @ObservationIgnored let store = StudyProgressStore.shared
    @ObservationIgnored private let translations: CardTranslations
    @ObservationIgnored private var cards: [String: SessionCard] = [:]
    @ObservationIgnored private var questions: [String: SessionQuestion] = [:]
    @ObservationIgnored private var activity: StudyActivity?
    @ObservationIgnored private var activeSince: Date?
    @ObservationIgnored private var matchSince: Date?
    @ObservationIgnored private var skippedNotes = false
    /// Sessions of the plan that were completed with this, because it studied all their cards.
    private(set) var completedSessions: [String] = []

    init(_ request: StudyRequest, translations: CardTranslations = .shared) {
        self.request = request
        self.translations = translations
        mode = StudyMode(request.mode)
        onlyDue = request.dueOnly || request.packIDs.isEmpty
    }

    var title: String { packs.count == 1 ? packs[0].title : request.packIDs.isEmpty ? loc("Due cards") : loc("\(packs.count) study packs") }
    var isDueReview: Bool { planned == nil && onlyDue }
    var canChooseDue: Bool { planned == nil && !request.packIDs.isEmpty }
    var hasNotes: Bool { packs.count == 1 && !packs[0].notes.trimmed.isEmpty && !isDueReview }
    var cardCount: Int { packs.reduce(0) { $0 + $1.cards.count } }
    var questionCount: Int { packs.reduce(0) { $0 + $1.questions.count } }
    /// A card or question in the language on screen. Answers and progress use `cards` and `questions`, with the words of the account.
    func card(_ id: String?) -> SessionCard? { id.flatMap { cards[$0] }.map { translations.shown($0) } }
    func question(_ id: String?) -> SessionQuestion? { id.flatMap { questions[$0] }.map { translations.shown($0) } }
    var hasTranslations: Bool { translations.has(packs) }
    func state(_ card: SessionCard) -> CardState? { store.state(card.packID, card.cardID) }
    var mastery: MasteryOverview { MasteryOverview(packs.flatMap(\.cards).map(state), today: store.today) }

    // MARK: Loading

    func load() async {
        phase = .loading
        store.activate()
        settings = store.files.read("settings") ?? StudySettings()
        do {
            if let sessionID = request.sessionID { try await loadPlanned(sessionID) } else { try await loadPacks() }
        } catch {
            let error = APIError.from(error)
            guard error.code != "cancelled" else { return }
            phase = request.sessionID != nil && error.status == 404 ? .unavailable : .failed(error)
        }
    }

    private func loadPlanned(_ sessionID: String) async throws {
        await planned?.close()
        // Cards of this pack that were studied today already count for the session.
        await PlanStore.shared.fit(sessionID)
        let session = try await PlannedSession.open(sessionID)
        planned = session
        take([session.pack])
        // The introduction does not need the newest progress, so it does not wait for it.
        Task { [store] in await store.refresh(session.pack.id) }
        if session.isStarted { mode = session.run.studyMode } else if !isAvailable(mode) { mode = .learn }
        phase = .intro
    }

    private func loadPacks() async throws {
        var ids = request.packIDs
        if ids.isEmpty {
            await store.refreshAll()
            let answer = try? await APIClient.shared.json("GET", "/api/study-progress/due")
            // Without a connection: everything that this device knows about.
            ids = answer?.packs.array.map(\.study_pack_id.string) ?? store.files.names(prefix: "cards-").map { String($0.dropFirst(6)) }
            ids.forEach(store.prepare)
            ids = ids.filter { CardState.dueCount(store.states[$0] ?? [:], on: store.today) > 0 }
            guard !ids.isEmpty else { phase = .empty(.caughtUp); return }
        }
        let copies = ids.compactMap(SessionPackLoader.saved)
        if copies.count == ids.count {
            take(copies)
            // Due cards need the progress of this device. Without it the server has to answer first.
            if !isDueReview || !cardQueue().isEmpty {
                begin(mode)
                Task { [weak self] in await self?.update(ids) }
                return
            }
        }
        let chosen = ids
        async let progress: Void = refresh(chosen)
        let loaded = try await SessionPackLoader.load(chosen)
        await progress
        take(loaded)
        begin(mode)
    }

    private func refresh(_ ids: [String]) async {
        guard !request.packIDs.isEmpty else { return }
        await withTaskGroup(of: Void.self) { group in for id in ids { group.addTask { await self.store.refresh(id) } } }
    }

    /// Looks for changes after the session started from the copy on this device.
    private func update(_ ids: [String]) async {
        let before = known(ids)
        async let progress: Void = refresh(ids)
        let fresh = try? await SessionPackLoader.load(ids)
        await progress
        guard case .studying = phase, let fresh, !fresh.isEmpty else { return }
        let isEdited = fresh.map(\.revision) != packs.map(\.revision), hasAnswers = summary.answered > 0
        if isEdited { take(fresh) }
        // Cards are kept by their place in the pack, so an edited pack always starts again. Otherwise only an untouched session changes,
        // and only for news from another device: two queues of the same cards never have the same order.
        if isEdited || (isUntouched && known(ids) != before) { begin(mode) }
        if isEdited, hasAnswers { Toasts.shared.show(loc("This pack was changed on another device.")) }
    }

    /// What the order of the cards depends on.
    private func known(_ ids: [String]) -> [[String: CardState]] { ids.map { store.states[$0] ?? [:] } }
    /// Nothing was turned, typed, chosen or passed yet.
    private var isUntouched: Bool {
        summary.answered == 0 && !isFlipped && choice == nil && flashcards.index == 0 && test.index == 0 && write.index == 0 && write.draft.isEmpty && learn.index == 0 && match.selected == nil
    }

    private func take(_ packs: [SessionPack]) {
        self.packs = packs
        packs.forEach { store.prepare($0.id) }
        cards = Dictionary(packs.flatMap(\.cards).filter { !$0.front.isEmpty || !$0.back.isEmpty }.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        questions = Dictionary(packs.flatMap(\.questions).filter { !$0.options.isEmpty }.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    }

    // MARK: Starting a mode

    func isAvailable(_ mode: StudyMode) -> Bool {
        if let planned {
            let pending = planned.run.pending
            switch mode {
            case .learn: return true
            case .flashcards, .write: return pending.contains { $0.kind == .card }
            case .match: return pending.count { $0.kind == .card } > 1
            case .test: return pending.contains { $0.kind == .question }
            case .notes: return hasNotes
            }
        }
        switch mode {
        case .flashcards, .write: return !cards.isEmpty
        case .test: return !questions.isEmpty && !isDueReview
        case .learn: return !cards.isEmpty || !questions.isEmpty
        case .match: return cardQueue().count >= MatchBoard.pairs
        case .notes: return hasNotes
        }
    }

    /// Starts a planned session, or continues it in another mode.
    func startPlanned(_ mode: StudyMode, timer: StudyTimerMode) async throws {
        guard let planned, !isStarting else { return }
        isStarting = true
        defer { isStarting = false }
        do { try await planned.start(mode, timer: timer) } catch {
            if planned.status == .unavailable { phase = .unavailable }
            throw error
        }
        begin(mode)
    }

    /// Builds the queue of a mode. A saved place continues unless `fresh` is set.
    /// - Parameter goesOn: The session after one with a limit, so without what is known by now.
    func begin(_ chosen: StudyMode, fresh: Bool = false, only ids: [String]? = nil, goesOn: Bool = false) {
        settle()
        // Only cards have a due date that counts.
        let mode = chosen == .test && isDueReview && ids == nil ? .flashcards : chosen
        self.mode = mode
        summary = Summary()
        earlier = (0, 0)
        isFlipped = false
        (choice, answeredItem) = (nil, nil)
        planned?.isReadingNotes = mode == .notes
        switch mode {
        case .flashcards:
            flashcards = (fresh || ids != nil ? nil : saved(FlashcardDeck.self) { $0.order }.flatMap { followsSettings($0.order) ? $0 : nil }) ?? newFlashcards(ids ?? cardQueue(onlyOpen: goesOn))
            guard !flashcards.order.isEmpty else { return stop(isDueReview ? .caughtUp : .noCards) }
        case .test:
            var order = ids ?? questionQueue(onlyOpen: goesOn)
            if settings.shuffleQuestions, ids == nil { order.shuffle() }
            test = (fresh || ids != nil ? nil : saved(TestDeck.self) { $0.order }) ?? TestDeck(order: order)
            guard !test.order.isEmpty else { return stop(.noQuestions) }
        case .write:
            let order = ids ?? cardQueue(onlyOpen: goesOn)
            write = (fresh || ids != nil ? nil : saved(WriteDeck.self) { $0.order }.flatMap { followsSettings($0.order) ? $0 : nil }) ?? WriteDeck(order: order, swapped: swapped(order))
            guard !write.order.isEmpty else { return stop(isDueReview ? .caughtUp : .noCards) }
        case .match:
            let order = cardQueue()
            guard order.count >= (planned == nil ? MatchBoard.pairs : 2) else { return stop(.tooFewCards) }
            match = MatchBoard(cards: order, sides: matchSides)
            bestTimes = packs.count == 1 ? store.files.read("match-" + packs[0].id) ?? [] : []
            matchSeconds = 0
            matchSince = .now
        case .learn:
            skippedNotes = false
            if planned == nil {
                let size = batch, order = cardQueue(limit: size, onlyOpen: goesOn)
                let answers = Set(cards.values.map(\.back).filter { !$0.isEmpty })
                learn = LearnDeck(cards: order, questions: Array(questionQueue().shuffled().prefix(max(3, size / 2))), canChoose: answers.count >= 3)
                guard !learn.steps.isEmpty else { return stop(isDueReview ? .caughtUp : .noCards) }
                makeChoices()
            }
        case .notes:
            guard hasNotes else { return stop(.noNotes) }
        }
        phase = .studying
        activeSince = .now
        if planned == nil { activity = StudyActivity(packID: packs.count == 1 ? packs[0].id : "", mode: mode) }
        if planned != nil, isPlannedWorkDone { conclude() }
    }
    private func stop(_ reason: Empty) {
        if planned != nil { conclude() } else { phase = .empty(reason) }
    }

    private func newFlashcards(_ order: [String]) -> FlashcardDeck { FlashcardDeck(order: order, swapped: swapped(order)) }
    private func swapped(_ order: [String]) -> Set<String> {
        settings.swapSides ? Set(order) : settings.randomSwap ? Set(order.filter { _ in Bool.random() }) : []
    }

    /// How many cards or questions one session takes, 0 for all. Learn goes in rounds of twenty by itself.
    var batch: Int { settings.limit == 0 && mode == .learn ? 20 : settings.limit }
    /// What a session with a limit leaves for the next one: the cards that are still due, or the ones that are new or not known yet.
    var itemsLeft: Int {
        guard planned == nil, batch > 0 else { return 0 }
        switch mode {
        case .flashcards, .write, .learn: return isDueReview ? cardQueue(limit: 0).count : cards.values.count { StudyQueue.isOpen(state($0), today: store.today) }
        case .test: return questions.values.count { StudyQueue.isOpen(store.state($0.packID, $0.cardID), today: store.today) }
        case .match, .notes: return 0
        }
    }

    /// Cards for this session, in the chosen order.
    /// - Parameter onlyOpen: Leaves out what is known and not due.
    private func cardQueue(limit: Int? = nil, onlyOpen: Bool = false) -> [String] {
        let today = store.today
        var ids = packs.flatMap(\.cards).map(\.id).filter { cards[$0] != nil }
        if let planned {
            let targets = Set(planned.run.pending.filter { $0.kind == .card }.map(\.id))
            ids = ids.filter { targets.contains(cards[$0]?.cardID ?? "") }
        } else if isDueReview {
            ids = ids.filter { id in cards[id].flatMap(state).map { !$0.counters.isEmpty && $0.isDue(on: today) } ?? false }
        }
        if onlyOpen, !isDueReview { ids = ids.filter { StudyQueue.isOpen(cards[$0].flatMap(state), today: today) } }
        let limit = planned == nil ? limit ?? settings.limit : 0
        if settings.isListOrder { return StudyQueue.listed(ids, limit: limit, today: today) { [cards] in cards[$0].flatMap(self.state) } }
        let order = StudyQueue.ordered(ids, slots: settings.slots, today: today) { [cards] in cards[$0].flatMap(self.state) }
        return limit > 0 ? Array(order.prefix(limit)) : order
    }
    private func questionQueue(onlyOpen: Bool = false) -> [String] {
        let ids = packs.flatMap(\.questions).map(\.id).filter { id in questions[id].map { !onlyOpen || StudyQueue.isOpen(store.state($0.packID, $0.cardID), today: store.today) } ?? false }
        if let planned {
            let targets = Set(planned.run.pending.filter { $0.kind == .question }.map(\.id))
            return ids.filter { targets.contains(questions[$0]?.cardID ?? "") }
        }
        guard !isDueReview else { return [] }
        // A shorter session takes what is new or was wrong first, as with cards. The first ones of the pack would come back every time.
        return StudyQueue.listed(ids, limit: settings.limit, today: store.today) { [questions] id in questions[id].flatMap { self.store.state($0.packID, $0.cardID) } }
    }

    func saveSettings() {
        let settings = settings
        store.files.write("settings") { settings }
    }

    // MARK: Answers

    /// Sends one answer to the plan or to the card progress. Returns false when it was not accepted.
    @discardableResult
    private func record(_ id: String, _ action: ReviewAction) -> Bool {
        let parts = id.split(separator: "/", maxSplits: 1).map(String.init)
        guard parts.count == 2 else { return false }
        if let planned {
            guard planned.record(parts[1], action) else { return false }
            // The website counts these answers on the day on which it gets them, and without a connection that can be tomorrow.
            store.recordStudyDay()
        } else {
            activity = currentActivity()
            store.review(parts[0], parts[1], action) { [weak self] in self?.log(parts[1], action.isCorrect) }
        }
        summary.answered += 1
        if action.isCorrect { summary.correct += 1 }
        return true
    }
    @discardableResult
    private func record(_ id: String, correct: Bool) -> Bool {
        let difficulty = cards[id].flatMap(state)?.difficulty ?? questions[id].flatMap { store.state($0.packID, $0.cardID) }?.difficulty
        return record(id, ReviewAction(correct: correct, difficulty: difficulty ?? "medium"))
    }
    private func undoRecord(correct: Bool) {
        var correct = correct
        if let planned { correct = planned.undo()?.action.isCorrect ?? correct } else { store.undo() }
        summary.answered = max(0, summary.answered - 1)
        if correct { summary.correct = max(0, summary.correct - 1) }
    }

    // Flashcards

    func flip() {
        isFlipped.toggle()
        guard isFlipped, let card = shownCard else { return }
        store.count(CardCounters(flips: 1), card.packID, card.cardID)
    }
    /// The flashcard on screen, in every mode that shows one.
    var shownCard: SessionCard? {
        switch mode {
        case .flashcards: card(flashcards.current)
        case .write: card(write.current)
        case .learn: card(planned == nil ? learn.current?.id : plannedItemID)
        default: nil
        }
    }

    func rate(_ action: ReviewAction) {
        if mode == .learn { ratePlannedItem(action); return }
        guard let id = flashcards.current else { return }
        guard record(id, action) else {
            // In a planned session a card that was right takes no second answer.
            if planned?.acceptsAnswers == true { move(by: 1) }
            return
        }
        flashcards.rate(action)
        isFlipped = false
        savePlace()
        if flashcards.isFinished { finishFlashcards() }
    }
    private func finishFlashcards() {
        // In a planned session, missed cards come back once.
        let again = planned == nil ? [] : cardQueue()
        if again.isEmpty { conclude() } else { flashcards.order += again }
    }
    var canUndo: Bool {
        guard planned?.canUndo ?? store.canUndo else { return false }
        return mode == .flashcards ? !flashcards.ratings.isEmpty : mode == .learn && planned != nil
    }
    func undo() {
        guard canUndo else { return }
        if mode == .flashcards {
            undoRecord(correct: flashcards.ratings.last?.action.isCorrect ?? false)
            flashcards.undo()
            savePlace()
        } else { undoRecord(correct: false) }
        isFlipped = false
        if case .summary = phase { phase = .studying }
    }
    func move(by offset: Int) {
        flashcards.move(by: offset)
        isFlipped = false
        savePlace()
        if flashcards.isFinished { finishFlashcards() }
    }
    func show(cardAt index: Int) {
        flashcards.index = index
        isFlipped = false
        savePlace()
    }

    // Practice test

    func answer(_ option: String) {
        guard let id = test.current, let question = questions[id], planned?.acceptsAnswers ?? true, test.answer(option) else { return }
        record(id, correct: option == question.answer)
        savePlace()
    }
    func nextQuestion() {
        test.next()
        savePlace()
        if test.isFinished {
            let again = planned == nil ? [] : questionQueue()
            if again.isEmpty { conclude() } else {
                earlier = (earlier.answered + test.answers.count, rightSoFar)
                test = TestDeck(order: again)
            }
        }
    }
    func previousQuestion() { test.previous() }
    /// Also in the rounds before this one.
    var rightSoFar: Int { earlier.correct + testScore }
    var testScore: Int { test.answers.count { questions[$0.key]?.answer == $0.value } }
    var missedQuestions: [SessionQuestion] { test.order.compactMap { id in test.answers[id].flatMap { $0 == questions[id]?.answer ? nil : questions[id] } } }

    // Write

    var writeAnswer: String { card(write.current).map { write.swapped.contains($0.id) ? $0.front : $0.back } ?? "" }
    func checkWriting() {
        guard write.verdict == nil, !write.draft.trimmed.isEmpty else { return }
        // Nobody types the stars around bold words.
        finishWriting(StudyQueue.isCorrect(write.draft, expected: Markdown.spoken(writeAnswer), settings) ? .correct : .wrong)
    }
    func revealWriting() { finishWriting(.revealed) }
    private func finishWriting(_ verdict: WriteDeck.Verdict) {
        guard let card = card(write.current), write.verdict == nil, planned?.acceptsAnswers ?? true else { return }
        store.count(CardCounters(writes: 1), card.packID, card.cardID)
        write.finish(verdict)
        record(card.id, correct: verdict == .correct)
        savePlace()
    }
    /// The typed answer was right in other words, so the wrong answer is taken back.
    func acceptWriting() {
        guard let id = write.current, write.verdict == .wrong else { return }
        undoRecord(correct: false)
        write.acceptAnswer()
        record(id, correct: true)
        savePlace()
    }
    func nextWriting() {
        write.next()
        savePlace()
        guard write.isFinished else { return }
        let again = planned == nil ? [] : cardQueue()
        if again.isEmpty { conclude() } else {
            earlier = (earlier.answered + write.results.count, earlier.correct + write.results.count { $0.value })
            write = WriteDeck(order: again, swapped: swapped(again))
        }
    }

    // Match

    private func matchSides(_ id: String) -> (front: String, back: String)? { card(id).map { ($0.front, $0.back) } }
    /// Tiles with the same text belong together, so the board has to know the words on screen.
    func languageChanged() { if mode == .match { match.reword(matchSides) } }

    var matchTime: Double { matchSeconds + (matchSince.map { Date.now.timeIntervalSince($0) } ?? 0) }
    func tapMatch(_ id: String) -> MatchBoard.Move {
        let move = match.tap(id)
        if case .matched(let cardID) = move {
            record(cardID, correct: true)
            if match.isFinished { finishMatch() }
        }
        return move
    }
    private func finishMatch() {
        matchSeconds = matchTime
        matchSince = nil
        if packs.count == 1, planned == nil {
            bestTimes = Array((bestTimes + [matchSeconds]).sorted().prefix(10))
            let times = bestTimes
            store.files.write("match-" + packs[0].id) { times }
        }
        conclude()
    }

    // Learn

    private func makeChoices() {
        choice = nil
        choices = []
        guard let step = learn.current, step.task == .choose, let card = cards[step.id] else { return }
        let others = Set(packs.first { $0.id == card.packID }?.cards.map(\.back) ?? []).union(cards.values.map(\.back))
        // Two different English answers can have the same Dutch one.
        var used = Set([translations.shown(card, in: .dutch).back]), wrong: [String] = []
        for back in others.shuffled() where wrong.count < 3 && !back.isEmpty && back != card.back {
            if used.insert(onScreen(back, in: .dutch)).inserted { wrong.append(back) }
        }
        choices = (wrong + [card.back]).shuffled()
    }
    /// An answer to choose from in the language on screen. What is chosen is kept in the words of the account.
    func onScreen(_ back: String, in language: CardLanguage? = nil) -> String {
        guard let card = learn.current.flatMap({ cards[$0.id] }) else { return back }
        // The same words can belong to several cards: first this card, then its pack.
        let source = card.back == back ? card : packs.first { $0.id == card.packID }?.cards.first { $0.back == back } ?? cards.values.first { $0.back == back }
        return source.map { translations.shown($0, in: language).back } ?? back
    }
    func choose(_ option: String) {
        guard choice == nil, let step = learn.current else { return }
        choice = option
        // Counted now and not at "Continue", because somebody can stop here. To choose the right answer of a card is not to know it yet.
        let isCorrect = option == choiceAnswer
        if step.task != .recall, !learn.missed.contains(step.id), !isCorrect || step.task == .question { record(step.id, correct: isCorrect) }
    }
    /// The answer to compare a choice with.
    var choiceAnswer: String {
        guard let step = learn.current else { return "" }
        return step.task == .question ? questions[step.id]?.answer ?? "" : cards[step.id]?.back ?? ""
    }
    /// Continues after a choice, or after judging a recalled answer.
    func continueLearning(knewIt: Bool? = nil) {
        guard let step = learn.current else { return }
        let isCorrect = knewIt ?? (choice == choiceAnswer)
        let decides = learn.answer(correct: isCorrect)
        // A choice was recorded when it was made.
        if decides, step.task == .recall { record(step.id, correct: isCorrect) }
        isFlipped = false
        if learn.isFinished { conclude() } else { makeChoices() }
    }

    // Planned mix

    /// The next item of the plan, in the order of the server.
    var plannedItem: PlannedRun.Item? {
        guard let run = planned?.run else { return nil }
        return answeredItem ?? run.pending.first { !(skippedNotes && $0.kind == .notes) } ?? run.pending.first
    }
    private var plannedItemID: String? { plannedItem.flatMap { item in item.kind == .notes ? nil : packs.first.map { $0.id + "/" + item.id } } }
    var plannedCard: SessionCard? { card(plannedItemID) }
    var plannedQuestion: SessionQuestion? { question(plannedItemID) }
    private var isPlannedWorkDone: Bool { planned?.run.pending.isEmpty ?? false }

    private func ratePlannedItem(_ action: ReviewAction) {
        guard let id = plannedItemID, record(id, action) else { return }
        isFlipped = false
        advancePlan()
    }
    func answerPlannedQuestion(_ option: String) {
        guard choice == nil, planned?.acceptsAnswers ?? false, let item = plannedItem, let id = plannedItemID, let question = questions[id] else { return }
        (choice, answeredItem) = (option, item)
        if !record(id, correct: option == question.answer) { (choice, answeredItem) = (nil, nil) }
    }
    func continuePlannedQuestion() {
        guard choice != nil else { return }
        (choice, answeredItem) = (nil, nil)
        advancePlan()
    }
    func skipNotes() {
        skippedNotes = true
        advancePlan()
    }
    private func advancePlan() {
        planned?.isReadingNotes = plannedItem?.kind == .notes
        if isPlannedWorkDone || (skippedNotes && plannedItem?.kind == .notes) { conclude() }
    }
    /// An item without content, such as a card that was left empty, would block the session.
    func passPlannedItem() {
        guard let item = plannedItem, let packID = packs.first?.id else { return }
        record(packID + "/" + item.id, .good)
        advancePlan()
    }
    func noteReading() { planned?.isReadingNotes = mode == .notes || (mode == .learn && plannedItem?.kind == .notes) }

    // MARK: Ending

    func conclude() {
        settle()
        summarize()
        planned?.isReadingNotes = false
        planned?.pause()
        clearPlace()
        phase = .summary
        if let planned {
            // Everything is answered, so there is nothing left to decide.
            if planned.run.pending.isEmpty, planned.run.canFinish, !planned.isFinished { Task { try? await finishPlanned() } }
        } else {
            let ids = Set(packs.map(\.id))
            completedSessions = HomeModel.shared.today?.items.filter { $0.isWaiting && ids.contains($0.session.packID) }.map(\.session.title) ?? []
            if !completedSessions.isEmpty { Task { await store.sync(); await PlanStore.shared.settle() } }
        }
    }
    /// Counts the whole queue, including what was answered before it was resumed.
    private func summarize() {
        switch mode {
        case .flashcards:
            (summary.answered, summary.correct) = (flashcards.ratings.count, flashcards.ratings.count { $0.action.isCorrect })
            summary.missed = flashcards.missed
        case .test:
            (summary.answered, summary.correct) = (earlier.answered + test.answers.count, rightSoFar)
            summary.missed = missedQuestions.map(\.id)
        case .write:
            (summary.answered, summary.correct) = (earlier.answered + write.results.count, earlier.correct + write.results.count { $0.value })
            summary.missed = write.missed
        case .learn where planned == nil:
            summary.missed = learn.steps.map(\.id).filter(learn.missed.contains).reduce(into: []) { if !$0.contains($1) { $0.append($1) } }
        case .learn, .match, .notes: break
        }
    }
    /// The cards that went wrong in Learn come back as flashcards. When those were all right, the questions come back as a test.
    var missedToRepeat: (mode: StudyMode, ids: [String]) {
        guard mode == .learn else { return (mode, summary.missed) }
        let ids = summary.missed.filter { cards[$0] != nil }
        return ids.isEmpty ? (.test, summary.missed) : (.flashcards, ids)
    }
    func repeatMissed() {
        let missed = missedToRepeat
        begin(missed.mode, fresh: true, only: missed.ids)
    }

    func finishPlanned() async throws {
        guard let planned else { return }
        try await planned.finish()
        if planned.status == .unavailable { phase = .unavailable }
    }

    // MARK: Time

    private func log(_ cardID: String, _ isCorrect: Bool) {
        var activity = currentActivity()
        activity.record(cardID, correct: isCorrect)
        self.activity = activity
        store.save(activity)
    }
    private func currentActivity() -> StudyActivity {
        var activity = activity ?? StudyActivity(packID: packs.count == 1 ? packs[0].id : "", mode: mode)
        if let activeSince { activity.activeSeconds += StudyActivity.counted(Date.now.timeIntervalSince(activeSince), in: mode) }
        if activeSince != nil { activeSince = .now }
        activity.updatedAt = Date.now.timeIntervalSince1970
        return activity
    }
    /// Makes the last answers final and closes the study time of this mode.
    private func settle() {
        if case .studying = phase, planned == nil {
            store.releaseHeld()
            var activity = currentActivity()
            activity.end()
            if activity.cards + activity.questions > 0 || (mode == .notes && activity.activeSeconds >= 60) { store.recordStudyDay() }
            store.save(activity)
        }
        activity = nil
        activeSince = nil
    }

    func becameActive() {
        guard case .studying = phase else { return }
        if activeSince == nil { activeSince = .now }
        if mode == .match, !match.isFinished, matchSince == nil { matchSince = .now }
        planned?.comeBack()
    }
    /// The app went to the background: time stops and nothing stays unsent.
    func becameInactive() {
        guard case .studying = phase else { planned?.suspend(); return }
        if planned == nil {
            if !Platform.isMac { store.releaseHeld() }
            activity = currentActivity()
            if let activity { store.save(activity) }
        }
        activeSince = nil
        if let since = matchSince { matchSeconds += Date.now.timeIntervalSince(since); matchSince = nil }
        planned?.suspend()
        savePlace()
    }
    func leave() {
        savePlace()
        settle()
        // A planned session is opened again when the screen returns.
        if case .studying = phase { phase = .loading } else if planned != nil { phase = .loading }
        let planned = planned
        self.planned = nil
        Task {
            await planned?.close()
            await store.sync()
            await PlanStore.shared.settle()
        }
    }

    // MARK: Place

    private var placeName: String? { planned == nil && !isDueReview && packs.count == 1 ? "place-\(packs[0].id)-\(mode.rawValue)" : nil }
    private func saved<Deck: Codable>(_ type: Deck.Type, order: (Deck) -> [String]) -> Deck? {
        guard let name = placeName, let copy = store.files.read(name, as: Saved<Deck>.self), copy.revision == packs[0].revision else { return nil }
        return order(copy.deck).allSatisfy { cards[$0] != nil || questions[$0] != nil } ? copy.deck : nil
    }
    /// A round that was left in another order does not go on once the cards should come in the order of the pack.
    private func followsSettings(_ order: [String]) -> Bool {
        guard settings.isListOrder else { return true }
        let chosen = Set(order)
        return order == packs.flatMap(\.cards).map(\.id).filter(chosen.contains)
    }
    func savePlace() {
        guard case .studying = phase, let name = placeName else { return }
        let revision = packs[0].revision, files = store.files
        switch mode {
        case .flashcards: let deck = flashcards; if deck.index > 0 { files.write(name) { Saved(revision: revision, deck: deck) } }
        case .test: let deck = test; if !deck.answers.isEmpty { files.write(name) { Saved(revision: revision, deck: deck) } }
        case .write: let deck = write; if deck.index > 0 || !deck.draft.isEmpty { files.write(name) { Saved(revision: revision, deck: deck) } }
        default: break
        }
    }
    private func clearPlace() { if let name = placeName { store.files.remove(name) } }
}

#if DEBUG
extension StudySessionModel {
    func answerForScreenshot(correct: Bool) {
        func pick(_ options: [String], _ answer: String) -> String { correct ? answer : options.first { $0 != answer } ?? answer }
        if mode == .test, let question = test.current.flatMap({ questions[$0] }) { answer(pick(question.options, question.answer)) }
        if mode == .learn, planned == nil { choose(pick(choices.isEmpty ? learn.current.flatMap { questions[$0.id] }?.options ?? [] : choices, choiceAnswer)) }
        if mode == .learn, let question = plannedItemID.flatMap({ questions[$0] }) { answerPlannedQuestion(pick(question.options, question.answer)) }
        if mode == .match, let cell = match.cells.first(where: { !$0.isMatched }) { _ = tapMatch(cell.id); if correct { _ = tapMatch(cell.cardID + (cell.isFront ? "-back" : "-front")) } }
    }
    func answerEverything() async {
        while let item = plannedItem {
            if item.kind == .card { rate(.good) } else if item.kind == .question { answerForScreenshot(correct: true); continuePlannedQuestion() } else { return }
            try? await Task.sleep(for: .milliseconds(60))
        }
    }
    func nextForScreenshot() {
        switch mode {
        case .test: nextQuestion()
        case .write: nextWriting()
        case .learn: if planned == nil { continueLearning(knewIt: choice == nil ? true : nil) } else { continuePlannedQuestion() }
        default: break
        }
    }
}
#endif
