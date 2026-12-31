import Foundation

nonisolated enum Format {
    static func date(_ timestamp: Double) -> String {
        timestamp > 0 ? Date(timeIntervalSince1970: timestamp).formatted(.dateTime.day().month().year().locale(AppLanguage.current)) : ""
    }
    static func dateTime(_ timestamp: Double) -> String {
        timestamp > 0 ? Date(timeIntervalSince1970: timestamp).formatted(.dateTime.day().month().hour().minute().locale(AppLanguage.current)) : ""
    }
    static func relative(_ timestamp: Double) -> String {
        timestamp > 0 ? Date(timeIntervalSince1970: timestamp).formatted(.relative(presentation: .named).locale(AppLanguage.current)) : ""
    }
    static func duration(_ seconds: Double) -> String {
        let total = seconds.isFinite ? max(0, Int(seconds)) : 0
        return total >= 3600 ? String(format: "%d:%02d:%02d", total / 3600, total / 60 % 60, total % 60) : String(format: "%d:%02d", total / 60, total % 60)
    }
    static func bytes(_ count: Int64) -> String { count.formatted(.byteCount(style: .file)) }
    static func money(cents: Int, currency: String) -> String {
        (Double(cents) / 100).formatted(.currency(code: currency.uppercased()).locale(AppLanguage.current))
    }

    /// `yyyy-MM-dd`, the form in which the API stores calendar days.
    static func dayKey(_ date: Date, timeZone: TimeZone = .current) -> String {
        let parts = calendar(timeZone).dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }
    static func day(_ key: String, timeZone: TimeZone = .current) -> Date? {
        let parts = key.split(separator: "-").compactMap { Int($0) }
        // "04-01-2027" is not the year 4.
        guard parts.count == 3, (1000...9999).contains(parts[0]), (1...12).contains(parts[1]), (1...31).contains(parts[2]) else { return nil }
        return calendar(timeZone).date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }
    private static func calendar(_ timeZone: TimeZone) -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return calendar
    }
}

extension String {
    nonisolated var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
    /// A path component that is safe inside an API path.
    nonisolated var pathEscaped: String {
        addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-_.~"))) ?? self
    }
    /// A file name without characters that file systems reject.
    nonisolated var fileNameSafe: String {
        let name = components(separatedBy: CharacterSet(charactersIn: "/\\:?%*|\"<>\n\r")).joined(separator: "-").trimmed
        return name.isEmpty ? "file" : String(name.prefix(100))
    }
}
