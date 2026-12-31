import Foundation

/// A block of a Markdown document. Shared by the reader, previews and transcripts.
nonisolated struct MarkdownBlock: Identifiable, Hashable, Sendable {
    nonisolated struct Item: Hashable, Sendable {
        var text: String
        var depth: Int
        /// "1." for numbered items, nil for bullets.
        var number: String?
        /// Set for task list items.
        var checked: Bool?
    }
    nonisolated enum Kind: Hashable, Sendable {
        case heading(level: Int, text: String)
        case paragraph(String)
        case list([Item])
        case quote([MarkdownBlock])
        case code(String, language: String)
        case table(header: [String], rows: [[String]])
        case image(alt: String, source: String)
        case rule
    }
    var id: Int
    var kind: Kind

    /// A link target for headings, unique within the document.
    var anchor: String { "block-\(id)" }
}

nonisolated enum Markdown {
    static func parse(_ source: String) -> [MarkdownBlock] {
        var parser = Parser(lines: source.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n"))
        return parser.run().enumerated().map { MarkdownBlock(id: $0.offset, kind: $0.element) }
    }

    /// Bold, italic, code, strikethrough and links inside one block.
    static func inline(_ text: String) -> AttributedString {
        let cleaned = text.replacingOccurrences(of: "<br>", with: "\n").replacingOccurrences(of: "<br/>", with: "\n").replacingOccurrences(of: "<br />", with: "\n")
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace, failurePolicy: .returnPartiallyParsedIfPossible)
        var result = (try? AttributedString(markdown: cleaned, options: options)) ?? AttributedString(cleaned)
        // Notes come from uploads and AI output, so only web and mail links stay active.
        for run in result.runs where run.link != nil {
            if !["http", "https", "mailto"].contains(run.link?.scheme?.lowercased() ?? "") { result[run.range].link = nil }
        }
        return result
    }

    static func plain(_ text: String) -> String { String(inline(text).characters) }

    /// The text of a card or question as it was written, with only **these words** in bold. Other signs stay, because a formula
    /// such as V = s*v*t needs them.
    static func card(_ text: String) -> AttributedString {
        guard text.contains("**") else { return AttributedString(text) }
        var result = AttributedString(), rest = text[...]
        while let found = rest.firstMatch(of: /\*\*(?=\S)([^\n]*?\S)\*\*/) {
            result += AttributedString(rest[..<found.range.lowerBound])
            var bold = AttributedString(found.1)
            bold.inlinePresentationIntent = .stronglyEmphasized
            result += bold
            rest = rest[found.range.upperBound...]
        }
        return result + AttributedString(rest)
    }
    /// The same for VoiceOver.
    static func spoken(_ text: String) -> String { String(card(text).characters) }

    static func headings(_ blocks: [MarkdownBlock]) -> [(block: MarkdownBlock, level: Int, text: String)] {
        blocks.compactMap { block in if case .heading(let level, let text) = block.kind { (block, level, plain(text)) } else { nil } }
    }

    /// Made once. A pattern that stands in the code itself is built again for every line, which takes longer than reading the line.
    private enum Pattern {
        nonisolated(unsafe) static let heading = /(#{1,6})\s+(.*?)\s*#*/
        nonisolated(unsafe) static let rule = /([-*_])(\s*\1){2,}/
        nonisolated(unsafe) static let image = /!\[(.*?)\]\((\S+?)(?:\s+".*")?\)/
        nonisolated(unsafe) static let checkbox = /\[([ xX])\]\s+/
        nonisolated(unsafe) static let item = /(\s*)(?:([-*+•])|(\d{1,4})[.)])\s+(.*)/
        nonisolated(unsafe) static let tableRule = /\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?/
    }

    private struct Parser {
        var lines: [String]
        var index = 0
        var blocks: [MarkdownBlock.Kind] = []
        var paragraph: [String] = []

        init(lines: [String]) { self.lines = lines }

        mutating func flush() {
            let text = paragraph.map(\.trimmed).joined(separator: " ").trimmed
            if !text.isEmpty { blocks.append(.paragraph(text)) }
            paragraph = []
        }

        mutating func run() -> [MarkdownBlock.Kind] {
            while index < lines.count {
                let line = lines[index]
                let text = line.trimmed
                if text.isEmpty { flush(); index += 1; continue }
                if text.hasPrefix("```") || text.hasPrefix("~~~") { flush(); code(String(text.prefix(3)), language: String(text.dropFirst(3)).trimmed); continue }
                if let match = text.hasPrefix("#") ? text.wholeMatch(of: Pattern.heading) : nil {
                    flush()
                    blocks.append(.heading(level: match.1.count, text: String(match.2)))
                    index += 1
                    continue
                }
                if paragraph.isEmpty || !text.hasPrefix("-"), text.wholeMatch(of: Pattern.rule) != nil { flush(); blocks.append(.rule); index += 1; continue }
                if text.hasPrefix(">") { flush(); quote(); continue }
                if Self.item(line) != nil { flush(); list(); continue }
                if text.contains("|"), index + 1 < lines.count, Self.isTableRule(lines[index + 1]) { flush(); table(); continue }
                if let match = text.hasPrefix("![") ? text.wholeMatch(of: Pattern.image) : nil {
                    flush()
                    blocks.append(.image(alt: String(match.1), source: String(match.2)))
                    index += 1
                    continue
                }
                paragraph.append(line)
                // Two spaces or a backslash at the end is a line break.
                if line.hasSuffix("  ") || line.hasSuffix("\\") { paragraph[paragraph.count - 1] = line.trimmingCharacters(in: CharacterSet(charactersIn: " \\")) + "<br>" }
                index += 1
            }
            flush()
            return blocks
        }

        mutating func code(_ fence: String, language: String) {
            index += 1
            var body: [String] = []
            while index < lines.count, !lines[index].trimmed.hasPrefix(fence) { body.append(lines[index]); index += 1 }
            index += 1
            blocks.append(.code(body.joined(separator: "\n"), language: language))
        }

        mutating func quote() {
            var body: [String] = []
            while index < lines.count, lines[index].trimmed.hasPrefix(">") {
                var text = lines[index].trimmed.dropFirst()
                if text.hasPrefix(" ") { text = text.dropFirst() }
                body.append(String(text))
                index += 1
            }
            blocks.append(.quote(Markdown.parse(body.joined(separator: "\n"))))
        }

        mutating func list() {
            var items: [MarkdownBlock.Item] = [], indents: [Int] = []
            while index < lines.count {
                let line = lines[index]
                if let item = Self.item(line) {
                    while let last = indents.last, item.indent < last { indents.removeLast() }
                    if indents.isEmpty || item.indent > indents.last! + 1 { indents.append(item.indent) }
                    var text = item.text, checked: Bool?
                    if let match = text.prefixMatch(of: Pattern.checkbox) { checked = match.1 != " "; text = String(text[match.range.upperBound...]) }
                    items.append(.init(text: text, depth: max(0, indents.count - 1), number: item.number, checked: checked))
                    index += 1
                } else if line.trimmed.isEmpty {
                    // A blank line ends the list unless another item follows.
                    guard index + 1 < lines.count, Self.item(lines[index + 1]) != nil else { break }
                    index += 1
                } else if line.hasPrefix("  ") || line.hasPrefix("\t"), !items.isEmpty {
                    items[items.count - 1].text += " " + line.trimmed
                    index += 1
                } else { break }
            }
            blocks.append(.list(items))
        }

        mutating func table() {
            let header = Self.cells(lines[index])
            index += 2
            var rows: [[String]] = []
            while index < lines.count, lines[index].contains("|"), !lines[index].trimmed.isEmpty {
                let cells = Self.cells(lines[index])
                rows.append((0..<header.count).map { cells.indices.contains($0) ? cells[$0] : "" })
                index += 1
            }
            blocks.append(.table(header: header, rows: rows))
        }

        static func item(_ line: String) -> (indent: Int, number: String?, text: String)? {
            guard let match = line.wholeMatch(of: Pattern.item) else { return nil }
            let indent = match.1.reduce(0) { $0 + ($1 == "\t" ? 4 : 1) }
            return (indent, match.3.map { "\($0)." }, String(match.4))
        }
        static func isTableRule(_ line: String) -> Bool { line.trimmed.wholeMatch(of: Pattern.tableRule) != nil && line.contains("-") }
        static func cells(_ line: String) -> [String] {
            var text = line.trimmed
            if text.hasPrefix("|") { text.removeFirst() }
            if text.hasSuffix("|"), !text.hasSuffix("\\|") { text.removeLast() }
            return text.replacingOccurrences(of: "\\|", with: "\u{1}").components(separatedBy: "|").map { $0.replacingOccurrences(of: "\u{1}", with: "|").trimmed }
        }
    }
}
