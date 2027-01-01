import SwiftUI

/// A coded passage in the text.
struct CodingMark: Equatable {
    var quoteID: String
    var ranges: [NSRange]
    var color: String
    /// Underline in the colour of a second code.
    var second: String?
}

enum CodingTranscriptAction { case code, quickCode, inVivo }

extension CodingMark {
    private static var speakerFont: PlatformFont {
        #if os(iOS)
        UIFontMetrics(forTextStyle: .footnote).scaledFont(for: .systemFont(ofSize: 13, weight: .semibold))
        #else
        .systemFont(ofSize: PlatformFont.app(.subheadline).pointSize, weight: .semibold)
        #endif
    }

    static func attributed(_ layout: TranscriptLayout) -> NSAttributedString {
        let body = NSMutableParagraphStyle()
        body.lineSpacing = 5
        body.paragraphSpacing = 14
        let heading = NSMutableParagraphStyle()
        heading.paragraphSpacing = 4
        let result = NSMutableAttributedString(string: layout.string, attributes: [
            .font: PlatformFont.app(.body), .foregroundColor: PlatformColor(Color.ink), .paragraphStyle: body,
        ])
        let headingFont = speakerFont
        for piece in layout.pieces where piece.heading.length > 0 {
            result.addAttributes([.font: headingFont, .foregroundColor: PlatformColor(Color.muted), .paragraphStyle: heading], range: piece.heading)
        }
        return result
    }

    static func color(_ storage: NSTextStorage, old: [CodingMark], new: [CodingMark]) {
        storage.beginEditing()
        for range in old.flatMap(\.ranges) where range.upperBound <= storage.length {
            storage.removeAttribute(.backgroundColor, range: range)
            storage.removeAttribute(.underlineStyle, range: range)
            storage.removeAttribute(.underlineColor, range: range)
        }
        for mark in new {
            for range in mark.ranges where range.upperBound <= storage.length {
                storage.addAttribute(.backgroundColor, value: PlatformColor(CodingColor.named(mark.color).background), range: range)
                if let second = mark.second {
                    storage.addAttributes([.underlineStyle: NSUnderlineStyle.thick.rawValue, .underlineColor: PlatformColor(CodingColor.named(second).dot)], range: range)
                }
            }
        }
        storage.endEditing()
    }
}

