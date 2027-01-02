import SwiftUI

/// The parts of a document, for use inside a lazy stack.
struct NotesParts: View {
    var document: NotesDocument
    /// Keeps the ids of two documents apart when one replaces the other in the same stack.
    var name = "notes"
    var marks = NotesMarks(editable: false)
    var picker: NotesPicker?
    var paint: (Range<Int>, NotesHighlightColor?) -> Void = { _, _ in }
    var region: (Int) -> Range<Int>? = { _ in nil }
    var audio: NotesAudio?

    var body: some View {
        ForEach(document.parts) { part in
            NotesPartView(part: part, marks: marks.within(part.webRange), picker: picker, paint: paint, region: region, audio: audio)
                .id(NotesParts.anchor(part.id, in: name))
        }
    }
    static func anchor(_ id: Int, in name: String = "notes") -> String { "\(name)-\(id)" }
}

/// Playback of the recording that belongs to a section of the notes.
/// The state comes from closures, so only the parts that use it redraw while the time runs.
struct NotesAudio {
    var active: () -> Int?
    var isPlaying: () -> Bool
    var has: (Int) -> Bool
    var toggle: (Int) -> Void
}

extension NotesDocument.Part {
    var webRange: Range<Int> {
        let ranges = blocks.map(\.webRange).filter { !$0.isEmpty }
        guard let first = ranges.first, let last = ranges.last else { return 0..<0 }
        return first.lowerBound..<last.upperBound
    }
}

private struct NotesPartView: View {
    var part: NotesDocument.Part
    var marks: NotesMarks
    var picker: NotesPicker?
    var paint: (Range<Int>, NotesHighlightColor?) -> Void
    var region: (Int) -> Range<Int>?
    var audio: NotesAudio?

    private var audioSection: Int? {
        guard let section = part.section, let audio, audio.has(section) else { return nil }
        return section
    }
    /// The play button belongs to the heading that starts the section, not to smaller headings inside it.
    private var startsSection: Bool { if case .heading(let level) = part.heading?.kind { level <= 3 } else { false } }

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            content
            if startsSection, let audioSection, let audio {
                let playing = audio.active() == audioSection && audio.isPlaying()
                Button { audio.toggle(audioSection) } label: {
                    Label(playing ? "Pause this section" : "Play this section", systemImage: playing ? "pause.circle.fill" : "play.circle.fill")
                        .labelStyle(.iconOnly).font(.app(.title2)).frame(width: 44, height: 44).contentShape(.rect)
                }
                .buttonStyle(.borderless).padding(.vertical, -6)
            }
        }
        .overlay(alignment: .leading) {
            if let audioSection, audio?.active() == audioSection { Capsule().fill(Color.brand).frame(width: 3).offset(x: -10) }
        }
        .padding(.top, topSpace)
    }

    private var topSpace: CGFloat {
        guard case .heading(let level) = part.heading?.kind, part.id > 0 else { return 0 }
        return level <= 2 ? 14 : 6
    }

    @ViewBuilder private var content: some View {
        switch part.kind {
        case .text: text
        case .quote:
            text.padding(.leading, 14).padding(.vertical, 2)
                .overlay(alignment: .leading) { Capsule().fill(Color.brand.opacity(0.5)).frame(width: 3) }
        case .code: text.padding(12).background(Color.surfaceSoft, in: .rect(cornerRadius: Metrics.smallRadius))
        case .rule: Rectangle().fill(Color.line).frame(height: 1).padding(.vertical, 8)
        case .table: NotesTable(rows: part.blocks[0].rows, marks: marks, paint: paint)
        }
    }
    private var text: some View { NotesTextView(blocks: part.blocks, marks: marks, picker: picker, paint: paint, region: region) }
}

