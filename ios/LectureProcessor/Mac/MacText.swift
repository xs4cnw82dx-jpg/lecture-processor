#if os(macOS)
import PDFKit
import SwiftUI

/// A menu item that runs a closure.
final class MenuAction: NSMenuItem {
    private let run: () -> Void
    init(_ title: String, icon: String? = nil, tint: NSColor? = nil, items: [NSMenuItem] = [], run: @escaping () -> Void = {}) {
        self.run = run
        super.init(title: title, action: items.isEmpty ? #selector(runAction) : nil, keyEquivalent: "")
        target = self
        if let icon, let symbol = NSImage(systemSymbolName: icon, accessibilityDescription: nil) {
            image = tint.map { symbol.withSymbolConfiguration(.init(paletteColors: [$0])) ?? symbol } ?? symbol
        }
        if !items.isEmpty { submenu = NSMenu(title: title); items.forEach { submenu?.addItem($0) } }
    }
    @available(*, unavailable) required init(coder: NSCoder) { fatalError() }
    @objc private func runAction() { run() }
}

extension NSMenu {
    /// Own actions above those of the system.
    func putFirst(_ items: [NSMenuItem]) {
        guard !items.isEmpty else { return }
        insertItem(.separator(), at: 0)
        for item in items.reversed() { insertItem(item, at: 0) }
    }
}

/// Selectable text that is as high as its contents, for in a page that scrolls.
class MacTextView: NSTextView {
    /// A click on a letter, without selecting anything.
    var onClick: ((Int) -> Void)?
    /// With the marker in hand the mouse paints instead of selecting. Gets the letter and whether the button went down, moves or went up.
    enum Stroke { case began, moved, ended }
    var onPaint: ((Int, Stroke) -> Void)?

    static func make<T: MacTextView>(_ type: T.Type = MacTextView.self) -> T {
        let view = T(usingTextLayoutManager: false)
        view.isEditable = false
        view.isSelectable = true
        view.drawsBackground = false
        view.textContainerInset = .zero
        view.textContainer?.lineFragmentPadding = 0
        view.textContainer?.widthTracksTextView = true
        view.isVerticallyResizable = false
        view.isHorizontallyResizable = false
        view.usesFindBar = false
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return view
    }

    func height(for width: CGFloat) -> CGFloat {
        guard let container = textContainer, let layout = layoutManager else { return 0 }
        if abs(frame.width - width) > 0.5 { setFrameSize(NSSize(width: width, height: frame.height)) }
        container.containerSize = NSSize(width: width, height: .greatestFiniteMagnitude)
        layout.ensureLayout(for: container)
        return ceil(layout.usedRect(for: container).height)
    }

    /// The letter under the mouse, or nil next to the text.
    func letter(at event: NSEvent, nearest: Bool = false) -> Int? {
        guard let container = textContainer, let layout = layoutManager, layout.numberOfGlyphs > 0 else { return nil }
        let point = convert(event.locationInWindow, from: nil), origin = textContainerOrigin, place = CGPoint(x: point.x - origin.x, y: point.y - origin.y)
        let glyph = layout.glyphIndex(for: place, in: container)
        if !nearest, !layout.boundingRect(forGlyphRange: NSRange(location: glyph, length: 1), in: container).insetBy(dx: -4, dy: -4).contains(place) { return nil }
        return layout.characterIndexForGlyph(at: glyph)
    }
    func box(of range: NSRange) -> CGRect {
        guard let container = textContainer, let layout = layoutManager else { return .zero }
        layout.ensureLayout(for: container)
        return layout.boundingRect(forGlyphRange: layout.glyphRange(forCharacterRange: range, actualCharacterRange: nil), in: container).offsetBy(dx: textContainerOrigin.x, dy: textContainerOrigin.y)
    }

