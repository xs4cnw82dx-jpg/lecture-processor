import UIKit

/// Keeps the screen on while at least one part of the app needs it.
enum ScreenAwake {
    private static var reasons: Set<String> = []
    static func set(_ reason: String, _ isOn: Bool) {
        if isOn { reasons.insert(reason) } else { reasons.remove(reason) }
        UIApplication.shared.isIdleTimerDisabled = !reasons.isEmpty
    }
}
