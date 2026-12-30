import Foundation

/// A session in the plan, as in /api/study-plan and /api/planner/sessions.
nonisolated struct PlanSession: Identifiable, Hashable, Sendable {
    nonisolated enum Status: String, Sendable { case planned, completed, skipped, cancelled }
    var raw: JSONValue
    var id: String
    var title: String
    var date: String
    var time: String
    var duration: Int
    var packID: String
    var packTitle: String
    var goalID: String
    var cards: Int
    var questions: Int
    var notesMinutes: Int
    /// Time for repeating that comes on top of the numbers above.
    var revisionMinutes: Int
    var isAutomatic: Bool
    var isLocked: Bool
    var status: Status
    var revision: Int
    var hasRun: Bool
    var isLogged: Bool
    var intent: String

    init(_ value: JSONValue) {
        raw = value
        id = value.id.string
        title = value.title.stringOrNil ?? loc("Study session")
        date = value["date"].string
        time = value.time.string
        duration = value.duration.int
        packID = value.pack_id.string
        packTitle = value.pack_title.string
        goalID = value.goal_id.string
        cards = value.planned_outcomes.flashcards.int
        questions = value.planned_outcomes.questions.int
        notesMinutes = value.planned_outcomes.notes_minutes.int
        revisionMinutes = value.revision_minutes.int
        isAutomatic = value.origin.string == "automatic"
        isLocked = value.locked.bool
        status = Status(rawValue: value.status.string) ?? .planned
        revision = value.revision.int
        hasRun = !value.active_run_id.string.isEmpty
        isLogged = value.completion.source.string == "offline"
        intent = value.study_intent.string
    }

    /// The moment it starts. Times in a plan belong to the time zone of the plan.
    func start(timeZone: TimeZone) -> Date? {
        if let text = raw.starts_at_utc.stringOrNil, let date = try? Date(text, strategy: .iso8601) { return date }
        let clock = time.split(separator: ":").compactMap { Int($0) }
        guard clock.count == 2, let day = Format.day(date, timeZone: timeZone) else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return calendar.date(bySettingHour: clock[0], minute: clock[1], second: 0, of: day)
    }
    var sortKey: String { date + time + id }
    /// The mode that fits the planned work best.
    var suggestedMode: StudyMode {
        let kinds = [cards > 0, questions > 0, notesMinutes > 0].count { $0 }
        return kinds != 1 ? .learn : cards > 0 ? .flashcards : questions > 0 ? .test : .notes
    }
}

nonisolated struct PlanWindow: Codable, Hashable, Sendable {
    /// 0 for Monday.
    var weekday: Int
    var start: String
    var end: String
}

nonisolated struct PlanPreferences: Hashable, Sendable {
    var timezone: String
    var windows: [PlanWindow]
    var isDaily: Bool
    var preset: String
    var dailyStart: String
    var sessionMinutes: Int
    var reminderMinutes: Int
    var isConfigured: Bool

    init(_ value: JSONValue) {
        timezone = value.timezone.string
        windows = value.availability.array.map { PlanWindow(weekday: $0.weekday.int, start: $0.start.string, end: $0.end.string) }
        isDaily = value.cadence.string == "daily"
        preset = value.availability_preset.stringOrNil ?? "custom"
        dailyStart = value.daily_start.stringOrNil ?? "17:00"
        sessionMinutes = value.default_session_minutes.intOrNil ?? 45
        reminderMinutes = value.reminder_offset_minutes.intOrNil ?? 30
        isConfigured = value.availability_configured.bool
    }
}

nonisolated struct PlanGoal: Identifiable, Hashable, Sendable {
    var raw: JSONValue
    var id: String
    var title: String
    var examDate: String
    var packIDs: [String]
    var notesMinutes: [String: Int]
    var preferences: PlanPreferences?
    var isActive: Bool
    var revision: Int

    init(_ value: JSONValue) {
        raw = value
        id = value.goal_id.string
        title = value.title.string
        examDate = value.exam_date.string
        packIDs = value.pack_ids.strings
        notesMinutes = value.notes_minutes_by_pack.object.mapValues(\.int)
        preferences = value.schedule_preferences.object.isEmpty ? nil : PlanPreferences(value.schedule_preferences)
        isActive = value.status.string == "active"
        revision = value.revision.int
    }
}

