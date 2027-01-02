import Foundation

// Port of static/js/study-progress-utils.js. The website and the app write to the
// same account, so every rule here has to give the same result as the script and
// as lecture_processor/domains/study/progress.py.

/// Calendar days as `yyyy-MM-dd`, the form in which the API stores them.
nonisolated enum StudyDay {
    private static let utc: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        return calendar
    }()

    static func timeZone(_ name: String) -> TimeZone { name.isEmpty ? .current : TimeZone(identifier: name) ?? .current }
    static func today(in timeZone: String, now: Date = .now) -> String { Format.dayKey(now, timeZone: self.timeZone(timeZone)) }

    /// Midnight UTC, for calculating with days.
    static func date(_ day: String) -> Date? {
        guard isValid(day) else { return nil }
        let parts = day.split(separator: "-").compactMap { Int($0) }
        return utc.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }
    static func key(_ date: Date) -> String { Format.dayKey(date, timeZone: .gmt) }
    /// Runs for every card at every load, and a regular expression takes a thousand times longer.
    static func isValid(_ day: String) -> Bool {
        let bytes = day.utf8
        guard bytes.count == 10 else { return false }
        for (index, byte) in bytes.enumerated() where index == 4 || index == 7 ? byte != UInt8(ascii: "-") : !(UInt8(ascii: "0")...UInt8(ascii: "9")).contains(byte) { return false }
        return true
    }

    static func adding(_ days: Int, to day: String) -> String {
        date(day).flatMap { utc.date(byAdding: .day, value: days, to: $0) }.map(key) ?? ""
    }
    static func days(from start: String, to end: String) -> Int? {
        guard let start = date(start), let end = date(end) else { return nil }
        return utc.dateComponents([.day], from: start, to: end).day
    }
    /// 0 for Monday, as in the availability of a plan.
    static func weekday(_ day: String) -> Int { date(day).map { (utc.component(.weekday, from: $0) + 5) % 7 } ?? 0 }
    static func startOfWeek(_ day: String) -> String { adding(-weekday(day), to: day) }

    /// Local midnight, for formatting.
    static func label(_ day: String, _ style: Date.FormatStyle = .dateTime.day().month()) -> String {
        Format.day(day).map { $0.formatted(style.locale(AppLanguage.current)) } ?? day
    }
}

nonisolated enum ReviewAction: String, Codable, CaseIterable, Sendable {
    case retry, hard, good, easy

    /// Modes that only know right and wrong repeat the last difficulty.
    init(correct: Bool, difficulty: String) {
        self = !correct ? .retry : difficulty == "easy" ? .easy : difficulty == "hard" ? .hard : .good
    }
    var isCorrect: Bool { self != .retry }

    /// Days until the next review after this action.
    func interval(after current: Int) -> Int {
        let current = max(0, current), value = Double(current)
        switch self {
        case .retry: return 1
        case .hard: return current == 0 ? 1 : Self.clamp(max(value + 1, value * 1.25))
        case .good: return current == 0 ? 2 : Self.clamp(max(value + 2, value * 1.8))
        case .easy: return current == 0 ? 4 : Self.clamp(max(value + 3, value * 2.4))
        }
    }
    private static func clamp(_ value: Double) -> Int { min(120, max(1, Int(value.rounded()))) }
}

nonisolated enum CardLevel: String, Codable, Sendable { case new, familiar, mastered }

