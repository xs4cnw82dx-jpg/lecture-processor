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

/// What the marker does when a finger goes over the text.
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

/// The text that is selected in the notes, for the bar below them. Nothing is marked before a colour is chosen there.
@Observable
final class NotesPicker {
    private(set) var pick: NotesPick?
    @ObservationIgnored private weak var view: UITextView?

    fileprivate func set(_ pick: NotesPick, in view: UITextView) {
        if self.view !== view { release() }
        self.view = view
        if self.pick != pick { self.pick = pick }
    }
    fileprivate func ended(in view: UITextView) { if self.view === view { self.view = nil; pick = nil } }
    private func release() {
        guard let view else { return }
        self.view = nil
        view.selectedRange = NSRange(location: view.selectedRange.location, length: 0)
        view.resignFirstResponder()
        view.delegate?.textViewDidChangeSelection?(view)
    }
    func clear() { release(); pick = nil }
}

/// Selectable text of one or more blocks. UIKit is needed for the selection range, the handles and the marker.
struct NotesTextView: UIViewRepresentable {
    var blocks: [NotesDocument.Block]
    var marks: NotesMarks
    var picker: NotesPicker?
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
        // A finger that starts sideways marks at once. After a short hold it marks in every direction.
        let drag = UIPanGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.marked(_:)))
        drag.maximumNumberOfTouches = 1
        let hold = UILongPressGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.marked(_:)))
        hold.minimumPressDuration = 0.25
        for gesture in [drag, hold] {
            gesture.delegate = context.coordinator
            gesture.isEnabled = false
            view.addGestureRecognizer(gesture)
        }
        context.coordinator.pens = [drag, hold]
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) { context.coordinator.update(self, view: view, typeSize: typeSize) }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        guard let width = proposal.width, width > 0, width.isFinite else { return nil }
        return CGSize(width: width, height: ceil(uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height))
    }

    final class Coordinator: NSObject, UITextViewDelegate, UIGestureRecognizerDelegate {
        var parent: NotesTextView
        var pens: [UIGestureRecognizer] = []
        private var text = NotesText(blocks: [])
        private var drawn: NotesMarks?
        private var typeSize: DynamicTypeSize?
        private var handledTarget: UUID?
        /// The highlight that was tapped to change it, and the part of it in this view.
        private var opened: (region: Range<Int>, part: Range<Int>)?
        /// Where the marker went down, and the words it covers now.
        private var stroke: (start: Int, words: NSRange)?

        init(_ parent: NotesTextView) { self.parent = parent }

        func update(_ next: NotesTextView, view: UITextView, typeSize: DynamicTypeSize) {
            let blocksChanged = drawn == nil || next.blocks != parent.blocks || typeSize != self.typeSize
            parent = next
            self.typeSize = typeSize
            if blocksChanged {
                text = NotesText(blocks: next.blocks)
                view.attributedText = text.string
                drawn = nil
                stroke = nil
            }
            let marks = next.marks
            usePens(in: view)
            if drawn?.highlights != marks.highlights || drawn?.matches != marks.matches || drawn?.current != marks.current { draw(marks, in: view) }
            drawn = marks
            if let target = marks.target, target.token != handledTarget {
                handledTarget = target.token
                reveal(target, in: view)
            }
        }

        private func draw(_ marks: NotesMarks, in view: UITextView) {
            // While the marker is down, the page shows what lifting the finger gives.
            var marks = marks
            if let stroke, let marker = marks.marker, let web = text.web(stroke.words) { marks.highlights = NotesHighlights.painted(marks.highlights, web, marker.color) }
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
            guard parent.marks.editable, let picker = parent.picker else { return }
            guard view.selectedRange.length > 0, let web = text.web(text.words(view.selectedRange)) else {
                if opened != nil { opened = nil; usePens(in: view) }
                return picker.ended(in: view)
            }
            picker.set(NotesPick(range: web, region: opened?.region, part: opened?.part), in: view)
        }

        // MARK: Marking

        /// With the marker in hand a finger does not select text, except to change a highlight that was tapped.
        private func usePens(in view: UITextView) {
            let isMarking = parent.marks.marker != nil && opened == nil
            for pen in pens where pen.isEnabled != isMarking { pen.isEnabled = isMarking }
            if view.isSelectable == isMarking { view.isSelectable = !isMarking }
        }

        @objc func marked(_ pen: UIGestureRecognizer) {
            guard let view = pen.view as? UITextView else { return }
            var point = pen.location(in: view)
            switch pen.state {
            case .began:
                parent.picker?.clear()
                // The finger already moved a little before a drag was recognised.
                if let drag = pen as? UIPanGestureRecognizer { let moved = drag.translation(in: view); point.x -= moved.x; point.y -= moved.y }
                guard let start = character(at: point, in: view) else { return }
                stroke = (start, text.words(NSRange(location: start, length: 1)))
                UISelectionFeedbackGenerator().selectionChanged()
                follow(pen.location(in: view), in: view)
                draw(parent.marks, in: view)
            case .changed: follow(point, in: view)
            case .ended:
                guard let done = stroke, let marker = parent.marks.marker else { break }
                follow(point, in: view)
                let words = stroke?.words ?? done.words
                stroke = nil
                if let web = text.web(words) { parent.paint(web, marker.color); UIImpactFeedbackGenerator(style: .light).impactOccurred() }
            default: stroke = nil; draw(parent.marks, in: view)
            }
        }
        private func follow(_ point: CGPoint, in view: UITextView) {
            guard let stroke, let now = character(at: point, in: view) else { return }
            let words = text.words(NSRange(location: min(stroke.start, now), length: abs(now - stroke.start) + 1))
            guard words != stroke.words else { return }
            self.stroke?.words = words
            draw(parent.marks, in: view)
        }
        private func character(at point: CGPoint, in view: UITextView) -> Int? {
            guard text.string.length > 0, let position = view.closestPosition(to: point) else { return nil }
            var index = view.offset(from: view.beginningOfDocument, to: position)
            // The closest gap can be behind the letter that was touched.
            if index > 0, let gap = view.position(from: view.beginningOfDocument, offset: index), view.caretRect(for: gap).midX > point.x, abs(view.caretRect(for: gap).midY - point.y) < view.caretRect(for: gap).height { index -= 1 }
            return min(max(0, index), text.string.length - 1)
        }

        // MARK: Tapping

        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard recognizer === pens.first, let drag = recognizer as? UIPanGestureRecognizer else { return true }
            let speed = drag.velocity(in: drag.view)
            return abs(speed.x) > abs(speed.y)
        }
        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { !pens.contains(recognizer) }
        /// Scrolling and swiping back wait until it is clear that this is not a line with the marker.
        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            recognizer === pens.first && other is UIPanGestureRecognizer && !pens.contains(other)
        }

        @objc func tapped(_ tap: UITapGestureRecognizer) {
            guard parent.marks.editable, let view = tap.view as? UITextView, view.selectedRange.length == 0 || !view.isFirstResponder else { return }
            let point = tap.location(in: view)
            guard let touched = view.characterRange(at: point), view.firstRect(for: touched).insetBy(dx: -4, dy: -4).contains(point) else { return }
            touch(view.offset(from: view.beginningOfDocument, to: touched.start), in: view)
        }

        /// A tap on a highlight opens it for changes. With the marker in hand, a tap on other text marks the word.
        func touch(_ index: Int, in view: UITextView) {
            guard let web = text.web(NSRange(location: index, length: 1)) else { return }
            let marker = parent.marks.marker
            if let region = parent.region(web.lowerBound) {
                if marker == .eraser { return parent.paint(region, nil) }
                let shown = text.display(region)
                guard let first = shown.first, let last = shown.last, let part = text.web(NSRange(location: first.location, length: last.location + last.length - first.location)) else { return }
                opened = (region, part)
                usePens(in: view)
                // The system's own tap ends a selection, so this one follows it.
                DispatchQueue.main.async { [weak self, weak view] in
                    guard let self, let view, self.opened != nil else { return }
                    view.becomeFirstResponder()
                    view.selectedRange = NSRange(location: first.location, length: last.location + last.length - first.location)
                    self.textViewDidChangeSelection(view)
                }
            } else if let color = marker?.color, let word = text.web(text.words(NSRange(location: index, length: 1))) {
                parent.paint(word, color)
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
            }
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

    /// A selection on screen as whole words, without white space at the ends. Words never run on into the next block.
    func words(_ range: NSRange) -> NSRange {
        let source = string.string as NSString
        var first = max(0, range.location), last = min(range.location + range.length, source.length)
        func isWord(_ index: Int) -> Bool {
            let unit = source.character(at: index)
            guard let scalar = UnicodeScalar(unit) else { return true } // Half of an emoji or a rare letter.
            if CharacterSet.alphanumerics.contains(scalar) { return true }
            // An apostrophe or a point inside a word: don't, 3.5, notes.pdf.
            guard "'’.".unicodeScalars.contains(scalar), index > 0, index + 1 < source.length else { return false }
            return [index - 1, index + 1].allSatisfy { UnicodeScalar(source.character(at: $0)).map(CharacterSet.alphanumerics.contains) ?? true }
        }
        func isSpace(_ index: Int) -> Bool { UnicodeScalar(source.character(at: index)).map(CharacterSet.whitespacesAndNewlines.contains) ?? false }
        while first < last, isSpace(first) { first += 1 }
        while last > first, isSpace(last - 1) { last -= 1 }
        guard last > first else { return NSRange(location: first, length: 0) }
        if isWord(first) { while first > 0, isWord(first - 1) { first -= 1 } }
        if isWord(last - 1) { while last < source.length, isWord(last) { last += 1 } }
        return NSRange(location: first, length: last - first)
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