    override func mouseDown(with event: NSEvent) {
        if let onPaint {
            guard let first = letter(at: event, nearest: true) else { return }
            onPaint(first, .began)
            var last = first
            // Until the button is up, every movement belongs to this stroke.
            while let next = window?.nextEvent(matching: [.leftMouseDragged, .leftMouseUp]) {
                last = letter(at: next, nearest: true) ?? last
                if next.type == .leftMouseUp { break }
                autoscroll(with: next)
                onPaint(last, .moved)
            }
            onPaint(last, .ended)
            return
        }
        // Selecting takes until the button is up.
        super.mouseDown(with: event)
        if event.clickCount == 1, selectedRange().length == 0, let index = letter(at: event) { onClick?(index) }
    }
    override func resetCursorRects() { if onPaint != nil { addCursorRect(visibleRect, cursor: .crosshair) } else { super.resetCursorRects() } }
}

// MARK: Notes

/// Selectable text of one or more blocks of notes, with highlights, search results and the marker.
struct NotesTextView: NSViewRepresentable {
    var blocks: [NotesDocument.Block]
    var marks: NotesMarks
    var picker: NotesPicker?
    var paint: (Range<Int>, NotesHighlightColor?) -> Void
    var region: (Int) -> Range<Int>?

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> MacTextView {
        let view = MacTextView.make()
        view.linkTextAttributes = [.foregroundColor: NSColor(Color.brand), .underlineStyle: NSUnderlineStyle.single.rawValue, .cursor: NSCursor.pointingHand]
        view.delegate = context.coordinator
        view.onClick = { [weak view] index in if let view { context.coordinator.clicked(index, in: view) } }
        return view
    }
    func updateNSView(_ view: MacTextView, context: Context) { context.coordinator.update(self, view: view, scale: TypeScale.shared.factor) }
    func sizeThatFits(_ proposal: ProposedViewSize, nsView: MacTextView, context: Context) -> CGSize? {
        guard let width = proposal.width, width > 0, width.isFinite else { return nil }
        return CGSize(width: width, height: nsView.height(for: width))
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
        private var parent: NotesTextView
        private var text = NotesText(blocks: [])
        private var drawn: NotesMarks?
        private var scale: CGFloat = 0
        private var handledTarget: UUID?
        /// The highlight that was clicked to change it, and the part of it in this view.
        private var opened: (region: Range<Int>, part: Range<Int>)?
        /// Where the marker went down, and the words it covers now.
        private var stroke: (start: Int, words: NSRange)?

        init(_ parent: NotesTextView) { self.parent = parent }

        func update(_ next: NotesTextView, view: MacTextView, scale: CGFloat) {
            let blocksChanged = drawn == nil || next.blocks != parent.blocks || scale != self.scale
            parent = next
            self.scale = scale
            if blocksChanged {
                text = NotesText(blocks: next.blocks)
                view.textStorage?.setAttributedString(text.string)
                (drawn, stroke) = (nil, nil)
            }
            let marks = next.marks
            if (marks.marker != nil) != (view.onPaint != nil) {
                view.onPaint = marks.marker == nil ? nil : { [weak self, weak view] index, step in if let view { self?.paint(index, step, in: view) } }
                view.window?.invalidateCursorRects(for: view)
            }
            if drawn?.highlights != marks.highlights || drawn?.matches != marks.matches || drawn?.current != marks.current { draw(marks, in: view) }
            drawn = marks
            if let target = marks.target, target.token != handledTarget {
                handledTarget = target.token
                reveal(target, in: view)
            }
        }

        private func draw(_ marks: NotesMarks, in view: MacTextView) {
            guard let storage = view.textStorage else { return }
            // While the marker is down, the page shows what lifting it gives.
            var marks = marks
            if let stroke, let marker = marks.marker, let web = text.web(stroke.words) { marks.highlights = NotesHighlights.painted(marks.highlights, web, marker.color) }
            storage.beginEditing()
            storage.removeAttribute(.backgroundColor, range: NSRange(location: 0, length: storage.length))
            for range in text.codeRanges { storage.addAttribute(.backgroundColor, value: NSColor(Color.surfaceSoft), range: range) }
            for item in marks.highlights { for range in text.display(item.start..<item.end) { storage.addAttribute(.backgroundColor, value: NSColor(item.color.color), range: range) } }
            for match in marks.matches { for range in text.display(match) { storage.addAttribute(.backgroundColor, value: NSColor(match == marks.current ? NotesText.currentMatch : NotesText.match), range: range) } }
            storage.endEditing()
        }

        /// Scrolls the page to an exact line. SwiftUI can only scroll to a whole part.
        private func reveal(_ target: NotesTarget, in view: MacTextView) {
            Task { [weak self, weak view] in
                // A part that just came into view gets its final position after a layout pass.
                for delay in [60, 260] {
                    try? await Task.sleep(for: .milliseconds(delay))
                    guard let self, let view, view.window != nil, self.handledTarget == target.token, let range = self.text.display(target.range).first, let scroll = view.enclosingScrollView, let page = scroll.documentView else { return }
                    let box = page.convert(view.box(of: range), from: view), visible = scroll.contentView.bounds.height
                    let top = target.toTop ? box.minY - 24 : box.midY - visible * 0.4
                    scroll.contentView.scroll(to: CGPoint(x: scroll.contentView.bounds.minX, y: min(max(0, top), max(0, page.bounds.height - visible))))
                    scroll.reflectScrolledClipView(scroll.contentView)
                }
            }
        }

        // MARK: Selecting

        func textViewDidChangeSelection(_ notification: Notification) { if let view = notification.object as? MacTextView { selectionChanged(in: view) } }
        private func selectionChanged(in view: MacTextView) {
            guard parent.marks.editable, let picker = parent.picker else { return }
            let range = view.selectedRange()
            guard range.length > 0, let web = text.web(text.words(range)) else { opened = nil; return picker.ended(in: view) }
            let pick = NotesPick(range: web, region: opened?.region, part: opened?.part)
            // AppKit also calls this while SwiftUI updates the view.
            DispatchQueue.main.async { picker.set(pick, in: view) { [weak view] in if let view { view.setSelectedRange(NSRange(location: view.selectedRange().location, length: 0)) } } }
        }

        func textView(_ view: NSTextView, menu: NSMenu, for event: NSEvent, at index: Int) -> NSMenu? {
            guard parent.marks.editable, view.selectedRange().length > 0, let web = text.web(text.words(view.selectedRange())) else { return menu }
            var items: [NSMenuItem] = NotesHighlightColor.allCases.map { color in MenuAction(color.label, icon: "circle.fill", tint: NSColor(color.color)) { [weak self, weak view] in self?.parent.paint(web, color); self?.parent.picker?.clear(); view?.setSelectedRange(NSRange(location: index, length: 0)) } }
            if parent.marks.highlights.contains(where: { $0.end > web.lowerBound && $0.start < web.upperBound }) { items.append(MenuAction(loc("Remove highlight"), icon: "eraser") { [weak self] in self?.parent.paint(web, nil); self?.parent.picker?.clear() }) }
            menu.putFirst([MenuAction(loc("Highlight"), icon: "highlighter", items: items)])
            return menu
        }

        // MARK: Marking

        private func paint(_ index: Int, _ step: MacTextView.Stroke, in view: MacTextView) {
            switch step {
            case .began:
                parent.picker?.clear()
                stroke = (index, text.words(NSRange(location: index, length: 1)))
                draw(parent.marks, in: view)
            case .moved: follow(index, in: view)
            case .ended:
                follow(index, in: view)
                guard let done = stroke, let marker = parent.marks.marker else { return }
                stroke = nil
                // A click on a highlight takes it out with the eraser, and otherwise opens it for changes.
                if done.start == index, let web = text.web(NSRange(location: index, length: 1)), parent.region(web.lowerBound) != nil { draw(parent.marks, in: view); return clicked(index, in: view) }
                if let web = text.web(done.words) { parent.paint(web, marker.color) } else { draw(parent.marks, in: view) }
            }
        }
        private func follow(_ index: Int, in view: MacTextView) {
            guard let stroke else { return }
            let words = text.words(NSRange(location: min(stroke.start, index), length: abs(index - stroke.start) + 1))
            guard words != stroke.words else { return }
            self.stroke?.words = words
            draw(parent.marks, in: view)
        }

        /// A click on a highlight opens it for changes.
        func clicked(_ index: Int, in view: MacTextView) {
            guard parent.marks.editable, let web = text.web(NSRange(location: index, length: 1)), let region = parent.region(web.lowerBound) else { return }
            if parent.marks.marker == .eraser { return parent.paint(region, nil) }
            let shown = text.display(region)
            guard let first = shown.first, let last = shown.last else { return }
            let whole = NSRange(location: first.location, length: last.location + last.length - first.location)
            guard let part = text.web(whole) else { return }
            opened = (region, part)
            view.window?.makeFirstResponder(view)
            view.setSelectedRange(whole)
            selectionChanged(in: view)
        }
    }
}

// MARK: Writing notes

/// The text field of the notes editor.
struct NotesTextField: NSViewRepresentable {
    @Binding var text: String
    var typing: NotesTyping
    /// Where writing starts, in characters.
    var cursor: Int?

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> NSScrollView {
        let view = NSTextView(usingTextLayoutManager: false)
        view.isRichText = false
        view.allowsUndo = true
        view.usesFindBar = true
        view.isIncrementalSearchingEnabled = true
        view.drawsBackground = false
        view.textColor = NSColor(Color.ink)
        view.textContainerInset = NSSize(width: 14, height: 14)
        view.isVerticallyResizable = true
        view.autoresizingMask = .width
        view.textContainer?.widthTracksTextView = true
        view.setAccessibilityLabel(loc("Notes"))
        // Otherwise macOS makes a dash of "---" and curly quotes in code, and those mean something else.
        view.isAutomaticDashSubstitutionEnabled = false
        view.isAutomaticQuoteSubstitutionEnabled = false
        view.string = text
        view.delegate = context.coordinator
        typing.view = view
        // This field is new, also after the preview, and has nothing to undo yet.
        if typing.canUndo { DispatchQueue.main.async { typing.canUndo = false } }
        let scroll = NSScrollView()
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.documentView = view
        // Back from the preview, writing goes on where it stopped.
        let start = typing.place ?? cursor.map { NSRange(text.index(text.startIndex, offsetBy: min($0, text.count))..., in: text).location }
        if let start {
            DispatchQueue.main.async {
                view.window?.makeFirstResponder(view)
                view.setSelectedRange(NSRange(location: min(start, (view.string as NSString).length), length: 0))
                view.scrollRangeToVisible(view.selectedRange())
            }
        }
        return scroll
    }
    func updateNSView(_ scroll: NSScrollView, context: Context) {
        context.coordinator.parent = self
        guard let view = scroll.documentView as? NSTextView else { return }
        // Setting it lays out the whole text again, and this runs after every letter.
        let font = NSFont.app(.body)
        if view.font != font { view.font = font }
        guard view.string != text else { return }
        let place = view.selectedRange()
        view.string = text
        view.setSelectedRange(NSRange(location: min(place.location, (text as NSString).length), length: 0))
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: NotesTextField
        init(_ parent: NotesTextField) { self.parent = parent }

        func textDidBeginEditing(_ notification: Notification) { parent.typing.isFocused = true }
        func textDidEndEditing(_ notification: Notification) { parent.typing.isFocused = false }
        func textDidChange(_ notification: Notification) {
            guard let view = notification.object as? NSTextView else { return }
            parent.text = view.string
            parent.typing.canUndo = view.undoManager?.canUndo ?? false
        }
        func textViewDidChangeSelection(_ notification: Notification) {
            guard let view = notification.object as? NSTextView, view.window?.firstResponder === view else { return }
            parent.typing.place = view.selectedRange().location
        }
        /// Return in a list starts the next item, and ends the list on an empty item.
        func textView(_ view: NSTextView, shouldChangeTextIn range: NSRange, replacementString typed: String?) -> Bool {
            guard typed == "\n", let place = Range(range, in: view.string) else { return true }
            let text = view.string.replacingCharacters(in: place, with: "\n")
            guard let edit = NotesEdit.newLine(in: text, at: text.index(text.startIndex, offsetBy: view.string.distance(from: view.string.startIndex, to: place.lowerBound) + 1)) else { return true }
            parent.typing.apply(edit)
            return false
        }
    }
}

/// What the bar with formats does in the text field.
@Observable
final class NotesTyping {
    fileprivate(set) var isFocused = false
    fileprivate(set) var canUndo = false
    @ObservationIgnored fileprivate weak var view: NSTextView?
    @ObservationIgnored fileprivate var place: Int?