/// What one device did with a card. Counters only grow, so two devices can be merged with `max`.
nonisolated struct CardCounters: Hashable, Sendable {
    static let limit = 100_000
    var seen = 0, correct = 0, wrong = 0, flips = 0, writes = 0

    init(seen: Int = 0, correct: Int = 0, wrong: Int = 0, flips: Int = 0, writes: Int = 0) {
        self.seen = seen; self.correct = correct; self.wrong = wrong; self.flips = flips; self.writes = writes
    }
    init(_ value: JSONValue) {
        self.init(seen: Self.bounded(value.seen), correct: Self.bounded(value.correct), wrong: Self.bounded(value.wrong),
                  flips: Self.bounded(value.flip_count), writes: Self.bounded(value.write_count))
    }
    static func bounded(_ value: JSONValue, limit: Int = limit) -> Int { min(limit, max(0, value.int)) }

    var json: JSONValue {
        ["seen": JSONValue(seen), "correct": JSONValue(correct), "wrong": JSONValue(wrong), "flip_count": JSONValue(flips), "write_count": JSONValue(writes)]
    }
    var isEmpty: Bool { self == CardCounters() }

    func combined(with other: CardCounters, _ operation: (Int, Int) -> Int) -> CardCounters {
        func value(_ field: KeyPath<CardCounters, Int>) -> Int { min(Self.limit, max(0, operation(self[keyPath: field], other[keyPath: field]))) }
        return CardCounters(seen: value(\.seen), correct: value(\.correct), wrong: value(\.wrong), flips: value(\.flips), writes: value(\.writes))
    }
    static func + (left: CardCounters, right: CardCounters) -> CardCounters { left.combined(with: right, +) }
}

nonisolated enum StudyDevice {
    static let legacy = "legacy"
    static func isValid(_ id: String) -> Bool {
        (1...80).contains(id.utf8.count) && id.utf8.allSatisfy { byte in
            switch byte {
            case UInt8(ascii: "a")...UInt8(ascii: "z"), UInt8(ascii: "A")...UInt8(ascii: "Z"), UInt8(ascii: "0")...UInt8(ascii: "9"), UInt8(ascii: "_"), UInt8(ascii: "-"): true
            default: false
            }
        }
    }
}

