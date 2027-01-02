import Foundation

nonisolated enum FocusMode: String, Codable, CaseIterable, Sendable { case pomodoro, stopwatch }
nonisolated enum FocusPhase: String, Codable, Sendable {
    case focus, shortBreak, longBreak
    var isBreak: Bool { self != .focus }
}

nonisolated struct FocusSettings: Codable, Equatable, Sendable {
    var focusMinutes = 60
    var shortBreakMinutes = 5
    var longBreakMinutes = 15
    var roundsBeforeLongBreak = 4
    var startsBreaks = false
    var startsFocus = false
    var hasSound = true
    var keepsScreenOn = false
    var dailyGoalMinutes = 120
    /// Takes what is in the calendar now, with its time.
    var followsCalendar = true

    init() {}
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        func read<T: Decodable>(_ key: CodingKeys, _ fallback: T) -> T { (try? values.decodeIfPresent(T.self, forKey: key)) ?? fallback }
        focusMinutes = read(.focusMinutes, 60)
        shortBreakMinutes = read(.shortBreakMinutes, 5)
        longBreakMinutes = read(.longBreakMinutes, 15)
        roundsBeforeLongBreak = max(1, read(.roundsBeforeLongBreak, 4))
        startsBreaks = read(.startsBreaks, false)
        startsFocus = read(.startsFocus, false)
        hasSound = read(.hasSound, true)
        keepsScreenOn = read(.keepsScreenOn, false)
        dailyGoalMinutes = read(.dailyGoalMinutes, 120)
        followsCalendar = read(.followsCalendar, true)
    }

    func seconds(_ phase: FocusPhase) -> Double {
        Double(phase == .focus ? focusMinutes : phase == .shortBreak ? shortBreakMinutes : longBreakMinutes) * 60
    }
}

/// The appointment that the timer follows.
nonisolated struct FocusLink: Codable, Equatable, Sendable {
    var itemID: String
    var title: String
    var start: Date?
    /// When the appointment is over.
    var end: Date?
    /// The user chose another length than the time that is left. Optional, so that files of an earlier version stay readable.
    var usesUsualLength: Bool?
    /// The user took this one from the list, so the calendar does not put another in its place. Optional for the same reason.
    var isChosen: Bool?

    /// Seconds until the end, in whole minutes. Nil when there is hardly any time left, or when the usual length is used.
    func seconds(at now: Date) -> Double? {
        guard let end, usesUsualLength != true else { return nil }
        let minutes = (end.timeIntervalSince(max(now, start ?? now)) / 60).rounded()
        return minutes >= 3 ? min(minutes, 360) * 60 : nil
    }

    /// What someone is doing now according to the calendar: the appointment that began last, or one that starts within ten minutes.
    /// Nights and whole days are left out.
    static func current(_ items: [PlannerItem], now: Date = .now) -> FocusLink? {
        let fitting = items.filter { item in
            guard item.kind == .event, item.hasTime, let start = item.start, let end = item.end else { return false }
            return start <= now.addingTimeInterval(600) && end > now.addingTimeInterval(180) && end.timeIntervalSince(start) <= 6 * 3600
        }
        let running = fitting.filter { $0.start! <= now }.max { ($0.start!, $1.end!) < ($1.start!, $0.end!) }
        return (running ?? fitting.min { $0.start! < $1.start! }).map(FocusLink.init)
    }
    init(_ item: PlannerItem) { itemID = item.id; title = item.title; start = item.start; end = item.end }
}

/// What the time was spent on, such as a course or a project.
nonisolated struct FocusLabel: Codable, Identifiable, Hashable, Sendable {
    static let general = FocusLabel(id: "focus", name: "", color: 0)
    var id = UUID().uuidString
    var name: String
    /// Position in `FocusPalette`.
    var color: Int
    var isArchived = false
}

nonisolated struct FocusRecord: Codable, Identifiable, Hashable, Sendable {
    enum Source: String, Codable, Sendable { case pomodoro, stopwatch, manual }
    var id = UUID().uuidString
    var start: Date
    var end: Date
    /// Time in focus, without pauses.
    var seconds: Double
    var source: Source
    var labelID: String
    var note = ""
    /// A Pomodoro that ran until the end.
    var isComplete = false
}

