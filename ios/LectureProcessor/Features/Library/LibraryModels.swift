import Foundation

/// One row of the library, from GET /api/study-packs.
nonisolated struct LibraryPack: Identifiable, Hashable, Sendable {
    var id: String
    var title: String
    var mode: String
    var cardCount: Int
    var questionCount: Int
    var dailyGoal: Int?
    var course: String
    var subject: String
    var semester: String
    var block: String
    var folderID: String
    var folderName: String
    var tags: [String]
    var pinned: Bool
    var archived: Bool
    var createdAt: Double

    init(_ value: JSONValue) {
        id = value.study_pack_id.string
        title = value.title.string
        mode = value.mode.string
        cardCount = value.flashcards_count.intOrNil ?? value.flashcards.array.count
        questionCount = value.test_questions_count.intOrNil ?? value.test_questions.array.count
        dailyGoal = value.daily_card_goal.intOrNil
        course = value.course.string
        subject = value.subject.string
        semester = value.semester.string
        block = value.block.string
        folderID = value.folder_id.string
        folderName = value.folder_name.string
        tags = value.tags.strings
        pinned = value.pinned.bool
        archived = value.archived.bool
        createdAt = value.created_at.double
    }

    var displayTitle: String { title.trimmed.isEmpty ? loc("Untitled pack") : title }
    var kind: LibraryMode { LibraryMode(mode) }
    var details: [String] { [course, subject, semester, block].filter { !$0.isEmpty } }

    /// "12 cards" and "5 questions", or the kind of pack when it has neither.
    var counts: [String] {
        let counts = [cardCount > 0 ? LibraryCount.cards(cardCount) : "", questionCount > 0 ? LibraryCount.questions(questionCount) : ""].filter { !$0.isEmpty }
        return counts.isEmpty ? [kind.label] : counts
    }
    var summary: String { counts.joined(separator: " · ") }

    func matches(_ query: String) -> Bool {
        let words = query.trimmed
        guard !words.isEmpty else { return true }
        return ([title, course, subject, semester, block, folderName] + tags).haveWords(of: words)
    }
}

nonisolated enum LibraryCount {
    static func cards(_ count: Int) -> String { count == 1 ? loc("1 card") : loc("\(count) cards") }
    static func questions(_ count: Int) -> String { count == 1 ? loc("1 question") : loc("\(count) questions") }
    static func packs(_ count: Int) -> String { count == 1 ? loc("1 pack") : loc("\(count) packs") }
}

/// Where a pack came from.
nonisolated enum LibraryMode: String, Sendable {
    case manual, lectureNotes = "lecture-notes", slidesOnly = "slides-only", interview, audioTranscription = "audio-transcription"
    case textCombine = "text-combine", voiceNote = "voice-note"

    init(_ value: String) { self = LibraryMode(rawValue: value.trimmed.lowercased()) ?? .manual }

    var label: String {
        switch self {
        case .manual: loc("Study pack")
        case .lectureNotes, .textCombine: loc("Lecture notes")
        case .slidesOnly: loc("Slides extraction")
        case .interview: loc("Interview transcription")
        case .audioTranscription: loc("Audio transcription")
        case .voiceNote: loc("Voice note")
        }
    }
    var icon: String {
        switch self {
        case .manual: "rectangle.stack.fill"
        case .lectureNotes, .textCombine: "text.book.closed.fill"
        case .slidesOnly: "rectangle.on.rectangle.angled.fill"
        case .interview: "person.2.wave.2.fill"
        case .audioTranscription: "waveform"
        case .voiceNote: "mic.fill"
        }
    }
    var tone: Tone {
        switch self {
        case .manual, .lectureNotes, .textCombine: .brand
        case .slidesOnly, .audioTranscription: .warning
        case .interview: .violet
        case .voiceNote: .success
        }
    }
    var transcriptLabel: String {
        switch self {
        case .interview: loc("Interview transcript")
        case .voiceNote: loc("Voice note transcript")
        case .audioTranscription: loc("Audio transcript")
        default: loc("Lecture transcript")
        }
    }
}

