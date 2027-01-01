import SwiftUI

/// A Markdown editor with a formatting bar and a preview. "Done" and closing keep the text, "Cancel" puts the old text back.
struct NotesEditor: View {
    @Binding var text: String
    /// Where writing starts, in characters. Without it the keyboard waits for a tap.
    var cursor: Int?

    @State private var typing = NotesTyping()
    @State private var original: String?
    @State private var previews = false
    @State private var confirmsCancel = false
    @Environment(\.dismiss) private var dismiss

    private var length: Int { text.unicodeScalars.count }

    var body: some View {
        NavigationStack {
            Group {
                if previews {
                    Screen { if text.trimmed.isEmpty { EmptyState("Nothing to preview", message: "Write some notes first.", icon: "text.book.closed") } else { NotesTextPane(text: text) } }
                } else {
                    NotesTextField(text: $text, typing: typing, cursor: cursor ?? (text.isEmpty ? 0 : nil))
                        .frame(maxWidth: Metrics.readableWidth)
                        .overlay(alignment: .topLeading) {
                            if text.isEmpty { Text("Write your notes here").foregroundStyle(Color.muted).padding(.horizontal, 17).padding(.top, 10).allowsHitTesting(false).accessibilityHidden(true) }
                        }
                        .frame(maxWidth: .infinity)
                        .background(Color.surface)
                        .safeAreaInset(edge: .bottom, spacing: 0) { bar }
                }
            }
            .background(Color.canvas)
            .limited($text, to: LibraryLimits.notes)
            .navigationTitle("Notes")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { if text == original { dismiss() } else { confirmsCancel = true } } }
                ToolbarItem(placement: .topBarTrailing) {
                    Button(previews ? "Edit" : "Preview", systemImage: previews ? "pencil" : "eye") {
                        typing.hideKeyboard()
                        withAnimation { previews.toggle() }
                    }.tint(.ink)
                }
                ToolbarItem(placement: .confirmationAction) { ConfirmButton { dismiss() } }
            }
            .alert("Discard your changes?", isPresented: $confirmsCancel) {
                Button("Discard changes", role: .destructive) { text = original ?? text; dismiss() }
                Button("Keep writing", role: .cancel) {}
            }
        }
        .onAppear {
            if original == nil { original = text }
        }
    }

    private var bar: some View {
        VStack(spacing: 0) {
            Divider()
            if length > LibraryLimits.notes * 4 / 5 { Text("\(length.formatted()) of \(LibraryLimits.notes.formatted()) characters").font(.app(.caption).monospacedDigit()).foregroundStyle(length >= LibraryLimits.notes ? Tone.danger.ink : .muted).padding(.top, 6) }
            HStack(spacing: 0) {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 2) {
                        BarButton("Heading", icon: "number") { typing.format { .line("## ", in: $0, $1) } }
                        BarButton("Bold", icon: "bold") { typing.format { .wrap("**", in: $0, $1) } }
                        BarButton("Italic", icon: "italic") { typing.format { .wrap("*", in: $0, $1) } }
                        BarButton("Bullet list", icon: "list.bullet") { typing.format { .line("- ", in: $0, $1) } }
                        BarButton("Numbered list", icon: "list.number") { typing.format { .line("1. ", in: $0, $1) } }
                        BarButton("Quote", icon: "text.quote") { typing.format { .line("> ", in: $0, $1) } }
                        BarButton("Code", icon: "chevron.left.forwardslash.chevron.right") { typing.format { .wrap("`", in: $0, $1) } }
                        BarButton("Table", icon: "tablecells") { typing.format { .insert("\n| Term | Meaning |\n| --- | --- |\n|  |  |\n", in: $0, $1) } }
                    }
                    .padding(.horizontal, 8)
                }
                // Stays in reach of the thumb while the formats scroll.
                Divider().frame(height: 26)
                BarButton("Undo", icon: "arrow.uturn.backward") { typing.undo() }.disabled(!typing.canUndo)
                if typing.isFocused, !Platform.isMac { BarButton("Hide keyboard", icon: "keyboard.chevron.compact.down") { typing.hideKeyboard() } }
            }
        }
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
        .background(.bar)
    }
}

