import SwiftUI
import UIKit

extension NotesHighlightColor {
    /// The website's highlight colours in light and dark (study-library.css, theme.css).
    var color: Color {
        switch self {
        case .yellow: Color(light: 0xFEF08A, dark: 0x77603B)
        case .green: Color(light: 0xA7F3D0, dark: 0x366955)
        case .blue: Color(light: 0xC9D6EE, dark: 0x3D5F90)
        case .pink: Color(light: 0xE5C9DF, dark: 0x635284)
        }
    }
    var label: String {
        switch self {
        case .yellow: loc("Yellow")
        case .green: loc("Green")
        case .blue: loc("Blue")
        case .pink: loc("Pink")
        }
    }
}

/// What a selection does in the reader.
enum NotesMarker: Hashable {
    case color(NotesHighlightColor), eraser
    var color: NotesHighlightColor? { if case .color(let color) = self { color } else { nil } }
}

/// A place the reader scrolls to. The token makes a repeated jump to the same place work.
struct NotesTarget: Equatable {
    var range: Range<Int>
    var token = UUID()
    /// Headings go to the top, search results to the middle.
    var toTop = false
}

/// Actions and marks that all parts of one document share.
struct NotesMarks: Equatable {
    var highlights: [NotesHighlight] = []
    var matches: [Range<Int>] = []
    var current: Range<Int>?
    var marker: NotesMarker?
    var target: NotesTarget?
    /// Shared packs are read-only.
    var editable = true

    /// Only what touches a part, so an edit elsewhere does not redraw it.
    func within(_ range: Range<Int>) -> NotesMarks {
        var part = self
        part.highlights = highlights.filter { $0.end > range.lowerBound && $0.start < range.upperBound }
        part.matches = matches.filter { $0.overlaps(range) }
        if let current, !current.overlaps(range) { part.current = nil }
        if let target, !target.range.overlaps(range) { part.target = nil }
        return part
    }
}

