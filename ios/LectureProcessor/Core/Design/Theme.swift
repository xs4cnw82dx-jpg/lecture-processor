import SwiftUI
import UIKit

/// The website's colour tokens (static/css/theme.css) in light and dark.
extension Color {
    nonisolated init(light: UInt32, dark: UInt32) {
        self.init(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(hex: dark) : UIColor(hex: light) })
    }
    /// "#RRGGBB" or "RRGGBB".
    nonisolated init?(hex: String) {
        let text = hex.trimmingCharacters(in: CharacterSet(charactersIn: "# "))
        guard text.count == 6, let value = UInt32(text, radix: 16) else { return nil }
        self.init(uiColor: UIColor(hex: value))
    }
    nonisolated var hexString: String {
        var (red, green, blue, alpha): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        UIColor(self).getRed(&red, green: &green, blue: &blue, alpha: &alpha)
        func byte(_ value: CGFloat) -> Int { Int((min(max(value, 0), 1) * 255).rounded()) }
        return String(format: "#%02x%02x%02x", byte(red), byte(green), byte(blue))
    }

    nonisolated static let canvas = Color(light: 0xF6F8FC, dark: 0x101723)
    nonisolated static let surface = Color(light: 0xFFFFFF, dark: 0x192333)
    nonisolated static let surfaceSoft = Color(light: 0xF1F4FA, dark: 0x202C3E)
    nonisolated static let ink = Color(light: 0x17233C, dark: 0xECF2FC)
    nonisolated static let inkSoft = Color(light: 0x34435C, dark: 0xD5DEEC)
    nonisolated static let muted = Color(light: 0x5F6B84, dark: 0xACBAD0)
    nonisolated static let line = Color(light: 0xDFE5EF, dark: 0x36465D)
    nonisolated static let brand = Color(light: 0x2558D9, dark: 0x9BBCFF)
    /// Fill for prominent buttons. White text is readable on it in both appearances.
    nonisolated static let brandFill = Color(light: 0x2558D9, dark: 0x3F6FE0)
    nonisolated static let brandSoft = Color(light: 0xEAF0FF, dark: 0x21375A)
}

extension UIColor {
    nonisolated convenience init(hex: UInt32) {
        self.init(red: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
    }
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
        case .success: Color(light: 0xE8F7F1, dark: 0x18392F)
        case .warning: Color(light: 0xFFF4DE, dark: 0x3A3022)
        case .danger: Color(light: 0xFFF1F2, dark: 0x402833)
        case .violet: Color(light: 0xFCE7F3, dark: 0x342C4D)
        }
    }
}

nonisolated enum Metrics {
    static let radius: CGFloat = 16
    static let smallRadius: CGFloat = 11
    static let spacing: CGFloat = 16
    /// Keeps text lines readable on iPad and in landscape.
    static let readableWidth: CGFloat = 720
}