nonisolated struct LibraryFolder: Identifiable, Hashable, Sendable {
    var id: String
    var name: String
    var parentID: String
    var sortOrder: Double
    var course: String
    var subject: String
    var semester: String
    var block: String
    /// `yyyy-MM-dd` or empty.
    var examDate: String
    var createdAt: Double
    var pendingBatches: Int

    init(_ value: JSONValue) {
        id = value.folder_id.string
        name = value.name.string
        parentID = value.parent_folder_id.string
        sortOrder = value.sort_order.double
        course = value.course.string
        subject = value.subject.string
        semester = value.semester.string
        block = value.block.string
        examDate = value.exam_date.string
        createdAt = value.created_at.double
        pendingBatches = value.pending_batch_count.int
    }
    /// Takes over the fields of a request to change the folder.
    mutating func take(_ fields: JSONValue) {
        func text(_ value: JSONValue, _ field: WritableKeyPath<LibraryFolder, String>) { if !value.isNull { self[keyPath: field] = value.string } }
        text(fields.name, \.name); text(fields.parent_folder_id, \.parentID)
        text(fields.course, \.course); text(fields.subject, \.subject); text(fields.semester, \.semester); text(fields.block, \.block)
        text(fields.exam_date, \.examDate)
    }
    var details: [String] { [course, subject, semester, block].filter { !$0.isEmpty } }
    /// Only what the folder and the folders around it do not say already.
    func details(outside parents: [LibraryFolder]) -> [String] { details.filter { detail in detail != name && !parents.contains { $0.name == detail } } }
}

/// A place in the library. The website uses the same ids for its fixed folders.
nonisolated enum LibraryScope: Hashable, Sendable {
    case all, unorganized, interviews, voiceNotes, folder(String)

    init(_ id: String?) {
        switch id {
        case nil, "": self = .all
        case "__unorganized__": self = .unorganized
        case "__interviews__": self = .interviews
        case "__voice_notes__": self = .voiceNotes
        case let id?: self = .folder(id)
        }
    }
    /// The value of `parent_folder_id` for folders shown here.
    var parentID: String {
        switch self {
        case .all, .unorganized: ""
        case .interviews: "__interviews__"
        case .voiceNotes: "__voice_notes__"
        case .folder(let id): id
        }
    }
    /// The folder a new pack goes into. Fixed folders are not real folders.
    var packFolderID: String { if case .folder(let id) = self { id } else { "" } }

    func contains(_ pack: LibraryPack) -> Bool {
        switch self {
        case .all: pack.kind != .voiceNote
        case .unorganized: pack.folderID.isEmpty && pack.kind != .voiceNote
        case .interviews: pack.kind == .interview
        case .voiceNotes: pack.kind == .voiceNote
        case .folder(let id): pack.folderID == id
        }
    }
}

// MARK: - A complete pack

nonisolated struct LibraryCard: Hashable, Sendable {
    var front: String
    var back: String
    var imageIDs: [String]
    init(_ value: JSONValue) {
        front = value.front.string
        back = value.back.string
        imageIDs = value.image_ids.strings
    }
}

nonisolated struct LibraryQuestion: Hashable, Sendable {
    var question: String
    var options: [String]
    var answer: String
    var explanation: String
    init(_ value: JSONValue) {
        question = value.question.string
        options = value.options.strings
        answer = value.answer.string
        explanation = value.explanation.string
    }
}

nonisolated struct LibraryPackDetail: Hashable, Sendable {
    struct Section: Hashable, Sendable { var index: Int; var start: Double; var end: Double }
    struct Segment: Hashable, Sendable { var start: Double; var text: String }

    var summary: LibraryPack
    var revision: String
    var notes: String
    var cards: [LibraryCard]
    var questions: [LibraryQuestion]
    var segments: [Segment]
    var audioSections: [Section]
    var hasAudio: Bool
    var audioMessage: String
    var hasSlidesSource: Bool
    var hasTranscriptSource: Bool
    var interviewSummary: String
    var interviewSections: String
    var interviewCombined: String
    var picturesEnabled: Bool
    var highlights: NotesHighlights?

    var id: String { summary.id }

    init(_ value: JSONValue) {
        summary = LibraryPack(value)
        revision = value.content_revision.string
        notes = value.notes_markdown.string
        cards = value.flashcards.array.map(LibraryCard.init)
        questions = value.test_questions.array.map(LibraryQuestion.init)
        summary.cardCount = cards.count
        summary.questionCount = questions.count
        segments = value.transcript_segments.array.map { Segment(start: $0.start_ms.double / 1000, text: $0.text.string.trimmed) }.filter { !$0.text.isEmpty }
        // The website wraps sections only when both the flag and the map are present.
        audioSections = value.has_audio_sync.bool ? value.notes_audio_map.array.map { Section(index: $0.section_index.int, start: $0.start_ms.double / 1000, end: $0.end_ms.double / 1000) } : []
        hasAudio = value.has_audio_playback.bool
        audioMessage = AppLanguage.server(value.audio_unavailable_message.string)
        hasSlidesSource = value.has_source_slides.bool
        hasTranscriptSource = value.has_source_transcript.bool
        interviewSummary = value.interview_summary.string
        interviewSections = value.interview_sections.string
        interviewCombined = value.interview_combined.string
        picturesEnabled = value.pictures_enabled.bool
        highlights = NotesHighlights(value.notes_highlights)
    }

    /// Shared packs without notes show the interview output instead, as the website does.
    var readableNotes: String {
        notes.trimmed.isEmpty ? [interviewCombined, interviewSummary, interviewSections].filter { !$0.isEmpty }.joined(separator: "\n\n") : notes
    }
}

