import Foundation

/// Study notes, parsed exactly as the website does (static/js/marked-lite.js).
///
/// The website stores highlights as UTF-16 offsets in the text of the rendered page.
/// Every run therefore knows its website offset, and markup that this parser reads
/// differently would move highlights. Improvements such as nested lists only add layout.
nonisolated struct NotesDocument: Sendable {
    struct Style: OptionSet, Hashable, Sendable {
        let rawValue: Int
        static let bold = Style(rawValue: 1), italic = Style(rawValue: 2), code = Style(rawValue: 4)
    }

    struct Run: Hashable, Sendable {
        var text: String
        var style: Style = []
        var link: String?
        /// Position in the website's text.
        var offset = 0
        /// A line break, which takes no space in the website's text.
        var isBreak = false
        var length: Int { isBreak ? 0 : text.utf16.count }
    }

    enum Kind: Hashable, Sendable {
        case heading(Int), paragraph, quote, code, rule, table
        case item(marker: String, depth: Int)
    }

    struct Block: Identifiable, Hashable, Sendable {
        var id = 0
        var kind: Kind
        var runs: [Run] = []
        /// Rows of cells, the header first. Only for tables.
        var rows: [[[Run]]] = []
        /// The number of the h1–h3 section this block belongs to, as used by the audio map.
        var section: Int?

        var allRuns: [Run] { rows.isEmpty ? runs : rows.flatMap { $0.flatMap { $0 } } }
        var plainText: String { runs.map(\.text).joined() }
        var webRange: Range<Int> {
            let runs = allRuns.filter { !$0.isBreak }
            guard let first = runs.first, let last = runs.last else { return 0..<0 }
            return first.offset..<(last.offset + last.length)
        }
    }

    /// Blocks that are drawn together. Headings start a new part, so a long document stays fast.
    struct Part: Identifiable, Hashable, Sendable {
        enum Kind: Hashable, Sendable { case text, quote, code, rule, table }
        var id: Int
        var kind: Kind
        var blocks: [Block]
        var section: Int? { blocks.first?.section }
        var heading: Block? { if case .heading = blocks.first?.kind { blocks.first } else { nil } }
    }

    struct Heading: Identifiable, Hashable, Sendable {
        var id: Int
        var level: Int
        var text: String
        var partID: Int
        var section: Int?
    }

    private(set) var blocks: [Block] = []
    private(set) var parts: [Part] = []
    private(set) var headings: [Heading] = []
    /// The text of the website's page, for search and for joining highlights.
    private(set) var text = ""
    /// Blocks grouped by the website's top-level elements: a list is one element.
    private var elements: [[Int]] = []

    var isEmpty: Bool { blocks.isEmpty }

    /// `audioSections` is true when the website wraps sections for synced audio, which moves the line breaks between blocks.
    init(_ markdown: String, audioSections: Bool = false) {
        var parser = Parser(source: Self.withoutAudioMarkers(markdown))
        parser.run()
        var section: Int?, cursor = 0, held = 0, text: [UInt16] = []
        for (index, element) in parser.elements.enumerated() {
            var startsSection = false
            if case .heading(let level) = element[0].kind, level <= 3 { startsSection = true; section = (section ?? -1) + 1 }
            if startsSection, held > 0 { cursor += held; text += Array(repeating: 10, count: held); held = 0 }
            var ids: [Int] = []
            for var block in element {
                block.id = blocks.count
                block.section = section
                func place(_ run: inout Run) {
                    run.offset = cursor
                    cursor += run.length
                    if !run.isBreak { text += Array(run.text.utf16) }
                }
                for i in block.runs.indices { place(&block.runs[i]) }
                for row in block.rows.indices { for cell in block.rows[row].indices { for i in block.rows[row][cell].indices { place(&block.rows[row][cell][i]) } } }
                ids.append(block.id)
                blocks.append(block)
            }
            elements.append(ids)
            guard index < parser.elements.count - 1 else { continue }
            if audioSections, section != nil { held += 1 } else { cursor += 1; text.append(10) }
        }
        text += Array(repeating: 10, count: held)
        self.text = String(decoding: text, as: UTF16.self)
        makeParts()
    }

    private mutating func makeParts() {
        for block in blocks {
            let kind: Part.Kind = switch block.kind {
            case .heading, .paragraph, .item: .text
            case .quote: .quote
            case .code: .code
            case .rule: .rule
            case .table: .table
            }
            if case .heading(let level) = block.kind {
                headings.append(Heading(id: block.id, level: level, text: block.plainText, partID: block.id, section: level <= 3 ? block.section : nil))
                parts.append(Part(id: block.id, kind: .text, blocks: [block]))
            } else if kind == .text, let last = parts.last, last.kind == .text, last.blocks.count < 40 {
                parts[parts.count - 1].blocks.append(block)
            } else {
                parts.append(Part(id: block.id, kind: kind, blocks: [block]))
            }
        }
    }

    func block(at offset: Int) -> Block? { blocks.first { !$0.webRange.isEmpty && $0.webRange.contains(offset) } }
    func part(containing blockID: Int) -> Part? { parts.last { $0.id <= blockID } }

    /// Where a block starts in the Markdown it was made from, in characters. Markup is left out on the page, so the longest piece of plain text is looked up.
    func place(of blockID: Int, in markdown: String) -> Int? {
        guard let block = blocks.first(where: { $0.id == blockID }), let run = block.allRuns.filter({ !$0.isBreak }).max(by: { $0.length < $1.length }) else { return nil }
        let words = String(run.text.prefix(60)).trimmingCharacters(in: .whitespacesAndNewlines)
        guard words.count > 1 else { return nil }
        // The same words can occur more often: the nearest to the expected place counts.
        let expected = Double(run.offset) / Double(max(1, text.utf16.count))
        var best: (distance: Double, index: String.Index)?, from = markdown.startIndex, tries = 0
        while tries < 200, let hit = markdown.range(of: words, range: from..<markdown.endIndex) {
            let distance = abs(Double(markdown.utf16.distance(from: markdown.startIndex, to: hit.lowerBound)) / Double(max(1, markdown.utf16.count)) - expected)
            if best.map({ distance < $0.distance }) ?? true { best = (distance, hit.lowerBound) }
            from = hit.upperBound
            tries += 1
        }
        return best.map { best in markdown.distance(from: markdown.startIndex, to: markdown[..<best.index].lastIndex(of: "\n").map(markdown.index(after:)) ?? markdown.startIndex) }
    }

    // MARK: Search

    /// Places where the text occurs, as website ranges inside one block.
    func matches(_ query: String, limit: Int = 500) -> [Range<Int>] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !needle.isEmpty else { return [] }
        let source = text as NSString
        var found: [Range<Int>] = [], start = 0, index = 0
        let spans = blocks.map(\.webRange).filter { !$0.isEmpty }.sorted { $0.lowerBound < $1.lowerBound }
        while start < source.length, found.count < limit {
            let hit = source.range(of: needle, options: [.caseInsensitive, .diacriticInsensitive], range: NSRange(location: start, length: source.length - start))
            guard hit.location != NSNotFound, hit.length > 0 else { break }
            while index < spans.count, spans[index].upperBound <= hit.location { index += 1 }
            if index < spans.count, spans[index].contains(hit.location), hit.location + hit.length <= spans[index].upperBound { found.append(hit.location..<(hit.location + hit.length)) }
            start = hit.location + hit.length
        }
        return found
    }

    // MARK: HTML

    /// The page as the website sends it to the annotated PDF export.
    func html(highlights: [NotesHighlight]) -> String {
        func tags(_ run: Run) -> String {
            if run.isBreak { return "<br>" }
            var html = ""
            let source = run.text as NSString
            var position = 0
            func add(_ length: Int, _ color: NotesHighlightColor?) {
                guard length > 0 else { return }
                let part = Self.escape(source.substring(with: NSRange(location: position, length: length)))
                html += color.map { "<mark data-hl=\"\($0.rawValue)\">\(part)</mark>" } ?? part
                position += length
            }
            for range in highlights where range.end > run.offset && range.start < run.offset + run.length {
                let start = max(range.start, run.offset) - run.offset, end = min(range.end, run.offset + run.length) - run.offset
                add(start - position, nil)
                add(end - position, range.color)
            }
            add(source.length - position, nil)
            if run.style.contains(.code) { html = "<code>\(html)</code>" }
            if run.style.contains(.italic) { html = "<em>\(html)</em>" }
            if run.style.contains(.bold) { html = "<strong>\(html)</strong>" }
            if let link = run.link { html = "<a href=\"\(Self.escape(link))\">\(html)</a>" }
            return html
        }
        func inline(_ runs: [Run]) -> String { runs.map(tags).joined() }
        return elements.map { ids in
            let blocks = ids.map { self.blocks[$0] }
            let first = blocks[0]
            switch first.kind {
            case .heading(let level): return "<h\(level)>\(inline(first.runs))</h\(level)>"
            case .paragraph: return "<p>\(inline(first.runs))</p>"
            case .quote: return "<blockquote><p>\(inline(first.runs))</p></blockquote>"
            case .code: return "<pre>\(inline(first.runs.map { var run = $0; run.style = .code; return run }))</pre>"
            case .rule: return "<hr>"
            case .table:
                let rows = first.rows.enumerated().map { index, row in
                    "<tr>" + row.map { index == 0 ? "<th>\(inline($0))</th>" : "<td>\(inline($0))</td>" }.joined() + "</tr>"
                }
                return "<table><thead>\(rows.first ?? "")</thead><tbody>\(rows.dropFirst().joined())</tbody></table>"
            case .item(let marker, _):
                let tag = marker == Self.bullet ? "ul" : "ol"
                return "<\(tag)>" + blocks.map { "<li>\(inline($0.runs))</li>" }.joined() + "</\(tag)>"
            }
        }.joined(separator: "\n")
    }

    static let bullet = "•"

    static func escape(_ text: String) -> String {
        text.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\"", with: "&quot;").replacingOccurrences(of: "'", with: "&#39;")
    }

    private static func unescape(_ text: String) -> String {
        guard text.contains("&") else { return text }
        return text.replacingOccurrences(of: "&lt;", with: "<").replacingOccurrences(of: "&gt;", with: ">")
            .replacingOccurrences(of: "&quot;", with: "\"").replacingOccurrences(of: "&#39;", with: "'").replacingOccurrences(of: "&amp;", with: "&")
    }
}

