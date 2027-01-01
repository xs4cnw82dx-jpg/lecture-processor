import SwiftUI

/// The short time that iOS gives to finish something after the user leaves. An app that still holds on to it when that time is
/// over is stopped, and then everything in memory is gone. So this always lets go by itself.
/// A Mac app keeps running, but macOS may slow it down or quit it without a warning. This asks it to wait.
final class BackgroundTime {
    #if os(iOS)
    private var id = UIBackgroundTaskIdentifier.invalid

    init(_ name: String) {
        id = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in MainActor.assumeIsolated { self?.end() } }
    }
    func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
    #else
    private var activity: NSObjectProtocol?

    init(_ name: String) {
        activity = ProcessInfo.processInfo.beginActivity(options: [.userInitiatedAllowingIdleSystemSleep, .suddenTerminationDisabled, .automaticTerminationDisabled], reason: name)
    }
    func end() {
        activity.map(ProcessInfo.processInfo.endActivity)
        activity = nil
    }
    deinit { activity.map(ProcessInfo.processInfo.endActivity) }
    #endif
}
