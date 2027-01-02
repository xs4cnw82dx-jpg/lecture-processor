#if os(macOS)
import SwiftUI
import UniformTypeIdentifiers

/// Takes files that are dragged from the Finder, when they are of a kind that fits here.
struct MacFileDrop: ViewModifier {
    var types: [UTType]
    var take: ([URL]) -> Void
    @State private var isOver = false
    /// A form that is being sent takes nothing more.
    @Environment(\.isEnabled) private var isEnabled

    @ViewBuilder func body(content: Content) -> some View {
        if types.isEmpty { content } else { drop(content) }
    }
    private func drop(_ content: Content) -> some View {
        content
            .dropDestination(for: URL.self) { urls, _ in
                guard isEnabled else { return false }
                let fitting = Self.fitting(urls, types)
                guard !fitting.isEmpty else { Toasts.shared.show(loc("This kind of file does not fit here."), error: true); return false }
                take(fitting)
                return true
            } isTargeted: { isOver = $0 }
            .overlay { if isOver { RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Color.brand, lineWidth: 2).background(Color.brand.opacity(0.06), in: .rect(cornerRadius: Metrics.radius)).allowsHitTesting(false) } }
    }

    static func fitting(_ urls: [URL], _ types: [UTType]) -> [URL] {
        urls.filter { url in url.isFileURL && UTType(filenameExtension: url.pathExtension).map { type in types.contains { type.conforms(to: $0) } } == true }
    }
}
#endif