/// Selectable text of one or more blocks. UIKit is needed for the selection range and the edit menu.
struct NotesTextView: UIViewRepresentable {
    var blocks: [NotesDocument.Block]
    var marks: NotesMarks
    var paint: (Range<Int>, NotesHighlightColor?) -> Void
    var region: (Int) -> Range<Int>?
    @Environment(\.dynamicTypeSize) private var typeSize

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.isScrollEnabled = false
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.adjustsFontForContentSizeCategory = false
        view.linkTextAttributes = [.foregroundColor: UIColor(Color.brand), .underlineStyle: NSUnderlineStyle.single.rawValue]
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.delegate = context.coordinator
        let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.tapped(_:)))
        tap.delegate = context.coordinator
        view.addGestureRecognizer(tap)
        let menu = UIEditMenuInteraction(delegate: context.coordinator)
        view.addInteraction(menu)
        context.coordinator.menu = menu
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) { context.coordinator.update(self, view: view, typeSize: typeSize) }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        guard let width = proposal.width, width > 0, width.isFinite else { return nil }
        return CGSize(width: width, height: ceil(uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height))
    }

    final class Coordinator: NSObject, UITextViewDelegate, UIGestureRecognizerDelegate, UIEditMenuInteractionDelegate {
        var parent: NotesTextView
        weak var menu: UIEditMenuInteraction?
        private var text = NotesText(blocks: [])
        private var drawn: NotesMarks?
        private var typeSize: DynamicTypeSize?
        private var handledTarget: UUID?
        private var pendingPaint: Task<Void, Never>?
        private var tappedRegion: Range<Int>?

        init(_ parent: NotesTextView) { self.parent = parent }

        func update(_ next: NotesTextView, view: UITextView, typeSize: DynamicTypeSize) {
            let blocksChanged = drawn == nil || next.blocks != parent.blocks || typeSize != self.typeSize
            parent = next
            self.typeSize = typeSize
            if blocksChanged {
                text = NotesText(blocks: next.blocks)
                view.attributedText = text.string
                drawn = nil
            }
            let marks = next.marks
            if drawn?.highlights != marks.highlights || drawn?.matches != marks.matches || drawn?.current != marks.current { draw(marks, in: view) }
            drawn = marks
            if let target = marks.target, target.token != handledTarget {
                handledTarget = target.token
                reveal(target, in: view)
            }
        }

        private func draw(_ marks: NotesMarks, in view: UITextView) {
            let storage = view.textStorage, all = NSRange(location: 0, length: storage.length)
            storage.beginEditing()
            storage.removeAttribute(.backgroundColor, range: all)
            for range in text.codeRanges { storage.addAttribute(.backgroundColor, value: UIColor(Color.surfaceSoft), range: range) }
            for item in marks.highlights { for range in text.display(item.start..<item.end) { storage.addAttribute(.backgroundColor, value: UIColor(item.color.color), range: range) } }
            for match in marks.matches { for range in text.display(match) { storage.addAttribute(.backgroundColor, value: UIColor(match == marks.current ? Self.currentMatch : Self.match), range: range) } }
            storage.endEditing()
        }
        private static let match = Color(light: 0xFFE2B8, dark: 0x5C4520), currentMatch = Color(light: 0xFFB454, dark: 0xA86A14)

        /// Scrolls the page to an exact line. SwiftUI can only scroll to a whole part.
        private func reveal(_ target: NotesTarget, in view: UITextView) {
            Task { [weak self, weak view] in
                // A part that just came into view gets its final position after a layout pass.
                for delay in [60, 260] {
                    try? await Task.sleep(for: .milliseconds(delay))
                    guard let self, let view, view.window != nil, self.handledTarget == target.token else { return }
                    guard let range = self.text.display(target.range).first,
                          let start = view.position(from: view.beginningOfDocument, offset: range.location),
                          let end = view.position(from: start, offset: range.length), let line = view.textRange(from: start, to: end) else { return }
                    var ancestor = view.superview
                    while let next = ancestor, !(next is UIScrollView) { ancestor = next.superview }
                    guard let scroll = ancestor as? UIScrollView else { return }
                    let rect = view.convert(view.firstRect(for: line), to: scroll)
                    guard rect.minY.isFinite else { return }
                    let visible = scroll.bounds.height - scroll.adjustedContentInset.top - scroll.adjustedContentInset.bottom
                    let top = target.toTop ? rect.minY - 76 : rect.midY - visible * 0.4
                    let limits = -scroll.adjustedContentInset.top...max(-scroll.adjustedContentInset.top, scroll.contentSize.height - scroll.bounds.height + scroll.adjustedContentInset.bottom)
                    let offset = min(max(top - scroll.adjustedContentInset.top, limits.lowerBound), limits.upperBound)
                    scroll.setContentOffset(CGPoint(x: scroll.contentOffset.x, y: offset), animated: false)
                }
            }
        }

        // MARK: Selecting

        func textViewDidChangeSelection(_ view: UITextView) {
            pendingPaint?.cancel()
            guard parent.marks.marker != nil, view.selectedRange.length > 0 else { return }
            // Waits until the handles rest, as the website does for touch.
            pendingPaint = Task { [weak self, weak view] in
                try? await Task.sleep(for: .milliseconds(900))
                guard !Task.isCancelled, let self, let view, let marker = self.parent.marks.marker, view.selectedRange.length > 0 else { return }
                self.apply(view.selectedRange, marker.color, in: view)
            }
        }

        private func apply(_ range: NSRange, _ color: NotesHighlightColor?, in view: UITextView) {
            guard let web = text.web(range) else { return }
            view.selectedRange = NSRange(location: range.location + range.length, length: 0)
            view.resignFirstResponder()
            parent.paint(web, color)
            UISelectionFeedbackGenerator().selectionChanged()
        }

        func textView(_ view: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]) -> UIMenu? {
            guard parent.marks.editable, let web = text.web(range) else { return UIMenu(children: suggestedActions) }
            var actions = NotesHighlightColor.allCases.map { color in
                UIAction(title: color.label, image: Self.swatch(color)) { [weak self, weak view] _ in if let self, let view { self.apply(range, color, in: view) } }
            }
            if parent.marks.highlights.contains(where: { $0.end > web.lowerBound && $0.start < web.upperBound }) {
                actions.append(UIAction(title: loc("Remove highlight"), image: UIImage(systemName: "eraser"), attributes: .destructive) { [weak self, weak view] _ in if let self, let view { self.apply(range, nil, in: view) } })
            }
            return UIMenu(children: [UIMenu(title: loc("Highlight"), image: UIImage(systemName: "highlighter"), children: actions)] + suggestedActions)
        }

        private static func swatch(_ color: NotesHighlightColor) -> UIImage? {
            UIImage(systemName: "circle.fill")?.withTintColor(UIColor(color.color), renderingMode: .alwaysOriginal)
        }

        // MARK: Tapping a highlight

        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

        @objc func tapped(_ tap: UITapGestureRecognizer) {
            guard parent.marks.editable, let view = tap.view as? UITextView, view.selectedRange.length == 0 else { return }
            let point = tap.location(in: view)
            guard let touched = view.characterRange(at: point), view.firstRect(for: touched).insetBy(dx: -4, dy: -4).contains(point) else { return }
            let offset = view.offset(from: view.beginningOfDocument, to: touched.start)
            guard let web = text.web(NSRange(location: offset, length: 1)), let region = parent.region(web.lowerBound) else { return }
            if parent.marks.marker == .eraser { parent.paint(region, nil); return }
            tappedRegion = region
            menu?.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: point))
        }

        func editMenuInteraction(_ interaction: UIEditMenuInteraction, menuFor configuration: UIEditMenuConfiguration, suggestedActions: [UIMenuElement]) -> UIMenu? {
            guard let region = tappedRegion else { return nil }
            let colors = NotesHighlightColor.allCases.map { color in
                UIAction(title: color.label, image: Self.swatch(color)) { [weak self] _ in self?.parent.paint(region, color) }
            }
            return UIMenu(children: colors + [UIAction(title: loc("Remove highlight"), image: UIImage(systemName: "eraser"), attributes: .destructive) { [weak self] _ in self?.parent.paint(region, nil) }])
        }
    }
}

