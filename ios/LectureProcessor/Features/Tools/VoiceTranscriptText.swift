import SwiftUI

extension VoiceHighlights.Color {
    var name: String {
        switch self {
        case .yellow: loc("Yellow")
        case .green: loc("Green")
        case .blue: loc("Blue")
        case .pink: loc("Pink")
        }
    }
    var background: PlatformColor {
        switch self {
        case .yellow: PlatformColor(Color(light: 0xFFEFA6, dark: 0x665314))
        case .green: PlatformColor(Color(light: 0xC9F2D7, dark: 0x1F5638))
        case .blue: PlatformColor(Color(light: 0xCFE1FF, dark: 0x27487F))
        case .pink: PlatformColor(Color(light: 0xFBD3E9, dark: 0x6B2F54))
        }
    }
    var dot: PlatformColor {
        switch self {
        case .yellow: PlatformColor(hex: 0xE5B800)
        case .green: PlatformColor(hex: 0x2FA866)
        case .blue: PlatformColor(hex: 0x4A86F0)
        case .pink: PlatformColor(hex: 0xE05CA6)
        }
    }
}

extension VoiceHighlights {
    private static var transcriptTitle: PlatformFont {
        #if os(iOS)
        UIFontMetrics(forTextStyle: .headline).scaledFont(for: .systemFont(ofSize: 18, weight: .bold))
        #else
        PlatformFont.app(.title3).adding(bold: true)
        #endif
    }

    /// Every character of the transcript stays in the text, so offsets match the server.
    /// Heading and divider marks of added recordings only become invisible.
    static func attributed(_ text: String, _ highlights: VoiceHighlights) -> NSAttributedString {
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineSpacing = 4
        paragraph.paragraphSpacing = 2
        let result = NSMutableAttributedString(string: text, attributes: [
            .font: PlatformFont.app(.body), .foregroundColor: PlatformColor(SwiftUI.Color.ink), .paragraphStyle: paragraph,
        ])
        let string = text as NSString, hidden: [NSAttributedString.Key: Any] = [.font: PlatformFont.systemFont(ofSize: 0.1), .foregroundColor: PlatformColor.clear]
        string.enumerateSubstrings(in: NSRange(location: 0, length: string.length), options: .byParagraphs) { line, range, _, _ in
            guard let line else { return }
            if line == "---" { result.addAttributes(hidden, range: range); return }
            guard let mark = line.prefixMatch(of: /#{1,6}\s+/)?.output else { return }
            let length = (String(mark) as NSString).length
            result.addAttributes(hidden, range: NSRange(location: range.location, length: length))
            let title = transcriptTitle
            result.addAttribute(.font, value: title, range: NSRange(location: range.location + length, length: range.length - length))
        }
        for range in highlights.ranges {
            let start = min(range.start, string.length), end = min(range.end, string.length)
            if end > start { result.addAttribute(.backgroundColor, value: range.color.background, range: NSRange(location: start, length: end - start)) }
        }
        return result
    }
}

#if os(iOS)
/// The transcript as selectable text. Selecting words offers highlight colours in the edit menu.
struct VoiceTranscriptText: UIViewRepresentable {
    var text: String
    var highlights: VoiceHighlights
    /// Start and end in UTF-16 units and a colour, or nil to erase.
    var onMark: (Int, Int, VoiceHighlights.Color?) -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.isScrollEnabled = false
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.adjustsFontForContentSizeCategory = true
        view.delegate = context.coordinator
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.parent = self
        let content = Content(text: text, highlights: highlights, typeSize: typeSize)
        guard context.coordinator.content != content else { return }
        context.coordinator.content = content
        view.attributedText = VoiceHighlights.attributed(text, highlights)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        guard let width = proposal.width, width.isFinite, width > 0 else { return nil }
        return CGSize(width: width, height: uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height.rounded(.up))
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    struct Content: Equatable {
        var text: String
        var highlights: VoiceHighlights
        var typeSize: DynamicTypeSize
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: VoiceTranscriptText
        var content: Content?
        init(_ parent: VoiceTranscriptText) { self.parent = parent }

        func textView(_ textView: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]) -> UIMenu? {
            guard range.length > 0 else { return UIMenu(children: suggestedActions) }
            let start = range.location, end = range.location + range.length
            var actions: [UIMenuElement] = VoiceHighlights.Color.allCases.map { color in
                UIAction(title: color.name, image: UIImage(systemName: "circle.fill")?.withTintColor(color.dot, renderingMode: .alwaysOriginal)) { [weak self, weak textView] _ in
                    textView?.selectedRange = NSRange(location: end, length: 0)
                    self?.parent.onMark(start, end, color)
                }
            }
            if parent.highlights.ranges.contains(where: { $0.end > start && $0.start < end }) {
                actions.append(UIAction(title: loc("Remove highlight"), image: UIImage(systemName: "eraser")) { [weak self, weak textView] _ in
                    textView?.selectedRange = NSRange(location: end, length: 0)
                    self?.parent.onMark(start, end, nil)
                })
            }
            let highlight = UIMenu(title: loc("Highlight"), image: UIImage(systemName: "highlighter"), children: actions)
            return UIMenu(children: [highlight] + suggestedActions)
        }
    }
}
#endif
