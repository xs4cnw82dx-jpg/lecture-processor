import Foundation

/// Finds how often something comes back: "repeat it every single week", "elke maandag en woensdag", "on the first of every month".
/// Like `SpokenAlerts` it leaves a sign in the text, so the words do not end up in the title and a named weekday is not read as a second moment.
nonisolated enum SpokenRepeats {
    private static let rules: UInt32 = 0x10F000, weekdays: UInt32 = 0x10F800, monthDays: UInt32 = 0x10F900
    static let signs = rules...(monthDays + 31)

    /// `days` are the weekdays that were named, 1 is Monday. `monthDay` is "the first" in "the first of every month".
    struct Found: Equatable { var rule: PlannerRepeat; var days: [Int] = []; var monthDay: Int? }

    private static let names = [["monday", "maandag"], ["tuesday", "dinsdag"], ["wednesday", "woensdag"], ["thursday", "donderdag"], ["friday", "vrijdag"], ["saturday", "zaterdag"], ["sunday", "zondag"]]
    private static let numbers = ["one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "ten": 10, "twelve": 12, "twee": 2, "drie": 3, "vier": 4, "vijf": 5, "zes": 6, "zeven": 7, "acht": 8, "tien": 10, "twaalf": 12]
    private static let ordinals = ["first": 1, "second": 2, "third": 3, "fourth": 4, "fifth": 5, "tenth": 10, "fifteenth": 15, "twentieth": 20, "eerste": 1, "tweede": 2, "derde": 3, "vierde": 4, "vijfde": 5, "tiende": 10, "vijftiende": 15, "twintigste": 20]

    private static let gap = #"[\s,.…]+"#
    private static let every = #"(?:every|each|elke|iedere|elk|ieder)"#
    private static let single = "(?:" + gap + #"(?:single|enkele))?"#
    private static let day = "(?:" + names.flatMap { $0 }.joined(separator: "|") + ")"
    /// "Monday, Wednesday and Friday", also in the plural.
    private static let dayList = day + #"(?:s|en)?(?:(?:[\s,.…&+/]|(?<!\p{L})(?:and|en|or|of)(?!\p{L}))+"# + day + #"(?:s|en)?)*"#
    private static let number = #"(?:\d{1,2}|"# + numbers.keys.sorted { $0.count > $1.count }.joined(separator: "|") + ")"
    private static let ordinal = #"(?:\d{1,2}(?:st|nd|rd|th|ste|de|e)?|"# + ordinals.keys.joined(separator: "|") + ")"
    /// Speech recognition often writes "weak" for "week".
    private static let week = #"(?:weeks?|weak|wheat|wijk|weken)"#, monthly = #"(?:"# + every + single + gap + #"(?:month|maand)|monthly|maandelijks|(?:once|[eé][eé]n keer|eenmaal|1x?(?: keer)?)"# + gap + #"(?:a|per|in de) (?:month|maand))"#
    private static let on = "(?:" + gap + "(?:on|op)" + gap + dayList + ")?"

    private enum Kind: CaseIterable { case weekdays, second, many, weekend, days, month, unit, word, once, plural }
    private static func pattern(_ kind: Kind) -> String {
        switch kind {
        case .weekdays: "(?:" + every + single + gap + #"(?:weekday|workday|working day|werkdag)|(?:on )?(?:weekdays|workdays)|(?:op )?werkdagen|doordeweeks|(?:"# + every + gap + #")?(?:(?:from |van )?(?:monday(?: (?:to|through|till|until) | ?[-–] ?)friday|maandag(?: (?:tot en met|t/m|tot) | ?[-–] ?)vrijdag)))"#
        case .second: "(?:" + every + gap + #"(?:other|second|andere|tweede)"# + gap + "(?:" + week + "|day|dag|month|maand|year|jaar|" + dayList + ")|om de (?:week|dag|maand)|om het jaar|bi-?weekly|fortnightly|tweewekelijks)" + on
        case .many: "(?:" + every + "|om de)" + gap + number + gap + "(?:" + week + "|days?|dagen|months?|maanden|years?|jaar)" + on
        case .weekend: every + single + gap + "weekend"
        case .days: every + single + gap + dayList
        case .month: "(?:(?:(?:on|op) )?(?:the |de )" + ordinal + "(?: (?:day|dag))?(?: (?:of|van))? )?" + monthly + "(?:" + gap + "(?:on|op) (?:the |de )?" + ordinal + "(?: (?:day|dag))?)?"
        case .unit: "(?:" + every + single + gap + "(?:" + week + "|day|dag|year|jaar)|everyday)" + on
        case .word: #"(?:daily|weekly|yearly|annually|dagelijks|wekelijks|jaarlijks)"# + on
        case .once: #"(?:once|[eé][eé]n keer|eenmaal|1x?(?: keer)?)"# + gap + "(?:a|per|in de) (?:" + week + "|day|dag|year|jaar)" + on
        case .plural: "(?:(?:on|op) )?(?:" + names.map { "\($0[0])s|\($0[1])en" }.joined(separator: "|") + ")(?:(?:[\\s,&]|(?<!\\p{L})(?:and|en)(?!\\p{L}))+" + day + "(?:s|en))*"
        }
    }

    private static let what = #"(?:it|this|that|them|the event|this event|the appointment|the task|event|task|appointment|het|dit|dat|deze|die|hem|de afspraak|deze afspraak|de taak)"#
    /// "Can you make it repeat", "and repeat this", "herhaal dat".
    private static let lead = #"(?:(?:and|en|then|dan|also|ook|please|maar|but) )*(?:(?:can|could|will) you (?:please )?|(?:kun|wil) je )?(?:i want "# + what + #" to |ik wil dat "# + what + #" )?(?:(?:make|have|let|set|laat|zet) "# + what + #"(?: to)? )?(?:(?:a |an |as a |een )?(?:repeat(?:s|ing|ed)?|recur(?:s|ring)?|herhaal(?:t|d)?|herhalen(?:d|de)?|terugkeren(?:d|de)?)(?: "# + what + #")?|(?:which|that|die|dat) (?:repeats|zich herhaalt|herhaalt))(?: (?:itself|zich|for|on|op))?"#

    private static let known: [(Kind, NSRegularExpression)] = Kind.allCases.compactMap { kind in
        regex(#"(?<![\p{L}\d])(?:"# + lead + gap + ")?(" + pattern(kind) + #")(?: (?:again|opnieuw|weer|herhalen|herhaald|repeating))?(?!\p{L})"#).map { (kind, $0) }
    }
    /// "Repeat every …" with a last word that was not understood. Weekly is the best guess, and the card shows it.
    private static let unclear = regex(#"(?<![\p{L}\d])"# + lead + gap + every + "(?:" + gap + #"(?!time|keer)\p{L}{1,8})?(?=\s*(?:[.;…]|$))"#)
    private static func regex(_ pattern: String) -> NSRegularExpression? { try? NSRegularExpression(pattern: pattern, options: .caseInsensitive) }

    /// "Elke eerste maandag van de maand", "the last Friday of every month": a rule that this app does not have.
    static func odd(in text: String) -> [NSRange] { oddRule?.matches(in: text, range: NSRange(text.startIndex..., in: text)).map(\.range) ?? [] }
    private static let order = #"(?:first|second|third|fourth|last|eerste|tweede|derde|vierde|laatste)"#
    private static let oddRule = regex(#"(?<!\p{L})(?:"# + every + gap + order + gap + day + #"(?:ochtend|middag|avond)?(?: morning| afternoon| evening)? (?:of|in|van) (?:the|a|each|every|de|een|elke|iedere) (?:month|maand)|(?:the|de) "# + order + gap + day + #"(?:ochtend|middag|avond)? (?:of|van) (?:each|every|elke|iedere) (?:month|maand))(?!\p{L})"#)
    /// "Elke maandag- en woensdagochtend", and the short names of days: "elke ma en wo".
    private static let twoParts = regex("(" + every + gap + day + ")-( (?:en|of) " + day + #")(ochtend|middag|avond)(?!\p{L})"#)
    private static let shortNames = "(?:" + SpokenDateReader.shortDays.keys.sorted { $0.count > $1.count }.joined(separator: "|") + ")"
    private static let shortList = regex(#"(?<!\p{L})"# + every + gap + shortNames + #"(?:(?:\s*[,&+]\s*|\s+(?:en|and)\s+)"# + shortNames + #")*(?!\p{L})"#), shortName = regex(#"(?<!\p{L})"# + shortNames + #"(?!\p{L})"#)
    private static func written(_ text: String) -> String {
        var result = twoParts?.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: "$1$2 's $3s") ?? text
        for list in (shortList?.matches(in: result, range: NSRange(result.startIndex..., in: result)) ?? []).reversed() {
            for name in (shortName?.matches(in: result, range: list.range) ?? []).reversed() {
                if let range = Range(name.range, in: result), let number = SpokenDateReader.shortDays[result[range].lowercased()] { result.replaceSubrange(range, with: names[(number + 5) % 7][1]) }
            }
        }
        return result
    }

    nonisolated(unsafe) private static let partAfterDay = /\b((?:every|each)(?: single)?(?:(?:,| and|, and)? (?:mon|tues|wednes|thurs|fri|satur|sun)day)+) (morning|afternoon|evening|night)\b/.ignoresCase()
    nonisolated(unsafe) private static let fromMonday = /^(?:from |van )?(?:monday|maandag)/.ignoresCase()
    /// The text with a sign in the place of everything that was said about repeating.
    static func marked(_ text: String) -> String {
        // "Every Monday morning at 5": the part of the day stays.
        var result = written(text).replacing(partAfterDay) { "\($0.1) in the \($0.2)" }
        for (kind, regex) in known {
            let odd = odd(in: result)
            for match in regex.matches(in: result, range: NSRange(result.startIndex..., in: result)).reversed() {
                guard let range = Range(match.range, in: result), let core = Range(match.range(at: 1), in: result), !odd.contains(where: { NSIntersectionRange($0, match.range).length > 0 }), let found = read(kind, result[core].lowercased()) else { continue }
                // "Vakantie van maandag tot vrijdag" goes on for days. With "every", with a time or as something to do it happens on each of them.
                if kind == .weekdays, result[core].firstMatch(of: fromMonday) != nil, !namesTime(clause(around: core, in: result)), !isToDo(clause(around: core, in: result, cutsAtAnd: true)) { continue }
                // "Cursus van maandag tot vrijdag 9-12": without "van" the numbers would be a date.
                let rest = NSRange(range.upperBound..., in: result), hasHours = kind == .weekdays && hours?.firstMatch(in: result, options: [], range: rest).map { result[range.upperBound..<(Range($0.range, in: result)?.lowerBound ?? range.upperBound)].allSatisfy(\.isWhitespace) } == true
                result.replaceSubrange(range, with: " " + sign(found) + (hasHours ? " van " : " "))
            }
        }
        for match in (unclear?.matches(in: result, range: NSRange(result.startIndex..., in: result)) ?? []).reversed() {
            if let range = Range(match.range, in: result) { result.replaceSubrange(range, with: " " + sign(.init(rule: .init(frequency: .weekly))) + " ") }
        }
        return result
    }

    /// What else the sentence says about these days. A part with another day is about that day: "van maandag tot vrijdag vrij en zaterdag om 9 uur werken".
    private static func clause(around range: Range<String.Index>, in text: String, cutsAtAnd: Bool = false) -> (before: String, after: String) {
        let ends: Set<Character> = [".", "!", "?", ";", "…", "\n"]
        let from = text[..<range.lowerBound].lastIndex(where: ends.contains).map(text.index(after:)) ?? text.startIndex, to = text[range.upperBound...].firstIndex(where: ends.contains) ?? text.endIndex
        var before = String(text[from..<range.lowerBound]), after = String(text[range.upperBound..<to])
        func places(_ regex: NSRegularExpression?, _ text: String) -> [Range<String.Index>] { (regex?.matches(in: text, range: NSRange(text.startIndex..., in: text)) ?? []).compactMap { Range($0.range, in: text) } }
        if cutsAtAnd || !places(anotherDay, before).isEmpty {
            let day = places(anotherDay, before).last?.upperBound ?? before.startIndex
            before = places(and, before).last { $0.lowerBound >= day }.map { String(before[$0.upperBound...]) } ?? (day == before.startIndex ? before : "")
        }
        if cutsAtAnd || !places(anotherDay, after).isEmpty {
            let day = places(anotherDay, after).first?.lowerBound ?? after.endIndex, cuts = places(and, after).filter { $0.upperBound <= day }
            after = String(after[..<((cutsAtAnd ? cuts.first : cuts.last)?.lowerBound ?? day)])
        }
        return (before, after)
    }
    private static let otherDays = "(?:" + day + "(?:s|en)?|morgen|overmorgen|vandaag|tomorrow|today)"
    private static let anotherDay = regex(#"(?<!\p{L})"# + otherDays + #"(?!\p{L})"#), and = regex(#",|(?<!\p{L})(?:en|and)(?!\p{L})"#)
    /// "Remind me", "ik moet", or a word such as "innemen" or "sporten".
    private static func isToDo(_ said: (before: String, after: String)) -> Bool {
        let text = said.before + " " + said.after
        return toDo?.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil || text.lowercased().split { !$0.isLetter }.contains { PlannerReader.chores.contains(String($0)) || habits.contains(String($0)) }
    }
    private static let habits: Set<String> = ["sporten", "gym", "gymmen", "fitness", "trainen", "training", "krachttraining", "workout", "hardlopen", "wandelen", "zwemmen", "fietsen", "yoga", "mediteren", "studeren", "leren", "lezen",
                                              "exercise", "run", "running", "walk", "swim", "swimming", "cycling", "stretching", "meditate", "study", "studying", "read", "reading", "practice", "practise"]
    private static let toDo = regex(#"(?<!\p{L})(?:herinner|vergeet niet|niet vergeten|denk eraan|moet|moeten|remind me|remember to|don't forget|must|have to|need to)(?!\p{L})"#)
    /// Whether these days have a time, as the reader of dates understands it: "van negen tot vijf", "om elf", "9-12", "'s ochtends".
    private static func namesTime(_ said: (before: String, after: String)) -> Bool {
        // One day in the place of the five, because "vrijdag negen uur" is a time and "negen uur" can be a length.
        let text = said.before + " maandag " + said.after, all = NSRange(text.startIndex..., in: text)
        return partOfDay?.firstMatch(in: text, range: all) != nil || hours?.firstMatch(in: text, range: all) != nil || SpokenDateReader(reference: .now).moments(in: text).contains(where: \.hasTime)
    }
    private static let partOfDay = regex(#"(?<!\p{L})(?:'s (?:ochtends|morgens|middags|avonds|nachts)|in (?:the|de) (?:morning|afternoon|evening|ochtend|morgen|middag|avond|nacht)|at night|noon|midnight|middernacht|every|each|elke?|iedere?|daily|dagelijks)(?!\p{L})"#)
    /// "9-12", but not "9-12 januari".
    private static let hours = regex(#"(?<![\d-])\d{1,2}(?:[:.]\d{2})? ?[-–] ?\d{1,2}(?:[:.]\d{2})?(?![\d-])(?! ?(?:jan|feb|maart|mrt|mar|apr|mei|may|jun|jul|aug|sep|okt|oct|nov|dec))"#)

    private static func read(_ kind: Kind, _ said: String) -> Found? {
        let words = said.split { !$0.isLetter && !$0.isNumber }.map(String.init), days = days(words)
        func has(_ parts: String...) -> Bool { words.contains { word in parts.contains { word.hasPrefix($0) } } }
        func unit() -> PlannerRepeat.Frequency { has("day", "dag", "daily", "everyday") ? .daily : has("month", "maand") ? .monthly : has("year", "jaar", "annual") ? .yearly : .weekly }
        switch kind {
        case .weekdays: return .init(rule: .init(frequency: .weekdays))
        case .second: return days.isEmpty ? .init(rule: .init(frequency: unit(), interval: 2)) : .init(rule: .init(frequency: .weekly, interval: 2), days: days)
        case .many:
            guard let count = words.compactMap({ Int($0) ?? numbers[$0] }).first, (1...99).contains(count) else { return nil }
            return .init(rule: .init(frequency: days.isEmpty ? unit() : .weekly, interval: count), days: days)
        case .weekend: return .init(rule: .init(frequency: .weekly), days: [6, 7])
        case .days, .plural: return .init(rule: .init(frequency: .weekly), days: days)
        case .month: return .init(rule: .init(frequency: .monthly), monthDay: words.filter { !["one", "1x"].contains($0) }.compactMap { ordinals[$0] ?? Int($0.prefix { $0.isNumber }) }.first { (1...31).contains($0) })
        case .unit, .word, .once: return .init(rule: .init(frequency: days.isEmpty ? unit() : .weekly), days: days)
        }
    }
    private static func days(_ words: [String]) -> [Int] { names.indices.filter { index in words.contains { word in names[index].contains { word == $0 || word == $0 + "s" || word == $0 + "en" } } }.map { $0 + 1 } }

    private static func sign(_ found: Found) -> String {
        let order = PlannerRepeat.Frequency.allCases.firstIndex(of: found.rule.frequency) ?? 0
        var scalars = [rules + UInt32(order * 100 + found.rule.interval)]
        if !found.days.isEmpty { scalars.append(weekdays + UInt32(found.days.reduce(0) { $0 | 1 << ($1 - 1) })) }
        if let day = found.monthDay { scalars.append(monthDays + UInt32(day)) }
        return String(String.UnicodeScalarView(scalars.compactMap(Unicode.Scalar.init)))
    }

    /// Takes the signs out of a text. When it was said twice, days that were named count.
    static func take(_ text: inout String) -> Found? {
        let found = text.unicodeScalars.filter { signs.contains($0.value) }.map(\.value)
        let codes = found.filter { $0 < weekdays }
        guard var first = codes.first else { return nil }
        // "Elke maandag, om de week": both are about weeks, and the one that skips some says more.
        if let wide = codes.max(by: { ($0 - rules) % 100 < ($1 - rules) % 100 }), (wide - rules) / 100 == (first - rules) / 100 { first = wide }
        text = String(String.UnicodeScalarView(text.unicodeScalars.filter { !signs.contains($0.value) })).replacing(/\ {2,}/, with: " ")
        let code = Int(first - rules), rule = PlannerRepeat(frequency: PlannerRepeat.Frequency.allCases[min(code / 100, PlannerRepeat.Frequency.allCases.count - 1)], interval: max(1, code % 100))
        let mask = found.filter { (weekdays..<monthDays).contains($0) }.reduce(0) { $0 | Int($1 - weekdays) }
        return Found(rule: mask > 0 && rule.frequency != .weekdays ? .init(frequency: .weekly, interval: rule.interval) : rule, days: (1...7).filter { mask & 1 << ($0 - 1) != 0 }, monthDay: found.last { $0 > monthDays }.map { Int($0 - monthDays) })
    }

    /// Puts plain words back, for the server.
    static func spoken(_ text: String) -> String {
        var rest = text
        guard let found = take(&rest) else { return text }
        let unit = switch found.rule.frequency { case .daily: "day"; case .weekdays: "weekday"; case .weekly: "week"; case .monthly: "month"; case .yearly: "year" }
        let days = found.days.map { names[$0 - 1][0].capitalized }.joined(separator: " and ")
        return rest.trimmingCharacters(in: .whitespaces) + " every " + (found.rule.interval > 1 ? "\(found.rule.interval) \(unit)s" : unit) + (days.isEmpty ? "" : " on " + days) + (found.monthDay.map { " on day \($0)" } ?? "")
    }
}
