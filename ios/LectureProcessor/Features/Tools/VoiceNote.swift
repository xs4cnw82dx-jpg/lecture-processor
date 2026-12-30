import Foundation

/// A voice note on the server: a study pack whose notes are the transcript.
nonisolated struct VoiceNote: Identifiable, Codable, Hashable, Sendable {
    var id: String
    var title: String
    var transcript: String
    var tags: [String]
    var pinned: Bool
    var archived: Bool
    var instruction: String
    var hasAudio: Bool
    var createdAt: Double
    var updatedAt: Double
    var highlights: VoiceHighlights?

    init(_ value: JSONValue) {
        id = value.study_pack_id.string
        title = value.title.stringOrNil ?? loc("Untitled voice note")
        transcript = value.notes_markdown.stringOrNil ?? value.transcript.string
        tags = value.tags.strings.filter { !$0.isEmpty }
        pinned = value.pinned.bool
        archived = value.archived.bool
        instruction = value.custom_instruction.string
        hasAudio = value.has_audio_playback.bool
        createdAt = value.created_at.double
        updatedAt = value.updated_at.double
        highlights = VoiceHighlights(value.notes_highlights, packID: id)
    }

    /// The beginning on one line, without the marks of added recordings.
    var preview: String {
        transcript.prefix(400).split(separator: "\n").filter { $0 != "---" }.map { $0.trimmingPrefix(/#+\s+/) }.joined(separator: " ")
    }

    func matches(_ query: String) -> Bool {
        query.isEmpty || title.localizedStandardContains(query) || transcript.localizedStandardContains(query) || tags.contains { $0.localizedStandardContains(query) }
    }

    /// Trims, removes doubles and applies the server's limits.
    static func cleanTags(_ values: [String]) -> [String] {
        var seen: Set<String> = [], result: [String] = []
        for value in values {
            let tag = String(value.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(32))
            if !tag.isEmpty, seen.insert(tag.lowercased()).inserted { result.append(tag) }
        }
        return Array(result.prefix(12))
    }
}

/// Marked passages. Offsets count UTF-16 units of the transcript, as on the website.
nonisolated struct VoiceHighlights: Codable, Hashable, Sendable {
    nonisolated enum Color: String, Codable, CaseIterable, Sendable { case yellow, green, blue, pink }
    nonisolated struct Range: Codable, Hashable, Sendable {
        var start: Int
        var end: Int
        var color: Color
    }
    var ranges: [Range] = []

    init() {}

    /// Nil when there are none, or when they belong to the formatted notes of the study page.
    init?(_ value: JSONValue, packID: String) {
        let key = value.base_key.string
        guard key.hasPrefix(packID + ":"), Int(key.dropFirst(packID.count + 1)) != nil else { return nil }
        ranges = value.ranges.array.compactMap { item in
            guard let start = item.start.intOrNil, let end = item.end.intOrNil, start >= 0, end > start else { return nil }
            return Range(start: start, end: end, color: Color(rawValue: item.color.string) ?? .yellow)
        }.sorted { ($0.start, $0.end) < ($1.start, $1.end) }
    }

    /// Replaces every highlight that touches the selection. Nil as colour erases.
    mutating func mark(_ start: Int, _ end: Int, _ color: Color?) {
        ranges.removeAll { $0.end > start && $0.start < end }
        if let color { ranges.append(Range(start: start, end: end, color: color)) }
        ranges.sort { ($0.start, $0.end) < ($1.start, $1.end) }
    }

    func payload(packID: String, length: Int) -> JSONValue {
        ["base_key": .string("\(packID):\(length)"), "updated_at": .number(Date.now.timeIntervalSince1970),
         "ranges": .array(ranges.map { ["start": .init($0.start), "end": .init($0.end), "color": .string($0.color.rawValue)] })]
    }
}

/// A recording on this device: first a place in the upload queue, later the local copy of a note's audio.
nonisolated struct VoiceRecording: Identifiable, Codable, Hashable, Sendable {
    /// `checking`: the app stopped during the upload, so the server is asked first what it has.
    nonisolated enum State: String, Codable, Sendable { case waiting, uploading, checking, transcribing, adding, done, failed }

    var id = UUID().uuidString
    /// File name in the recordings folder.
    var file: String
    var title: String
    var createdAt = Date.now.timeIntervalSince1970
    var seconds = 0.0
    var bytes: Int64 = 0
    var state = State.waiting
    /// The server's job, which is also the id of the audio session in the note.
    var jobID = ""
    /// The note this recording became, or was added to.
    var packID = ""
    /// The note that this recording extends.
    var target: String?
    /// The transcript is in the target; only the separate note is left to archive.
    var added = false
    var error = ""
    var needsCredits = false
    var attempts = 0
    var uploadStartedAt = 0.0
    /// Not before this time, after the server asked to wait.
    var retryAt = 0.0
    /// The app stopped during the upload and this newer note may be the result.
    var possiblePackID = ""

    var isPending: Bool { state != .done }
    var url: URL { URL.documentsDirectory.appending(path: "Recordings").appending(path: file) }
}

nonisolated struct VoiceSettings: Codable, Equatable, Sendable {
    /// Empty follows the account's language.
    var language = ""
    var custom = ""
    var instruction = ""
    static let instructionLimit = 2000
}
