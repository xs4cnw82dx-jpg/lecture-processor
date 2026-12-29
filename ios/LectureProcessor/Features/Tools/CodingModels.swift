import SwiftUI

/// Offsets in all of these count code points in the transcript, as on the server.
nonisolated struct CodingSegment: Hashable, Sendable {
    var timestamp: String
    var speaker: String
    var start: Int
    var end: Int
    init(_ value: JSONValue) {
        timestamp = value.timestamp.string
        speaker = value.speaker.string
        start = value.start_offset.int
        end = value.end_offset.int
    }
}

nonisolated struct CodingSelection: Hashable, Sendable {
    var start: Int
    var end: Int
    var text: String
}

nonisolated struct CodingCode: Identifiable, Hashable, Sendable {
    var id: String
    var name: String
    var description: String
    var color: String
    var parentID: String
    init(_ value: JSONValue) {
        id = value.code_id.string
        name = value.name.stringOrNil ?? loc("Untitled code")
        description = value.description.string
        color = value.color.string
        parentID = value.parent_code_id.string
    }
}

nonisolated struct CodingQuote: Identifiable, Hashable, Sendable {
    var id: String
    var start: Int
    var end: Int
    var text: String
    var speaker: String
    var timestamp: String
    var codeIDs: [String]
    var comment: String
    var isFromAI: Bool
    init(_ value: JSONValue) {
        id = value.quotation_id.string
        start = value.start_offset.int
        end = value.end_offset.int
        text = value.text.string
        speaker = value.speaker.string
        timestamp = value.timestamp.string
        codeIDs = value.code_ids.strings
        comment = value.comment.string
        isFromAI = value.source.string == "ai"
    }
}

/// An AI proposal. Nothing of it counts until the user accepts the whole draft.
nonisolated struct CodingRun: Hashable, Sendable {
    nonisolated struct Code: Identifiable, Hashable, Sendable { var id: String, name: String, description: String, color: String, existingID: String }
    nonisolated struct Quote: Identifiable, Hashable, Sendable { var id: Int, text: String, speaker: String, timestamp: String, refs: [String], comment: String }
    var id: String
    var status: String
    var codes: [Code]
    var quotes: [Quote]
    var error: String
    var isRefunded: Bool

    init?(_ value: JSONValue) {
        guard let id = value.run_id.stringOrNil else { return nil }
        self.id = id
        status = value.status.string
        codes = value.proposed_codes.array.map { Code(id: $0.temp_id.string, name: $0.name.string, description: $0.description.string, color: $0.color.string, existingID: $0.existing_code_id.string) }
        quotes = value.proposed_quotations.array.enumerated().map { index, item in
            Quote(id: index, text: item.text.string, speaker: item.speaker.string, timestamp: item.timestamp.string, refs: item.code_refs.strings, comment: item.comment.string)
        }
        error = value.error.string
        isRefunded = value.credit_refunded.bool
    }
    var isRunning: Bool { ["queued", "processing"].contains(status) }
    var isPending: Bool { isRunning || status == "refund_pending" }
    var isDraft: Bool { status == "draft" }
    var isAccepting: Bool { status == "accepting" }
}

/// Colours that the user gives to codes. The light tints are the server's palette.
nonisolated struct CodingColor: Identifiable, Hashable, Sendable {
    var id: String
    var name: String
    var background: Color
    var dot: Color

    static var all: [CodingColor] {
        [
            .init(id: "yellow", name: loc("Yellow"), background: Color(light: 0xFEF3C7, dark: 0x54470F), dot: Color(light: 0xD9A406, dark: 0xF0CC4E)),
            .init(id: "green", name: loc("Green"), background: Color(light: 0xDCFCE7, dark: 0x1A4B30), dot: Color(light: 0x22A35A, dark: 0x6FDC9B)),
            .init(id: "blue", name: loc("Blue"), background: Color(light: 0xDBEAFE, dark: 0x22427A), dot: Color(light: 0x3B7DF0, dark: 0x8DB8FF)),
            .init(id: "pink", name: loc("Pink"), background: Color(light: 0xFCE7F3, dark: 0x5C294A), dot: Color(light: 0xDB4C9A, dark: 0xF59CCB)),
            .init(id: "teal", name: loc("Teal"), background: Color(light: 0xCCFBF1, dark: 0x144F48), dot: Color(light: 0x14A394, dark: 0x5FE0D0)),
            .init(id: "purple", name: loc("Purple"), background: Color(light: 0xEDE9FE, dark: 0x40357A), dot: Color(light: 0x8B5CF6, dark: 0xBBA4FF)),
            .init(id: "orange", name: loc("Orange"), background: Color(light: 0xFFEDD5, dark: 0x5E3917), dot: Color(light: 0xF08327, dark: 0xFFB775)),
            .init(id: "rose", name: loc("Rose"), background: Color(light: 0xFFE4E6, dark: 0x602A37), dot: Color(light: 0xF0506E, dark: 0xFF9DAE)),
            .init(id: "cyan", name: loc("Cyan"), background: Color(light: 0xCFFAFE, dark: 0x134D5C), dot: Color(light: 0x0EA5C0, dark: 0x67DDF0)),
            .init(id: "lime", name: loc("Lime"), background: Color(light: 0xECFCCB, dark: 0x3C501C), dot: Color(light: 0x78B011, dark: 0xBCE56A)),
            .init(id: "amber", name: loc("Amber"), background: Color(light: 0xFDE68A, dark: 0x6B520F), dot: Color(light: 0xC98208, dark: 0xF9C74A)),
            .init(id: "slate", name: loc("Slate"), background: Color(light: 0xE2E8F0, dark: 0x3B4860), dot: Color(light: 0x64748B, dark: 0xA9B6C9)),
        ]
    }
    static func named(_ id: String) -> CodingColor { let colors = all; return colors.first { $0.id == id } ?? colors[4] }
}