nonisolated struct PlanPack: Identifiable, Hashable, Sendable {
    var id: String
    var title: String
    var mode: String
    var cards: Int
    var questions: Int
    var folder: String
    var searchText: String
    var isInPlan: Bool

    init(_ value: JSONValue) {
        id = value.study_pack_id.string
        title = value.title.stringOrNil ?? loc("Untitled pack")
        mode = value.mode.string
        cards = value.flashcards_count.int
        questions = value.test_questions_count.int
        folder = value.folder_name.string
        searchText = [title, folder, value.course.string, value.subject.string].joined(separator: " ")
        isInPlan = value.in_plan.bool
    }
}

nonisolated struct PlanProgress: Hashable, Sendable {
    nonisolated struct Goal: Identifiable, Hashable, Sendable {
        var id: String, title: String, examDate: String
        var remainingMinutes: Int, scheduledMinutes: Int, mastery: Int, readiness: Int
        var isOnTrack: Bool, needsRebalance: Bool
    }
    var completedMinutes: Int, trackedMinutes: Int, loggedMinutes: Int, plannedMinutes: Int
    var cards: Int, questions: Int, correct: Int, accuracy: Int
    var mastery: Int, dueCards: Int, streak: Int
    var goals: [Goal]

    init(_ value: JSONValue) {
        completedMinutes = value.completed_minutes.int
        trackedMinutes = value.tracked_minutes.int
        loggedMinutes = value.offline_minutes.int
        plannedMinutes = value.planned_minutes.int
        cards = value.cards_reviewed.int
        questions = value.questions_answered.int
        correct = value.correct.int
        accuracy = value.accuracy_percent.int
        mastery = value.mastery_percent.int
        dueCards = value.due_cards.int
        streak = value.current_streak.int
        goals = value.goals.array.map {
            Goal(id: $0.goal_id.string, title: $0.title.string, examDate: $0.exam_date.string, remainingMinutes: $0.remaining_minutes.int, scheduledMinutes: $0.scheduled_minutes.int,
                 mastery: $0.mastery_percent.int, readiness: $0.readiness_percent.int, isOnTrack: $0.on_track.bool, needsRebalance: $0.needs_rebalance.bool)
        }
    }
}

/// A private calendar link. Its address is only in the answer that created or replaced it.
nonisolated struct PlanFeed: Identifiable, Hashable, Sendable {
    var id: String, name: String, provider: String
    var lastAccessed: Double
    var isRevoked: Bool
    init(_ value: JSONValue) {
        id = value.feed_id.string
        name = value.name.string
        provider = value.provider.string
        lastAccessed = value.last_accessed_at.double
        isRevoked = value.revoked_at.double > 0
    }
}

/// A schedule that the server proposes. Nothing changes until it is accepted.
nonisolated struct PlanProposal: Hashable, Sendable {
    nonisolated struct Conflict: Hashable, Sendable {
        var date: String; var time: String
        /// The time does not exist or comes twice on the day that the clock changes.
        var isClock = false
    }
    var id: String
    var sessions: [PlanSession]
    var keptSessions: [PlanSession]
    var conflicts: [Conflict]
    var excludedDays: Int
    var requiredMinutes: Int
    var shortageMinutes: Int
    var isPersonalPace: Bool
    var isDaily: Bool
    var canApply: Bool

    init(_ value: JSONValue) {
        id = value.proposal_id.string
        sessions = value.sessions.array.map(PlanSession.init)
        keptSessions = value.retained_sessions.array.map(PlanSession.init)
        conflicts = value.conflicts.array.map { Conflict(date: $0["date"].string, time: $0.time.string, isClock: $0.reason.string == "daylight_saving_time") }
        excludedDays = value.excluded_dates.array.count
        requiredMinutes = value.summary.required_minutes.int
        shortageMinutes = value.summary.shortage_minutes.int
        isPersonalPace = value.pace.personalized.bool
        isDaily = value.preferences.cadence.string == "daily"
        canApply = value.can_apply.bool
    }
}
