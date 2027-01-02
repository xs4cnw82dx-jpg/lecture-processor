import Foundation
import UserNotifications

/// Optional notifications before planned sessions, scheduled on this device only.
enum StudyReminders {
    static let choices = [0, 10, 30, 60, 1440]
    private static let prefix = "plan-session-"
    /// iOS keeps at most 64 waiting notifications for an app.
    private static let limit = 36

    private static var key: String { "studyReminderMinutes-" + StudyProgressStore.shared.uid }
    /// Minutes before the start, or nil when reminders are off.
    static var minutes: Int? { UserDefaults.standard.object(forKey: key) as? Int }

    /// Asks for permission when needed, so only call it when the user turns reminders on. Returns false when notifications are not allowed.
    static func turnOn(minutes: Int) async -> Bool {
        #if DEBUG
        // An unanswered prompt would cover every app on a shared simulator.
        if UserDefaults.standard.bool(forKey: "LPAutoSignIn") { return false }
        #endif
        let allowed = await Platform.askForNotifications()
        guard allowed else { return false }
        UserDefaults.standard.set(minutes, forKey: key)
        update(PlanStore.shared.sessions, timeZone: PlanStore.shared.timeZone)
        return true
    }
    /// Only looks; it never asks.
    static func isBlocked() async -> Bool { await UNUserNotificationCenter.current().notificationSettings().authorizationStatus == .denied }
    static func turnOff() {
        UserDefaults.standard.removeObject(forKey: key)
        cancelAll()
    }

    private static var work: Task<Void, Never>?

    /// Replaces all waiting reminders by those for the current plan.
    static func update(_ sessions: [PlanSession], timeZone: TimeZone) {
        var requests: [(moment: Date, request: UNNotificationRequest)] = []
        if let minutes {
            for session in sessions where session.status == .planned {
                guard let start = session.start(timeZone: timeZone) else { continue }
                let moment = start.addingTimeInterval(-60 * Double(minutes))
                if moment > .now { requests.append((moment, request(session, start: start, moment: moment, minutes: minutes))) }
            }
        }
        let next = requests.sorted { $0.moment < $1.moment }.prefix(limit).map(\.request)
        let previous = work
        previous?.cancel()
        work = Task {
            await previous?.value
            let center = UNUserNotificationCenter.current()
            let waiting = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(prefix) }
            guard !Task.isCancelled else { return }
            center.removePendingNotificationRequests(withIdentifiers: waiting)
            for request in next where !Task.isCancelled { try? await center.add(request) }
        }
    }

    private static func request(_ session: PlanSession, start: Date, moment: Date, minutes: Int) -> UNNotificationRequest {
        let content = UNMutableNotificationContent()
        content.title = session.title
        let time = start.formatted(.dateTime.hour().minute().locale(AppLanguage.current))
        content.body = minutes == 0 ? loc("Your study session starts now.") : minutes >= 1440 ? loc("Your study session starts tomorrow at \(time).") : loc("Your study session starts at \(time).")
        content.sound = .default
        content.userInfo = ["tab": "plan"]
        let parts = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: moment)
        return UNNotificationRequest(identifier: prefix + session.id, content: content, trigger: UNCalendarNotificationTrigger(dateMatching: parts, repeats: false))
    }
    static func cancelAll() { update([], timeZone: .current) }
}