// MARK: - Parsing

nonisolated private extension NotesDocument {
    /// White space in JavaScript, which differs a little from ICU's `\s`.
    static let space = "[\\s\\x0B\\uFEFF]"
    static func regex(_ pattern: String, _ options: NSRegularExpression.Options = []) -> NSRegularExpression {
        // The patterns are constants.
        try! NSRegularExpression(pattern: pattern.replacingOccurrences(of: "\\s", with: space), options: options)
    }
    static let audioMarkers = [
        regex("^\\s*<!--\\s*audio:[0-9]+\\s*-\\s*[0-9]+\\s*-->\\s*$", [.caseInsensitive, .anchorsMatchLines]),
        regex("^\\s*[→>-]?\\s*audio:[0-9]+\\s*-\\s*[0-9]+\\s*[→-]?\\s*$", [.caseInsensitive, .anchorsMatchLines]),
        regex("^\\s*\\[\\s*audio:[0-9]+\\s*-\\s*[0-9]+\\s*\\]\\s*$", [.caseInsensitive, .anchorsMatchLines]),
        regex("[→>\\-]?\\s*audio:[0-9]+\\s*-\\s*[0-9]+\\s*[→>\\-]?", [.caseInsensitive]),
    ]
    static let code = regex("`([^`]+)`"), link = regex("\\[([^\\]]+)\\]\\(([^)\\s]+)\\)")
    static let strong = [regex("\\*\\*([^*]+)\\*\\*"), regex("__([^_]+)__")], emphasis = [regex("\\*([^*]+)\\*"), regex("_([^_]+)_")]
    static let tableRule = regex("^:?-{3,}:?\\z")
    static let safeLink = regex("^(https?:|mailto:|/|#)", [.caseInsensitive])

    static func withoutAudioMarkers(_ markdown: String) -> String {
        var text = markdown.replacingOccurrences(of: "\r\n", with: "\n")
        if text.range(of: "audio:", options: .caseInsensitive) != nil {
            for pattern in audioMarkers { text = pattern.stringByReplacingMatches(in: text, range: NSRange(location: 0, length: text.utf16.count), withTemplate: "") }
        }
        return text.replacingOccurrences(of: "\r", with: "\n")
    }

    static func replace(_ pattern: NSRegularExpression, in text: String, _ body: ([String]) -> String) -> String {
        let source = text as NSString
        let matches = pattern.matches(in: text, range: NSRange(location: 0, length: source.length))
        guard !matches.isEmpty else { return text }
        var result = "", position = 0
        for match in matches {
            result += source.substring(with: NSRange(location: position, length: match.range.location - position))
            result += body((0..<match.numberOfRanges).map { source.substring(with: match.range(at: $0)) })
            position = match.range.location + match.range.length
        }
        return result + source.substring(from: position)
    }

    /// The website replaces markup in the HTML text step by step. The same steps here give the same text for unusual input too.
    static func inline(_ value: String) -> [Run] {
        guard value.contains(where: { "`[*_".contains($0) }) else { return value.isEmpty ? [] : [Run(text: value)] }
        var codes: [String] = [], links: [String] = []
        var text = replace(code, in: escape(value)) { groups in
            codes.append("<code>\(groups[1])</code>")
            return "\0CODE\(codes.count - 1)\0"
        }
        text = replace(link, in: text) { groups in
            let href = groups[2].replacingOccurrences(of: "&amp;", with: "&")
            guard safeLink.firstMatch(in: href, range: NSRange(location: 0, length: href.utf16.count)) != nil,
                  !href.unicodeScalars.contains(where: { $0.value < 32 }) else { return groups[1] }
            links.append(unescape(groups[2]))
            return "<a href=\"\(escape(href))\" target=\"_blank\" rel=\"noopener\">\(groups[1])</a>"
        }
        for pattern in strong { text = replace(pattern, in: text) { "<strong>\($0[1])</strong>" } }
        for pattern in emphasis { text = replace(pattern, in: text) { "<em>\($0[1])</em>" } }
        for (index, html) in codes.enumerated() {
            let token = "\0CODE\(index)\0"
            guard let range = text.range(of: token) else { continue }
            // JavaScript gives "$$" and "$&" a meaning in replacement text.
            let value = html.contains("$") ? html.replacingOccurrences(of: "$$", with: "\u{1}").replacingOccurrences(of: "$&", with: token).replacingOccurrences(of: "\u{1}", with: "$") : html
            text.replaceSubrange(range, with: value)
        }
        return runs(html: text, links: links)
    }

    static func runs(html: String, links: [String]) -> [Run] {
        var runs: [Run] = [], bold = 0, italic = 0, code = 0, linkIndex = -1, link: String?
        var buffer = String.UnicodeScalarView()
        func flush() {
            let text = unescape(String(buffer))
            buffer = String.UnicodeScalarView()
            guard !text.isEmpty else { return }
            var style: Style = []
            if bold > 0 { style.insert(.bold) }
            if italic > 0 { style.insert(.italic) }
            if code > 0 { style.insert(.code) }
            if let last = runs.last, last.style == style, last.link == link { runs[runs.count - 1].text += text } else { runs.append(Run(text: text, style: style, link: link)) }
        }
        let scalars = Array(html.unicodeScalars)
        var index = 0
        while index < scalars.count {
            guard scalars[index] == "<" else {
                if scalars[index] != "\0" { buffer.append(scalars[index]) }
                index += 1
                continue
            }
            flush()
            var end = index + 1, quoted = false
            while end < scalars.count, quoted || scalars[end] != ">" { if scalars[end] == "\"" { quoted.toggle() }; end += 1 }
            let tag = String(String.UnicodeScalarView(scalars[(index + 1)..<min(end, scalars.count)]))
            switch tag {
            case "strong": bold += 1
            case "/strong": bold = max(0, bold - 1)
            case "em": italic += 1
            case "/em": italic = max(0, italic - 1)
            case "code": code += 1
            case "/code": code = max(0, code - 1)
            case "/a": link = nil
            default: if tag.hasPrefix("a ") { linkIndex += 1; link = links.indices.contains(linkIndex) ? links[linkIndex] : nil }
            }
            index = end + 1
        }
        flush()
        return runs
    }

    struct Parser {
        /// One line with its first visible character located, as the website's line patterns need.
        struct Line {
            let scalars: [Unicode.Scalar]
            let start: Int
            init(_ text: Substring) {
                scalars = Array(text.unicodeScalars)
                start = scalars.firstIndex { !NotesDocument.isSpace($0) } ?? scalars.count
            }
            var isBlank: Bool { start == scalars.count }
            var first: Unicode.Scalar? { isBlank ? nil : scalars[start] }
            var trimmed: String { NotesDocument.trim(scalars[...]) }

            /// The rest after a marker of `length` characters, which needs white space. Without text after that it is an empty item, as on the website.
            func rest(after length: Int) -> String? {
                var index = start + length
                guard index < scalars.count, NotesDocument.isSpace(scalars[index]) else { return nil }
                while index < scalars.count, NotesDocument.isSpace(scalars[index]) { index += 1 }
                if index == scalars.count { return "" }
                return String(String.UnicodeScalarView(scalars[index...]))
            }
            private func hasSpace(after length: Int) -> Bool { start + length < scalars.count && NotesDocument.isSpace(scalars[start + length]) }
            func count(of scalar: Unicode.Scalar) -> Int { scalars[start...].prefix { $0 == scalar }.count }

            var isFence: Bool { first == "`" && count(of: "`") >= 3 }
            var hashes: Int { first == "#" ? count(of: "#") : 0 }
            var startsHeading: Bool { (1...6).contains(hashes) && hasSpace(after: hashes) }
            var isRule: Bool { first == "-" && count(of: "-") >= 3 && scalars[(start + count(of: "-"))...].allSatisfy(NotesDocument.isSpace) }
            var isQuote: Bool { first == ">" }
            var startsBullet: Bool { first.map { "-*+".unicodeScalars.contains($0) } == true && hasSpace(after: 1) }
            /// The length of "12." or "12)", when white space follows.
            var numberLength: Int? {
                let digits = scalars[start...].prefix { ("0"..."9").contains($0) }.count
                guard digits > 0, start + digits < scalars.count, scalars[start + digits] == "." || scalars[start + digits] == ")", hasSpace(after: digits + 1) else { return nil }
                return digits + 1
            }
            var number: String { String(String.UnicodeScalarView(scalars[start...].prefix { ("0"..."9").contains($0) })) }
            var indent: Int { scalars[..<start].reduce(0) { $0 + ($1 == "\t" ? 4 : 1) } }
            var cells: [String] {
                var source = Array(trimmed.unicodeScalars)
                if source.first == "|" { source.removeFirst() }
                if source.last == "|", source.dropLast().last != "\\" { source.removeLast() }
                var cells: [String] = [], current = String.UnicodeScalarView(), inCode = false, index = 0
                while index < source.count {
                    let scalar = source[index]
                    if scalar == "\\", index + 1 < source.count, source[index + 1] == "|" { current.append("|"); index += 2; continue }
                    if scalar == "`" { inCode.toggle() }
                    if scalar == "|", !inCode { cells.append(NotesDocument.trim(Array(current)[...])); current = String.UnicodeScalarView() } else { current.append(scalar) }
                    index += 1
                }
                return cells + [NotesDocument.trim(Array(current)[...])]
            }
        }

        let lines: [Line]
        var elements: [[Block]] = []

        init(source: String) { lines = NotesDocument.trim(Array(source.unicodeScalars)[...]).isEmpty ? [] : source.split(separator: "\n", omittingEmptySubsequences: false).map(Line.init) }

        mutating func run() {
            var index = 0
            while index < lines.count {
                let line = lines[index]
                if line.isBlank { index += 1; continue }
                if line.isFence {
                    var body: [String] = []
                    index += 1
                    while index < lines.count, !lines[index].isFence { body.append(String(String.UnicodeScalarView(lines[index].scalars))); index += 1 }
                    index += 1
                    let text = body.joined(separator: "\n")
                    elements.append([Block(kind: .code, runs: text.isEmpty ? [] : [Run(text: text)])])
                } else if line.startsHeading, let text = line.rest(after: line.hashes) {
                    elements.append([Block(kind: .heading(line.hashes), runs: inline(trim(Array(text.unicodeScalars)[...])))])
                    index += 1
                } else if line.isRule {
                    elements.append([Block(kind: .rule)])
                    index += 1
                } else if line.isQuote {
                    var rows: [[Run]] = []
                    while index < lines.count, lines[index].isQuote {
                        var rest = lines[index].scalars[(lines[index].start + 1)...]
                        if let first = rest.first, isSpace(first) { rest.removeFirst() }
                        rows.append(inline(String(String.UnicodeScalarView(rest))))
                        index += 1
                    }
                    elements.append([Block(kind: .quote, runs: joined(rows))])
                } else if line.startsBullet, line.rest(after: 1) != nil {
                    list(&index, ordered: false)
                } else if let length = line.numberLength, line.rest(after: length) != nil {
                    list(&index, ordered: true)
                } else if startsTable(index) {
                    let header = lines[index].cells
                    var rows = [header.map(inline)]
                    index += 2
                    while index < lines.count, !lines[index].isBlank, lines[index].scalars.contains("|") {
                        let cells = lines[index].cells
                        rows.append(header.indices.map { cells.indices.contains($0) ? inline(cells[$0]) : [] })
                        index += 1
                    }
                    elements.append([Block(kind: .table, rows: rows)])
                } else {
                    // The first line always belongs to the paragraph. The website stops responding on an empty list item here.
                    var rows = [inline(line.trimmed)]
                    index += 1
                    while index < lines.count, !lines[index].isBlank, !startsTable(index), !startsBlock(lines[index]) {
                        rows.append(inline(lines[index].trimmed))
                        index += 1
                    }
                    elements.append([Block(kind: .paragraph, runs: joined(rows))])
                }
            }
        }

        private func startsBlock(_ line: Line) -> Bool {
            line.startsHeading || line.startsBullet || line.numberLength != nil || line.isQuote || line.isFence || line.isRule
        }

        private func startsTable(_ index: Int) -> Bool {
            guard index + 1 < lines.count, !lines[index + 1].scalars.isEmpty, lines[index].scalars.contains("|") else { return false }
            let rule = lines[index + 1].cells
            return rule.count == lines[index].cells.count && rule.allSatisfy { tableRule.firstMatch(in: $0, range: NSRange(location: 0, length: $0.utf16.count)) != nil }
        }

        private mutating func list(_ index: inout Int, ordered: Bool) {
            var items: [Block] = [], indents: [Int] = []
            while index < lines.count {
                let line = lines[index]
                guard let length = ordered ? line.numberLength : (line.startsBullet ? 1 : nil), let text = line.rest(after: length) else { break }
                while let last = indents.last, line.indent < last { indents.removeLast() }
                if indents.isEmpty || line.indent > indents[indents.count - 1] + 1 { indents.append(line.indent) }
                // A numbered list below a bullet is a separate list on the website; its indent still shows the level.
                let depth = max(indents.count - 1, items.isEmpty ? min(3, line.indent / 2) : 0)
                items.append(Block(kind: .item(marker: ordered ? line.number + "." : NotesDocument.bullet, depth: min(depth, 4)), runs: inline(text)))
                index += 1
            }
            elements.append(items)
        }

        private func joined(_ rows: [[Run]]) -> [Run] { Array(rows.joined(separator: [Run(text: "\n", isBreak: true)])) }
    }

    static func isSpace(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 9...13, 32, 0xA0, 0x1680, 0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF: true
        default: false
        }
    }
    static func trim(_ scalars: ArraySlice<Unicode.Scalar>) -> String {
        guard let first = scalars.firstIndex(where: { !isSpace($0) }), let last = scalars.lastIndex(where: { !isSpace($0) }) else { return "" }
        return String(String.UnicodeScalarView(scalars[first...last]))
    }
}

