import SwiftUI

/// Shows Markdown with native text, so it follows Dynamic Type and dark mode.
/// Every heading carries its `anchor` as id for `ScrollViewReader`.
struct MarkdownView: View {
    private let blocks: [MarkdownBlock]
    init(_ source: String) { blocks = Markdown.parse(source) }
    init(blocks: [MarkdownBlock]) { self.blocks = blocks }

    var body: some View {
        LazyVStack(alignment: .leading, spacing: 14) {
            ForEach(blocks) { MarkdownBlockView(block: $0).id($0.anchor) }
        }
        .textSelection(.enabled)
        .foregroundStyle(Color.ink)
        .tint(.brand)
    }
}

struct MarkdownBlockView: View {
    var block: MarkdownBlock

    var body: some View {
        switch block.kind {
        case .heading(let level, let text):
            Text(Markdown.inline(text))
                .font(level == 1 ? .app(.title2).bold() : level == 2 ? .app(.title3).bold() : .app(.headline))
                .padding(.top, level <= 2 ? 10 : 4)
                .accessibilityAddTraits(.isHeader)
        case .paragraph(let text):
            Text(Markdown.inline(text)).lineSpacing(4)
        case .list(let items):
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        marker(item)
                        Text(Markdown.inline(item.text)).lineSpacing(3)
                    }
                    .padding(.leading, CGFloat(item.depth) * 18)
                    .accessibilityElement(children: .combine)
                }
            }
        case .quote(let blocks):
            VStack(alignment: .leading, spacing: 8) { ForEach(blocks) { MarkdownBlockView(block: $0) } }
                .foregroundStyle(Color.inkSoft)
                .padding(.leading, 14)
                .padding(.vertical, 4)
                .overlay(alignment: .leading) { Capsule().fill(Color.brand.opacity(0.5)).frame(width: 3) }
        case .code(let text, _):
            ScrollView(.horizontal, showsIndicators: false) { Text(verbatim: text).font(.app(.callout).monospaced()).padding(12) }
                .background(Color.surfaceSoft, in: .rect(cornerRadius: Metrics.smallRadius))
        case .table(let header, let rows):
            MarkdownTable(header: header, rows: rows)
        case .image(let alt, let source):
            if let url = URL(string: source), url.scheme == "https" {
                AsyncImage(url: url) { $0.resizable().scaledToFit() } placeholder: { ProgressView().frame(maxWidth: .infinity, minHeight: 120) }
                    .clipShape(.rect(cornerRadius: Metrics.smallRadius))
                    .accessibilityLabel(alt)
            } else if !alt.isEmpty {
                Label(alt, systemImage: "photo").font(.app(.callout)).foregroundStyle(Color.muted)
            }
        case .rule:
            Divider().padding(.vertical, 4)
        }
    }

    @ViewBuilder private func marker(_ item: MarkdownBlock.Item) -> some View {
        if let checked = item.checked {
            Image(systemName: checked ? "checkmark.square.fill" : "square").foregroundStyle(checked ? Color.brand : .muted)
        } else if let number = item.number {
            Text(verbatim: number).monospacedDigit().foregroundStyle(Color.muted)
        } else {
            Text(verbatim: item.depth.isMultiple(of: 2) ? "•" : "◦").foregroundStyle(Color.brand)
        }
    }
}

/// Fills the width when the columns fit and scrolls sideways when they do not.
private struct MarkdownTable: View {
    var header: [String]
    var rows: [[String]]
    var body: some View {
        ViewThatFits(in: .horizontal) {
            if header.count <= 3 { grid(minimum: 60, maximum: .infinity) }
            ScrollView(.horizontal) { grid(minimum: 110, maximum: 220) }
        }
        .overlay(RoundedRectangle(cornerRadius: Metrics.smallRadius).strokeBorder(Color.line))
        .clipShape(.rect(cornerRadius: Metrics.smallRadius))
    }
    private func grid(minimum: CGFloat, maximum: CGFloat) -> some View {
        Grid(alignment: .topLeading, horizontalSpacing: 0, verticalSpacing: 0) {
            row(header, minimum, maximum, bold: true)
            ForEach(Array(rows.enumerated()), id: \.offset) { _, cells in
                Divider()
                row(cells, minimum, maximum, bold: false)
            }
        }
    }
    private func row(_ cells: [String], _ minimum: CGFloat, _ maximum: CGFloat, bold: Bool) -> some View {
        GridRow {
            ForEach(Array(cells.enumerated()), id: \.offset) { _, cell in
                Text(Markdown.inline(cell)).font(.app(.subheadline).weight(bold ? .semibold : .regular)).padding(10)
                    .frame(minWidth: minimum, maxWidth: maximum, maxHeight: .infinity, alignment: .topLeading)
                    .background(bold ? Color.surfaceSoft : .clear)
            }
        }
    }
}
