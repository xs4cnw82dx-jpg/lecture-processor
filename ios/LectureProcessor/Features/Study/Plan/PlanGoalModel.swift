import Foundation
import Observation

/// Input for a goal and the schedule that the server proposes for it.
@Observable
final class PlanGoalModel {
    enum Step: Int, CaseIterable { case packs, goal, times, preview }
    enum Preset: String, CaseIterable { case balanced, evenings = "weekday-evenings", daily, custom }
    struct Day: Identifiable { var weekday: Int; var isOn = false; var start = "17:00"; var end = "19:00"; var id: Int { weekday } }

    /// Goals that were left halfway, by id. They are there again when the page opens once more.
    private static var left: [String: PlanGoalModel] = [:]
    static func resume(_ goalID: String?) -> PlanGoalModel? { left.removeValue(forKey: goalID ?? "") }
    static func forget() { left = [:] }
    func keep(_ goalID: String?) { if hasChanges { Self.left[goalID ?? ""] = self } }

    var step = Step.packs
    var packIDs: [String] = []
    var title = ""
    var examDate = ""
    var preset: Preset?
    var startTime = "17:00"
    var sessionMinutes = 45
    var days = (0..<7).map { Day(weekday: $0) }
    var message: String?
    private(set) var proposal: PlanProposal?
    private(set) var goal: PlanGoal?
    /// The plan changed since the proposal, so it has to be made again.
    private(set) var needsNewPreview = false
    private(set) var isReady = false

    @ObservationIgnored private let store = PlanStore.shared
    @ObservationIgnored private var timezone = ""
    @ObservationIgnored private var otherWindows: [PlanWindow] = []
    @ObservationIgnored private var applyKey = ""
    @ObservationIgnored private var original = ""

    var firstDay: String { StudyDay.adding(1, to: store.today) }
    var lastDay: String { StudyDay.adding(366, to: store.today) }
    var hasChanges: Bool { isReady && fingerprint != original }
    private var fingerprint: String { "\(packIDs)|\(title)|\(examDate)|\(String(describing: preset))|\(startTime)|\(sessionMinutes)|\(windows)" }

    func prepare(goalID: String?, packIDs chosen: [String] = []) {
        guard !isReady, store.isLoaded else { return }
        goal = goalID.flatMap(store.goal)
        let preferences = goal?.preferences ?? store.preferences
        packIDs = (goal?.packIDs ?? chosen).filter { store.pack($0) != nil }
        title = goal?.title ?? ""
        examDate = goal?.examDate ?? StudyDay.adding(28, to: store.today)
        startTime = preferences.dailyStart
        sessionMinutes = preferences.sessionMinutes
        timezone = goal == nil && !store.preferences.isConfigured ? TimeZone.current.identifier : preferences.timezone
        if goal != nil || preferences.isConfigured { preset = Preset(rawValue: preferences.preset) ?? .custom }
        for window in preferences.windows where days.indices.contains(window.weekday) {
            // The app edits one window a day. Others from the website stay as they are.
            if days[window.weekday].isOn { otherWindows.append(window) } else { days[window.weekday] = Day(weekday: window.weekday, isOn: true, start: window.start, end: window.end) }
        }
        original = fingerprint
        isReady = true
    }

    var zoneName: String { timezone }
    var timeRange: String { PlanText.end(of: startTime, after: sessionMinutes).map { "\(startTime)–\($0)" } ?? startTime }

    var windows: [PlanWindow] {
        switch preset {
        case .balanced: return [PlanWindow(weekday: 0, start: "17:00", end: "19:00"), PlanWindow(weekday: 2, start: "17:00", end: "19:00"), PlanWindow(weekday: 5, start: "10:00", end: "12:00")]
        case .evenings, .daily:
            let end = PlanText.end(of: startTime, after: sessionMinutes) ?? ""
            return (0..<(preset == .daily ? 7 : 5)).map { PlanWindow(weekday: $0, start: startTime, end: end) }
        case .custom:
            let on = days.filter(\.isOn)
            return on.map { PlanWindow(weekday: $0.weekday, start: $0.start, end: $0.end) } + otherWindows.filter { window in on.contains { $0.weekday == window.weekday } }
        case nil: return []
        }
    }

    // MARK: Steps

    /// Checks the current step and goes on. The last steps ask the server.
    func next() async throws {
        message = nil
        switch step {
        case .packs:
            guard !packIDs.isEmpty else { message = loc("Select at least one study pack."); return }
            step = .goal
        case .goal:
            guard !title.trimmed.isEmpty, StudyDay.isValid(examDate), examDate > store.today, examDate <= lastDay else {
                message = loc("Enter a goal name and choose a date within the next year.")
                return
            }
            step = .times
        case .times:
            guard !windows.isEmpty else { message = preset == nil ? loc("Choose when you can study.") : loc("Choose at least one day."); return }
            guard windows.allSatisfy({ !$0.end.isEmpty && PlanText.minutes($0.end) - PlanText.minutes($0.start) >= sessionMinutes }) else {
                message = loc("Every time window must fit a complete session of \(StudyText.minutes(sessionMinutes)) before midnight.")
                return
            }
            try await makePreview()
        case .preview: break
        }
    }
    func back() {
        message = nil
        step = Step(rawValue: step.rawValue - 1) ?? .packs
    }
    func go(to step: Step) { message = nil; self.step = step }

    func makePreview() async throws {
        message = nil
        let selected = Set(packIDs)
        var body: JSONValue = ["title": .string(title.trimmed), "exam_date": .string(examDate), "pack_ids": JSONValue(packIDs),
                               "notes_minutes_by_pack": .object((goal?.notesMinutes ?? [:]).filter { selected.contains($0.key) }.mapValues { JSONValue(min(5000, max(15, $0))) })]
        if let goal {
            body["goal_id"] = .string(goal.id)
            body["revision"] = JSONValue(goal.revision)
        }
        let preferences: JSONValue = [
            "timezone": .string(timezone), "cadence": preset == .daily ? "daily" : "workload", "availability_preset": .string((preset ?? .custom).rawValue),
            "daily_start": .string(startTime), "default_session_minutes": JSONValue(sessionMinutes), "reminder_offset_minutes": JSONValue(store.preferences.reminderMinutes),
            "availability": .array(windows.map { ["weekday": JSONValue($0.weekday), "start": .string($0.start), "end": .string($0.end)] }),
        ]
        do {
            proposal = try await store.preview(goal: body, preferences: preferences)
            applyKey = "idem_" + UUID().uuidString.lowercased()
            needsNewPreview = false
            step = .preview
        } catch {
            let failure = APIError.from(error)
            if failure.isConflict { try await reload() }
            guard failure.status == 400 || failure.isConflict else { throw failure }
            message = failure.message
        }
    }

    /// Returns true when the plan was saved.
    func accept() async throws -> Bool {
        guard let proposal, proposal.canApply else { return false }
        message = nil
        do {
            try await store.apply(proposal, key: applyKey, replacing: goal?.id)
            return true
        } catch {
            let failure = APIError.from(error)
            guard failure.isConflict else { throw failure }
            needsNewPreview = true
            message = failure.message
            return false
        }
    }
    /// Takes over the current revision of the goal and proposes again.
    func refreshPreview() async throws {
        try await reload()
        if goal != nil || proposal != nil { try await makePreview() }
    }
    private func reload() async throws {
        await store.load()
        if let error = store.error { throw error }
        guard let id = goal?.id else { return }
        guard let current = store.goal(id), current.isActive else { throw APIError(message: loc("This goal was deleted. Create a new goal to plan these packs again.")) }
        goal = current
    }
}
