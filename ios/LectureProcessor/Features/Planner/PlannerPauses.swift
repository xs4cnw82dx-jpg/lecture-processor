import Foundation

/// Patterns are read once. Someone who talks for a minute has the text read for every word.
nonisolated final class RegexCache: @unchecked Sendable {
    static let shared = RegexCache()
    private let lock = NSLock()
    private var known: [String: NSRegularExpression] = [:]
    func callAsFunction(_ pattern: String) -> NSRegularExpression? {
        lock.withLock {
            if let regex = known[pattern] { return regex }
            let regex = try? NSRegularExpression(pattern: pattern, options: .caseInsensitive)
            known[pattern] = regex
            return regex
        }
    }
}

nonisolated final class ReadingCache<Value: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var context = "", known: [String: Value] = [:]
    /// Only the last words change while someone talks. The rest does not have to be read again.
    func callAsFunction(_ text: String, in now: String, read: () -> Value) -> Value {
        if let found = lock.withLock({ context == now ? known[text] : nil }) { return found }
        let value = read()
        lock.withLock {
            if context != now || known.count > 600 { (context, known) = (now, [:]) }
            known[text] = value
        }
        return value
    }
}

/// People stop to think in the middle of a sentence, and speech recognition ends the sentence there. Whether something new
/// begins after a pause therefore depends on what is said, not on the full stop: "from nine till eleven", "with Anna" and "tomorrow"
/// belong to what came before.
extension PlannerReader {
    nonisolated private static let knownParts = ReadingCache<Parts>()
    nonisolated static let drafts = ReadingCache<PlannerDraft>(), moments = ReadingCache<[SpokenMoment]>()
    /// What was read counts for one minute, and for these lists.
    nonisolated var context: String { "\(Int(reference.timeIntervalSince1970 / 60))|\(lists)|\(calendars)" }

    /// The sentences of a text, each about one thing, with the signs of `SpokenAlerts` still in them.
    nonisolated func sentences(_ text: String) -> [String] {
        var result: [String] = []
        // After a notification "and" begins the next thing.
        let marked = SpokenRepeats.marked(SpokenAlerts.marked(Self.namedDays(text))).replacing(Self.nextAfterSign) { "\($0.1)… " }
            // "… and every Monday the rubbish", "gym every Monday and call mum tomorrow".
            .replacing(Self.nextRepeat, with: "… ")
            .replacing(Self.nextAfterRepeat) { "\($0.1)… " }
        for clause in Self.clauses(healed(marked)) {
            var words = clause
            _ = (SpokenAlerts.take(&words), SpokenRepeats.take(&words))
            if !result.isEmpty, joined.contains(where: { words.lowercased().hasPrefix($0.lowercased()) }) { result[result.count - 1] += " " + clause } else { result.append(clause) }
        }
        return result
    }

