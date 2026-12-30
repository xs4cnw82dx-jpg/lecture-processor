import SwiftUI

/// What each mode needs and says, as index-mode-config.js and batch-mode.js on the website.
extension CreateMode {
    var title: String {
        switch self {
        case .lectureNotes: loc("Lecture notes")
        case .slidesOnly: loc("Slides extraction")
        case .interview: loc("Interview transcription")
        }
    }
    var summary: String {
        switch self {
        case .lectureNotes: loc("Slides and a recording become one set of notes, flashcards and practice questions.")
        case .slidesOnly: loc("Slides become clear notes, with optional flashcards and practice questions.")
        case .interview: loc("A transcript with timestamps and speakers, with an optional summary and headings.")
        }
    }
    /// The short form of `summary`, for the overview.
    var tagline: String {
        switch self {
        case .lectureNotes: loc("Notes, flashcards and questions from slides and a recording")
        case .slidesOnly: loc("Notes, flashcards and questions from slides alone")
        case .interview: loc("A transcript with timestamps and speakers")
        }
    }
    var icon: String { batchMode.icon }
    var tone: Tone { batchMode.tone }
    var needsSlides: Bool { self != .interview }
    var needsAudio: Bool { self != .slidesOnly }
    var hasStudyTools: Bool { self != .interview }
    var creditAction: String {
        switch self {
        case .lectureNotes: "lecture_notes"
        case .slidesOnly: "slides_extraction"
        case .interview: "interview_transcription"
        }
    }
    var titleLabel: LocalizedStringKey { self == .interview ? "Interview name" : "Lecture topic or name" }
    var titlePlaceholder: String {
        self == .interview ? loc("For example: Participant 4") : loc("For example: Cellular respiration, week 3")
    }
    var missingTitle: String {
        self == .interview ? loc("Add an interview name before processing.") : loc("Add a lecture topic or name before processing.")
    }
    var startLabel: String {
        switch self {
        case .lectureNotes: loc("Process lecture")
        case .slidesOnly: loc("Extract slides")
        case .interview: loc("Transcribe interview")
        }
    }
    var estimate: String {
        switch self {
        case .lectureNotes: loc("A 60-minute lecture usually finishes in about 5 minutes. Longer or noisy recordings can take longer.")
        case .slidesOnly: loc("Most slide extractions finish within a couple of minutes. Large or image-heavy decks can take longer.")
        case .interview: loc("Most interview transcripts finish within a few minutes. The summary and headings add more time.")
        }
    }
    var batchMode: BatchMode {
        switch self {
        case .lectureNotes: .lectureNotes
        case .slidesOnly: .slidesOnly
        case .interview: .interview
        }
    }
}

extension BatchMode {
    var title: String {
        switch self {
        case .lectureNotes: loc("Lecture notes")
        case .slidesOnly: loc("Slides extraction")
        case .interview: loc("Interview transcription")
        case .audioTranscription: loc("Audio transcription")
        case .textCombine: loc("Combine text")
        }
    }
    var summary: String {
        switch self {
        case .lectureNotes: loc("Slides and a recording per lecture")
        case .slidesOnly: loc("One slide set per item")
        case .interview: loc("One recording per interview")
        case .audioTranscription: loc("A clean transcript of each recording")
        case .textCombine: loc("Existing slide text and transcripts (.txt) become notes")
        }
    }
    var icon: String {
        switch self {
        case .lectureNotes: "book.pages.fill"
        case .slidesOnly: "rectangle.stack.fill"
        case .interview: "person.2.wave.2.fill"
        case .audioTranscription: "waveform"
        case .textCombine: "doc.on.doc.fill"
        }
    }
    var tone: Tone {
        switch self {
        case .lectureNotes: .brand
        case .slidesOnly: .success
        case .interview: .violet
        case .audioTranscription: .warning
        case .textCombine: .neutral
        }
    }
    var needsSlides: Bool { self == .lectureNotes || self == .slidesOnly }
    var needsAudio: Bool { self == .lectureNotes || self == .interview || self == .audioTranscription }
    var needsText: Bool { self == .textCombine }
    var allowsLink: Bool { self == .lectureNotes || self == .audioTranscription }
    var hasStudyTools: Bool { needsSlides }
    var creditAction: String {
        switch self {
        case .lectureNotes: "lecture_notes"
        case .slidesOnly: "slides_extraction"
        case .interview: "interview_transcription"
        case .audioTranscription: "audio_transcription"
        case .textCombine: "text_combine"
        }
    }
    /// The name of one row, without its number.
    var itemName: String {
        switch self {
        case .lectureNotes: loc("Lecture")
        case .slidesOnly: loc("Slide set")
        case .interview: loc("Interview")
        case .audioTranscription: loc("Recording")
        case .textCombine: loc("Text set")
        }
    }
    var itemsTitle: LocalizedStringKey {
        switch self {
        case .lectureNotes: "Lectures"
        case .slidesOnly: "Slide sets"
        case .interview: "Interviews"
        case .audioTranscription: "Recordings"
        case .textCombine: "Text sets"
        }
    }
    var addItemLabel: LocalizedStringKey {
        switch self {
        case .lectureNotes: "Add lecture"
        case .slidesOnly: "Add slide set"
        case .interview: "Add interview"
        case .audioTranscription: "Add recording"
        case .textCombine: "Add text set"
        }
    }
    var titlePlaceholder: String { loc("For example: Neurology, week 3") }
    /// The form that processes one item of this kind, when there is one.
    var single: CreateMode? { CreateMode(rawValue: rawValue) }

    static func maxRows(instant: Bool) -> Int { instant ? 20 : 100 }
    static let minRows = 2
}

enum CreateJobInfo {
    static func modeName(_ mode: String) -> String {
        if let mode = CreateMode(rawValue: mode) { return mode.title }
        if let mode = BatchMode(rawValue: mode) { return mode.title }
        return mode == "voice-note" ? loc("Voice note") : loc("Processing")
    }
    static func icon(_ mode: String) -> String {
        BatchMode(rawValue: mode)?.icon ?? (mode == "voice-note" ? "mic.fill" : "gearshape.fill")
    }
    static func tone(_ mode: String) -> Tone { BatchMode(rawValue: mode)?.tone ?? .brand }

    /// The named steps of the website. `total` leaves out steps that this job does not have.
    static func steps(mode: String, total: Int) -> [String] {
        let all: [String]
        switch mode {
        case "lecture-notes": all = [loc("Extract slides"), loc("Transcribe audio"), loc("Merge notes"), loc("Build study tools")]
        case "slides-only": all = [loc("Extract text"), loc("Build study tools")]
        case "interview": return total > 1 ? [loc("Transcribe"), loc("Create extras")] : [loc("Transcribe")]
        case "voice-note": all = [loc("Transcribe"), loc("Save transcript")]
        default: all = [loc("Process")]
        }
        return total > 0 && total < all.count ? Array(all.prefix(total)) : all
    }
}

enum CreateInterviewExtra: String, CaseIterable, Identifiable {
    case summary, sections
    var id: String { rawValue }
    var title: LocalizedStringKey { self == .summary ? "Summary" : "Structured transcript" }
    var detail: LocalizedStringKey { self == .summary ? "One page at most" : "The transcript with headings" }
}
