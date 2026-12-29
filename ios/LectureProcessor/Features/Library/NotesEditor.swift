import SwiftUI

/// A Markdown editor with a formatting bar and a preview.
struct NotesEditor: View {
    @Binding var text: String
    @State private var selection: TextSelection?
    @State private var previews = false
    @FocusState private var focused: Bool
    @Environment(\.dismiss) private var dismiss

    private var length: Int { text.unicodeScalars.count }

    var body: some View {
        NavigationStack {
            Group {
                if previews {
                    Screen { if text.trimmed.isEmpty { EmptyState("Nothing to preview", message: "Write some notes first.", icon: "text.book.closed") } else { NotesTextPane(text: text) } }
                } else {
                    TextEditor(text: $text, selection: $selection)
                        .focused($focused)
                        .scrollContentBackground(.hidden)
                        .padding(.horizontal, 12)
                        .frame(maxWidth: Metrics.readableWidth)
                        .overlay(alignment: .topLeading) {
                            if text.isEmpty { Text(verbatim: "# Key concepts\n\n- First point").foregroundStyle(Color.muted).padding(.horizontal, 17).padding(.top, 8).allowsHitTesting(false).accessibilityHidden(true) }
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
                ToolbarItem(placement: .topBarLeading) { Button(previews ? "Edit" : "Preview", systemImage: previews ? "pencil" : "eye") { focused = false; withAnimation { previews.toggle() } } }
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() }.fontWeight(.semibold) }
            }
        }
        .onAppear { if text.isEmpty { focused = true } }
    }

    private var bar: some View {
        VStack(spacing: 0) {
            Divider()
            if length > LibraryLimits.notes * 4 / 5 { Text("\(length.formatted()) of \(LibraryLimits.notes.formatted()) characters").font(.caption.monospacedDigit()).foregroundStyle(length >= LibraryLimits.notes ? Tone.danger.ink : .muted).padding(.top, 6) }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 2) {
                    BarButton("Heading", icon: "number") { line("## ") }
                    BarButton("Bold", icon: "bold") { wrap("**") }
                    BarButton("Italic", icon: "italic") { wrap("*") }
                    BarButton("Bullet list", icon: "list.bullet") { line("- ") }
                    BarButton("Numbered list", icon: "list.number") { line("1. ") }
                    BarButton("Quote", icon: "text.quote") { line("> ") }
                    BarButton("Code", icon: "chevron.left.forwardslash.chevron.right") { wrap("`") }
                    BarButton("Table", icon: "tablecells") { insert("\n| Term | Meaning |\n| --- | --- |\n|  |  |\n") }
                    if focused { BarButton("Hide keyboard", icon: "keyboard.chevron.compact.down") { focused = false } }
                }
                .padding(.horizontal, 8)
            }
        }
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
        .background(.bar)
    }

    private var range: Range<String.Index> {
        if case .selection(let range) = selection?.indices, range.lowerBound >= text.startIndex, range.upperBound <= text.endIndex { return range }
        return text.endIndex..<text.endIndex
    }

    /// Changes the text and puts the cursor at an offset from the start of the change.
    private func replace(_ range: Range<String.Index>, with value: String, cursor: Int) {
        let start = text.distance(from: text.startIndex, to: range.lowerBound)
        text.replaceSubrange(range, with: value)
        selection = TextSelection(insertionPoint: text.index(text.startIndex, offsetBy: min(start + cursor, text.count)))
    }
    private func wrap(_ mark: String) {
        let selected = String(text[range])
        replace(range, with: mark + selected + mark, cursor: selected.isEmpty ? mark.count : mark.count * 2 + selected.count)
    }
    private func line(_ prefix: String) {
        let range = range, start = text[..<range.lowerBound].lastIndex(of: "\n").map(text.index(after:)) ?? text.startIndex
        let block = String(text[start..<range.upperBound])
        let changed = block.components(separatedBy: "\n").map { $0.hasPrefix(prefix) ? String($0.dropFirst(prefix.count)) : prefix + $0 }.joined(separator: "\n")
        replace(start..<range.upperBound, with: changed, cursor: changed.count)
    }
    private func insert(_ value: String) { replace(range, with: value, cursor: value.count) }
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
                        .pickerStyle(.segmented)
                        preview(field, mine.contains(field) ? conflict.mine : conflict.saved)
                            .frame(maxHeight: 260)
                            .clipShape(.rect(cornerRadius: Metrics.smallRadius))
                    }
                    .card()
                }
            }
            .navigationTitle("Review changes")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Keep editing") { dismiss() } } }
            .safeAreaInset(edge: .bottom) { Button("Save this version") { let fields = mine; dismiss(); save(fields) }.buttonStyle(.primary).padding(16).background(.bar) }
        }
        .interactiveDismissDisabled()
        .onAppear { mine = Set(conflict.fields) }
    }

    @ViewBuilder private func preview(_ field: PackField, _ content: PackContent) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                switch field {
                case .notes: Text(verbatim: content.notes.isEmpty ? loc("Empty") : content.notes).font(.subheadline)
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
                Text(verbatim: item.title).font(.subheadline.weight(.semibold))
                Text(verbatim: item.detail).font(.subheadline).foregroundStyle(Color.muted)
            }
        }
    }
}
