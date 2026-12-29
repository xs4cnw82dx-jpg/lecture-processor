import SwiftUI

nonisolated enum FocusText {
    /// 60:00, or 1:05:09 from one hour on the stopwatch.
    static func clock(_ seconds: Double, hours: Bool) -> String {
        let total = max(0, Int(seconds))
        return hours && total >= 3600 ? String(format: "%d:%02d:%02d", total / 3600, total / 60 % 60, total % 60) : String(format: "%02d:%02d", total / 60, total % 60)
    }
    /// "1 hr 20 min" in the language of the app.
    static func duration(_ seconds: Double) -> String {
        let minutes = Int((seconds / 60).rounded())
        return Duration.seconds(minutes * 60).formatted(.units(allowed: [.hours, .minutes], width: .abbreviated).locale(AppLanguage.current))
    }
    static func short(_ seconds: Double) -> String {
        Duration.seconds(Int((seconds / 60).rounded()) * 60).formatted(.units(allowed: [.hours, .minutes], width: .narrow).locale(AppLanguage.current))
    }
    static func name(_ label: FocusLabel) -> String { label.name.isEmpty ? loc("Focus") : label.name }
    static func phase(_ phase: FocusPhase) -> String {
        switch phase {
        case .focus: loc("Focus")
        case .shortBreak: loc("Short break")
        case .longBreak: loc("Long break")
        }
    }
    static func spoken(_ seconds: Double) -> String {
        Duration.seconds(Int(max(0, seconds))).formatted(.units(allowed: [.hours, .minutes, .seconds], width: .wide).locale(AppLanguage.current))
    }
}

/// Label colours that stay readable on both backgrounds and next to each other in a chart.
enum FocusPalette {
    static let colors: [Color] = [
        Color(light: 0x2558D9, dark: 0x7FA6FF), Color(light: 0x0F8A72, dark: 0x4CCBB0), Color(light: 0xC2571A, dark: 0xF29A5C), Color(light: 0x8A3FB5, dark: 0xC594EE),
        Color(light: 0xB8335C, dark: 0xF286A6), Color(light: 0x8A6A00, dark: 0xE0BD4A), Color(light: 0x2B7C9E, dark: 0x6CC3E6), Color(light: 0x5C6B80, dark: 0xA5B3C7),
    ]
    static func color(_ label: FocusLabel) -> Color { colors[((label.color % colors.count) + colors.count) % colors.count] }
}
