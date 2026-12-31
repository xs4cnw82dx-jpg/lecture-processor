import UIKit

/// The short time that iOS gives to finish something after the user leaves. An app that still holds on to it when that time is
/// over is stopped, and then everything in memory is gone. So this always lets go by itself.
final class BackgroundTime {
    private var id = UIBackgroundTaskIdentifier.invalid

    init(_ name: String) {
        id = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in MainActor.assumeIsolated { self?.end() } }
    }
    func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}