    // Made once, as in `PlannerReader`.
    nonisolated(unsafe) private static let nextAfterSign = /([\u{100000}-\u{10FFFF}])\s*,?\s*(?:and|en)\s+(?=\p{L})/.ignoresCase(), nextRepeat = /\s+(?:and|en)\s+(?=[\u{10F000}-\u{10F7FF}])/.ignoresCase()
    nonisolated(unsafe) private static let nextAfterRepeat = try! Regex<(Substring, Substring)>(#"([\u{10F000}-\u{10F7FF}][^.…]*?)\s+(?:and|en)\s+(?=(?:"# + (openers.sorted() + ["tomorrow", "today", "tonight", "next", "morgen", "overmorgen", "vandaag", "vanavond", "volgende", "ik", "i"]).joined(separator: "|") + #")\s)"#).ignoresCase()

    /// What goes to the server: whole sentences, without what was said about notifications.
    nonisolated func whole(_ text: String) -> String {
        sentences(text).map { sentence in
            var words = SpokenRepeats.spoken(sentence)
            _ = SpokenAlerts.take(&words)
            return words.trimmingCharacters(in: CharacterSet(charactersIn: " ,;:"))
        }.filter { !$0.isEmpty }.joined(separator: ". ")
    }

    /// What the phone is sure of stays: notifications, which the server does not know, and how often something repeats.
    nonisolated static func keep(of known: [PlannerDraft], in found: [PlannerDraft]) -> [PlannerDraft] {
        func words(_ draft: PlannerDraft) -> Set<String> { Set(draft.title.lowercased().split { !$0.isLetter && !$0.isNumber }.map(String.init)) }
        return unique(found.enumerated().map { index, draft in
            let same = known.max { words($0).intersection(words(draft)).count < words($1).intersection(words(draft)).count }.flatMap { words($0).isDisjoint(with: words(draft)) ? nil : $0 }
            var draft = draft
            guard let heard = same ?? (known.count == found.count ? known[index] : nil) else { return draft }
            draft.alerts = draft.alerts ?? heard.alerts
            // The website can miss that it goes on for days.
            if !draft.hasTime, draft.end == nil, draft.repeats == nil, !heard.hasTime, heard.end != nil { (draft.start, draft.end, draft.kind) = (heard.start, heard.end, .event) }
            // The phone reads repeating from fixed words, and knows several weekdays.
            if let rule = heard.repeats {
                draft.repeats = rule
                if draft.start == nil || !rule.days.isEmpty { (draft.start, draft.end, draft.hasTime) = (heard.start, heard.end, heard.hasTime) }
            }
            return draft
        })
    }

    /// The same thing on the same moment is one item, however often it was said or found.
    nonisolated static func unique(_ drafts: [PlannerDraft]) -> [PlannerDraft] {
        var result: [PlannerDraft] = []
        for draft in drafts {
            // Without a day it is the same thing as the one with a day.
            guard let index = result.firstIndex(where: { $0.title.lowercased() == draft.title.lowercased() && ($0.start == draft.start && $0.hasTime == draft.hasTime || $0.start == nil || draft.start == nil) }) else { result.append(draft); continue }
            if result[index].start == nil { (result[index].start, result[index].hasTime, result[index].kind) = (draft.start, draft.hasTime, draft.kind) }
            result[index].repeats = result[index].repeats ?? draft.repeats
            result[index].alerts = result[index].alerts ?? draft.alerts
            result[index].end = result[index].end ?? draft.end
        }
        return result
    }

    /// Days that have a name instead of a number, when they say when something is.
    nonisolated static func namedDays(_ text: String) -> String {
        // The full stop of "dr." does not end a sentence.
        var result = text.replacingOccurrences(of: "’", with: "'")
        if let regex = RegexCache.shared(#"\b(drs?|mrs?|ms|prof|mevr|dhr|st)\.(?=\s)"#) { result = regex.stringByReplacingMatches(in: result, range: NSRange(result.startIndex..., in: result), withTemplate: "$1") }
        for (name, date) in [("new year's eve|oudejaarsavond|oudejaarsdag|oudjaar", "31 december"), ("new year's day|nieuwjaarsdag|nieuwjaar", "1 januari"), ("christmas eve|kerstavond", "24 december"), ("christmas day|christmas|eerste kerstdag", "25 december"), ("boxing day|tweede kerstdag", "26 december")] {
            guard let regex = RegexCache.shared(#"(^\s*|[.…\n]\s*|(?<!\p{L})(?:on|for|at|op|met|voor|event|appointment|afspraak) )(?:the |de )?(?:"# + name + #")(?!\p{L})"#) else { continue }
            result = regex.stringByReplacingMatches(in: result, range: NSRange(result.startIndex..., in: result), withTemplate: "$1 " + date)
        }
        return result
    }

    /// "No, make that six o'clock".
    nonisolated static let correction = #"^\s*(?:(?:oh |of |or )?(?:no|nee)|sorry|actually|eigenlijk|wait|wacht|i mean|ik bedoel|make (?:it|that)|maak (?:er|het))(?!\p{L})[\s,.…]*(?:(?:no|nee|sorry|make (?:it|that)|maak (?:er|het)|i mean|ik bedoel)(?!\p{L})[\s,.…]*)*"#
    nonisolated static func isCorrection(_ text: String) -> Bool { RegexCache.shared(correction)?.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil }
    nonisolated static func namesDay(_ text: String) -> Bool { RegexCache.shared(#"(?<!\p{L})(?:today|tomorrow|tonight|vandaag|morgen|overmorgen|vanavond|mon|tues|wednes|thurs|fri|satur|sun|maan|dins|woens|donder|vrij|zater|zon|january|february|march|april|june|july|august|september|october|november|december|januari|februari|maart|juni|juli|augustus|oktober|week)(?:day|dag)?(?!\p{L})"#)?.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil }

    // MARK: Pauses

    nonisolated private static let hesitations = try? NSRegularExpression(pattern: #"(?<!\p{L})(?:uhm+|uh+|umm*|ehm+|eh+|euh+m?|erm+|hmm+)(?!\p{L})[,.…]*\s*"#, options: .caseInsensitive)
    /// A full stop as in `clauses`, or the sign that `SpeechText` puts where a pause was.
    nonisolated private static let stops = try? NSRegularExpression(pattern: #"(?<![ap]\.m|\d)[.;…]+(?=\s|$)|(?<=\d)[.;…]+(?=\s+\p{Lu}|$)|(?<=\d)…+(?=\s)"#)

    /// Takes away the stops that are only pauses.
    nonisolated func healed(_ text: String) -> String {
        let clean = Self.hesitations?.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: "") ?? text
        guard let found = Self.stops?.matches(in: clean, range: NSRange(clean.startIndex..., in: clean)), !found.isEmpty else { return clean }
        var pieces: [String] = [], from = clean.startIndex
        for match in found {
            guard let range = Range(match.range, in: clean) else { continue }
            pieces.append(String(clean[from..<range.lowerBound]))
            from = range.upperBound
        }
        pieces.append(String(clean[from...]))
        var result: [String] = []
        for piece in pieces.map({ $0.trimmingCharacters(in: CharacterSet(charactersIn: " ,\n")) }) where !piece.isEmpty {
            guard let before = result.last else { result.append(piece); continue }
            let last = Self.clauses(before).last ?? before, first = Self.clauses(piece).first ?? piece
            // Someone who picks up the thread often says the last words again.
            let again = Self.repeated(last, first)
            guard again > 0 || belongs(first, to: last) else { result.append(piece); continue }
            var words = piece.split(separator: " ").dropFirst(again).map(String.init)
            // Recognition writes a capital after every pause.
            if let word = words.first?.lowercased(), Self.unfinished.contains(word) || Self.connecting.contains(word) || Self.loose.contains(word) || Self.closers.contains(word) { words[0] = word }
            result[result.count - 1] = before + " " + words.joined(separator: " ")
        }
        // A line always ends a sentence. A full stop after a number could be part of it.
        return result.joined(separator: "\n")
    }

    nonisolated private static func words(_ text: String) -> [String] { text.lowercased().split { !$0.isLetter && !$0.isNumber && $0 != "'" }.map(String.init) }

    nonisolated private static func repeated(_ last: String, _ first: String) -> Int {
        let end = words(last), start = words(first)
        return (1...3).reversed().first { count in
            // "Buy milk. Milk the cow": one short word that comes back says little.
            end.count > count && start.count >= count && end.suffix(count) == start.prefix(count) && (count > 1 || unfinished.contains(start[0]))
        } ?? 0
    }

    nonisolated struct Parts: Sendable { var title = "", first = "", hasStart = false, hasTime = false, isReference = false, repeats = false }
    /// What is left as a title after the time, the place and the rest are taken out.
    nonisolated private func parts(_ text: String) -> Parts {
        Self.knownParts(text, in: context) { readParts(text) }
    }
    nonisolated private func readParts(_ text: String) -> Parts {
        var rest = " " + text.replacingOccurrences(of: "’", with: "'") + " ", parts = Parts()
        _ = SpokenAlerts.take(&rest)
        parts.repeats = SpokenRepeats.take(&rest) != nil
        parts.isReference = target(&rest)?.isReference == true
        _ = priority(&rest); _ = list(&rest); parts.repeats = repeats(&rest) != nil || parts.repeats; _ = duration(&rest)
        let reader = SpokenDateReader(reference: reference)
        if let moment = reader.moments(in: rest).first { (rest, parts.hasStart, parts.hasTime) = (moment.title, true, moment.hasTime) } else if rest.contains(where: \.isLetter) { rest = reader.plainTitle(rest) }
        parts.first = Self.words(rest).first ?? ""
        rest = " " + rest + " "
        _ = place(&rest)
        parts.title = rest.trimmingCharacters(in: CharacterSet(charactersIn: " ,.;:-–…"))
        // "I need to" and "vergeet niet" are not a title yet.
        if parts.title.count < 2 || Self.isAddition(parts.title) || !Self.saysWhat(parts.title) { parts.title = "" }
        return parts
    }
    /// Whether a title is about something. "Ik heb", "we gaan" and "I need to" are only the beginning of a sentence.
    nonisolated static func saysWhat(_ title: String) -> Bool { !words(title).allSatisfy { unfinished.contains($0) || starting.contains($0) } }

    /// Whether what is said after a pause goes on with what was said before it.
    nonisolated private func belongs(_ next: String, to last: String) -> Bool {
        let end = Self.words(last), start = Self.words(next)
        // "No, at six" changes what was said.
        if Self.isCorrection(next) { return false }
        // Only a number, or a notification.
        guard !start.isEmpty, next.contains(where: \.isLetter) else { return true }
        let now = parts(next)
        // "Put all of these in my calendar" is about everything.
        if now.isReference { return false }
        if let word = end.last, Self.unfinished.contains(word) { return true }
        // "From five o'clock … until ten o'clock".
        if ["until", "till", "tot"].contains(start[0]) { return true }
        let before = parts(last), isOtherMoment = before.hasTime && now.hasStart
        // "Gym on Monday at 7. Repeat every week."
        if now.title.isEmpty { return now.repeats || !isOtherMoment }
        if before.title.isEmpty { return !(before.hasTime && now.hasTime) }
        guard !isOtherMoment else { return false }
        let said = Self.words(now.title), known = Self.words(before.title)
        if Self.connecting.contains(now.first) { return true }
        if Self.loose.contains(now.first), said.count <= 5, !said.contains(where: Self.chores.contains) { return true }
        // "Call … the dentist", "Melk … kopen".
        if known.count == 1, Self.openers.contains(known[0]), !Self.openers.contains(said[0]) { return true }
        // "Lunch … Sanne": a kind of appointment and then a name.
        if known.count == 1, Self.meetings.contains(known[0]), !before.hasStart, said.count == 1, !Self.meetings.contains(said[0]), !Self.chores.contains(said[0]), !Self.openers.contains(said[0]) { return true }
        let verb = said.filter { !["te", "nog", "even", "weer", "ook"].contains($0) }
        if verb.count == 1 || verb.count == 2 && ["buiten", "binnen", "terug", "weg", "klaar", "op", "af", "schoon", "leeg", "mee", "in", "uit"].contains(verb[0]), Self.closers.contains(verb.last ?? ""), !known.contains(where: Self.closers.contains) { return true }
        return false
    }

    /// Nobody ends a sentence with these words.
    nonisolated private static let unfinished: Set<String> = [
        "with", "at", "on", "in", "to", "for", "from", "till", "until", "between", "and", "or", "the", "a", "an", "my", "our", "your", "his", "her", "their", "about", "every", "next", "of", "by", "around", "called", "named", "i", "i'm", "is", "need", "have", "want", "should", "that", "because", "then", "also", "so", "please",
        "met", "om", "op", "naar", "van", "tot", "tussen", "en", "of", "de", "het", "een", "mijn", "je", "jouw", "zijn", "haar", "ons", "onze", "over", "elke", "iedere", "elk", "volgende", "komende", "deze", "voor", "bij", "aan", "ik", "moet", "moeten", "wil", "ga", "heb", "rond", "vanaf", "dat", "omdat", "dan", "ook", "nog", "dus", "even", "genaamd", "niet", "te",
    ]
    nonisolated private static let starting: Set<String> = ["remind", "me", "remember", "don't", "forget", "herinner", "vergeet", "denk", "eraan", "we", "had", "must", "gotta", "going", "zou", "wou", "oh", "ja", "yes", "well", "ok", "okay", "oké", "and", "nou", "before", "by", "after", "na", "uiterlijk", "rond", "hebben", "gaan", "willen"]
    /// Nothing new begins with these words.
    nonisolated private static let connecting: Set<String> = ["that", "dat", "with", "about", "regarding", "because", "including", "together", "via", "called", "named", "which", "until", "till", "met", "over", "omdat", "zodat", "inclusief", "samen", "genaamd", "waarbij", "tot"]
    /// These can also begin something new, so what follows has to be short and without something to do.
    nonisolated private static let loose: Set<String> = ["for", "at", "in", "on", "to", "near", "from", "of", "or", "voor", "bij", "op", "naast", "van", "vanaf", "of"]
    /// Verbs that need to know what.
    nonisolated private static let openers: Set<String> = ["call", "buy", "email", "mail", "text", "message", "write", "read", "send", "order", "book", "pick", "get", "make", "prepare", "finish", "submit", "ask", "visit", "fix", "clean", "wash", "pay", "bring", "return", "check", "review", "print", "study", "practice", "bel", "koop", "schrijf", "lees", "stuur", "bestel", "boek", "haal", "maak", "regel", "betaal", "vraag", "breng", "app", "was", "print", "leer", "oefen", "lever", "add", "schedule", "plan", "zet"]
    /// Dutch verbs that come last: "het verslag … inleveren".
    nonisolated private static let closers: Set<String> = chores.filter { $0.hasSuffix("en") }.union(["lezen", "leren", "studeren", "oefenen", "voorbereiden", "brengen", "wegbrengen", "terugbrengen", "koken", "repareren", "maken", "plannen", "bezoeken", "herhalen", "samenvatten", "oppompen", "uitlaten", "leegmaken", "ophangen", "zoeken", "zetten"])
}
