import Foundation

/// Finds which slides and which recording belong together, from their file names.
nonisolated enum BatchMatching {
    /// One side of a possible pair. `row` is set when the file is already in the batch.
    struct Half { var name: String; var row: Int? }
    struct Pair { var left: Int?; var right: Int?; var certain: Bool }

    /// Words that say what a file is, not what it is about.
    private static let roleWords: Set<String> = [
        "slides", "slide", "sheets", "sheet", "dia", "dias", "presentation", "presentatie", "powerpoint", "ppt", "pptx", "pdf", "handout", "deck",
        "audio", "recording", "record", "rec", "opname", "opnames", "sound", "geluid", "new", "nieuwe", "transcript", "transcriptie", "transcription",
        "text", "tekst", "extract", "extraction", "notes", "final", "copy", "kopie", "version", "versie", "v", "the", "de", "het", "and", "en",
    ]
    private static let transcriptWords: Set<String> = ["transcript", "transcriptie", "transcription", "audio", "recording", "opname", "spoken"]
    private static let slideWords: Set<String> = ["slides", "slide", "sheets", "sheet", "dia", "dias", "presentation", "presentatie", "extract", "extraction", "deck"]

    private static func tokens(_ name: String) -> [String] {
        let stem = (name as NSString).deletingPathExtension.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier: "en"))
        var result: [String] = [], current = "", digits = false
        for character in stem {
            guard character.isLetter || character.isNumber else { if !current.isEmpty { result.append(current); current = "" }; continue }
            if !current.isEmpty, character.isNumber != digits { result.append(current); current = "" }
            digits = character.isNumber
            current.append(character)
        }
        if !current.isEmpty { result.append(current) }
        return result
    }

    /// A recording made in this app ends with the date and time. Those numbers say nothing about the lecture.
    private static func bare(_ name: String) -> String { name.replacingOccurrences(of: #" \d{4}-\d{2}-\d{2} \d{2}\.\d{2}\.\d{2}(?=\.| \(\d+\)\.|$)"#, with: "", options: .regularExpression) }
    /// Whether the numbers of one name stand in the same order in the other: "1.2" is not "2.1".
    private static func follows(_ a: String, _ b: String) -> Bool {
        let first = tokens(bare(a)).compactMap(Int.init), second = tokens(bare(b)).compactMap(Int.init), (short, long) = first.count <= second.count ? (first, second) : (second, first)
        return (0...(long.count - short.count)).contains { Array(long[$0..<($0 + short.count)]) == short }
    }

    /// Splits a name into words about the subject and numbers.
    private static func subject(_ name: String) -> (words: Set<String>, numbers: Set<Int>) {
        let all = tokens(bare(name))
        return (Set(all.filter { Int($0) == nil && !roleWords.contains($0) }), Set(all.compactMap(Int.init)))
    }

    /// Text files carry no type, so the name tells transcripts from slide text. Nil when it does not say.
    static func isTranscript(_ name: String) -> Bool? {
        let all = Set(tokens(name))
        if !all.isDisjoint(with: transcriptWords) { return true }
        return all.isDisjoint(with: slideWords) ? nil : false
    }

    static func score(_ a: String, _ b: String) -> (value: Double, certain: Bool) {
        let left = subject(a), right = subject(b)
        func overlap<T>(_ a: Set<T>, _ b: Set<T>) -> Double { a.isEmpty && b.isEmpty ? 0 : 2 * Double(a.intersection(b).count) / Double(a.count + b.count) }
        let words = overlap(left.words, right.words), numbers = overlap(left.numbers, right.numbers)
        if left.numbers.isEmpty || right.numbers.isEmpty { return (words * 0.9, words >= 0.5) }
        guard numbers > 0 else { return (words * 0.5 - 0.5, false) }
        let agree = follows(a, b)
        let value = (left.words.isEmpty && right.words.isEmpty ? numbers : 0.5 * words + 0.5 * numbers) + (agree ? 0.1 : -0.1)
        return (value, agree && (words > 0 || left.words.isEmpty || right.words.isEmpty))
    }

    /// "Week 1" and "Week 3" are about the same course, but never the same lecture.
    private static func contradicts(_ a: String, _ b: String) -> Bool {
        let left = subject(a), right = subject(b)
        return !left.words.isDisjoint(with: right.words) && !left.numbers.isEmpty && !right.numbers.isEmpty && left.numbers.isDisjoint(with: right.numbers)
    }

    /// Pairs by name first. What is left is paired in the order of the names and marked as uncertain.
    static func pair(_ left: [Half], _ right: [Half]) -> [Pair] {
        var pairs: [Pair] = [], freeLeft = Set(left.indices), freeRight = Set(right.indices)
        func allowed(_ l: Int, _ r: Int) -> Bool { left[l].row == nil || right[r].row == nil }

        var candidates: [(l: Int, r: Int, value: Double, certain: Bool)] = []
        for l in left.indices {
            for r in right.indices where allowed(l, r) {
                let score = score(left[l].name, right[r].name)
                if score.value >= 0.34 { candidates.append((l, r, score.value, score.certain)) }
            }
        }
        candidates.sort { ($0.value, -abs($0.l - $0.r), -$0.l) > ($1.value, -abs($1.l - $1.r), -$1.l) }
        for candidate in candidates where freeLeft.contains(candidate.l) && freeRight.contains(candidate.r) {
            pairs.append(Pair(left: candidate.l, right: candidate.r, certain: candidate.certain))
            freeLeft.remove(candidate.l)
            freeRight.remove(candidate.r)
        }

        func ordered(_ indices: Set<Int>, _ halves: [Half]) -> [Int] {
            indices.sorted { halves[$0].name.localizedStandardCompare(halves[$1].name) == .orderedAscending }
        }
        var restRight = ordered(freeRight, right)
        for l in ordered(freeLeft, left) {
            if let position = restRight.firstIndex(where: { allowed(l, $0) && !contradicts(left[l].name, right[$0].name) }) {
                pairs.append(Pair(left: l, right: restRight.remove(at: position), certain: false))
            } else { pairs.append(Pair(left: l, right: nil, certain: true)) }
        }
        pairs += restRight.map { Pair(left: nil, right: $0, certain: true) }
        func name(_ pair: Pair) -> String { pair.left.map { left[$0].name } ?? pair.right.map { right[$0].name } ?? "" }
        return pairs.sorted { name($0).localizedStandardCompare(name($1)) == .orderedAscending }
    }
}
