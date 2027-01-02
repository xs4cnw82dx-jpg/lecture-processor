import Foundation
import SwiftUI

/// How urgent a task is, with the colours of its flag and circle.
nonisolated enum PlannerPriority: Int, Codable, CaseIterable, Identifiable, Hashable, Sendable {
    case high = 1, medium, low, none
    var id: Int { rawValue }
    var name: String {
        switch self {
        case .high: loc("Priority 1")
        case .medium: loc("Priority 2")
        case .low: loc("Priority 3")
        case .none: loc("No priority")
        }
    }
    var color: Color {
        switch self {
        case .high: Color(light: 0xD1453B, dark: 0xFF7066)
        case .medium: Color(light: 0xB86A00, dark: 0xFF9A14)
        case .low: Color(light: 0x246FE0, dark: 0x6EA0FF)
        case .none: .muted
        }
    }
    /// Reminders knows 1 to 4 as high, 5 as medium and 6 to 9 as low.
    init(reminder value: Int) { self = value == 0 ? .none : value < 5 ? .high : value == 5 ? .medium : .low }
    var reminderValue: Int { [.high: 1, .medium: 5, .low: 9, .none: 0][self] ?? 0 }
}

nonisolated struct PlannerRepeat: Codable, Hashable, Sendable {
    enum Frequency: String, Codable, CaseIterable, Identifiable, Sendable { case daily, weekdays, weekly, monthly, yearly; var id: Self { self } }
    var frequency: Frequency
    var interval = 1
    /// More than one weekday for a weekly rule, 1 is Monday. Empty follows the day of the start.
    var days: [Int] = []
    /// The day of a monthly rule. Nil follows the day of the start. It is set when a task was put off for once.
    var monthDay: Int?

    /// "Mon, Wed".
    private var dayNames: String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = AppLanguage.current
        return days.map { calendar.shortStandaloneWeekdaySymbols[$0 % 7] }.joined(separator: ", ")
    }
    var name: String {
        if frequency == .weekly, !days.isEmpty { return interval == 1 ? loc("Every \(dayNames)") : loc("Every \(interval) weeks: \(dayNames)") }
        return switch frequency {
        case .daily: interval == 1 ? loc("Every day") : loc("Every \(interval) days")
        case .weekdays: loc("Every weekday")
        case .weekly: interval == 1 ? loc("Every week") : loc("Every \(interval) weeks")
        case .monthly: monthDay.map { interval == 1 ? loc("Every month on day \($0)") : loc("Every \(interval) months on day \($0)") } ?? (interval == 1 ? loc("Every month") : loc("Every \(interval) months"))
        case .yearly: interval == 1 ? loc("Every year") : loc("Every \(interval) years")
        }
    }
}

nonisolated struct PlannerPlace: Codable, Hashable, Sendable {
    var name: String
    var latitude: Double?
    var longitude: Double?
}

/// Minutes before the start.
nonisolated struct PlannerAlert: RawRepresentable, Codable, Hashable, CaseIterable, Identifiable, Sendable {
    /// Minutes before the start. -1 is no notification, which only the settings use.
    var rawValue: Int
    init(rawValue: Int) { self.rawValue = rawValue }
    static let none = Self(rawValue: -1), atTime = Self(rawValue: 0), five = Self(rawValue: 5), quarter = Self(rawValue: 15), half = Self(rawValue: 30), hour = Self(rawValue: 60), day = Self(rawValue: 1440)
    /// What can be chosen. Another number can be said.
    static let allCases = [none, atTime, five, Self(rawValue: 10), quarter, half, hour, Self(rawValue: 120), day, Self(rawValue: 2880), Self(rawValue: 10_080)]
    var id: Int { rawValue }

    private var amount: String {
        switch rawValue {
        case 60: loc("1 hour")
        case 1440: loc("1 day")
        case 10_080: loc("1 week")
        case let value where value > 0 && value % 10_080 == 0: loc("\(value / 10_080) weeks")
        case let value where value > 0 && value % 1440 == 0: loc("\(value / 1440) days")
        case let value where value > 0 && value % 60 == 0: loc("\(value / 60) hours")
        default: loc("\(rawValue) min")
        }
    }
    var name: String { rawValue < 0 ? loc("None") : rawValue == 0 ? loc("At the time") : loc("\(amount) before") }

    /// The earliest first, without doubles. More than five is never useful.
    static func sorted(_ alerts: [PlannerAlert]) -> [PlannerAlert] { Array(Set(alerts.filter { $0.rawValue >= 0 }).sorted { $0.rawValue > $1.rawValue }.prefix(5)) }
    /// "1 day, 1 hour before".
    static func names(_ alerts: [PlannerAlert], isShort: Bool = false) -> String {
        if isShort, alerts.count > 1 { return alerts.map { $0 == .atTime ? loc("At the time").lowercased() : $0.amount }.joined(separator: ", ") }
        let early = alerts.filter { $0.rawValue > 0 }.map(\.amount).joined(separator: ", ")
        return alerts.isEmpty ? loc("None") : early.isEmpty ? loc("At the time") : loc("\(early) before") + (alerts.contains(.atTime) ? ", " + loc("At the time").lowercased() : "")
    }
}

