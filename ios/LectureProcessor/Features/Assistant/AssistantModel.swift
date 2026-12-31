import Foundation
import Observation
import UIKit

/// One conversation: what is on screen, what the provider needs to continue, and what it costs.
@Observable
final class AssistantModel {
    static let shared = AssistantModel()

    struct Entry: Identifiable {
        enum Content { case user(String, files: [String]), answer(String), step(AssistantStep), proposal(AssistantProposal), problem(String, canRetry: Bool) }
        let id = UUID()
        var content: Content
    }
    /// What the assistant is doing, in words the user knows.
    enum AssistantStep: Hashable {
        case planning, freeTime, searching, study, pack, focus, voice, training, running, web
        init?(tool: String) {
            switch tool {
            case "get_planning": self = .planning
            case "find_free_time": self = .freeTime
            case "search_items": self = .searching
            case "get_study": self = .study
            case "read_study_pack": self = .pack
            case "get_focus_time": self = .focus
            case "get_voice_notes": self = .voice
            case "get_training": self = .training
            case "get_running": self = .running
            default: return nil
            }
        }
    }

    private(set) var entries: [Entry] = []
    private(set) var isRunning = false
    /// The proposal that waits for the user.
    private(set) var waiting: UUID?
    private(set) var usage = AssistantUsage()
    var provider = AssistantProvider(rawValue: UserDefaults.standard.string(forKey: "assistantProvider") ?? "") ?? .claude {
        didSet { guard provider != oldValue else { return }; UserDefaults.standard.set(provider.rawValue, forKey: "assistantProvider"); reset() }
    }
    var searchesWeb = UserDefaults.standard.bool(forKey: "assistantWeb") { didSet { guard searchesWeb != oldValue else { return }; UserDefaults.standard.set(searchesWeb, forKey: "assistantWeb"); reset() } }

    @ObservationIgnored private var history: [JSONValue] = []
    @ObservationIgnored private var tools = AssistantTools()
    /// Fixed at the first message: both providers want the same instructions and tools in every request of a conversation.
    @ObservationIgnored private var client: AssistantClient?
    @ObservationIgnored private var work: Task<Void, Never>?
    /// Changes with every new conversation, so an answer that was still on its way does not end up in the next one.
    @ObservationIgnored private var conversation = UUID()
    @ObservationIgnored private var decision: CheckedContinuation<Bool, Never>?
    /// Long enough for real work, short enough to stop a loop that goes nowhere.
    private static let mostRequests = 30

    var model: AssistantProvider.Model { provider.model(UserDefaults.standard.string(forKey: "assistantModel-" + provider.rawValue)) }
    func choose(_ model: AssistantProvider.Model) { UserDefaults.standard.set(model.id, forKey: "assistantModel-" + provider.rawValue); reset() }
    var hasKey: Bool { provider.key != nil }
    var isEmpty: Bool { entries.isEmpty }
    var cost: Double { usage.dollars(model) }

    /// Spent this month on this phone.
    static var monthKey: String { "assistantCost-" + String(Format.dayKey(.now).prefix(7)) }

    func reset() {
        stop()
        conversation = UUID()
        (entries, history, usage, client, tools) = ([], [], .init(), nil, AssistantTools())
    }

    // MARK: Talking

    /// - Parameter title: Shown instead of the text, for a ready-made job.
    func send(_ text: String, files: [AssistantFile] = [], title: String? = nil) {
        guard !isRunning, !text.trimmed.isEmpty || !files.isEmpty, let key = provider.key else { return }
        if client == nil {
            client = AssistantClient(provider: provider, model: model.id, key: key, system: AssistantTools.system(now: .now, language: AppSession.shared.language), tools: AssistantTools.all(training: AppSession.shared.isAdmin), searchesWeb: searchesWeb)
        }
        entries.removeAll { if case .problem = $0.content { true } else { false } }
        entries.append(Entry(content: .user(title ?? text.trimmed, files: files.map(\.name))))
        history.append(client!.message(text.trimmed.isEmpty ? "See the attached file." : text.trimmed, files: files))
        run()
    }

    /// Continues after a problem. The history still ends with what was not answered.
    func retry() {
        guard !isRunning, client != nil else { return }
        entries.removeAll { if case .problem = $0.content { true } else { false } }
        run()
    }

    func stop() {
        work?.cancel()
        decision?.resume(returning: false)
        (decision, waiting) = (nil, nil)
        isRunning = false
    }

    private func run() {
        guard let client else { return }
        isRunning = true
        work = Task {
            // iOS gives a little time to finish when the app goes to the background.
            let time = UIApplication.shared.beginBackgroundTask(withName: "assistant")
            defer { UIApplication.shared.endBackgroundTask(time) }
            do { try await loop(client) } catch {
                let error = APIError.from(error)
                if error.code != "cancelled", !Task.isCancelled { entries.append(Entry(content: .problem(error.message, canRetry: ![400, 401, 403, 404].contains(error.status)))) }
            }
            if !Task.isCancelled { isRunning = false }
        }
    }