    /// Changes the text around the cursor or the selection.
    func format(_ change: (String, Range<String.Index>) -> NotesEdit) {
        guard let view else { return }
        let text = view.string
        apply(change(text, Range(view.selectedRange(), in: text) ?? text.endIndex..<text.endIndex))
        view.window?.makeFirstResponder(view)
    }
    func undo() { view?.undoManager?.undo() }
    func hideKeyboard() {}

    /// Replaces only what differs, so undo takes back this one change.
    fileprivate func apply(_ edit: NotesEdit) {
        guard let view else { return }
        let old = Array(view.string.utf16), new = Array(edit.text.utf16), limit = min(old.count, new.count)
        var start = 0, end = 0
        while start < limit, old[start] == new[start] { start += 1 }
        while end < limit - start, old[old.count - 1 - end] == new[new.count - 1 - end] { end += 1 }
        // Not in the middle of an emoji.
        if start > 0, UTF16.isLeadSurrogate(old[start - 1]) { start -= 1 }
        if end > 0, UTF16.isTrailSurrogate(old[old.count - end]) { end -= 1 }
        view.breakUndoCoalescing()
        view.insertText(String(decoding: new[start..<(new.count - end)], as: UTF16.self), replacementRange: NSRange(location: start, length: old.count - end - start))
        let text = view.string, first = text.index(text.startIndex, offsetBy: min(edit.selection.lowerBound, text.count)), last = text.index(first, offsetBy: min(edit.selection.count, text.distance(from: first, to: text.endIndex)))
        view.setSelectedRange(NSRange(first..<last, in: text))
        view.scrollRangeToVisible(view.selectedRange())
    }
}

// MARK: Transcripts

/// The transcript of a voice note. Selecting words offers highlight colours in the menu of the right mouse button.
struct VoiceTranscriptText: NSViewRepresentable {
    var text: String
    var highlights: VoiceHighlights
    /// Start and end in UTF-16 units and a colour, or nil to erase.
    var onMark: (Int, Int, VoiceHighlights.Color?) -> Void