/// A list in Reminders or a calendar in Calendar.
nonisolated struct PlannerList: Identifiable, Hashable, Sendable {
    var id: String
    var name: String
    var account: String
    var hex: UInt32
    var isWritable: Bool
    var color: Color { Color(light: hex, dark: hex) }
}

/// A task from Reminders or an appointment from Calendar.
nonisolated struct PlannerItem: Identifiable, Hashable, Sendable {
    enum Kind: String, Codable, Sendable { case task, event }
    /// Unique for every occurrence of a repeating appointment.
    var id: String
    /// The identifier that EventKit uses.
    var sourceID: String
    var kind: Kind
    var title: String
    var notes = ""
    var start: Date?
    var end: Date?
    var hasTime = false
    var isDone = false
    var doneAt: Date?
    var priority = PlannerPriority.none
    var list: PlannerList
    /// "gym-" or "run-" with an id, for a planned workout or run; see `TrainingCalendar`.
    var training: String?
    var place = ""
    var latitude: Double?
    var longitude: Double?
    var repeats: PlannerRepeat?
    /// Repeats in a way that this app cannot show, such as "the first Monday". It is kept as it is.
    var hasOtherRepeat = false
    /// The earliest first.
    var alerts: [PlannerAlert] = []

    var isRepeating: Bool { repeats != nil || hasOtherRepeat }

    func isOverdue(at now: Date, calendar: Calendar = .current) -> Bool {
        guard kind == .task, !isDone, let start else { return false }
        return hasTime ? start < now && !calendar.isDate(start, inSameDayAs: now) : start < calendar.startOfDay(for: now)
    }
    func isOn(_ day: Date, calendar: Calendar = .current) -> Bool {
        guard let start else { return false }
        let from = calendar.startOfDay(for: day), to = calendar.date(byAdding: .day, value: 1, to: from) ?? from
        guard kind == .event, let end, end > start else { return start >= from && start < to }
        return start < to && end > from
    }
    /// All-day items first, then by time; tasks without a time close the day.
    static func order(_ a: PlannerItem, _ b: PlannerItem) -> Bool {
        func rank(_ item: PlannerItem) -> Int { item.hasTime ? 1 : item.kind == .event ? 0 : 2 }
        if rank(a) != rank(b) { return rank(a) < rank(b) }
        if a.hasTime, let first = a.start, let second = b.start, first != second { return first < second }
        if a.priority != b.priority { return a.priority.rawValue < b.priority.rawValue }
        return a.title.localizedStandardCompare(b.title) == .orderedAscending
    }
}

