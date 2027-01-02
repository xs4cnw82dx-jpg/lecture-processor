import SwiftUI

/// Names and counts that several study screens use.
enum StudyText {
    static func cards(_ count: Int) -> String { count == 1 ? loc("1 card") : loc("\(count) cards") }
    static func questions(_ count: Int) -> String { count == 1 ? loc("1 question") : loc("\(count) questions") }
    static func sessions(_ count: Int) -> String { count == 1 ? loc("1 session") : loc("\(count) sessions") }
    static func days(_ count: Int) -> String { count == 1 ? loc("1 day") : loc("\(count) days") }
    static func minutes(_ minutes: Int) -> String {
        if minutes < 60 { return loc("\(minutes) min") }
        return minutes % 60 == 0 ? loc("\(minutes / 60) h") : loc("\(minutes / 60) h \(minutes % 60) min")
    }
    /// What a session asks. Today it tells what is left and what of it is new; for a later day that is not known yet.
    static func work(_ session: PlanSession) -> String {
        if let item = HomeModel.shared.today?.item(session.id) { return item.isDone ? loc("Done") : split(item.work, intent: session.intent) }
        return planned(session)
    }
    /// "16 to review · 30 new · 5 questions": reviews are cards that are due, new ones were never studied.
    static func split(_ work: StudyWork, intent: String = "") -> String {
        let parts = [work.reviews > 0 ? loc("\(work.reviews) to review") : nil,
                     work.new > 0 ? (work.reviews + work.extra == 0 ? (work.new == 1 ? loc("1 new card") : loc("\(work.new) new cards")) : loc("\(work.new) new")) : nil,
                     work.extra > 0 ? loc("\(work.extra) extra") : nil, work.questions > 0 ? questions(work.questions) : nil,
                     work.notesMinutes > 0 ? loc("\(work.notesMinutes) min notes") : nil,
                     work.openMinutes > 0 ? (["review", "mixed"].contains(intent) ? loc("\(minutes(work.openMinutes)) revision") : minutes(work.openMinutes)) : nil].compactMap { $0 }
        return parts.isEmpty ? loc("Done") : parts.joined(separator: " · ")
    }
    /// "46 cards and 5 questions", or the time when nothing is counted.
    static func amount(_ work: StudyWork) -> String {
        let parts = [work.cards > 0 ? cards(work.cards) : nil, work.questions > 0 ? questions(work.questions) : nil].compactMap { $0 }
        return parts.isEmpty ? minutes(work.notesMinutes + work.openMinutes) : parts.joined(separator: " · ")
    }
    /// "10 cards · 5 questions", or the duration when nothing specific is planned.
    private static func planned(_ session: PlanSession) -> String {
        let parts = [session.cards > 0 ? cards(session.cards) : nil, session.questions > 0 ? questions(session.questions) : nil,
                     session.notesMinutes > 0 ? loc("\(session.notesMinutes) min notes") : nil].compactMap { $0 }
        return parts.isEmpty ? minutes(session.duration) : parts.joined(separator: " · ")
    }
    /// Contents of a pack: "10 cards · 5 questions" or "Notes".
    static func material(cards: Int, questions: Int) -> String {
        let parts = [cards > 0 ? self.cards(cards) : nil, questions > 0 ? self.questions(questions) : nil].compactMap { $0 }
        return parts.isEmpty ? loc("Notes") : parts.joined(separator: " · ")
    }
    static func clock(_ seconds: Int) -> String { Format.duration(Double(seconds)) }
    /// "1,4 s" in Dutch.
    static func seconds(_ value: Double, digits: Int) -> String { value.formatted(.number.precision(.fractionLength(digits)).grouping(.never).locale(AppLanguage.current)) + " s" }
    static var deviceIcon: String { Platform.isMac ? "laptopcomputer" : "iphone" }

    static func reminder(_ minutes: Int) -> String {
        switch minutes {
        case 0: loc("At the start")
        case 60: loc("1 hour before")
        case 1440: loc("1 day before")
        default: loc("\(minutes) minutes before")
        }
    }
}

extension StudyMode {
    var name: String {
        switch self {
        case .flashcards: loc("Flashcards")
        case .test: loc("Practice test")
        case .learn: loc("Learn")
        case .write: loc("Write")
        case .match: loc("Match")
        case .notes: loc("Read notes")
        }
    }
    var summary: String {
        switch self {
        case .flashcards: loc("Flip and rate your cards")
        case .test: loc("Choose the right answer")
        case .learn: loc("Recognise first, then recall")
        case .write: loc("Type answers from memory")
        case .match: loc("Pair terms with definitions")
        case .notes: loc("Read, recall and reflect")
        }
    }
    var icon: String {
        switch self {
        case .flashcards: "rectangle.on.rectangle.angled"
        case .test: "checklist"
        case .learn: "brain.head.profile"
        case .write: "pencil.line"
        case .match: "square.grid.2x2"
        case .notes: "book"
        }
    }
    var tone: Tone {
        switch self {
        case .flashcards, .notes: .brand
        case .test: .success
        case .learn: .violet
        case .write: .warning
        case .match: .danger
        }
    }
}

extension ReviewAction {
    var name: LocalizedStringKey {
        switch self {
        case .retry: "Retry"
        case .hard: "Hard"
        case .good: "Good"
        case .easy: "Easy"
        }
    }
    var tone: Tone {
        switch self {
        case .retry: .danger
        case .hard: .warning
        case .good: .brand
        case .easy: .success
        }
    }
}

extension CardStatus {
    var name: LocalizedStringKey {
        switch self {
        case .new: "New"
        case .viewed: "Viewed"
        case .familiar: "Familiar"
        case .retry: "Retry"
        case .hard: "Hard"
        case .remaster: "Remaster"
        case .mastered: "Mastered"
        }
    }
    var tone: Tone {
        switch self {
        case .new, .viewed: .neutral
        case .familiar: .brand
        case .retry: .danger
        case .hard: .warning
        case .remaster: .violet
        case .mastered: .success
        }
    }
}

extension ReviewSlot {
    var name: String {
        switch self {
        case .new: loc("New")
        case .familiar: loc("Familiar")
        case .retry: loc("Retry")
        case .remaster: loc("Remaster")
        case .hard: loc("Hard")
        case .random: loc("Random")
        }
    }
}

extension ReviewPreset {
    var name: String {
        switch self {
        case .balanced: loc("Balanced")
        case .random: loc("Shuffled")
        case .lastMinute: loc("Last-minute overview")
        case .fixMistakes: loc("Fix mistakes")
        case .hardFirst: loc("Hard cards first")
        }
    }
}