/// A table fills the width when it fits and scrolls sideways when it does not. A long press highlights a cell.
private struct NotesTable: View {
    var rows: [[[NotesDocument.Run]]]
    var marks: NotesMarks
    var paint: (Range<Int>, NotesHighlightColor?) -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        // Measured once more when the text gets another size.
        let _ = typeSize
        let column = TableColumn.width(rows.joined().map { $0.map(\.text).joined() })
        ViewThatFits(in: .horizontal) {
            grid(minimum: column, maximum: .infinity).frame(idealWidth: column * CGFloat(rows.first?.count ?? 0), maxWidth: .infinity).fixedSize(horizontal: false, vertical: true)
            ScrollView(.horizontal) { grid(minimum: 110, maximum: 220) }
        }
        .overlay(RoundedRectangle(cornerRadius: Metrics.smallRadius).strokeBorder(Color.line))
        .clipShape(.rect(cornerRadius: Metrics.smallRadius))
    }

    private func grid(minimum: CGFloat, maximum: CGFloat) -> some View {
        Grid(alignment: .topLeading, horizontalSpacing: 0, verticalSpacing: 0) {
            ForEach(Array(rows.enumerated()), id: \.offset) { index, cells in
                if index > 0 { Divider() }
                GridRow {
                    ForEach(Array(cells.enumerated()), id: \.offset) { _, runs in
                        Text(styled(runs)).font(.app(.subheadline).weight(index == 0 ? .semibold : .regular)).foregroundStyle(Color.ink)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(10)
                            .frame(minWidth: minimum, maxWidth: maximum, maxHeight: .infinity, alignment: .topLeading)
                            .background(index == 0 ? Color.surfaceSoft : .clear)
                            .contentShape(.rect)
                            .modifier(CellHighlight(range: range(runs), marks: marks, paint: paint))
                    }
                }
            }
        }
    }

    private func range(_ runs: [NotesDocument.Run]) -> Range<Int>? {
        guard let first = runs.first, let last = runs.last, last.offset + last.length > first.offset else { return nil }
        return first.offset..<(last.offset + last.length)
    }

    private func styled(_ runs: [NotesDocument.Run]) -> AttributedString {
        runs.reduce(into: AttributedString()) { result, run in
            var position = run.offset
            let source = run.text as NSString
            var cuts = [run.offset, run.offset + run.length]
            for item in marks.highlights { cuts += [item.start, item.end] }
            for match in marks.matches { cuts += [match.lowerBound, match.upperBound] }
            for cut in Set(cuts).sorted() where cut > position && cut <= run.offset + run.length {
                var part = AttributedString(source.substring(with: NSRange(location: position - run.offset, length: cut - position)))
                if run.style.contains(.bold) { part.inlinePresentationIntent = .stronglyEmphasized }
                if run.style.contains(.italic) { part.inlinePresentationIntent = (part.inlinePresentationIntent ?? []).union(.emphasized) }
                if run.style.contains(.code) { part.inlinePresentationIntent = (part.inlinePresentationIntent ?? []).union(.code) }
                if let link = run.link, let url = URL(string: link), ["http", "https", "mailto"].contains(url.scheme?.lowercased() ?? "") { part.link = url }
                if let match = marks.matches.first(where: { $0.contains(position) }) {
                    part.backgroundColor = match == marks.current ? Color(light: 0xFFB454, dark: 0xA86A14) : Color(light: 0xFFE2B8, dark: 0x5C4520)
                } else if let item = marks.highlights.first(where: { $0.start <= position && position < $0.end }) { part.backgroundColor = item.color.color }
                result += part
                position = cut
            }
        }
    }
}

private struct CellHighlight: ViewModifier {
    var range: Range<Int>?
    var marks: NotesMarks
    var paint: (Range<Int>, NotesHighlightColor?) -> Void

    func body(content: Content) -> some View {
        if marks.editable, let range {
            content
                .contextMenu {
                    ForEach(NotesHighlightColor.allCases, id: \.self) { color in Button(color.label, systemImage: "highlighter") { paint(range, color) } }
                    if marks.highlights.contains(where: { $0.end > range.lowerBound && $0.start < range.upperBound }) {
                        Button("Remove highlight", systemImage: "eraser", role: .destructive) { paint(range, nil) }
                    }
                }
                // Tapping a cell again with the same colour clears it.
                .modifier(TapToMark(marker: marks.marker) { paint(range, NotesHighlights.color(marks.highlights, in: range) == $0.color ? nil : $0.color) })
        } else { content }
    }
}

/// While marking, one tap colours a cell.
private struct TapToMark: ViewModifier {
    var marker: NotesMarker?
    var action: (NotesMarker) -> Void
    func body(content: Content) -> some View {
        if let marker { content.onTapGesture { action(marker) } } else { content }
    }
}

/// Read-only text that is parsed on first use, for transcripts, summaries and shared notes.
struct NotesTextPane: View {
    var text: String
    @State private var document: NotesDocument?
    var body: some View {
        Group {
            if let document { NotesParts(document: document, name: "text-\(text.hashValue)") } else { ProgressView().frame(maxWidth: .infinity, minHeight: 160) }
        }
        .task(id: text) { document = await PackModel.parse(text, audioSections: false) }
    }
}
