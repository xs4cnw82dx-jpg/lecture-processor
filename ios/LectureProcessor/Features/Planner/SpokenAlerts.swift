import Foundation

/// Finds when someone wants a notification: "remind me a day and an hour before", "met een melding een kwartier van tevoren".
/// What was found becomes one sign in the text, so it stays with its item and is not read as a moment.
nonisolated enum SpokenAlerts {
    // Signs from the private area of Unicode. Nobody can say or type them.
    private static let first: UInt32 = 0x100000, limit = 60_000
    private static let forAll: Unicode.Scalar = "\u{10FFF0}", nothing: Unicode.Scalar = "\u{10FFF1}"

    struct Found: Equatable { var alerts: [PlannerAlert]; var isForAll = false }

    private static let numbers = ["a": 1, "an": 1, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10, "twelve": 12, "fifteen": 15, "twenty": 20, "thirty": 30, "forty": 40, "forty-five": 45, "sixty": 60, "ninety": 90,
                                  "een": 1, "één": 1, "twee": 2, "drie": 3, "vier": 4, "vijf": 5, "zes": 6, "zeven": 7, "acht": 8, "negen": 9, "tien": 10, "twaalf": 12, "vijftien": 15, "twintig": 20, "dertig": 30, "veertig": 40, "vijfenveertig": 45, "zestig": 60, "negentig": 90]
    private static let number = #"(?:\d+(?:[.,]5)?|"# + numbers.keys.sorted { $0.count > $1.count }.joined(separator: "|") + ")"
    private static let amount = #"(?:an hour and a half|(?:a |one )?half (?:an )?hour|(?:a |one )?quarter (?:of an |an )?hour|(?:een )?half ?uur(?:tje)?|anderhalf uur|drie kwartier|(?:een )?kwartier(?:tje)?|(?:the|de) (?:day|dag)|"# + number + #"[ -]?(?:minutes?|mins?|hours?|hrs?|days?|weeks?|minuten|minuutjes|minuut|uurtje|uren|uur|dagen|dag|weken|week)(?!\p{L}))"#
    private static let gap = #"[\s,.:;…]+"#
    private static let before = #"(?:beforehand|before|in advance|ahead of time|ahead|earlier|prior|van ?te ?voren|tevoren|ervoor|er voor|daarvoor|vooraf|eerder)"#
    private static let atTime = #"(?:at the time(?: of (?:the )?(?:event|meeting|appointment))?|(?:right )?when it (?:starts|begins)|at the start|at the moment itself|op het moment zelf|op de tijd zelf|(?:als|wanneer) het begint|bij (?:de )?aanvang|bij het begin)"#
    private static let noun = #"(?:notifications?|alerts?|reminders?|alarms?|meldingen|melding|notificaties?|herinneringen|herinnering|waarschuwingen|waarschuwing|seintjes?|alarmen)"#
    private static let count = #"(?:(?:an?|one|two|three|several|multiple|some|a couple of|the|another|also|extra|een|één|twee|drie|meerdere|een paar|de|ook|nog|\d) )*"#
    private static let item = #"(?:(?:one|another|once|also|again|één|eentje|nog een|nog|ook|een keer) )*(?:"# + atTime + "|" + amount + "(?:" + gap + before + ")?)"
    private static let list = item + #"(?:(?:[\s,.;…&+]|(?<!\p{L})(?:and|en|plus|then|dan)(?!\p{L}))+"# + item + ")*"
    private static let lead = #"(?:(?:and|en|with|met|also|ook|please|then|dan) )*(?:(?:can|could) you |(?:kun|wil) je )?(?:(?:remind|notify|alert|warn|ping) me(?: (?:about|of) (?:it|this|that))?|(?:give|send|set|add|put|get|geef|stuur|zet|doe|voeg)(?: me| mij| it| hem)? "# + count + noun
        + #"|(?:herinner|waarschuw|attendeer) (?:me|mij)(?: (?:er|eraan|daaraan|hieraan))?|"# + count + noun + #")(?: (?:for|of|van|at|on|op|toe|erbij|in))*"#
    private static let all = #"(?:"# + gap + #"(?:for|voor) (?:all|each|both|every one|allemaal|alles|allebei|alle|elke?)(?: (?:of )?(?:them|these|those|it|the events|events?|appointments?|one|afspraken|afspraak|keer))?(?!\p{L}))"#
    private static let after = #"(?:\s(?:it starts|it begins|the (?:event|meeting|appointment|start)|het begint|de afspraak|het begin|aan)(?!\p{L}))?"#

    private static let asked = regex(#"(?<![\p{L}\d])"# + lead + gap + list + after + all + "?")
    /// Without "remind me" it has to end there: "an hour before lunch" is a moment.
    private static let loose = regex(#"(?<![\p{L}\d])(?:(?:and|en|with|met|also|ook) )*(?:(?:ik wil(?: graag)?|i want(?: to be reminded)?|i'd like|geef me|stuur me|give me|send me) )?"# + list + #"(?<="# + #"before|beforehand|in advance|ahead|earlier|prior|voren|ervoor|er voor|daarvoor|vooraf|eerder)"# + "(?: " + count + noun + "(?: (?:krijgen|hebben|ontvangen|graag))*)?" + all + #"?(?=\s*(?:[.,;…]|$|(?:and|en|in|to|into|on|op|aan|put|add|zet|at|om|from|van|for|voor)(?!\p{L})))"#)
    private static let without = regex(#"(?<![\p{L}\d])(?:(?:and|en|with|met) )*(?:(?:no|without|zonder|geen)(?: an?| een| any)? "# + noun + #"|(?:don't|do not) (?:remind|notify|alert) me)"# + all + #"?(?!\p{L})"#)
    private static let single = regex("(" + atTime + ")|(" + amount + ")"), hasBefore = regex(#"(?<!\p{L})"# + before + #"(?!\p{L})"#), hasTime = regex(atTime), isAll = regex(all)
    /// "Remind me an hour before to print the slides" is a task of its own.
    private static let hasTask = regex(#"^\s*(?:to (?!my|the|work)|that i(?!\p{L})|dat ik(?!\p{L})|om (?:\p{L}+ )+te )"#)

    private static func regex(_ pattern: String) -> NSRegularExpression? { try? NSRegularExpression(pattern: pattern, options: .caseInsensitive) }
    private static func matches(_ regex: NSRegularExpression?, _ text: String) -> Bool { regex?.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil }

    /// The text with a sign in the place of everything that was said about notifications.
    static func marked(_ text: String) -> String {
        var result = text
        for (index, pattern) in [without, asked, loose].enumerated() {
            for match in (pattern?.matches(in: result, range: NSRange(result.startIndex..., in: result)) ?? []).reversed() {
                guard let range = Range(match.range, in: result) else { continue }
                let said = String(result[range])
                var sign = index == 0 ? String(nothing) : ""
                if index > 0 {
                    guard matches(hasBefore, said) || matches(hasTime, said), !matches(hasTask, String(result[range.upperBound...])) else { continue }
                    for value in minutes(said) { Unicode.Scalar(first + UInt32(value)).map { sign.unicodeScalars.append($0) } }
                }
                guard !sign.isEmpty else { continue }
                if matches(isAll, said) { sign.unicodeScalars.append(forAll) }
                result.replaceSubrange(range, with: " " + sign + " ")
            }
        }
        return result
    }

    /// Takes the signs out of a text. Nil when nothing was said about notifications.
    static func take(_ text: inout String) -> Found? {
        func isSign(_ value: Unicode.Scalar) -> Bool { (first..<first + UInt32(limit)).contains(value.value) || value == forAll || value == nothing }
        let signs = text.unicodeScalars.filter(isSign)
        guard !signs.isEmpty else { return nil }
        text = String(String.UnicodeScalarView(text.unicodeScalars.filter { !isSign($0) })).replacing(/\ {2,}/, with: " ")
        return Found(alerts: PlannerAlert.sorted(signs.filter { $0.value < first + UInt32(limit) }.map { PlannerAlert(rawValue: Int($0.value - first)) }), isForAll: signs.contains(forAll))
    }

    private static func minutes(_ said: String) -> [Int] {
        (single?.matches(in: said, range: NSRange(said.startIndex..., in: said)) ?? []).compactMap { match in
            guard let range = Range(match.range, in: said) else { return nil }
            return match.range(at: 1).location != NSNotFound ? 0 : length(said[range].lowercased())
        }.filter { (0..<limit).contains($0) }
    }
    private static func length(_ said: String) -> Int? {
        if said.contains("hour and a half") || said.contains("anderhalf") { return 90 }
        if said.contains("drie kwartier") { return 45 }
        if said.contains("quarter") || said.contains("kwartier") { return 15 }
        if said.contains("half") { return 30 }
        let words = said.replacing("-", with: " ").split(separator: " ").map(String.init), unit = said.drop { $0.isNumber || ".,- ".contains($0) }.split(separator: " ").last.map(String.init) ?? ""
        let size = unit.hasPrefix("m") ? 1 : unit.hasPrefix("h") || unit.hasPrefix("u") ? 60 : unit.hasPrefix("d") ? 1440 : 10_080
        let digits = said.prefix { $0.isNumber || $0 == "." || $0 == "," }.replacingOccurrences(of: ",", with: ".")
        if let value = Double(digits) { return Int(value * Double(size)) }
        return (numbers[words.dropLast().joined(separator: "-")] ?? (["the", "de"].contains(words.first) ? 1 : nil)).map { $0 * size }
    }
}