/// Changes that the formatting bar and the return key make to Markdown.
nonisolated struct NotesEdit: Equatable, Sendable {
    var text: String
    /// What is selected afterwards, in characters.
    var selection: Range<Int>

    private init(_ text: String, replacing range: Range<String.Index>, with value: String, select: Range<Int>) {
        let start = text.distance(from: text.startIndex, to: range.lowerBound)
        self.text = text.replacingCharacters(in: range, with: value)
        selection = (start + select.lowerBound)..<(start + select.upperBound)
    }

    static func insert(_ value: String, in text: String, _ range: Range<String.Index>) -> NotesEdit { NotesEdit(text, replacing: range, with: value, select: value.count..<value.count) }

    /// Puts marks around the selection, or takes them away when they are there.
    static func wrap(_ mark: String, in text: String, _ range: Range<String.Index>) -> NotesEdit {
        let selected = String(text[range]), size = mark.count
        // Bold is not twice italic.
        func isMark(_ part: Substring, outside: Character?) -> Bool { part == mark && (mark != "*" || outside != "*") }
        if selected.count > size * 2, isMark(selected.prefix(size), outside: selected.dropFirst(size).first), isMark(selected.suffix(size), outside: selected.dropLast(size).last) {
            let inner = String(selected.dropFirst(size).dropLast(size))
            return NotesEdit(text, replacing: range, with: inner, select: 0..<inner.count)
        }
        if let start = text.index(range.lowerBound, offsetBy: -size, limitedBy: text.startIndex), let end = text.index(range.upperBound, offsetBy: size, limitedBy: text.endIndex),
           isMark(text[start..<range.lowerBound], outside: text[..<start].last), isMark(text[range.upperBound..<end], outside: text[end...].first) {
            return NotesEdit(text, replacing: start..<end, with: selected, select: 0..<selected.count)
        }
        return NotesEdit(text, replacing: range, with: mark + selected + mark, select: size..<(size + selected.count))
    }

    /// Starts the selected lines with a mark, or takes it away when they all have it. Another list or heading mark makes place.
    static func line(_ mark: String, in text: String, _ range: Range<String.Index>) -> NotesEdit {
        let start = text[..<range.lowerBound].lastIndex(of: "\n").map(text.index(after:)) ?? text.startIndex
        let end = text[range.upperBound...].firstIndex(of: "\n") ?? text.endIndex, before = text[start..<end]
        let lines = before.components(separatedBy: "\n"), isNumbered = mark == "1. "
        func bare(_ line: String) -> (indent: Substring, mark: String, rest: Substring) {
            guard let match = line.firstMatch(of: /^(\s*)(#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s?)(.*)$/) else { let rest = line.drop { $0 == " " || $0 == "\t" }; return (line.prefix(line.count - rest.count), "", rest) }
            return (match.1, String(match.2), match.3)
        }
        func isSame(_ found: String) -> Bool { isNumbered ? found.first?.isNumber == true : found.trimmingCharacters(in: .whitespaces) == mark.trimmingCharacters(in: .whitespaces) }
        let written = lines.count == 1 ? lines : lines.filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
        let removes = !written.isEmpty && written.allSatisfy { isSame(bare($0).mark) }
        var number = 0
        let changed = lines.map { line -> String in
            let part = bare(line)
            if lines.count > 1, line.trimmingCharacters(in: .whitespaces).isEmpty { return line }
            number += 1
            return part.indent + (removes ? "" : isNumbered ? "\(number). " : mark) + part.rest
        }.joined(separator: "\n")
        // The cursor stays at its letter. After changing more lines it goes behind the last one.
        let cursor = lines.count > 1 ? changed.count : max(0, text.distance(from: start, to: range.upperBound) + changed.count - before.count)
        return NotesEdit(text, replacing: start..<end, with: changed, select: cursor..<cursor)
    }

    /// What follows after a return was typed just before `cursor`. Nil when nothing has to change.
    static func newLine(in text: String, at cursor: String.Index) -> NotesEdit? {
        guard cursor > text.startIndex else { return nil }
        let end = text.index(before: cursor)
        guard text[end] == "\n" else { return nil }
        let start = text[..<end].lastIndex(of: "\n").map(text.index(after:)) ?? text.startIndex
        guard let match = text[start..<end].wholeMatch(of: /(\s*)([-*+]|(\d{1,4})([.)])|>)(\s+)(.*)/) else { return nil }
        // Return on an empty item ends the list.
        if match.6.allSatisfy(\.isWhitespace) { return NotesEdit(text, replacing: start..<cursor, with: "", select: 0..<0) }
        let mark = match.3.flatMap { Int($0) }.map { "\($0 + 1)\(match.4 ?? ".")" } ?? String(match.2)
        return insert("\(match.1)\(mark)\(match.5)", in: text, cursor..<cursor)
    }
}

/// Lets the user choose per field when a pack changed here and somewhere else.
struct PackConflictSheet: View {
    var conflict: PackConflict
    var packID: String
    var save: (Set<PackField>) -> Void
    @State private var mine: Set<PackField> = []
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Screen {
                Banner("This pack was changed somewhere else after you opened it. Choose which version to keep for each part. The other version of that part is replaced.", tone: .warning, icon: "arrow.triangle.branch")
                ForEach(conflict.fields, id: \.self) { field in
                    VStack(alignment: .leading, spacing: 12) {
                        SectionTitle(LocalizedStringKey(field.label))
                        Picker("Version", selection: Binding(get: { mine.contains(field) }, set: { if $0 { mine.insert(field) } else { mine.remove(field) } })) {
                            Text("Saved version").tag(false)
                            Text("Your changes").tag(true)
                        }
                        .pickerStyle(.segmented).labelsHidden()
                        preview(field, mine.contains(field) ? conflict.mine : conflict.saved)
                            .frame(maxHeight: 260)
                            .clipShape(.rect(cornerRadius: Metrics.smallRadius))
                    }
                    .card()
                }
            }
            .navigationTitle("Review changes")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Keep editing") { dismiss() }.tint(.ink) } }
            .safeAreaInset(edge: .bottom) { Button("Save this version") { let fields = mine; dismiss(); save(fields) }.buttonStyle(.primary).padding(16).background(.bar) }
        }
        .interactiveDismissDisabled()
        .onAppear { mine = Set(conflict.fields) }
    }

    @ViewBuilder private func preview(_ field: PackField, _ content: PackContent) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                switch field {
                case .notes: Text(verbatim: content.notes.isEmpty ? loc("Empty") : content.notes).font(.app(.subheadline))
                case .cards: list(content.cards.map { ($0.id, $0.front, $0.back) })
                case .questions: list(content.questions.map { ($0.id, $0.question, $0.options[$0.correct]) })
                case .folder: Text(verbatim: LibraryStore.shared.folder(content.folderID)?.name ?? loc("No folder"))
                default: Text(verbatim: content.value(field).stringOrNil ?? loc("Empty"))
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(12)
        }
        .foregroundStyle(Color.ink)
        .background(Color.surfaceSoft)
    }
    @ViewBuilder private func list(_ items: [(id: UUID, title: String, detail: String)]) -> some View {
        if items.isEmpty { Text("Empty").foregroundStyle(Color.muted) }
        ForEach(items, id: \.id) { item in
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: item.title).font(.app(.subheadline).weight(.semibold))
                Text(verbatim: item.detail).font(.app(.subheadline)).foregroundStyle(Color.muted)
            }
        }
    }
}
