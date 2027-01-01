import SwiftUI

/// The website's colour tokens (static/css/theme.css) in light and dark.
extension Color {
    nonisolated init(light: UInt32, dark: UInt32) {
        self.init(platform: .adaptive(light: light, dark: dark))
    }
    /// "#RRGGBB" or "RRGGBB".
    nonisolated init?(hex: String) {
        let text = hex.trimmingCharacters(in: CharacterSet(charactersIn: "# "))
        guard text.count == 6, let value = UInt32(text, radix: 16) else { return nil }
        self.init(platform: PlatformColor(hex: value))
    }
    nonisolated var hexString: String {
        var (red, green, blue, alpha): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        #if os(macOS)
        // Reading the parts of a colour from another colour space stops the app.
        PlatformColor(self).usingColorSpace(.sRGB)?.getRed(&red, green: &green, blue: &blue, alpha: &alpha)
        #else
        PlatformColor(self).getRed(&red, green: &green, blue: &blue, alpha: &alpha)
        #endif
        func byte(_ value: CGFloat) -> Int { Int((min(max(value, 0), 1) * 255).rounded()) }
        return String(format: "#%02x%02x%02x", byte(red), byte(green), byte(blue))
    }

    // Neutral greys: only actions, dates and lists have a colour.
    nonisolated static let canvas = Color(light: 0xF7F7F8, dark: 0x1C1C1D)
    nonisolated static let surface = Color(light: 0xFFFFFF, dark: 0x282829)
    /// Behind a row of a list or form. A Mac has no white blocks in a list, and draws the groups of a form itself.
    nonisolated static let row = Platform.isMac ? Color.clear : surface
    nonisolated static let surfaceSoft = Color(light: 0xEFEFF1, dark: 0x353537)
    nonisolated static let ink = Color(light: 0x202124, dark: 0xF4F4F5)
    nonisolated static let inkSoft = Color(light: 0x3D4046, dark: 0xD8D8DB)
    nonisolated static let muted = Color(light: 0x666A72, dark: 0xA2A2A8)
    nonisolated static let line = Color(light: 0xE3E3E7, dark: 0x3C3C3F)
    nonisolated static let brand = Color(light: 0x2558D9, dark: 0x8AADFF)
    /// Fill for prominent buttons. White text is readable on it in both appearances.
    nonisolated static let brandFill = Color(light: 0x2558D9, dark: 0x3C6CE4)
    // What a swipe does decides its colour, the same in every list. They are dark enough for the white icon; the ink of a
    // `Tone` is for text and too pale for that in dark mode.
    nonisolated static let deleteFill = Color(light: 0xB42318, dark: 0xC2414D)
    nonisolated static let archiveFill = Color(light: 0x5F6B84, dark: 0x5F6B84)
    nonisolated static let doneFill = Color(light: 0x0F8A4B, dark: 0x2C9A5E)
    /// Later, and pinned to the top.
    nonisolated static let laterFill = Color(light: 0xB86A00, dark: 0xC77A12)
    nonisolated static let brandSoft = Color(light: 0xE9EFFF, dark: 0x2A3550)
}

/// A colour with a meaning, for badges, banners and buttons.
enum Tone: Hashable {
    case neutral, brand, success, warning, danger, violet
    var ink: Color {
        switch self {
        case .neutral: .muted
        case .brand: .brand
        case .success: Color(light: 0x166534, dark: 0x85DFBA)
        case .warning: Color(light: 0x92400E, dark: 0xF3CE8A)
        case .danger: Color(light: 0xB42318, dark: 0xFFA5B0)
        case .violet: Color(light: 0x8A3053, dark: 0xC6B5FF)
        }
    }
    var soft: Color {
        switch self {
        case .neutral: .surfaceSoft
        case .brand: .brandSoft
        case .success: Color(light: 0xE8F7F1, dark: 0x233A30)
        case .warning: Color(light: 0xFFF4DE, dark: 0x40351F)
        case .danger: Color(light: 0xFFF1F2, dark: 0x472B2F)
        case .violet: Color(light: 0xFCE7F3, dark: 0x383150)
        }
    }
}

nonisolated enum Metrics {
    static let radius: CGFloat = Platform.isMac ? 12 : 18
    /// Height and corners of the large buttons.
    static let button: CGFloat = Platform.isMac ? 34 : 50
    static let buttonRadius: CGFloat = Platform.isMac ? 9 : 14
    /// Height of a chip, and of the area around it that reacts.
    static let chip: CGFloat = Platform.isMac ? 26 : 36
    static let chipArea: CGFloat = Platform.isMac ? 32 : 44
    static let smallRadius: CGFloat = 11
    static let spacing: CGFloat = 16
    /// Keeps text lines readable on iPad and in landscape.
    static let readableWidth: CGFloat = 720
    /// A page with two columns in a window.
    static let wideWidth: CGFloat = 1120
}