    fileprivate struct Content: Equatable { var text: String; var highlights: VoiceHighlights; var scale: CGFloat }

    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeNSView(context: Context) -> MacTextView {
        let view = MacTextView.make()
        view.delegate = context.coordinator
        return view
    }
    func updateNSView(_ view: MacTextView, context: Context) {
        context.coordinator.parent = self
        let content = Content(text: text, highlights: highlights, scale: TypeScale.shared.factor)
        guard context.coordinator.content != content else { return }
        context.coordinator.content = content
        view.textStorage?.setAttributedString(VoiceHighlights.attributed(text, highlights))
    }
    func sizeThatFits(_ proposal: ProposedViewSize, nsView: MacTextView, context: Context) -> CGSize? {
        guard let width = proposal.width, width.isFinite, width > 0 else { return nil }
        return CGSize(width: width, height: nsView.height(for: width))
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: VoiceTranscriptText
        fileprivate var content: Content?
        init(_ parent: VoiceTranscriptText) { self.parent = parent }

        func textView(_ view: NSTextView, menu: NSMenu, for event: NSEvent, at index: Int) -> NSMenu? {
            let range = view.selectedRange(), start = range.location, end = range.location + range.length
            guard range.length > 0 else { return menu }
            func mark(_ color: VoiceHighlights.Color?) -> () -> Void { { [weak self, weak view] in view?.setSelectedRange(NSRange(location: end, length: 0)); self?.parent.onMark(start, end, color) } }
            var items: [NSMenuItem] = VoiceHighlights.Color.allCases.map { MenuAction($0.name, icon: "circle.fill", tint: $0.dot, run: mark($0)) }
            if parent.highlights.ranges.contains(where: { $0.end > start && $0.start < end }) { items.append(MenuAction(loc("Remove highlight"), icon: "eraser", run: mark(nil))) }
            menu.putFirst([MenuAction(loc("Highlight"), icon: "highlighter", items: items)])
            return menu
        }
    }
}

/// An interview. Selecting a passage offers coding, and a click on a coded passage opens it.
struct CodingTranscriptText: NSViewRepresentable {
    typealias Mark = CodingMark
    typealias Action = CodingTranscriptAction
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