    private func loop(_ client: AssistantClient) async throws {
        let current = conversation
        func check() throws { if Task.isCancelled || current != conversation { throw CancellationError() } }
        for _ in 0..<Self.mostRequests {
            let turn = try await client.send(history) { [weak self] event in await self?.show(event, in: current) }
            try check()
            history += turn.history
            usage = usage + turn.usage
            let month = Self.monthKey
            UserDefaults.standard.set(UserDefaults.standard.double(forKey: month) + turn.usage.dollars(client.provider.model(client.model)), forKey: month)
            switch turn.end {
            case .done: return
            case .resume: continue
            case .tooLong: throw APIError(status: 400, message: loc("The answer became too long. Ask for a smaller part."))
            case .refused: throw APIError(status: 400, message: loc("\(client.provider.name) does not want to answer this. Try asking it differently."))
            case .tools:
                var results: [(call: AssistantCall, output: String, isError: Bool)] = []
                for call in turn.calls {
                    do { results.append((call, try await answer(call), false)) } catch {
                        // Stopped while a card was open: the history needs an answer for every call.
                        results.append((call, APIError.from(error).message, true))
                    }
                }
                guard current == conversation else { throw CancellationError() }
                history += client.results(results)
                try check()
            }
        }
        throw APIError(message: loc("This took too many steps. Tap “Try again” to let it go on."))
    }

    private func show(_ event: AssistantEvent, in current: UUID) {
        guard current == conversation, isRunning else { return }
        switch event {
        case .text(let text):
            if let last = entries.indices.last, case .answer(let before) = entries[last].content { entries[last].content = .answer(before + text) } else if !text.isEmpty { entries.append(Entry(content: .answer(text))) }
        case .searching: add(.web)
        case .calling(let name): if let step = AssistantStep(tool: name) { add(step) }
        }
    }
    private func add(_ step: AssistantStep) {
        if let last = entries.last, case .step(step) = last.content { return }
        entries.append(Entry(content: .step(step)))
    }

    // MARK: Proposals

    private func answer(_ call: AssistantCall) async throws -> String {
        guard AssistantTools.changing.contains(call.name) else { return try await tools.run(call) }
        guard let input = call.input else { throw APIError(message: "INVALID_JSON: \(call.raw.prefix(2000))") }
        let changes = switch call.name {
        case "propose_changes": try tools.changes(input)
        case "propose_study_pack": [try tools.pack(input)]
        case "propose_runs": try tools.runs(input)
        case "propose_race": [try tools.race(input)]
        case "propose_run_plan": [try tools.runPlan(input)]
        default: [try tools.routine(input)]
        }
        return try await ask(AssistantProposal(summary: input.summary.string, changes: changes))
    }

    /// Shows the card and waits, however long that takes.
    private func ask(_ proposal: AssistantProposal) async throws -> String {
        let entry = Entry(content: .proposal(proposal))
        entries.append(entry)
        waiting = entry.id
        let isApproved = await withCheckedContinuation { decision = $0 }
        (decision, waiting) = (nil, nil)
        try Task.checkCancellation()
        return await carryOut(entry.id, isApproved: isApproved)
    }

    private func carryOut(_ id: UUID, isApproved: Bool) async -> String {
        guard var proposal = proposal(id) else { return "The card was closed." }
        guard isApproved else {
            proposal.state = .declined
            set(proposal, id)
            return "The user declined this proposal. Nothing was changed."
        }
        proposal.state = .saving
        set(proposal, id)
        let result = await tools.apply(&proposal)
        proposal.state = .done
        set(proposal, id)
        return result
    }

    private func proposal(_ id: UUID) -> AssistantProposal? { entries.first { $0.id == id }.flatMap { if case .proposal(let value) = $0.content { value } else { nil } } }
    private func set(_ proposal: AssistantProposal, _ id: UUID) { if let index = entries.firstIndex(where: { $0.id == id }) { entries[index].content = .proposal(proposal) } }

    func toggle(_ change: UUID, in id: UUID) {
        guard var proposal = proposal(id), proposal.state == .open, let index = proposal.changes.firstIndex(where: { $0.id == change }) else { return }
        proposal.changes[index].isOn.toggle()
        set(proposal, id)
    }
    /// The user changed something in the editor before agreeing.
    func replace(_ change: UUID, in id: UUID, with draft: PlannerDraft) {
        guard var proposal = proposal(id), let index = proposal.changes.firstIndex(where: { $0.id == change }) else { return }
        proposal.changes[index].action = switch proposal.changes[index].action { case .update: .update(draft); default: .create(draft) }
        set(proposal, id)
    }
    func decide(_ id: UUID, approve: Bool) {
        if waiting == id { decision?.resume(returning: approve); decision = nil; waiting = nil } else {
            // A pasted answer has no conversation behind it.
            Task { _ = await carryOut(id, isApproved: approve) }
        }
    }

    // MARK: Pasted answers

    /// Shows what the Claude or ChatGPT app answered to a copied task.
    func paste(_ text: String) async {
        entries.removeAll { if case .problem = $0.content { true } else { false } }
        do {
            let found = try await AssistantHandoff.proposal(in: text)
            if found.changes.isEmpty { entries.append(Entry(content: .answer(loc("Nothing has to change.") + "\n\n" + found.summary))) } else { entries.append(Entry(content: .proposal(AssistantProposal(summary: found.summary, changes: found.changes)))) }
            AssistantDesk.shared.set(nil)
            if found.leftOut > 0 { entries.append(Entry(content: .problem(loc("Left out because it could not be read: \(found.leftOut)"), canRetry: false))) }
        } catch { entries.append(Entry(content: .problem(APIError.from(error).message, canRetry: false))) }
    }
}
