import SwiftUI

extension Font {
    /// The text styles of the app: `.font(.app(.subheadline))`. On iPhone and iPad these are the styles of the system, which follow
    /// the text size of the user. macOS has no such setting and its small styles are very small, so the Mac has a scale of its own,
    /// with *View › Bigger Text* to change it.
    static func app(_ style: Font.TextStyle) -> Font {
        #if os(macOS)
        .system(size: TypeScale.size(style) * TypeScale.shared.factor, weight: style == .headline ? .semibold : .regular)
        #else
        switch style {
        case .largeTitle: .largeTitle
        case .title: .title
        case .title2: .title2
        case .title3: .title3
        case .headline: .headline
        case .callout: .callout
        case .subheadline: .subheadline
        case .footnote: .footnote
        case .caption: .caption
        case .caption2: .caption2
        default: .body
        }
        #endif
    }
}

extension PlatformFont {
    /// The same styles for text that is drawn by UIKit or AppKit.
    static func app(_ style: Font.TextStyle) -> PlatformFont {
        #if os(macOS)
        .systemFont(ofSize: TypeScale.size(style) * TypeScale.shared.factor, weight: style == .headline ? .semibold : .regular)
        #else
        switch style {
        case .title2: .preferredFont(forTextStyle: .title2)
        case .title3: .preferredFont(forTextStyle: .title3)
        case .headline: .preferredFont(forTextStyle: .headline)
        case .callout: .preferredFont(forTextStyle: .callout)
        case .caption: .preferredFont(forTextStyle: .caption1)
        case .caption2: .preferredFont(forTextStyle: .caption2)
        default: .preferredFont(forTextStyle: .body)
        }
        #endif
    }
    /// Bold or italic on top of what it already is.
    func adding(bold: Bool = false, italic: Bool = false) -> PlatformFont {
        #if os(macOS)
        var traits = fontDescriptor.symbolicTraits
        if bold { traits.insert(.bold) }
        if italic { traits.insert(.italic) }
        return NSFont(descriptor: fontDescriptor.withSymbolicTraits(traits), size: pointSize) ?? self
        #else
        var traits = fontDescriptor.symbolicTraits
        if bold { traits.insert(.traitBold) }
        if italic { traits.insert(.traitItalic) }
        return fontDescriptor.withSymbolicTraits(traits).map { UIFont(descriptor: $0, size: 0) } ?? self
        #endif
    }
    #if os(macOS)
    nonisolated var lineHeight: CGFloat { ascender - descender + leading }
    #endif
}

#if os(macOS)
/// The text size of the Mac app. Every view that uses `.app(…)` follows it by itself.
@Observable
final class TypeScale {
    static let shared = TypeScale()
    private static let steps: [CGFloat] = [0.9, 1, 1.1, 1.2, 1.35, 1.5]
    private(set) var step: Int { didSet { UserDefaults.standard.set(step, forKey: "textStep") } }
    var factor: CGFloat { Self.steps[step] }
    var canGrow: Bool { step < Self.steps.count - 1 }
    var canShrink: Bool { step > 0 }
    var isNormal: Bool { step == 1 }

    private init() { step = min(max(0, UserDefaults.standard.object(forKey: "textStep") as? Int ?? 1), Self.steps.count - 1) }
    func grow() { if canGrow { step += 1 } }
    func shrink() { if canShrink { step -= 1 } }
    func reset() { step = 1 }

    static func size(_ style: Font.TextStyle) -> CGFloat {
        switch style {
        case .largeTitle: 26
        case .title: 22
        case .title2: 18
        case .title3: 15
        case .subheadline, .callout: 12
        case .footnote, .caption: 11
        case .caption2: 10
        default: 13
        }
    }
}
#endif