/// Something to add or change, before it is saved.
nonisolated struct PlannerDraft: Identifiable, Hashable, Sendable {
    var id = UUID()
    var kind = PlannerItem.Kind.task
    var title = ""
    var notes = ""
    /// The day, with the time when `hasTime` is set.
    var start: Date?
    var end: Date?
    var hasTime = false
    var place: PlannerPlace?
    var priority = PlannerPriority.none
    /// A list for tasks, a calendar for appointments. Nil takes the chosen default.
    var listID: String?
    /// A list that was named in words, until it is matched.
    var listName: String?
    var repeats: PlannerRepeat?
    /// Nil takes the usual notification from the settings, an empty list gives none.
    var alerts: [PlannerAlert]?
    /// What was said or typed.
    var source = ""
    /// The item that is being changed.
    var original: PlannerItem?
    /// Which planned workout or run it is, so that it stays one when it is made again.
    var training: String?

    init(kind: PlannerItem.Kind = .task, title: String = "", start: Date? = nil, hasTime: Bool = false) {
        self.kind = kind
        self.title = title
        self.start = start
        self.hasTime = hasTime
    }
    init(_ item: PlannerItem) {
        kind = item.kind
        title = item.title
        notes = item.notes
        start = item.start
        end = item.end
        hasTime = item.hasTime
        place = item.place.isEmpty ? nil : PlannerPlace(name: item.place, latitude: item.latitude, longitude: item.longitude)
        priority = item.priority
        listID = item.list.id
        repeats = item.repeats
        alerts = item.alerts
        original = item
        training = item.training
    }

    /// A task becomes an appointment and the other way around. What was named as list or calendar no longer fits.
    func switched(now: Date = .now) -> PlannerDraft {
        var draft = self
        draft.kind = kind == .task ? .event : .task
        (draft.listID, draft.listName) = (nil, nil)
        // What was chosen or said stays. The usual one differs between the two.
        if let original {
            // Back to what it was: then it also stays in its own list.
            if original.kind == draft.kind { (draft.listID, draft.alerts) = (original.list.id, original.alerts) } else { draft.alerts = nil }
        }
        if draft.kind == .event {
            if draft.start == nil { draft.start = Calendar.current.startOfDay(for: now) }
            // The first day of an appointment is one of its days.
            draft.repeats?.monthDay = nil
            if draft.repeats?.days.count == 1 { draft.repeats?.days = [] }
        }
        draft.keepsOneDay()
        return draft
    }
    /// The other kind, chosen by hand. An appointment without a day begins at the next full hour.
    func chosen(_ kind: PlannerItem.Kind, now: Date = .now) -> PlannerDraft {
        guard kind != self.kind else { return self }
        var draft = switched(now: now)
        if kind == .event, start == nil { draft.move(to: Calendar.current.dateInterval(of: .hour, for: now)?.end ?? now, hasTime: true) }
        return draft
    }
    /// Only an appointment can take several whole days. A task is due on the last one, and what repeats would run into itself.
    mutating func keepsOneDay() {
        guard !hasTime, let last = end else { return }
        if kind == .task { (start, end) = (last, nil) } else if repeats != nil { end = nil }
    }

    /// Minutes, for an appointment with a time.
    var minutes: Int {
        get { hasTime ? end.flatMap { end in start.map { max(5, Int(end.timeIntervalSince($0) / 60)) } } ?? 60 : 0 }
        set { if let start { end = start.addingTimeInterval(Double(newValue) * 60) } }
    }
    /// Keeps the length when the start moves.
    mutating func move(to date: Date?, hasTime: Bool) {
        let calendar = Calendar.current, isLong = self.hasTime && hasTime
        let length = isLong ? end.flatMap { end in start.map { end.timeIntervalSince($0) } } : nil
        // A holiday of five days stays five days.
        let days = self.hasTime || hasTime ? 0 : end.flatMap { end in start.map { calendar.dateComponents([.day], from: $0, to: end).day ?? 0 } } ?? 0
        start = date.map { hasTime ? $0 : calendar.startOfDay(for: $0) }
        self.hasTime = hasTime && date != nil
        end = length.flatMap { length in start?.addingTimeInterval(length) } ?? (days > 0 ? start.flatMap { calendar.date(byAdding: .day, value: days, to: $0) } : nil)
        if date == nil { repeats = nil; if kind == .event { kind = .task } }
    }
    mutating func setDay(_ day: Date) {
        let calendar = Calendar.current
        guard hasTime, let start else { return move(to: day, hasTime: false) }
        let clock = calendar.dateComponents([.hour, .minute], from: start)
        move(to: calendar.date(bySettingHour: clock.hour ?? 9, minute: clock.minute ?? 0, second: 0, of: day), hasTime: true)
    }
}