nonisolated extension NotesHighlights {
    init?(_ value: JSONValue) {
        guard let key = value.base_key.stringOrNil else { return nil }
        baseKey = key
        ranges = value.ranges.array.compactMap { range in
            NotesHighlightColor(rawValue: range.color.string.lowercased()).map { NotesHighlight(start: range.start.int, end: range.end.int, color: $0) }
        }
        updatedAt = value.updated_at.double
    }
    var json: JSONValue {
        ["base_key": .string(baseKey), "updated_at": .number(updatedAt),
         "ranges": .array(ranges.map { ["start": JSONValue($0.start), "end": JSONValue($0.end), "color": .string($0.color.rawValue)] })]
    }
}

/// How far the user is with the cards of one pack.
nonisolated struct LibraryCardStats: Hashable, Sendable {
    var total = 0, due = 0, mastered = 0, familiar = 0
    /// Per card position: "new", "familiar" or "mastered".
    var levels: [String] = []
    var unmastered: Int { total - mastered }
    var fresh: Int { total - mastered - familiar }

    init(states: [String: CardState], total: Int, today: String) {
        self.total = total
        levels = (0..<total).map { index in
            guard let state = states["fc_\(index)"], !state.counters.isEmpty else { return "new" }
            if state.isDue(on: today) { due += 1 }
            if state.level == .mastered { mastered += 1; return "mastered" }
            familiar += 1
            return "familiar"
        }
    }

    /// Cards per day to know all cards on the exam date, as on the website.
    func recommendedPace(examDate: String) -> Int? {
        guard let exam = Format.day(examDate), let today = Format.day(Format.dayKey(.now)),
              let days = Calendar.current.dateComponents([.day], from: today, to: exam).day, days >= 0 else { return nil }
        return days == 0 ? unmastered : Int((Double(unmastered) / Double(days)).rounded(.up))
    }
}

/// Limits of the website for one pack.
nonisolated enum LibraryLimits {
    static let items = 500, itemText = 2000, title = 120, detail = 120, notes = 180_000, pictures = 8, pictureBytes = 10 * 1024 * 1024
    static let goal = 1...500, pinnedFolders = 5, bulkMove = 100, pageSize = 100, importFiles = 50, importRows = 5000
}

nonisolated enum LibraryAPI {
    static func pack(_ id: String, _ action: String = "") -> String { "/api/study-packs/\(id.pathEscaped)\(action.isEmpty ? "" : "/" + action)" }
    static func folder(_ id: String, _ action: String = "") -> String { "/api/study-folders/\(id.pathEscaped)\(action.isEmpty ? "" : "/" + action)" }
    static func picture(pack: String, id: String) -> String { Self.pack(pack, "images/\(id.pathEscaped)") }
}

#if DEBUG
/// The third part of `-LPRoute pack/<id>/<state>` opens a screen in a given state for screenshots.
enum LibraryDebug {
    static var state: String { (UserDefaults.standard.string(forKey: "LPRouteNow") ?? UserDefaults.standard.string(forKey: "LPRoute"))?.components(separatedBy: "/").dropFirst(2).joined(separator: "/") ?? "" }
}
#else
enum LibraryDebug { static let state = "" }
#endif