/// Native text for blocks, with the way back to website positions.
struct NotesText {
    private struct Span { var display: Int; var web: Int; var length: Int }
    let string: NSAttributedString
    private(set) var codeRanges: [NSRange] = []
    private var spans: [Span] = []

    init(blocks: [NotesDocument.Block]) {
        let result = NSMutableAttributedString()
        for (index, block) in blocks.enumerated() {
            let start = result.length
            var font = UIFont.preferredFont(forTextStyle: .body), level: Int?
            let paragraph = NSMutableParagraphStyle()
            paragraph.lineSpacing = 4
            paragraph.paragraphSpacing = index == blocks.count - 1 ? 0 : 12
            var color = UIColor(Color.ink)
            switch block.kind {
            case .heading(let value):
                level = value
                font = UIFont.preferredFont(forTextStyle: value == 1 ? .title2 : value == 2 ? .title3 : .headline).withTraits(.traitBold)
                paragraph.lineSpacing = 1
                paragraph.paragraphSpacing = index == blocks.count - 1 ? 0 : 8
            case .item(let marker, let depth):
                let indent = CGFloat(depth) * 18, width = max(20, (marker as NSString).size(withAttributes: [.font: font]).width + 8)
                paragraph.firstLineHeadIndent = indent
                paragraph.headIndent = indent + width
                paragraph.tabStops = [NSTextTab(textAlignment: .natural, location: indent + width)]
                paragraph.lineSpacing = 3
                if index + 1 < blocks.count, case .item = blocks[index + 1].kind { paragraph.paragraphSpacing = 6 }
                result.append(NSAttributedString(string: (marker == NotesDocument.bullet && depth % 2 == 1 ? "◦" : marker) + "\t", attributes: [.font: font, .foregroundColor: UIColor(marker == NotesDocument.bullet ? .brand : .muted)]))
            case .quote: color = UIColor(Color.inkSoft)
            case .code: font = UIFont.monospacedSystemFont(ofSize: UIFont.preferredFont(forTextStyle: .callout).pointSize, weight: .regular)
            default: break
            }
            for run in block.runs {
                var attributes: [NSAttributedString.Key: Any] = [.foregroundColor: color]
                var runFont = font
                if run.style.contains(.code), block.kind != .code { runFont = UIFont.monospacedSystemFont(ofSize: font.pointSize * 0.92, weight: run.style.contains(.bold) ? .semibold : .regular) } else {
                    if run.style.contains(.bold) { runFont = runFont.withTraits(.traitBold) }
                    if run.style.contains(.italic) { runFont = runFont.withTraits(.traitItalic) }
                }
                attributes[.font] = runFont
                if let link = run.link, let url = URL(string: link), ["http", "https", "mailto"].contains(url.scheme?.lowercased() ?? "") { attributes[.link] = url }
                // A line separator keeps the paragraph together, so the spacing stays right.
                let text = run.isBreak ? "\u{2028}" : run.text
                if !run.isBreak {
                    if run.style.contains(.code), block.kind != .code { codeRanges.append(NSRange(location: result.length, length: run.length)) }
                    spans.append(Span(display: result.length, web: run.offset, length: run.length))
                }
                result.append(NSAttributedString(string: text, attributes: attributes))
            }
            if index < blocks.count - 1 { result.append(NSAttributedString(string: "\n", attributes: [.font: font])) }
            let range = NSRange(location: start, length: result.length - start)
            result.addAttribute(.paragraphStyle, value: paragraph, range: range)
            if let level { result.addAttribute(.accessibilityTextHeadingLevel, value: level, range: range) }
        }
        string = result
    }

    /// Where a website range is on screen, one range per run.
    func display(_ range: Range<Int>) -> [NSRange] {
        spans.compactMap { span in
            let start = max(range.lowerBound, span.web), end = min(range.upperBound, span.web + span.length)
            return end > start ? NSRange(location: span.display + start - span.web, length: end - start) : nil
        }
    }

    /// The website range of a selection, without the white space around it.
    func web(_ range: NSRange) -> Range<Int>? {
        let source = string.string as NSString
        var first = range.location, last = min(range.location + range.length, source.length)
        func isSpace(_ index: Int) -> Bool { UnicodeScalar(source.character(at: index)).map { CharacterSet.whitespacesAndNewlines.contains($0) } ?? false }
        while first < last, isSpace(first) { first += 1 }
        while last > first, isSpace(last - 1) { last -= 1 }
        let parts = spans.compactMap { span -> Range<Int>? in
            let start = max(first, span.display), end = min(last, span.display + span.length)
            return end > start ? (span.web + start - span.display)..<(span.web + end - span.display) : nil
        }
        guard let lower = parts.first?.lowerBound, let upper = parts.last?.upperBound, upper > lower else { return nil }
        return lower..<upper
    }
}

private extension UIFont {
    func withTraits(_ traits: UIFontDescriptor.SymbolicTraits) -> UIFont {
        fontDescriptor.withSymbolicTraits(fontDescriptor.symbolicTraits.union(traits)).map { UIFont(descriptor: $0, size: 0) } ?? self
    }
}
