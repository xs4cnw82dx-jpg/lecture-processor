#if os(iOS)
import SwiftUI
import UIKit

/// The text field of the notes editor. UIKit tells exactly what is typed where, and makes the buttons part of undo.
struct NotesTextField: UIViewRepresentable {
    @Binding var text: String
    var typing: NotesTyping
    /// Where writing starts, in characters. Without it the keyboard waits for a tap.
    var cursor: Int?

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UITextView {
        let view = Field()
        view.font = UIFont.preferredFont(forTextStyle: .body)
        view.adjustsFontForContentSizeCategory = true
        view.textColor = UIColor(Color.ink)
        view.backgroundColor = .clear
        view.textContainerInset = UIEdgeInsets(top: 10, left: 12, bottom: 24, right: 12)
        view.alwaysBounceVertical = true
        view.keyboardDismissMode = .interactive
        view.accessibilityLabel = loc("Notes")
        // Otherwise iOS makes a dash of "---" and curly quotes in code, and those mean something else.
        view.smartDashesType = .no
        view.smartQuotesType = .no
        view.text = text
        view.delegate = context.coordinator
        // Back from the preview, writing goes on where it stopped.
        view.start = typing.place ?? cursor.map { NSRange(text.index(text.startIndex, offsetBy: min($0, text.count))..., in: text).location }
        typing.view = view
        // This field is new, also after the preview, and has nothing to undo yet.
        if typing.canUndo { DispatchQueue.main.async { typing.canUndo = false } }
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.parent = self
        guard view.text != text else { return }
        let place = view.selectedRange
        view.text = text
        view.selectedRange = NSRange(location: min(place.location, (text as NSString).length), length: 0)
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: NotesTextField
        init(_ parent: NotesTextField) { self.parent = parent }

        func textViewDidBeginEditing(_ view: UITextView) { parent.typing.isFocused = true }
        func textViewDidEndEditing(_ view: UITextView) { parent.typing.isFocused = false }
        func textViewDidChange(_ view: UITextView) {
            parent.text = view.text
            parent.typing.canUndo = view.undoManager?.canUndo ?? false
        }
        func textViewDidChangeSelection(_ view: UITextView) { if view.isFirstResponder { parent.typing.place = view.selectedRange.location } }
        /// Return in a list starts the next item, and ends the list on an empty item.
        func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText typed: String) -> Bool {
            guard typed == "\n", let place = Range(range, in: view.text) else { return true }
            let text = view.text.replacingCharacters(in: place, with: "\n")
            guard let edit = NotesEdit.newLine(in: text, at: text.index(text.startIndex, offsetBy: view.text.distance(from: view.text.startIndex, to: place.lowerBound) + 1)) else { return true }
            parent.typing.apply(edit)
            return false
        }
    }

    /// Opens the keyboard as soon as it is on screen, and keeps the cursor in sight when the keyboard takes its room.
    private final class Field: UITextView {
        var start: Int?
        private var height: CGFloat = 0
        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil, let start else { return }
            self.start = nil
            becomeFirstResponder()
            selectedRange = NSRange(location: start, length: 0)
        }
        override func layoutSubviews() {
            super.layoutSubviews()
            guard bounds.height != height else { return }
            height = bounds.height
            if isFirstResponder { DispatchQueue.main.async { [weak self] in if let self { self.scrollRangeToVisible(self.selectedRange) } } }
        }
    }
}

/// What the bar with formats does in the text field.
@Observable
final class NotesTyping {
    fileprivate(set) var isFocused = false
    fileprivate(set) var canUndo = false
    @ObservationIgnored fileprivate weak var view: UITextView?
    @ObservationIgnored fileprivate var place: Int?

    /// Changes the text around the cursor or the selection.
    func format(_ change: (String, Range<String.Index>) -> NotesEdit) {
        guard let view, let text = view.text else { return }
        apply(change(text, Range(view.selectedRange, in: text) ?? text.endIndex..<text.endIndex))
    }
    func undo() {
        view?.undoManager?.undo()
        if let view { view.delegate?.textViewDidChange?(view) }
    }
    func hideKeyboard() { view?.resignFirstResponder() }

    /// Replaces only what differs, so undo takes back this one change.
    fileprivate func apply(_ edit: NotesEdit) {
        guard let view else { return }
        let old = Array(view.text.utf16), new = Array(edit.text.utf16), limit = min(old.count, new.count)
        var start = 0, end = 0
        while start < limit, old[start] == new[start] { start += 1 }
        while end < limit - start, old[old.count - 1 - end] == new[new.count - 1 - end] { end += 1 }
        // Not in the middle of an emoji.
        if start > 0, UTF16.isLeadSurrogate(old[start - 1]) { start -= 1 }
        if end > 0, UTF16.isTrailSurrogate(old[old.count - end]) { end -= 1 }
        guard let from = view.position(from: view.beginningOfDocument, offset: start), let to = view.position(from: from, offset: old.count - end - start), let range = view.textRange(from: from, to: to) else { return }
        view.replace(range, withText: String(decoding: new[start..<(new.count - end)], as: UTF16.self))
        let text = view.text ?? "", first = text.index(text.startIndex, offsetBy: min(edit.selection.lowerBound, text.count)), last = text.index(first, offsetBy: min(edit.selection.count, text.distance(from: first, to: text.endIndex)))
        view.selectedRange = NSRange(first..<last, in: text)
        view.delegate?.textViewDidChange?(view)
        view.scrollRangeToVisible(view.selectedRange)
    }
}
#endif
