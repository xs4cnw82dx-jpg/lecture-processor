import SwiftUI

extension String {
    /// Whether every word of a search is somewhere in this text, in any order. An empty search fits everything.
    nonisolated func hasWords(of search: String) -> Bool { [self].haveWords(of: search) }
    nonisolated var searchWords: [String] { split(whereSeparator: \.isWhitespace).map(String.init) }

    /// The text with the words of a search in bold.
    nonisolated func marking(_ search: String, color: Color = .ink) -> AttributedString {
        var result = AttributedString(self)
        for word in search.searchWords {
            var from = result.startIndex
            while from < result.endIndex, let range = result[from...].range(of: word, options: [.caseInsensitive, .diacriticInsensitive]) {
                result[range].inlinePresentationIntent = .stronglyEmphasized
                result[range].foregroundColor = color
                from = range.upperBound
            }
        }
        return result
    }
}

extension Sequence<String> {
    /// The same for something with several texts, such as a title and a transcript.
    nonisolated func haveWords(of search: String) -> Bool { search.searchWords.allSatisfy { word in contains { $0.localizedStandardContains(word) } } }
}