/// A timer that runs or is paused. Everything follows from dates, so it stays right
/// when the phone is locked, the app is closed or the screen redraws late.
nonisolated struct FocusRun: Codable, Equatable, Sendable {
    var mode: FocusMode
    var phase: FocusPhase
    /// Zero for the stopwatch.
    var planned: Double
    var startedAt: Date
    private(set) var accumulated = 0.0
    private(set) var runningSince: Date?
    /// When it was paused last. Time that stood still overnight does not belong to the next day.
    private(set) var pausedAt: Date?

    init(mode: FocusMode, phase: FocusPhase, planned: Double, at date: Date) {
        self.mode = mode
        self.phase = phase
        self.planned = planned
        startedAt = date
        runningSince = date
    }

    var isPaused: Bool { runningSince == nil }

    func elapsed(at date: Date) -> Double {
        let total = accumulated + max(0, runningSince.map { date.timeIntervalSince($0) } ?? 0)
        return planned > 0 ? min(planned, total) : total
    }
    /// The number on the dial: time left for a Pomodoro, time passed for the stopwatch.
    func display(at date: Date) -> Double { planned > 0 ? (planned - elapsed(at: date)).rounded(.up) : elapsed(at: date).rounded(.down) }
    func progress(at date: Date) -> Double { planned > 0 ? elapsed(at: date) / planned : 0 }
    /// When a running Pomodoro or break reaches its end.
    var endsAt: Date? { planned > 0 ? runningSince?.addingTimeInterval(planned - accumulated) : nil }

    mutating func pause(at date: Date) {
        accumulated = elapsed(at: date)
        if runningSince != nil { pausedAt = date }
        runningSince = nil
    }
    mutating func resume(at date: Date) { if runningSince == nil { runningSince = date } }
    /// When the time that counts ended: now, or at the pause.
    func lastMoment(at date: Date) -> Date { isPaused ? pausedAt ?? date : date }
}

/// The order of focus and breaks.
nonisolated struct FocusCycle: Codable, Equatable, Sendable {
    /// Focus rounds since the last long break.
    private(set) var rounds = 0
    private(set) var next = FocusPhase.focus

    mutating func finish(_ phase: FocusPhase, roundsBeforeLongBreak: Int) {
        switch phase {
        case .focus:
            rounds += 1
            next = rounds >= max(1, roundsBeforeLongBreak) ? .longBreak : .shortBreak
        case .shortBreak: next = .focus
        case .longBreak:
            rounds = 0
            next = .focus
        }
    }
}

/// Totals over a period. Time that runs past midnight counts for both days.
nonisolated struct FocusStatistics: Sendable {
    struct Portion: Sendable { var start: Date; var seconds: Double; var labelID: String }
    var calendar: Calendar

    /// Splits a record at the borders of `unit`, in proportion to the time on each side.
    func portions(_ record: FocusRecord, by unit: Calendar.Component) -> [Portion] {
        let length = record.end.timeIntervalSince(record.start)
        guard length > 0 else { return [Portion(start: record.start, seconds: record.seconds, labelID: record.labelID)] }
        var result: [Portion] = [], cursor = record.start
        while cursor < record.end {
            let border = calendar.dateInterval(of: unit, for: cursor)?.end ?? record.end
            let stop = min(max(border, cursor.addingTimeInterval(1)), record.end)
            result.append(Portion(start: cursor, seconds: record.seconds * stop.timeIntervalSince(cursor) / length, labelID: record.labelID))
            cursor = stop
        }
        return result
    }

    func seconds(_ records: [FocusRecord], in interval: DateInterval) -> Double {
        records.reduce(0) { total, record in
            guard record.end >= interval.start, record.start < interval.end else { return total }
            return total + portions(record, by: .day).reduce(0) { $0 + (interval.start <= $1.start && $1.start < interval.end ? $1.seconds : 0) }
        }
    }

    /// The days that count for an average: from the first record on, and not the ones that are still to come.
    func days(in interval: DateInterval, since first: Date?, now: Date) -> Int {
        // A past period ends at midnight, and that belongs to the day before.
        let start = max(interval.start, first.map { calendar.startOfDay(for: $0) } ?? now), end = min(interval.end, now).addingTimeInterval(-1)
        return end > start ? (calendar.dateComponents([.day], from: calendar.startOfDay(for: start), to: calendar.startOfDay(for: end)).day ?? 0) + 1 : 1
    }

    /// Time per label in the period, most first.
    func byLabel(_ records: [FocusRecord], in interval: DateInterval) -> [(labelID: String, seconds: Double)] {
        var totals: [String: Double] = [:]
        for record in records { totals[record.labelID, default: 0] += seconds([record], in: interval) }
        return totals.filter { $0.value > 0 }.map { ($0.key, $0.value) }.sorted { ($1.seconds, $0.labelID) < ($0.seconds, $1.labelID) }
    }

    /// Days in a row with focus time. Today may still be empty.
    func streak(_ records: [FocusRecord], today: Date) -> Int {
        let days = Set(records.flatMap { portions($0, by: .day) }.filter { $0.seconds > 0 }.map { calendar.startOfDay(for: $0.start) })
        var day = calendar.startOfDay(for: today), count = 0
        if !days.contains(day) { day = calendar.date(byAdding: .day, value: -1, to: day) ?? day }
        while days.contains(day) {
            count += 1
            guard let before = calendar.date(byAdding: .day, value: -1, to: day) else { break }
            day = before
        }
        return count
    }
}