/// The stored progress of one card (`fc_3`) or question (`q_3`).
nonisolated struct CardState: Hashable, Sendable {
    /// Totals over all devices.
    var counters = CardCounters()
    var level = CardLevel.new
    var intervalDays = 0
    var maxIntervalDays = 0
    var nextReviewDate = ""
    var lastReviewDate = ""
    var difficulty = "medium"
    var lastAction: ReviewAction?
    var devices: [String: CardCounters] = [:]
    /// The moment of the last rating, in milliseconds since 1970. When devices merge, the newest rating decides when the card comes back.
    var updatedAt = 0.0
    /// When the pack was reset, in milliseconds. Merging keeps only what was learned after the newest reset, so old progress on
    /// another device does not come back.
    var resetAt = 0.0

    init() {}
    /// A card that is new again.
    init(resetAt now: Date) { resetAt = Self.milliseconds(now) }
    init(_ value: JSONValue) {
        counters = CardCounters(value)
        level = CardLevel(rawValue: value.level.string.lowercased()) ?? .new
        intervalDays = CardCounters.bounded(value.interval_days, limit: 3650)
        maxIntervalDays = CardCounters.bounded(value.max_interval_days, limit: 3650)
        // Entries from before max_interval_days existed take it from their interval.
        if maxIntervalDays == 0 { maxIntervalDays = intervalDays }
        nextReviewDate = value.next_review_date.string
        lastReviewDate = value.last_review_date.string
        difficulty = ["easy", "hard"].contains(value.difficulty.string.lowercased()) ? value.difficulty.string.lowercased() : "medium"
        lastAction = ReviewAction(rawValue: value.last_action.string.lowercased())
        devices = value.device_counters.object.filter { StudyDevice.isValid($0.key) }.mapValues(CardCounters.init)
        updatedAt = max(0, value.updated_at.double)
        resetAt = max(0, value.reset_at.double)
    }

    var json: JSONValue {
        var value = counters.json
        value["level"] = .string(level.rawValue)
        value["interval_days"] = JSONValue(intervalDays)
        value["max_interval_days"] = JSONValue(maxIntervalDays)
        value["next_review_date"] = .string(nextReviewDate)
        value["last_review_date"] = .string(lastReviewDate)
        value["difficulty"] = .string(difficulty)
        value["last_action"] = .string(lastAction?.rawValue ?? "")
        value["device_counters"] = .object(devices.mapValues(\.json))
        value["updated_at"] = .number(updatedAt)
        if resetAt > 0 { value["reset_at"] = .number(resetAt) }
        return value
    }

    /// Studied in any way, including only looking at the answer.
    var isEngaged: Bool { !counters.isEmpty || !lastReviewDate.isEmpty || lastAction != nil }
    func isDue(on today: String) -> Bool { nextReviewDate.isEmpty || nextReviewDate <= today }

    // MARK: Changes

    /// Only adds to the counts. `updatedAt` stays, so looking at a card on a device with an old copy cannot undo a newer rating.
    mutating func count(_ change: CardCounters, device: String) {
        add(change, device: device)
        updateLevel()
    }

    func reviewed(_ action: ReviewAction, today: String, device: String, now: Date = .now) -> CardState {
        var next = self
        next.add(CardCounters(seen: 1, correct: action.isCorrect ? 1 : 0, wrong: action.isCorrect ? 0 : 1), device: device)
        next.intervalDays = action.interval(after: intervalDays)
        next.maxIntervalDays = max(maxIntervalDays, next.intervalDays)
        next.lastReviewDate = today
        next.nextReviewDate = action == .retry ? today : StudyDay.adding(next.intervalDays, to: today)
        next.difficulty = action == .hard ? "hard" : action == .easy ? "easy" : "medium"
        next.lastAction = action
        next.updateLevel()
        next.updatedAt = Self.milliseconds(now)
        return next
    }

    private mutating func add(_ change: CardCounters, device: String) {
        var map = normalizedDevices
        let id = StudyDevice.isValid(device) ? device : StudyDevice.legacy
        map[id] = (map[id] ?? CardCounters()) + change
        devices = map
        counters = map.values.reduce(CardCounters(), +)
    }
    private mutating func updateLevel() { level = intervalDays >= 14 ? .mastered : isEngaged ? .familiar : .new }
    private static func milliseconds(_ date: Date) -> Double { (date.timeIntervalSince1970 * 1000).rounded(.down) }

    /// Device counters where totals from before they existed count as one "legacy" device.
    var normalizedDevices: [String: CardCounters] {
        let missing = counters.combined(with: devices.values.reduce(CardCounters(), +), -)
        guard !missing.isEmpty else { return devices }
        return devices.merging([StudyDevice.legacy: missing], uniquingKeysWith: +)
    }

    // MARK: Merging

    static func merge(_ local: CardState?, _ remote: CardState?) -> CardState? {
        guard let local, let remote else { return local ?? remote }
        if local.resetAt != remote.resetAt { return local.resetAt > remote.resetAt ? local : remote }
        let source: CardState = if local.updatedAt != remote.updatedAt { local.updatedAt > remote.updatedAt ? local : remote }
            else if local.lastReviewDate != remote.lastReviewDate { local.lastReviewDate > remote.lastReviewDate ? local : remote }
            else { remote.ranks(above: local) ? remote : local }
        var merged = CardState()
        merged.devices = local.normalizedDevices.merging(remote.normalizedDevices) { $0.combined(with: $1, max) }
        merged.counters = merged.devices.values.reduce(CardCounters(), +)
        merged.counters.seen = max(merged.counters.seen, merged.counters.correct + merged.counters.wrong)
        merged.intervalDays = source.intervalDays
        merged.maxIntervalDays = max(local.maxIntervalDays, remote.maxIntervalDays, source.intervalDays)
        merged.level = source.intervalDays >= 14 ? .mastered : merged.counters.seen + merged.counters.flips + merged.counters.writes > 0 ? .familiar : .new
        merged.nextReviewDate = [source.nextReviewDate, local.nextReviewDate, remote.nextReviewDate].first { !$0.isEmpty } ?? ""
        merged.lastReviewDate = max(local.lastReviewDate, remote.lastReviewDate)
        merged.difficulty = source.difficulty
        merged.lastAction = source.lastAction
        merged.updatedAt = max(local.updatedAt, remote.updatedAt)
        merged.resetAt = local.resetAt
        return merged
    }

    private func ranks(above other: CardState) -> Bool {
        let left = [counters.seen, counters.correct, counters.wrong, intervalDays]
        let right = [other.counters.seen, other.counters.correct, other.counters.wrong, other.intervalDays]
        if left != right { return right.lexicographicallyPrecedes(left) }
        return nextReviewDate > other.nextReviewDate
    }

    static func merge(_ local: [String: CardState], _ remote: [String: CardState]) -> [String: CardState] {
        local.merging(remote) { merge($0, $1) ?? $0 }
    }
    static func map(_ value: JSONValue) -> [String: CardState] { value.object.mapValues(CardState.init) }
    static func json(_ states: [String: CardState]) -> JSONValue { .object(states.mapValues(\.json)) }

    /// Flashcards that were studied before and are due. New cards are never due.
    static func dueCount(_ states: [String: CardState], on today: String) -> Int {
        states.count { $0.key.hasPrefix("fc_") && !$0.value.counters.isEmpty && $0.value.isDue(on: today) }
    }
}