    func makeCoordinator() -> Coordinator {
        let coordinator = Coordinator(self)
        coordinator.cleared = cleared
        return coordinator
    }
    func makeNSView(context: Context) -> NSScrollView {
        let view = MacTextView.make()
        view.textContainerInset = NSSize(width: 20, height: 16)
        view.isVerticallyResizable = true
        view.autoresizingMask = .width
        view.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
        view.usesFindBar = true
        view.isIncrementalSearchingEnabled = true
        view.delegate = context.coordinator
        view.onClick = { context.coordinator.clicked($0) }
        let scroll = NSScrollView()
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.automaticallyAdjustsContentInsets = false
        scroll.documentView = view
        return scroll
    }
    func updateNSView(_ scroll: NSScrollView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        guard let view = scroll.documentView as? MacTextView, let storage = view.textStorage else { return }
        if coordinator.cleared != cleared {
            coordinator.cleared = cleared
            view.setSelectedRange(NSRange(location: view.selectedRange().upperBound, length: 0))
        }
        if scroll.contentInsets.bottom != bottomInset { scroll.contentInsets.bottom = bottomInset }
        if coordinator.shownText != layout.string || coordinator.scale != TypeScale.shared.factor {
            (coordinator.shownText, coordinator.scale, coordinator.marks) = (layout.string, TypeScale.shared.factor, [])
            storage.setAttributedString(CodingMark.attributed(layout))
        }
        if coordinator.marks != marks {
            CodingMark.color(storage, old: coordinator.marks, new: marks)
            coordinator.marks = marks
        }
        if let focus, coordinator.focus != focus {
            coordinator.focus = focus
            let range = marks.first { $0.quoteID == focus.quoteID }?.ranges.first
            DispatchQueue.main.async { if let range { coordinator.show(range, in: view) } }
        }
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: CodingTranscriptText
        var shownText: String?
        var scale: CGFloat = 0
        var marks: [Mark] = []
        var focus: CodingModel.Focus?
        var cleared = 0
        init(_ parent: CodingTranscriptText) { self.parent = parent }

        func textViewDidChangeSelection(_ notification: Notification) {
            guard let view = notification.object as? NSTextView else { return }
            let range = view.selectedRange()
            // AppKit also calls this while SwiftUI updates the view.
            Task { @MainActor in parent.onSelect(parent.layout.selection(range)) }
        }
        func textView(_ view: NSTextView, menu: NSMenu, for event: NSEvent, at index: Int) -> NSMenu? {
            guard view.selectedRange().length > 0 else { return menu }
            var items = [MenuAction(loc("Code"), icon: "tag") { [weak self] in self?.parent.onAction(.code) }]
            if let quick = parent.quickCode { items.append(MenuAction(loc("Code as “\(quick)”")) { [weak self] in self?.parent.onAction(.quickCode) }) }
            items.append(MenuAction(loc("In vivo code")) { [weak self] in self?.parent.onAction(.inVivo) })
            menu.putFirst(items)
            return menu
        }
        func clicked(_ index: Int) {
            // The shortest passage under the mouse is the most specific one.
            let hit = marks.filter { $0.ranges.contains { NSLocationInRange(index, $0) } }.min { $0.ranges.reduce(0) { $0 + $1.length } < $1.ranges.reduce(0) { $0 + $1.length } }
            if let hit { parent.onOpen(hit.quoteID) }
        }
        /// Brings a passage to the middle of the window and lights it up for a moment.
        func show(_ range: NSRange, in view: MacTextView) {
            guard let scroll = view.enclosingScrollView else { return }
            let box = view.box(of: range), visible = scroll.contentView.bounds.height - scroll.contentInsets.bottom
            scroll.contentView.scroll(to: CGPoint(x: 0, y: min(max(0, box.minY - visible * 0.35), max(0, view.frame.height - visible))))
            scroll.reflectScrolledClipView(scroll.contentView)
            view.showFindIndicator(for: range)
        }
    }
}

// MARK: PDF

/// Shows a PDF, with own actions in the menu of selected text.
final class ReaderPDFView: PDFView {
    var actions: () -> [NSMenuItem] = { [] }
    var onSize: () -> Void = {}
    /// A click that does not select anything.
    var onClick: (CGPoint) -> Void = { _ in }
    private var width: CGFloat = 0
    private var pressed: CGPoint?