#if os(iOS)
/// The interview as selectable text. Selecting a passage offers coding in the edit menu,
/// and a tap on a coded passage opens it.
struct CodingTranscriptText: UIViewRepresentable {
    typealias Mark = CodingMark
    var layout: TranscriptLayout
    var marks: [Mark]
    var focus: CodingModel.Focus?
    /// Name of the chosen code, offered as a direct action.
    var quickCode: String?
    /// Space for the bar that floats over the text.
    var bottomInset: CGFloat
    /// A new number drops the selection.
    var cleared: Int
    var onSelect: (CodingSelection?) -> Void
    var onAction: (Action) -> Void
    var onOpen: (String) -> Void
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    typealias Action = CodingTranscriptAction

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.backgroundColor = .clear
        view.alwaysBounceVertical = true
        view.textContainerInset = UIEdgeInsets(top: 12, left: 16, bottom: 12, right: 16)
        view.textContainer.lineFragmentPadding = 0
        view.delegate = context.coordinator
        let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.tapped(_:)))
        tap.delegate = context.coordinator
        view.addGestureRecognizer(tap)
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        if coordinator.cleared != cleared {
            coordinator.cleared = cleared
            view.selectedRange = NSRange(location: view.selectedRange.upperBound, length: 0)
        }
        if view.contentInset.bottom != bottomInset {
            view.contentInset.bottom = bottomInset
            view.verticalScrollIndicatorInsets.bottom = bottomInset
        }
        if coordinator.shownText != layout.string || coordinator.typeSize != typeSize {
            coordinator.shownText = layout.string
            coordinator.typeSize = typeSize
            coordinator.marks = []
            view.attributedText = CodingMark.attributed(layout)
        }
        if coordinator.marks != marks {
            CodingMark.color(view.textStorage, old: coordinator.marks, new: marks)
            coordinator.marks = marks
        }
        if let focus, coordinator.focus != focus {
            coordinator.focus = focus
            let range = marks.first { $0.quoteID == focus.quoteID }?.ranges.first
            DispatchQueue.main.async { if let range { coordinator.show(range, in: view, animated: !reduceMotion) } }
        }
    }

    func makeCoordinator() -> Coordinator {
        let coordinator = Coordinator(self)
        coordinator.cleared = cleared
        return coordinator
    }

    final class Coordinator: NSObject, UITextViewDelegate, UIGestureRecognizerDelegate {
        var parent: CodingTranscriptText
        var shownText: String?
        var typeSize: DynamicTypeSize?
        var marks: [Mark] = []
        var focus: CodingModel.Focus?
        var cleared = 0
        private var reveal: Task<Void, Never>?
        init(_ parent: CodingTranscriptText) { self.parent = parent }

        func textViewDidChangeSelection(_ view: UITextView) {
            let range = view.selectedRange
            reveal?.cancel()
            // UIKit also calls this while SwiftUI updates the view.
            Task { @MainActor in parent.onSelect(parent.layout.selection(range)) }
            guard range.length > 0 else { return }
            reveal = Task { @MainActor [weak view] in
                try? await Task.sleep(for: .milliseconds(500))
                guard !Task.isCancelled, let view, let end = view.selectedTextRange?.end else { return }
                // The floating bar must not cover the end of the selection.
                let caret = view.caretRect(for: end), limit = view.contentOffset.y + view.bounds.height - view.contentInset.bottom - 8
                if caret.maxY.isFinite, caret.maxY > limit { view.setContentOffset(CGPoint(x: 0, y: view.contentOffset.y + caret.maxY - limit), animated: true) }
            }
        }

        func textView(_ view: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]) -> UIMenu? {
            guard range.length > 0 else { return UIMenu(children: suggestedActions) }
            var actions = [UIAction(title: loc("Code"), image: UIImage(systemName: "tag")) { [weak self] _ in self?.parent.onAction(.code) }]
            if let quick = parent.quickCode { actions.append(UIAction(title: loc("Code as “\(quick)”")) { [weak self] _ in self?.parent.onAction(.quickCode) }) }
            actions.append(UIAction(title: loc("In vivo code")) { [weak self] _ in self?.parent.onAction(.inVivo) })
            return UIMenu(children: actions + suggestedActions)
        }

        @objc func tapped(_ tap: UITapGestureRecognizer) {
            guard let view = tap.view as? UITextView, view.selectedRange.length == 0,
                  let position = view.closestPosition(to: tap.location(in: view)) else { return }
            let index = view.offset(from: view.beginningOfDocument, to: position)
            // The shortest passage under the finger is the most specific one.
            let hit = marks.filter { $0.ranges.contains { NSLocationInRange(index, $0) } }.min { $0.ranges.reduce(0) { $0 + $1.length } < $1.ranges.reduce(0) { $0 + $1.length } }
            if let hit { parent.onOpen(hit.quoteID) }
        }
        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

        /// Brings a passage to the middle of the screen and lights it up for a moment.
        func show(_ range: NSRange, in view: UITextView, animated: Bool) {
            guard let start = view.position(from: view.beginningOfDocument, offset: range.location), let end = view.position(from: start, offset: range.length),
                  let textRange = view.textRange(from: start, to: end) else { return }
            // The text far below is only laid out when it comes near, so the first jump is a rough one.
            view.scrollRangeToVisible(range)
            view.layoutIfNeeded()
            let rect = view.firstRect(for: textRange)
            guard rect.minY.isFinite else { return }
            let visible = view.bounds.height - view.contentInset.bottom
            let limit = max(0, view.contentSize.height + view.contentInset.bottom - view.bounds.height)
            view.setContentOffset(CGPoint(x: 0, y: min(limit, max(0, rect.minY - visible * 0.35))), animated: animated)
            let storage = view.textStorage
            storage.addAttribute(.strokeWidth, value: -3, range: range)
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(1.2))
                if range.upperBound <= storage.length { storage.removeAttribute(.strokeWidth, range: range) }
            }
        }
    }
}
#endif
