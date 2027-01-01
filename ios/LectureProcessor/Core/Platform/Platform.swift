import SwiftUI
import UserNotifications
#if os(macOS)
import AppKit
typealias PlatformColor = NSColor
typealias PlatformFont = NSFont
typealias PlatformImage = NSImage
#else
import UIKit
typealias PlatformColor = UIColor
typealias PlatformFont = UIFont
typealias PlatformImage = UIImage
#endif

/// What the iPhone and the Mac do in a different way, under one name. Shared code uses this instead of UIKit or AppKit.
enum Platform {
    #if os(macOS)
    nonisolated static let isMac = true
    /// The app is in front and somebody can look at it.
    static var isActive: Bool { NSApplication.shared.isActive }
    /// A Mac app keeps working behind other windows.
    static let isInBackground = false

    static let didBecomeActive = NSApplication.didBecomeActiveNotification
    static let willResignActive = NSApplication.willResignActiveNotification
    /// The moment to send and save what is waiting.
    static let didEnterBackground = NSApplication.didResignActiveNotification
    static let willEnterForeground = NSApplication.didBecomeActiveNotification
    static let willQuit = NSApplication.willTerminateNotification
    /// Midnight, and another time zone.
    static let dayChanged = Notification.Name.NSCalendarDayChanged

    static func copy(_ text: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
    }
    /// As text, which every other app can paste.
    static func copy(_ link: URL) { copy(link.absoluteString) }
    @discardableResult
    static func open(_ url: URL) async -> Bool { NSWorkspace.shared.open(url) }
    /// Where access to the microphone, calendars and reminders is given.
    static let settings = URL(string: "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension")
    /// A sheet or dialog is open, so another one has to wait.
    static var isCovered: Bool { NSApplication.shared.windows.contains { $0.attachedSheet != nil } || NSApplication.shared.modalWindow != nil }
    #else
    nonisolated static let isMac = false
    static var isActive: Bool { UIApplication.shared.applicationState == .active }
    static var isInBackground: Bool { UIApplication.shared.applicationState == .background }

    static let didBecomeActive = UIApplication.didBecomeActiveNotification
    static let willResignActive = UIApplication.willResignActiveNotification
    static let didEnterBackground = UIApplication.didEnterBackgroundNotification
    static let willEnterForeground = UIApplication.willEnterForegroundNotification
    static let willQuit = UIApplication.willTerminateNotification
    static let dayChanged = UIApplication.significantTimeChangeNotification

    static func copy(_ text: String) { UIPasteboard.general.string = text }
    static func copy(_ link: URL) { UIPasteboard.general.url = link }
    @discardableResult
    static func open(_ url: URL) async -> Bool { await UIApplication.shared.open(url) }
    static let settings = URL(string: UIApplication.openSettingsURLString)
    static var isCovered: Bool {
        let window = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
        return window?.rootViewController?.presentedViewController != nil
    }
    #endif

}

extension Platform {
    /// Asks once; after that the system gives the same answer.
    @discardableResult
    static func askForNotifications() async -> Bool {
        #if os(macOS) && DEBUG
        // A test on a Mac is on the screen of somebody who did not ask for anything.
        if AppConfig.usesPreviewServer || isTesting { return false }
        #endif
        return (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])) ?? false
    }
    nonisolated static var isTesting: Bool { ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil }
}

/// A small tap in the hand. A Mac has nothing to feel, so there it does nothing.
enum Haptics {
    enum Kind { case light, selection, success }
    static func play(_ kind: Kind) {
        #if os(iOS)
        switch kind {
        case .light: UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .selection: UISelectionFeedbackGenerator().selectionChanged()
        case .success: UINotificationFeedbackGenerator().notificationOccurred(.success)
        }
        #endif
    }
}

// MARK: Colours

extension PlatformColor {
    nonisolated convenience init(hex: UInt32) {
        let red = CGFloat(hex >> 16 & 0xFF) / 255, green = CGFloat(hex >> 8 & 0xFF) / 255, blue = CGFloat(hex & 0xFF) / 255
        #if os(macOS)
        self.init(srgbRed: red, green: green, blue: blue, alpha: 1)
        #else
        self.init(red: red, green: green, blue: blue, alpha: 1)
        #endif
    }
    /// Follows light and dark mode.
    nonisolated static func adaptive(light: UInt32, dark: UInt32) -> PlatformColor {
        #if os(macOS)
        PlatformColor(name: nil) { PlatformColor(hex: $0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? dark : light) }
        #else
        PlatformColor { PlatformColor(hex: $0.userInterfaceStyle == .dark ? dark : light) }
        #endif
    }
}

extension Color {
    nonisolated init(platform color: PlatformColor) {
        #if os(macOS)
        self.init(nsColor: color)
        #else
        self.init(uiColor: color)
        #endif
    }
}

// MARK: Pictures

extension Image {
    init(platform image: PlatformImage) {
        #if os(macOS)
        self.init(nsImage: image)
        #else
        self.init(uiImage: image)
        #endif
    }
}

extension PlatformImage {
    /// The size in pixels. A picture from a phone or a screen has more of them than points.
    nonisolated var pixels: CGSize {
        #if os(macOS)
        let maps = representations.filter { $0 is NSBitmapImageRep }, widest = (maps.isEmpty ? representations : maps).max { $0.pixelsWide < $1.pixelsWide }
        if let widest, widest.pixelsWide > 0 { return CGSize(width: widest.pixelsWide, height: widest.pixelsHigh) }
        return size
        #else
        return CGSize(width: size.width * scale, height: size.height * scale)
        #endif
    }

    /// The same picture with exactly this many pixels, on white when a JPEG cannot show what is behind it.
    nonisolated func resized(to size: CGSize, onWhite: Bool = false) -> PlatformImage {
        #if os(macOS)
        let width = max(1, Int(size.width.rounded())), height = max(1, Int(size.height.rounded()))
        guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
              let context = NSGraphicsContext(bitmapImageRep: rep) else { return self }
        let box = CGRect(x: 0, y: 0, width: width, height: height)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = context
        context.imageInterpolation = .high
        if onWhite { NSColor.white.setFill(); box.fill() }
        draw(in: box, from: .zero, operation: .sourceOver, fraction: 1)
        let image = NSImage(size: box.size)
        image.addRepresentation(rep)
        return image
        #else
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = onWhite
        return UIGraphicsImageRenderer(size: size, format: format).image { context in
            if onWhite { UIColor.white.setFill(); context.fill(CGRect(origin: .zero, size: size)) }
            draw(in: CGRect(origin: .zero, size: size))
        }
        #endif
    }
}

#if os(macOS)
extension NSImage {
    /// As on the iPhone.
    nonisolated func jpegData(compressionQuality: CGFloat) -> Data? {
        let rep = representations.compactMap { $0 as? NSBitmapImageRep }.first ?? tiffRepresentation.flatMap(NSBitmapImageRep.init)
        return rep?.representation(using: .jpeg, properties: [.compressionFactor: compressionQuality])
    }
    nonisolated func byPreparingForDisplay() async -> NSImage? { self }
    nonisolated func byPreparingThumbnail(ofSize size: CGSize) async -> NSImage? { resized(to: CGSize(width: size.width * 2, height: size.height * 2)) }
    nonisolated var cgImage: CGImage? { cgImage(forProposedRect: nil, context: nil, hints: nil) }
}
#endif