/// The cards that are due in one pack.
nonisolated struct DuePack: Identifiable, Hashable, Sendable {
    nonisolated struct Card: Hashable, Sendable { var id: String; var front = "" }
    var id: String
    var title: String
    var cards: [Card]
    /// How many more are due that a session of today takes. They are not in `cards`.
    var taken = 0
    var count: Int { cards.count }

    /// Puts what was studied on this device over the server's list, which is older. `packs` gives the title and the
    /// number of cards of a pack; progress of cards that are no longer in the pack does not count, as on the server.
    static func merged(_ server: [DuePack], local: [String: [String: CardState]], on today: String, packs: (String) -> (title: String, cards: Int)?) -> [DuePack] {
        var known = Dictionary(server.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        for (id, states) in local {
            guard let pack = packs(id) ?? known[id].map({ ($0.title, Int.max) }) else { continue }
            let fronts = Dictionary((known[id]?.cards ?? []).map { ($0.id, $0.front) }, uniquingKeysWith: { first, _ in first })
            let numbers = states.compactMap { key, state in !state.counters.isEmpty && state.isDue(on: today) && key.hasPrefix("fc_") ? Int(key.dropFirst(3)) : nil }
            let cards = numbers.filter { $0 < pack.cards }.sorted().map { Card(id: "fc_\($0)", front: fronts["fc_\($0)"] ?? "") }
            known[id] = cards.isEmpty ? nil : DuePack(id: id, title: pack.title, cards: cards)
        }
        // The server's order: what is due longest first. New packs follow.
        let order = Dictionary(server.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { first, _ in first })
        return known.values.sorted { (order[$0.id] ?? .max, $0.title, $0.id) < (order[$1.id] ?? .max, $1.title, $1.id) }
    }
}

/// The study streak and the number of answers per day and device.
nonisolated struct StreakData: Hashable, Sendable {
    var lastStudyDate = ""
    var currentStreak = 0
    var dailyDate = ""
    var dailyCount = 0
    var byDevice: [String: [String: Int]] = [:]
    /// When the streak was set back to zero, in milliseconds. A streak from before that does not count any more.
    var resetAt = 0.0

    init() {}
    init(_ value: JSONValue) {
        lastStudyDate = value.last_study_date.string
        currentStreak = CardCounters.bounded(value.current_streak, limit: 36500)
        dailyDate = value.daily_progress_date.string
        dailyCount = CardCounters.bounded(value.daily_progress_count)
        resetAt = max(0, value.reset_at.double)
        for (day, devices) in value.daily_progress_by_device.object where StudyDay.isValid(day) {
            byDevice[day] = devices.object.filter { StudyDevice.isValid($0.key) }.mapValues { CardCounters.bounded($0) }
        }
    }
    var json: JSONValue {
        var value: JSONValue = ["last_study_date": .string(lastStudyDate), "current_streak": JSONValue(currentStreak),
                                "daily_progress_date": .string(dailyDate), "daily_progress_count": JSONValue(dailyCount),
                                "daily_progress_by_device": .object(byDevice.mapValues { .object($0.mapValues { JSONValue($0) }) })]
        if resetAt > 0 { value["reset_at"] = .number(resetAt) }
        return value
    }
    /// Back to zero. The answers per day stay, and the next day of studying is day 1.
    mutating func reset(now: Date = .now) { (lastStudyDate, currentStreak, resetAt) = ("", 0, (now.timeIntervalSince1970 * 1000).rounded(.down)) }

    func count(on day: String) -> Int { normalizedByDevice[day]?.values.reduce(0, +) ?? 0 }
    /// Zero as soon as a complete day was missed.
    func streak(on today: String) -> Int { lastStudyDate == today || lastStudyDate == StudyDay.adding(-1, to: today) ? currentStreak : 0 }

    private var normalizedByDevice: [String: [String: Int]] {
        guard !dailyDate.isEmpty, dailyCount > 0 else { return byDevice }
        let known = byDevice[dailyDate]?.values.reduce(0, +) ?? 0
        guard dailyCount > known else { return byDevice }
        var result = byDevice
        result[dailyDate, default: [:]][StudyDevice.legacy, default: 0] += dailyCount - known
        return result
    }

    /// Moves the streak on to today. A missed day starts it again at 1.
    mutating func recordDay(_ today: String) {
        if lastStudyDate != today {
            currentStreak = lastStudyDate == StudyDay.adding(-1, to: today) ? max(1, currentStreak + 1) : 1
            lastStudyDate = today
        }
        if dailyDate != today {
            dailyDate = today
            dailyCount = 0
        }
    }
    mutating func recordAnswer(on today: String, device: String) {
        recordDay(today)
        byDevice = normalizedByDevice
        byDevice[today, default: [:]][StudyDevice.isValid(device) ? device : StudyDevice.legacy, default: 0] += 1
        dailyCount = byDevice[today]?.values.reduce(0, +) ?? 0
    }

    static func merge(_ local: StreakData, _ remote: StreakData) -> StreakData {
        var merged = StreakData()
        merged.byDevice = local.normalizedByDevice.merging(remote.normalizedByDevice) { $0.merging($1, uniquingKeysWith: max) }
        merged.dailyDate = max(local.dailyDate, remote.dailyDate)
        merged.dailyCount = merged.byDevice[merged.dailyDate]?.values.reduce(0, +) ?? 0
        merged.resetAt = max(local.resetAt, remote.resetAt)
        if local.resetAt != remote.resetAt {
            let newest = local.resetAt > remote.resetAt ? local : remote
            (merged.lastStudyDate, merged.currentStreak) = (newest.lastStudyDate, newest.currentStreak)
            return merged
        }
        merged.lastStudyDate = max(local.lastStudyDate, remote.lastStudyDate)
        merged.currentStreak = local.lastStudyDate > remote.lastStudyDate ? joined(remote, local) : joined(local, remote)
        return merged
    }
    /// Days of studying that touch or overlap are one streak. A device that was behind begins again at 1, while the days before that
    /// were studied on another one. The website only keeps the newest of the two, so the app joins them before it sends its own.
    private static func joined(_ older: StreakData, _ newer: StreakData) -> Int {
        guard older.currentStreak > 0, let days = StudyDay.days(from: older.lastStudyDate, to: newer.lastStudyDate), days <= newer.currentStreak else { return newer.currentStreak }
        return max(newer.currentStreak, older.currentStreak + days)
    }
}

nonisolated enum DailyGoal {
    static let range = 1...500
    static let standard = 20
    static func clamped(_ value: Int, fallback: Int = standard) -> Int { range.contains(value) ? value : fallback }
}

/// How many unmastered cards a day are needed before an exam.
nonisolated enum ExamPace {
    static func dailyTarget(unmastered: Int, examDate: String, today: String) -> (daysLeft: Int, cards: Int)? {
        guard let days = StudyDay.days(from: today, to: examDate), days >= 0 else { return nil }
        return (days, days == 0 ? unmastered : Int((Double(unmastered) / Double(days)).rounded(.up)))
    }
}
