import SwiftUI

/// Keeps the screen on while at least one part of the app needs it.
enum ScreenAwake {
    private static var reasons: Set<String> = []
    static func set(_ reason: String, _ isOn: Bool) {
        if isOn { reasons.insert(reason) } else { reasons.remove(reason) }
        #if os(iOS)
        UIApplication.shared.isIdleTimerDisabled = !reasons.isEmpty
        #else
        // A Mac that sleeps would also stop a recording.
        if reasons.isEmpty { activity.map(ProcessInfo.processInfo.endActivity); activity = nil } else if activity == nil {
            activity = ProcessInfo.processInfo.beginActivity(options: [.userInitiated, .idleDisplaySleepDisabled, .idleSystemSleepDisabled], reason: reason)
        }
        #endif
    }
    #if os(macOS)
    private static var activity: NSObjectProtocol?
    #endif
    static func isOn(for reason: String) -> Bool { reasons.contains(reason) }

    // MARK: Reading

    /// Long enough for a full page of text. After that nobody is reading any more.
    static var readingTime = 300.0
    private static var readers = 0
    private static var sleep: Task<Void, Never>?
    private static let touches = TouchObserver()

    static func beginReading() {
        readers += 1
        touches.follow { touched() }
        touched()
    }
    static func endReading() {
        readers = max(0, readers - 1)
        guard readers == 0 else { return }
        touches.stop()
        sleep?.cancel()
        set("reading", false)
    }
    private static func touched() {
        set("reading", true)
        sleep?.cancel()
        sleep = Task {
            try? await Task.sleep(for: .seconds(readingTime))
            if !Task.isCancelled { set("reading", false) }
        }
    }
}

#if os(macOS)
/// Sees that somebody scrolls, clicks or types in this app, without taking part in it.
private final class TouchObserver {
    private var monitor: Any?
    func follow(_ onTouch: @escaping () -> Void) {
        guard monitor == nil else { return }
        monitor = NSEvent.addLocalMonitorForEvents(matching: [.scrollWheel, .leftMouseDown, .keyDown]) { event in onTouch(); return event }
    }
    func stop() { monitor.map(NSEvent.removeMonitor); monitor = nil }
}
#else
/// Sees every touch on the screen without taking part in it, so scrolling and selecting text work as always.
private final class TouchObserver: UIGestureRecognizer, UIGestureRecognizerDelegate {
    private var onTouch: () -> Void = {}

    func follow(_ onTouch: @escaping () -> Void) {
        self.onTouch = onTouch
        guard view == nil, let window = UIApplication.shared.connectedScenes.compactMap({ scene in (scene as? UIWindowScene).flatMap { $0.keyWindow ?? $0.windows.first } }).first else { return }
        (cancelsTouchesInView, delaysTouchesBegan, delaysTouchesEnded) = (false, false, false)
        delegate = self
        window.addGestureRecognizer(self)
    }
    func stop() { view?.removeGestureRecognizer(self) }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) { onTouch(); state = .failed }
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
}
#endif

private struct ReadingModifier: ViewModifier {
    var isReading: Bool
    @State private var counts = false
    func body(content: Content) -> some View {
        content
            .onAppear { update(isReading) }
            .onChange(of: isReading) { _, reads in update(reads) }
            .onDisappear { update(false) }
    }
    private func update(_ reads: Bool) {
        guard reads != counts else { return }
        counts = reads
        reads ? ScreenAwake.beginReading() : ScreenAwake.endReading()
    }
}

extension View {
    /// The screen stays on while this text is open, until nobody has touched it for five minutes.
    func staysOnWhileReading(_ isReading: Bool = true) -> some View { modifier(ReadingModifier(isReading: isReading)) }
}