/// Dates as people say them.
nonisolated enum PlannerText {
    static func day(_ date: Date, now: Date = .now) -> String {
        let calendar = Calendar.current
        if calendar.isDate(date, inSameDayAs: now) { return loc("Today") }
        let distance = calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: date)).day ?? 0
        if distance == 1 { return loc("Tomorrow") }
        if distance == -1 { return loc("Yesterday") }
        if (2...6).contains(distance) { return date.formatted(.dateTime.weekday(.wide).locale(AppLanguage.current)).capitalizedFirst }
        let isThisYear = calendar.isDate(date, equalTo: now, toGranularity: .year)
        return isThisYear ? date.formatted(.dateTime.day().month(.abbreviated).locale(AppLanguage.current)) : date.formatted(.dateTime.day().month(.abbreviated).year().locale(AppLanguage.current))
    }
    static func time(_ date: Date) -> String { date.formatted(.dateTime.hour(.twoDigits(amPM: .abbreviated)).minute(.twoDigits).locale(AppLanguage.current)) }
    static func times(_ start: Date, _ end: Date?) -> String { days(start, end) ?? end.map { $0 > start ? "\(time(start))–\(time($0))" : time(start) } ?? time(start) }
    /// "fri 18:00 – sun 12:00", for a festival: with only the clock nobody sees on which day it ends.
    private static func days(_ start: Date, _ end: Date?, withDate: Bool = false) -> String? {
        guard let end, end.timeIntervalSince(start) >= 86_400 else { return nil }
        let day = Date.FormatStyle.dateTime.weekday(.abbreviated).locale(AppLanguage.current), style = withDate || nights(start, end) > 6 ? day.day().month(.abbreviated) : day
        return "\(start.formatted(style)) \(time(start)) – \(end.formatted(style)) \(time(end))"
    }
    static func when(_ start: Date?, _ end: Date?, hasTime: Bool, now: Date = .now) -> String {
        guard let start else { return loc("No date") }
        if let days = hasTime ? days(start, end, withDate: true) : period(start, end, now: now) { return days }
        return hasTime ? "\(day(start, now: now)) \(times(start, end))" : day(start, now: now)
    }
    /// Nights between the first and the last day, 0 for one day.
    static func nights(_ start: Date?, _ end: Date?) -> Int {
        guard let start, let end else { return 0 }
        return max(0, Calendar.current.dateComponents([.day], from: Calendar.current.startOfDay(for: start), to: Calendar.current.startOfDay(for: end)).day ?? 0)
    }
    /// "Mon 4 – Fri 8 Jan · 5 days", for something that takes more than one whole day.
    static func period(_ start: Date, _ end: Date?, now: Date = .now) -> String? {
        let calendar = Calendar.current
        let nights = nights(start, end)
        guard let end, nights > 0 else { return nil }
        // Far away the year says more than the weekday.
        let isFar = abs(calendar.dateComponents([.day], from: now, to: end).day ?? 0) > 300
        let day = Date.FormatStyle.dateTime.weekday(.abbreviated).day().locale(AppLanguage.current), full = isFar ? day.month(.abbreviated).year() : day.month(.abbreviated)
        let first = start.formatted(calendar.isDate(start, equalTo: end, toGranularity: .month) ? day : full)
        return "\(first) – \(end.formatted(full)) · " + loc("\(nights + 1) days")
    }
    /// The same text inside a sentence: "tomorrow 14:00", but "Monday 16:00", which Dutch writes as "maandag 16:00".
    static func inSentence(_ text: String, locale: Locale = AppLanguage.current) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = locale
        return calendar.shortWeekdaySymbols.contains { text.hasPrefix($0) } ? text : text.lowercasedFirst
    }
    static func minutes(_ minutes: Int) -> String { minutes < 60 ? loc("\(minutes) min") : minutes % 60 == 0 ? loc("\(minutes / 60) h") : loc("\(minutes / 60) h \(minutes % 60) min") }
    /// Late is red, today green, tomorrow orange, this week violet.
    static func color(_ date: Date, hasTime: Bool, now: Date = .now) -> Color {
        let calendar = Calendar.current
        let distance = calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: date)).day ?? 0
        return switch distance {
        case ..<0: Color(light: 0xD1453B, dark: 0xFF7066)
        case 0: Color(light: 0x05752A, dark: 0x5BC97A)
        case 1: Color(light: 0xAD5C00, dark: 0xFF9A14)
        case 2...6: Color(light: 0x692EC2, dark: 0xB99BFF)
        default: .muted
        }
    }
}

nonisolated extension String {
    var capitalizedFirst: String { prefix(1).uppercased() + dropFirst() }
}
