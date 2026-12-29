import EventKit
import Foundation

/// Adds one item to Apple Reminders or Calendar, after the user confirmed it.
enum AppleCalendar {
    enum Destination: String, Codable, CaseIterable, Identifiable {
        case reminders, calendar
        var id: Self { self }
        var name: String { self == .reminders ? loc("Reminders") : loc("Calendar") }
    }
    /// Minutes before the start.
    enum Alert: Int, CaseIterable, Identifiable {
        case none = -1, atTime = 0, quarter = 15, hour = 60, day = 1440
        var id: Int { rawValue }
        var name: String {
            switch self {
            case .none: loc("None")
            case .atTime: loc("At the time")
            case .quarter: loc("15 minutes before")
            case .hour: loc("1 hour before")
            case .day: loc("1 day before")
            }
        }
    }
    struct Item {
        var title: String
        var start: Date
        var end: Date?
        var hasTime: Bool
        var isWeekly: Bool
        var alert: Alert
        var notes: String
        var url: URL?
    }

    private static let store = EKEventStore()

    static func add(_ item: Item, to destination: Destination) async throws {
        switch destination {
        case .reminders: try await addReminder(item)
        case .calendar: try await addEvent(item)
        }
    }

    private static func addReminder(_ item: Item) async throws {
        guard (try? await store.requestFullAccessToReminders()) == true else {
            throw APIError(code: "access", message: loc("Allow access to Reminders in Settings to add this."))
        }
        guard let list = store.defaultCalendarForNewReminders() else { throw APIError(message: loc("There is no list in Reminders yet. Open Reminders and make one first.")) }
        let reminder = EKReminder(eventStore: store)
        reminder.calendar = list
        reminder.title = item.title
        reminder.notes = item.notes
        reminder.url = item.url
        let parts: Set<Calendar.Component> = item.hasTime ? [.calendar, .timeZone, .year, .month, .day, .hour, .minute] : [.calendar, .year, .month, .day]
        reminder.dueDateComponents = Calendar.current.dateComponents(parts, from: item.start)
        if let date = alertDate(item) { reminder.addAlarm(EKAlarm(absoluteDate: date)) }
        if item.isWeekly { reminder.addRecurrenceRule(EKRecurrenceRule(recurrenceWith: .weekly, interval: 1, end: nil)) }
        try store.save(reminder, commit: true)
    }

    private static func addEvent(_ item: Item) async throws {
        // Write-only: the app can add an event but never read the calendar.
        guard (try? await store.requestWriteOnlyAccessToEvents()) == true else {
            throw APIError(code: "access", message: loc("Allow access to Calendars in Settings to add this."))
        }
        guard let calendar = store.defaultCalendarForNewEvents else { throw APIError(message: loc("There is no calendar to add this to. Open Calendar and make one first.")) }
        let event = EKEvent(eventStore: store)
        event.calendar = calendar
        event.title = item.title
        event.notes = item.notes
        event.url = item.url
        event.isAllDay = !item.hasTime
        event.startDate = item.start
        event.endDate = item.hasTime ? item.end ?? item.start.addingTimeInterval(3600) : item.start
        if let date = alertDate(item) { event.addAlarm(EKAlarm(relativeOffset: date.timeIntervalSince(item.start))) }
        if item.isWeekly { event.addRecurrenceRule(EKRecurrenceRule(recurrenceWith: .weekly, interval: 1, end: nil)) }
        try store.save(event, span: .futureEvents)
    }

    /// An item for a whole day warns at nine in the morning.
    static func alertDate(_ item: Item) -> Date? {
        guard item.alert != .none else { return nil }
        if item.hasTime { return item.start.addingTimeInterval(-Double(item.alert.rawValue) * 60) }
        let morning = Calendar.current.date(bySettingHour: 9, minute: 0, second: 0, of: item.start) ?? item.start
        return item.alert == .day ? morning.addingTimeInterval(-86_400) : morning
    }
}