    override func menu(for event: NSEvent) -> NSMenu? {
        let menu = super.menu(for: event) ?? NSMenu()
        menu.putFirst(actions())
        return menu
    }
    override func setFrameSize(_ size: NSSize) {
        super.setFrameSize(size)
        if abs(size.width - width) > 1 {
            width = size.width
            // PDFKit only knows the new size after this layout.
            DispatchQueue.main.async { [weak self] in self?.onSize() }
        }
    }
    override func mouseDown(with event: NSEvent) {
        pressed = event.clickCount == 1 ? convert(event.locationInWindow, from: nil) : nil
        super.mouseDown(with: event)
        // Selecting can take until the button is up.
        if NSEvent.pressedMouseButtons & 1 == 0 { released(at: window?.mouseLocationOutsideOfEventStream) }
    }
    override func mouseUp(with event: NSEvent) { super.mouseUp(with: event); released(at: event.locationInWindow) }
    private func released(at place: CGPoint?) {
        guard let start = pressed, let place else { return }
        pressed = nil
        let end = convert(place, from: nil)
        if hypot(end.x - start.x, end.y - start.y) < 4, currentSelection?.string?.isEmpty != false { onClick(start) }
    }
}

struct PDFCanvas: NSViewRepresentable {
    var view: ReaderPDFView
    func makeNSView(context: Context) -> ReaderPDFView { view }
    func updateNSView(_ view: ReaderPDFView, context: Context) {}
}
#endif
