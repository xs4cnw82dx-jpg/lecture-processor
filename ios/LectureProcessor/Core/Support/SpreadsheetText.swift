import Foundation

/// Rows for Excel and Numbers. Where people write 8,2 with a comma, those programs expect a semicolon between the columns.
nonisolated struct SpreadsheetText {
    var header: [String]
    var rows: [[String]]

    func text(locale: Locale = .current) -> String {
        let separator = locale.decimalSeparator == "," ? ";" : ","
        let lines = ([header] + rows).map { $0.map(Self.quoted).joined(separator: separator) }
        // The mark at the start tells Excel that letters such as é are UTF-8.
        return "\u{FEFF}" + lines.joined(separator: "\r\n") + "\r\n"
    }

    /// Writes a file with this name, to share.
    func file(named name: String) throws -> URL {
        let url = FileManager.default.temporaryDirectory.appending(path: name.fileNameSafe + ".csv")
        try Data(text().utf8).write(to: url)
        return url
    }

    static func number(_ value: Double, digits: Int = 2, locale: Locale = .current) -> String {
        value.formatted(.number.grouping(.never).precision(.fractionLength(0...digits)).locale(locale))
    }

    private static func quoted(_ text: String) -> String {
        // A leading =, +, - or @ would become a formula.
        let safe = text.first.map { "=+-@\t\r".contains($0) } == true ? "'" + text : text
        return "\"" + safe.replacingOccurrences(of: "\"", with: "\"\"") + "\""
    }
}
