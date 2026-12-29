import Foundation

/// The server counts Unicode code points (Python string indices), UIKit counts UTF-16 units.
/// They differ after every character outside the basic plane, such as most emoji.
nonisolated struct TranscriptOffsets: Sendable {
    let count: Int
    /// Code point index of every character that takes two UTF-16 units, ascending.
    private let pairs: [Int]

    init(_ text: String) {
        var index = 0, pairs: [Int] = []
        for scalar in text.unicodeScalars {
            if scalar.value > 0xFFFF { pairs.append(index) }
            index += 1
        }
        count = index
        self.pairs = pairs
    }

    func utf16(_ scalar: Int) -> Int { scalar + pairsBefore { $0 < scalar } }
    /// An offset inside a surrogate pair rounds down to its character.
    func scalar(_ utf16: Int) -> Int { utf16 - pairsBefore { $0 + $1 < utf16 } }

    private func pairsBefore(_ isBefore: (Int) -> Bool) -> Int { pairsBefore { value, _ in isBefore(value) } }
    /// How many pairs lie before a position. The test gets the code point index and the number of the pair.
    private func pairsBefore(_ isBefore: (Int, Int) -> Bool) -> Int {
        var low = 0, high = pairs.count
        while low < high {
            let middle = (low + high) / 2
            if isBefore(pairs[middle], middle) { low = middle + 1 } else { high = middle }
        }
        return low
    }
}

/// The transcript as shown on screen: a heading with speaker and time above every segment,
/// and the way back from a place on screen to an offset in the transcript.
nonisolated struct TranscriptLayout {
    nonisolated struct Piece {
        /// Heading and text in the shown string, in UTF-16 units.
        var heading: NSRange
        var text: NSRange
        /// Where the text starts in the transcript, in UTF-16 units.
        var source: Int
    }
    let string: String
    let pieces: [Piece]
    let offsets: TranscriptOffsets
    private let transcript: NSString

    init(transcript: String, segments: [CodingSegment]) {
        let source = transcript as NSString, offsets = TranscriptOffsets(transcript)
        var result = "", position = 0, pieces: [Piece] = []
        func append(_ text: String) -> NSRange {
            let range = NSRange(location: position, length: (text as NSString).length)
            result += text
            position += range.length
            return range
        }
        for segment in segments where segment.end > segment.start && segment.end <= offsets.count {
            let start = offsets.utf16(segment.start), end = offsets.utf16(segment.end)
            if !pieces.isEmpty { _ = append("\n") }
            let heading = [segment.speaker, segment.timestamp].filter { !$0.isEmpty }.joined(separator: "  ·  ")
            let headingRange = append(heading.isEmpty ? "" : heading + "\n")
            pieces.append(Piece(heading: headingRange, text: append(source.substring(with: NSRange(location: start, length: end - start))), source: start))
        }
        string = result
        self.pieces = pieces
        self.offsets = offsets
        self.transcript = source
    }

    /// Server offsets for a selection on screen. Headings do not count: a selection snaps to the text around them.
    func selection(_ range: NSRange) -> CodingSelection? {
        guard range.length > 0, let first = pieces.first(where: { $0.text.upperBound > range.location }),
              let last = pieces.last(where: { $0.text.location < range.upperBound }) else { return nil }
        var start = first.source + max(0, range.location - first.text.location)
        var end = last.source + min(last.text.length, range.upperBound - last.text.location)
        let space = CharacterSet.whitespacesAndNewlines
        func isSpace(_ index: Int) -> Bool { UnicodeScalar(transcript.character(at: index)).map(space.contains) ?? false }
        while start < end, isSpace(start) { start += 1 }
        while end > start, isSpace(end - 1) { end -= 1 }
        guard end > start else { return nil }
        // Half of a character cannot be coded, so the range grows to include all of it.
        let whole = transcript.rangeOfComposedCharacterSequences(for: NSRange(location: start, length: end - start))
        return CodingSelection(start: offsets.scalar(whole.location), end: offsets.scalar(whole.upperBound), text: transcript.substring(with: whole))
    }

    /// Where a passage is shown: one range for every segment it touches.
    func ranges(start: Int, end: Int) -> [NSRange] {
        let start = offsets.utf16(min(start, offsets.count)), end = offsets.utf16(min(end, offsets.count))
        return pieces.compactMap { piece in
            let from = max(start, piece.source), to = min(end, piece.source + piece.text.length)
            return to > from ? NSRange(location: piece.text.location + from - piece.source, length: to - from) : nil
        }
    }
}
