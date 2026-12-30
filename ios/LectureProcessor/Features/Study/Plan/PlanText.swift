import SwiftUI

/// Dates, times and colours in the plan.
enum PlanText {
    static func day(_ day: String, today: String) -> String {
        switch StudyDay.days(from: today, to: day) {
        case 0: loc("Today")
        case 1: loc("Tomorrow")
        case -1: loc("Yesterday")
        default: StudyDay.label(day, .dateTime.weekday(.abbreviated).day().month(.abbreviated))
        }
    }
    static func countdown(_ day: String, today: String) -> String {
        guard let days = StudyDay.days(from: today, to: day) else { return "" }
        return days < 0 ? loc("Deadline passed") : days == 0 ? loc("Today") : days == 1 ? loc("1 day left") : loc("\(days) days left")
    }
    static func icon(mode: String) -> String {
        switch mode {
        case "interview": "person.2.wave.2"
        case "slides-only": "doc.richtext"
        case "lecture-notes": "waveform"
        case "voice-note": "mic"
        default: "text.book.closed"
        }
    }

    // Times are stored as "HH:mm" in the time zone of the plan, so they are edited without converting.
    static func date(time: String) -> Date {
        let parts = time.split(separator: ":").compactMap { Int($0) }
        return Calendar.current.date(bySettingHour: parts.first ?? 17, minute: parts.count > 1 ? parts[1] : 0, second: 0, of: .now) ?? .now
    }
    static func time(_ date: Date) -> String {
        let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
    }
    static func minutes(_ time: String) -> Int {
        let parts = time.split(separator: ":").compactMap { Int($0) }
        return parts.count == 2 ? parts[0] * 60 + parts[1] : 0
    }
    /// The end of a session, or nil when it passes midnight.
    static func end(of time: String, after duration: Int) -> String? {
        let end = minutes(time) + duration
        return end < 1440 ? String(format: "%02d:%02d", end / 60, end % 60) : nil
    }

    /// The website's pack colours. A pack keeps its colour as long as the plan holds the same packs.
    private static let colors: [Color] = [
        Color(light: 0x2558D9, dark: 0x9BBCFF), Color(light: 0xA83C67, dark: 0xF0A3C2), Color(light: 0x177C70, dark: 0x7AD6C8), Color(light: 0x985A18, dark: 0xF0BE82),
        Color(light: 0x7951B5, dark: 0xC9B0F2), Color(light: 0x167994, dark: 0x82CFE6), Color(light: 0xA44936, dark: 0xF2AC9C), Color(light: 0x507B23, dark: 0xB4DB88),
        Color(light: 0x405B8C, dark: 0xAABFE6), Color(light: 0xA6538F, dark: 0xE9AED8), Color(light: 0x687425, dark: 0xD2DB90), Color(light: 0x756159, dark: 0xD9C3BA),
    ]
    static func colorIndexes(_ ids: Set<String>) -> [String: Int] {
        var result: [String: Int] = [:], used = Set<Int>()
        for id in ids.sorted() where !id.isEmpty {
            let hash = id.unicodeScalars.reduce(UInt32(0)) { $0 &* 31 &+ $1.value }
            let first = Int(hash % 12)
            let index = (0..<12).map { (first + $0) % 12 }.first { !used.contains($0) } ?? first
            result[id] = index
            used.insert(index)
        }
        return result
    }
    static func color(_ index: Int?) -> Color { index.map { colors[$0 % colors.count] } ?? .line }
}