// MARK: - Highlights

nonisolated enum NotesHighlightColor: String, CaseIterable, Codable, Sendable { case yellow, green, blue, pink }

nonisolated struct NotesHighlight: Hashable, Codable, Sendable {
    var start: Int
    var end: Int
    var color: NotesHighlightColor
}

/// A selection in the notes, in website positions and whole words.
nonisolated struct NotesPick: Hashable, Sendable {
    var range: Range<Int>
    /// The highlight that is being changed, which can go on in the next part of the page.
    var region: Range<Int>?
    /// What of that highlight was selected at first.
    var part: Range<Int>?
}

/// The website's `notes_highlights`: ranges that belong to one exact version of the notes.
nonisolated struct NotesHighlights: Hashable, Codable, Sendable {
    /// Server limits (MAX_NOTES_HIGHLIGHT_RANGES and MAX_NOTES_HIGHLIGHT_OFFSET).
    static let maxRanges = 2000, maxOffset = 1_000_000

    var baseKey: String
    var ranges: [NotesHighlight]
    var updatedAt: Double

    /// FNV-1a over UTF-16, as `hashStudyContent` on the website.
    static func baseKey(packID: String, notes: String) -> String {
        var hash: UInt32 = 2_166_136_261, length = 0
        for unit in notes.utf16 { hash = (hash ^ UInt32(unit)) &* 16_777_619; length += 1 }
        return "\(packID):notes:\(hash):\(length)"
    }

    /// Older clients stored the creation time and the length of the notes.
    static func isCompatible(_ key: String, packID: String, notes: String) -> Bool {
        if key == baseKey(packID: packID, notes: notes) { return true }
        guard key.hasPrefix(packID + ":") else { return false }
        let parts = key.dropFirst(packID.count + 1).split(separator: ":", omittingEmptySubsequences: false)
        return parts.count == 2 && Double(parts[0]) != nil && Int(parts[1]) == notes.utf16.count
    }

    /// Sorted ranges without overlap. A later range wins, as on the website.
    static func normalized(_ ranges: [NotesHighlight]) -> [NotesHighlight] {
        ranges.filter { $0.end > $0.start && $0.start >= 0 }.sorted { ($0.start, $0.end) < ($1.start, $1.end) }.reduce(into: []) { result, range in
            result = painted(result, range.start..<range.end, range.color)
        }
    }

    /// Colours a range, or clears it with nil. Neighbours of one colour become one range.
    static func painted(_ ranges: [NotesHighlight], _ range: Range<Int>, _ color: NotesHighlightColor?) -> [NotesHighlight] {
        guard !range.isEmpty else { return ranges }
        var result: [NotesHighlight] = []
        for item in ranges {
            if item.end <= range.lowerBound || item.start >= range.upperBound { result.append(item); continue }
            if item.start < range.lowerBound { result.append(NotesHighlight(start: item.start, end: range.lowerBound, color: item.color)) }
            if item.end > range.upperBound { result.append(NotesHighlight(start: range.upperBound, end: item.end, color: item.color)) }
        }
        if let color { result.append(NotesHighlight(start: range.lowerBound, end: range.upperBound, color: color)) }
        return result.sorted { $0.start < $1.start }.reduce(into: []) { merged, item in
            if let last = merged.last, last.color == item.color, last.end >= item.start { merged[merged.count - 1].end = max(last.end, item.end) } else { merged.append(item) }
        }
    }

    /// Gives a selection a colour, or no colour. A highlight that was opened moves along with its handles.
    static func changed(_ ranges: [NotesHighlight], _ pick: NotesPick, _ color: NotesHighlightColor?) -> [NotesHighlight] {
        guard let region = pick.region, let part = pick.part else { return painted(ranges, pick.range, color) }
        guard let color else { return painted(ranges, region, nil) }
        if pick.range == part { return painted(ranges, region, color) }
        return painted(painted(ranges, part, nil), pick.range, color)
    }
    /// The colour of all text in a range, or nil when it has several or none.
    static func color(_ ranges: [NotesHighlight], in range: Range<Int>) -> NotesHighlightColor? {
        let colors = Set(ranges.filter { $0.end > range.lowerBound && $0.start < range.upperBound }.map(\.color))
        return colors.count == 1 ? colors.first : nil
    }

    /// The highlight at a position, joined over line breaks between blocks.
    static func region(_ ranges: [NotesHighlight], at offset: Int, in text: String) -> Range<Int>? {
        guard let index = ranges.firstIndex(where: { $0.start <= offset && offset < $0.end }) else { return nil }
        let source = text as NSString
        func joins(_ left: NotesHighlight, _ right: NotesHighlight) -> Bool {
            guard left.color == right.color, right.start <= source.length, right.start - left.end < 20 else { return false }
            return source.substring(with: NSRange(location: left.end, length: max(0, right.start - left.end))).allSatisfy(\.isWhitespace)
        }
        var first = index, last = index
        while first > 0, joins(ranges[first - 1], ranges[first]) { first -= 1 }
        while last + 1 < ranges.count, joins(ranges[last], ranges[last + 1]) { last += 1 }
        return ranges[first].start..<ranges[last].end
    }

    /// Moves highlights to an edited version of the notes. The website drops them when the notes change.
    /// Paragraphs that did not change keep theirs, however many others did.
    static func moved(_ ranges: [NotesHighlight], from old: NotesDocument, to new: NotesDocument) -> [NotesHighlight] {
        guard !ranges.isEmpty else { return [] }
        let before = Array(old.text.utf16), after = Array(new.text.utf16)
        // Where every letter went, or -1.
        var places = [Int](repeating: -1, count: before.count)
        func keep(_ range: Range<Int>, at start: Int) { for index in range where places[index] < 0 { places[index] = start + index - range.lowerBound } }
        /// The same beginning and end of a piece that changed.
        func compare(_ left: Range<Int>, _ right: Range<Int>) {
            let limit = min(left.count, right.count)
            var prefix = 0, suffix = 0
            while prefix < limit, before[left.lowerBound + prefix] == after[right.lowerBound + prefix] { prefix += 1 }
            while suffix < limit - prefix, before[left.upperBound - 1 - suffix] == after[right.upperBound - 1 - suffix] { suffix += 1 }
            keep(left.lowerBound..<(left.lowerBound + prefix), at: right.lowerBound)
            keep((left.upperBound - suffix)..<left.upperBound, at: right.upperBound - suffix)
        }

        let mine = old.blocks.map(\.webRange).filter { !$0.isEmpty }, theirs = new.blocks.map(\.webRange).filter { !$0.isEmpty }
        var numbers: [ArraySlice<UInt16>: Int] = [:]
        func number(_ text: ArraySlice<UInt16>) -> Int { if let known = numbers[text] { return known }; numbers[text] = numbers.count; return numbers.count - 1 }
        let left = mine.map { number(before[$0]) }, right = theirs.map { number(after[$0]) }
        // What is only on one side cannot be a pair. Without it, comparing completely new notes stays quick.
        let shared = Set(left).intersection(right), leftShared = left.indices.filter { shared.contains(left[$0]) }, rightShared = right.indices.filter { shared.contains(right[$0]) }
        var gone = left.indices.filter { !shared.contains(left[$0]) }, come = right.indices.filter { !shared.contains(right[$0]) }
        for change in rightShared.map({ right[$0] }).difference(from: leftShared.map { left[$0] }) {
            switch change { case .remove(let index, _, _): gone.append(leftShared[index]); case .insert(let index, _, _): come.append(rightShared[index]) }
        }
        // A paragraph that stands somewhere else now.
        for index in gone where shared.contains(left[index]) { if let place = come.first(where: { right[$0] == left[index] }), gone.count(where: { left[$0] == left[index] }) == 1 { keep(mine[index], at: theirs[place].lowerBound) } }
        let (isGone, isNew) = (Set(gone), Set(come))
        var (i, j) = (0, 0)
        while i < left.count || j < right.count {
            let (from, to) = (i, j)
            while i < left.count, isGone.contains(i) { i += 1 }
            while j < right.count, isNew.contains(j) { j += 1 }
            if i - from == j - to { for step in 0..<(i - from) { compare(mine[from + step], theirs[to + step]) } }
            else if i > from, j > to { compare(mine[from].lowerBound..<mine[i - 1].upperBound, theirs[to].lowerBound..<theirs[j - 1].upperBound) }
            guard i < left.count, j < right.count else { break }
            keep(mine[i], at: theirs[j].lowerBound)
            (i, j) = (i + 1, j + 1)
        }

        let source = old.text as NSString, target = new.text as NSString
        return normalized(ranges.flatMap { range -> [NotesHighlight] in
            guard range.start >= 0, range.end <= before.count, range.end > range.start else { return [] }
            var pieces: [NotesHighlight] = [], found = 0
            for place in places[range.start..<range.end] where place >= 0 {
                found += 1
                // Words that were typed inside a highlight belong to it.
                if let last = pieces.last, place >= last.end, place - last.end < 200 { pieces[pieces.count - 1].end = place + 1 } else { pieces.append(NotesHighlight(start: place, end: place + 1, color: range.color)) }
            }
            if places[range.start] >= 0, places[range.end - 1] >= 0 { return pieces }
            // Cut and pasted into another sentence: only text that occurs once, before and after, can be found with certainty.
            let words = source.substring(with: NSRange(location: range.start, length: range.end - range.start))
            func place(in text: NSString) -> Int? { let hit = text.range(of: words, options: .literal); return hit.location != NSNotFound && text.range(of: words, options: [.literal, .backwards]).location == hit.location ? hit.location : nil }
            if place(in: source) != nil, let start = place(in: target) { return [NotesHighlight(start: start, end: start + range.end - range.start, color: range.color)] }
            return found * 2 >= range.end - range.start ? pieces : []
        })
    }
}
