import Foundation

/// Turns what someone says or types into tasks and appointments, in Dutch and English. Works
/// at once and without a connection; `PlannerExtractor` can improve the result afterwards.
nonisolated struct PlannerReader {
    /// When the words were spoken.
    var reference = Date.now
    var lists: [String] = []

    // MARK: Several items

    /// "Ik moet morgen Sanne bellen en ik moet nog melk kopen" gives two drafts.
    func drafts(in text: String) -> [PlannerDraft] {
        var result: [PlannerDraft] = []
        for clause in Self.clauses(text) {
            let dates = SpokenDateReader(reference: reference)
            // Two moments in one sentence. "Maandag en woensdag sporten" names what happens only once.
            let moments = dates.moments(in: clause)
            if moments.count > 1, let shared = moments.map(\.title).max(by: { $0.count < $1.count }), shared.count > 2 {
                for moment in moments {
                    var draft = draft(from: moment.title.count > 2 ? moment.title : shared)
                    apply(moment, to: &draft)
                    draft.source = clause
                    result.append(draft)
                }
                continue
            }
            var draft = draft(from: clause)
            draft.source = clause
            // "Vrijdag heb ik de tandarts. Ik moet er om drie uur zijn."
            if let last = result.last, Self.isAddition(draft.title), draft.start != nil || draft.place != nil {
                var merged = last
                if let start = draft.start {
                    if let day = last.start, !last.hasTime, draft.hasTime {
                        let clock = Calendar.current.dateComponents([.hour, .minute], from: start)
                        merged.start = Calendar.current.date(bySettingHour: clock.hour ?? 9, minute: clock.minute ?? 0, second: 0, of: day)
                        merged.hasTime = true
                    } else if last.start == nil { (merged.start, merged.end, merged.hasTime) = (start, draft.end, draft.hasTime) }
                }
                merged.place = merged.place ?? draft.place
                merged.kind = Self.kind(merged)
                merged.source += " " + clause
                result[result.count - 1] = merged
                continue
            }
            if draft.title.count > 1 { result.append(draft) }
        }
        return Array(result.prefix(30))
    }

    private static func isAddition(_ title: String) -> Bool {
        let text = title.lowercased()
        return text.isEmpty || text.wholeMatch(of: /(daar|er|there|dat is|it's|it is|dat|be there|er zijn|daar zijn|zijn)( (zijn|is|be))?/) != nil
    }

    /// Splits on punctuation and on the words with which people start the next thing.
    static func clauses(_ text: String) -> [String] {
        var clean = text.replacingOccurrences(of: "’", with: "'")
        let starters = #"(?:oh ja|o ja|verder|daarnaast|daarna|vervolgens|tot slot|ook nog|en ook|en dan|en nog|also|and also|and then|after that|finally|next)?,?\s*(?:en\s+|and\s+)?(?:ik moet|we moeten|ik wil|ik ga|ik heb|vergeet niet|niet vergeten|herinner me|denk eraan|i need to|i have to|i must|i also need to|i also have to|i want to|we need to|we have to|remind me|don't forget|remember to)"#
        if let regex = try? NSRegularExpression(pattern: #"(?<=[\p{L}\d]),?\s+(?="# + starters + #"\b)"#, options: .caseInsensitive) {
            clean = regex.stringByReplacingMatches(in: clean, range: NSRange(clean.startIndex..., in: clean), withTemplate: "\n")
        }
        // "… en vrijdag heb ik de tandarts", "… en elke maandag het vuilnis".
        let day = #"(?:op )?(?:(?:volgende week |komende |aanstaande )?(?:maandag|dinsdag|woensdag|donderdag|vrijdag|zaterdag|zondag)|morgen|overmorgen|vandaag|volgende week|daarna|dan|verder|ook)(?:avond|middag|ochtend)?(?: om [\p{L}\d:.]+(?: [\p{L}]+)? uur)?"#
        if let regex = try? NSRegularExpression(pattern: #"(?<=[\p{L}\d]),?\s+(?:en\s+)?(?=(?:"# + day + #"\s+(?:moet ik|heb ik|moeten we|hebben we|wil ik|ga ik|gaan we))\b)|(?<=[\p{L}\d]),?\s+(?:en|and)\s+(?=(?:elke|iedere|elk|ieder|every)\b)"#, options: .caseInsensitive) {
            clean = regex.stringByReplacingMatches(in: clean, range: NSRange(clean.startIndex..., in: clean), withTemplate: "\n")
        }
        clean = splitDays(clean)
        if let regex = try? NSRegularExpression(pattern: #",?\s+(?:oh ja|o ja|verder nog|daarnaast|tot slot|and also|en ook nog|en verder|en dan nog|en dan|and then)\s+"#, options: .caseInsensitive) {
            clean = regex.stringByReplacingMatches(in: clean, range: NSRange(clean.startIndex..., in: clean), withTemplate: "\n")
        }
        // A full stop ends a sentence, but not in "3.30" or "p.m.".
        if let regex = try? NSRegularExpression(pattern: #"(?<![ap]\.m|\d)[.!?;]+(?=\s|$)|(?<=\d)[.!?;]+(?=\s+\p{Lu}|$)"#) {
            clean = regex.stringByReplacingMatches(in: clean, range: NSRange(clean.startIndex..., in: clean), withTemplate: "\n")
        }
        var result: [String] = []
        for part in clean.components(separatedBy: "\n") {
            let clause = part.trimmingCharacters(in: CharacterSet(charactersIn: " ,;-–"))
            guard clause.contains(where: \.isLetter) else { continue }
            // "ik moet" on its own belongs to what follows.
            if let last = result.last, last.split(separator: " ").count < 3, last.lowercased().hasSuffix("moet") || ["en", "and", "ook", "dan"].contains(last.lowercased()) { result[result.count - 1] = last + " " + clause } else { result.append(clause) }
        }
        return result
    }

    /// "Morgen Sanne bellen en vrijdag om half vier overleg": the second day starts the next item, unless it only names another day ("maandag en woensdag sporten").
    private static func splitDays(_ text: String) -> String {
        let day = #"(?:(?:op |volgende week |komende |aanstaande |next |on )?(?:maandag|dinsdag|woensdag|donderdag|vrijdag|zaterdag|zondag|monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?:avond|middag|ochtend)?|morgen(?:avond|middag|ochtend)?|overmorgen|vandaag|vanavond|vanmiddag|tomorrow|today|tonight)"#
        guard let regex = try? NSRegularExpression(pattern: #",?\s+(?:en|and)\s+(?="# + day + #"\s+(?!en\b|and\b)(?:\S+\s+)*?\p{L}{3,})"#, options: .caseInsensitive), let word = try? NSRegularExpression(pattern: #"\b"# + day + #"\b"#, options: .caseInsensitive) else { return text }
        return text.components(separatedBy: "\n").map { line in
            var result = line
            for match in regex.matches(in: line, range: NSRange(line.startIndex..., in: line)).reversed() {
                guard let range = Range(match.range, in: line) else { continue }
                let before = String(line[..<range.lowerBound])
                let named = word.matches(in: before, range: NSRange(before.startIndex..., in: before))
                // Something has to be planned before it: a day and at least two other words, or no day at all.
                let others = before.split(separator: " ").count - named.reduce(0) { $0 + (before as NSString).substring(with: $1.range).split(separator: " ").count }
                if others >= 2 { result.replaceSubrange(range, with: "\n") }
            }
            return result
        }.joined(separator: "\n")
    }

    // MARK: One item

    func draft(from text: String) -> PlannerDraft {
        var draft = PlannerDraft(), rest = " " + text.replacingOccurrences(of: "’", with: "'") + " "
        draft.source = text.trimmingCharacters(in: .whitespacesAndNewlines)
        draft.priority = priority(&rest)
        draft.listName = list(&rest)
        draft.repeats = repeats(&rest)
        // What repeats can also start later today or tomorrow, so its time is read from midnight.
        let reader = SpokenDateReader(reference: draft.repeats == nil ? reference : Calendar.current.startOfDay(for: reference)), length = duration(&rest)
        if let moment = reader.moments(in: rest).first {
            rest = moment.title.isEmpty ? "" : moment.title
            apply(moment, to: &draft)
        } else {
            if take(#"(?<!\p{L})(?:vandaag|today)(?!\p{L})"#, &rest) != nil { draft.start = Calendar.current.startOfDay(for: reference) }
            rest = reader.plainTitle(rest)
        }
        if let rule = draft.repeats, draft.hasTime, let start = draft.start, start <= reference || rule.frequency == .weekdays && Calendar.current.isDateInWeekend(start) { shift(&draft, rule) }
        if let length, draft.hasTime, draft.end == nil { draft.minutes = length }
        // "Elke dag" without a day starts today, or tomorrow when the hour has passed.
        if draft.repeats != nil, draft.start == nil { draft.start = Calendar.current.startOfDay(for: firstDay(draft.repeats)) }
        let withPlace = rest
        draft.place = place(&rest).map { PlannerPlace(name: $0) }
        let title = reader.plainTitle(rest)
        draft.title = title.count > 1 ? title.replacing(/^[Nn]aar (de|het) (?=\p{L})/, with: "").replacing(#/ te (?=\p{L}+$)/#, with: " ").capitalizedFirst : reader.plainTitle(withPlace).capitalizedFirst
        if draft.title.isEmpty, let place = draft.place { draft.title = place.name }
        draft.kind = Self.kind(draft)
        return draft
    }

    /// A moment that was found in a voice note.
    func draft(for moment: SpokenMoment) -> PlannerDraft {
        var draft = draft(from: moment.title)
        apply(moment, to: &draft)
        draft.source = moment.phrase
        return draft
    }

    private func apply(_ moment: SpokenMoment, to draft: inout PlannerDraft) {
        draft.start = moment.start
        draft.end = moment.end
        draft.hasTime = moment.hasTime
        if moment.isWeekly, draft.repeats == nil { draft.repeats = PlannerRepeat(frequency: .weekly) }
        draft.kind = Self.kind(draft)
        // Dinner at seven is in the evening, unless someone says otherwise.
        let words = Set((draft.source + " " + moment.title).lowercased().split { !$0.isLetter }.map(String.init))
        if let start = draft.start, draft.hasTime, (5...11).contains(Calendar.current.component(.hour, from: start)), !words.isDisjoint(with: ["eten", "uiteten", "diner", "borrel", "borrelen", "film", "bioscoop", "concert", "feest", "feestje", "dinner", "drinks", "party", "movie"]),
           words.isDisjoint(with: ["ochtend", "ochtends", "morgens", "am", "morning", "vanochtend", "ontbijt", "breakfast"]), moment.phrase.firstMatch(of: /\d{1,2}[:.]\d{2}/) == nil {
            draft.start = start.addingTimeInterval(43_200)
            draft.end = draft.end.map { $0.addingTimeInterval(43_200) }
        }
    }

    /// The first time of a repeating item that is still ahead.
    private func shift(_ draft: inout PlannerDraft, _ rule: PlannerRepeat) {
        let calendar = Calendar.current
        guard var start = draft.start else { return }
        while start <= reference || rule.frequency == .weekdays && calendar.isDateInWeekend(start) {
            guard let next = calendar.date(byAdding: draft.start.map { calendar.isDate($0, inSameDayAs: reference) } == true || rule.frequency == .weekdays ? .day : .weekOfYear, value: 1, to: start) else { return }
            start = next
        }
        draft.move(to: start, hasTime: true)
    }

    private func firstDay(_ rule: PlannerRepeat?) -> Date {
        guard rule?.frequency == .weekdays else { return reference }
        var day = reference
        while Calendar.current.isDateInWeekend(day) { day = day.addingTimeInterval(86_400) }
        return day
    }

    /// An appointment has a time and something that happens then; the rest is a task.
    static func kind(_ draft: PlannerDraft) -> PlannerItem.Kind {
        guard draft.start != nil, draft.hasTime else { return .task }
        if draft.end != nil || draft.place != nil { return .event }
        let words = Set((draft.title + " " + draft.source).lowercased().split { !$0.isLetter && $0 != "'" }.map(String.init))
        return words.isDisjoint(with: meetings) ? .task : .event
    }
    private static let meetings: Set<String> = [
        "afspraak", "overleg", "vergadering", "meeting", "gesprek", "bespreking", "college", "hoorcollege", "werkgroep", "les", "lunch", "lunchen", "diner", "borrel", "verjaardag", "feest", "feestje", "tandarts", "dokter", "huisarts", "kapper",
        "ziekenhuis", "fysio", "training", "wedstrijd", "concert", "film", "bioscoop", "vlucht", "trein", "tentamen", "examen", "stage", "dienst", "uiteten", "eten", "koffie", "sollicitatie", "sollicitatiegesprek", "presentatie", "workshop", "borrelen", "date",
        "uitje", "voorstelling", "appointment", "dentist", "doctor", "lecture", "class", "dinner", "drinks", "birthday", "party", "exam", "interview", "flight", "train", "presentation", "coffee", "seminar", "match", "game", "standup", "sync",
    ]

    // MARK: Parts of a sentence

    /// Removes the first match and returns its groups.
    private func take(_ pattern: String, _ text: inout String) -> [String]? {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: .caseInsensitive), let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)), let range = Range(match.range, in: text) else { return nil }
        let groups = (0..<match.numberOfRanges).map { Range(match.range(at: $0), in: text).map { String(text[$0]) } ?? "" }
        text.replaceSubrange(range, with: " ")
        return groups
    }

    private func priority(_ text: inout String) -> PlannerPriority {
        if let found = take(#"(?<![\p{L}\d])!?p([1-4])(?![\p{L}\d])"#, &text) { return PlannerPriority(rawValue: Int(found[1]) ?? 4) ?? .none }
        if let found = take(#"(?<!\p{L})(?:met |with )?(?:prioriteit|priority) (1|2|3|4|een|één|twee|drie|vier|one|two|three|four)(?!\p{L})"#, &text) {
            return [["1", "een", "één", "one"], ["2", "twee", "two"], ["3", "drie", "three"]].firstIndex { $0.contains(found[1].lowercased()) }.flatMap { PlannerPriority(rawValue: $0 + 1) } ?? .none
        }
        if take(#"(?<!\p{L})(?:(?:met |with )?(?:hoge|hoogste|high|top) (?:prioriteit|priority)|(?:dit |dat |het |this |that |it )?(?:is |'s )?(?:heel |erg |zeer |very |really )?(?:belangrijk|dringend|urgent|important)|met spoed|asap|zo snel mogelijk)(?!\p{L})"#, &text) != nil { return .high }
        if take(#"(?<!\p{L})(?:(?:met |with )?(?:lage|low) (?:prioriteit|priority)|(?:geen haast|no rush))(?!\p{L})"#, &text) != nil { return .low }
        return .none
    }

    private func list(_ text: inout String) -> String? {
        if let range = text.range(of: #"#[\p{L}\d_-]+"#, options: .regularExpression) {
            let name = text[range].dropFirst().lowercased()
            guard let match = lists.first(where: { $0.lowercased() == name }) ?? lists.first(where: { $0.lowercased().filter { !$0.isWhitespace }.hasPrefix(name) }) else { return nil }
            text.replaceSubrange(range, with: " ")
            return match
        }
        for name in lists.sorted(by: { $0.count > $1.count }) where name.count > 1 {
            let escaped = NSRegularExpression.escapedPattern(for: name)
            if take(#"(?<!\p{L})(?:zet (?:het |dat |dit )?|put (?:it |that )?)?(?:op|in|bij|aan|on|to)\s+(?:de |het |mijn |the |my )?(?:lijst(?:je)? |project |list )\#(escaped)(?!\p{L})|(?<!\p{L})(?:op|in|on)\s+(?:de |het |mijn |the |my )?\#(escaped)[- ]?(?:lijst(?:je)?|list|project)(?!\p{L})"#, &text) != nil { return name }
        }
        return nil
    }

    private static let counts = ["een": 1, "één": 1, "twee": 2, "drie": 3, "vier": 4, "vijf": 5, "zes": 6, "zeven": 7, "acht": 8, "tien": 10, "vijftien": 15, "twintig": 20, "dertig": 30, "vijfenveertig": 45, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "ten": 10, "fifteen": 15, "twenty": 20, "thirty": 30, "forty-five": 45, "one": 1, "a": 1, "an": 1, "other": 2, "andere": 2]
    private func number(_ text: String) -> Int? { Int(text) ?? Self.counts[text.lowercased()] }

    private func repeats(_ text: inout String) -> PlannerRepeat? {
        if take(#"(?<!\p{L})(?:elke werkdag|iedere werkdag|op werkdagen|doordeweeks|every weekday|every workday|on weekdays)(?!\p{L})"#, &text) != nil { return .init(frequency: .weekdays) }
        // "Elke ochtend" keeps the part of the day.
        if let range = text.range(of: #"(?<!\p{L})(?:elke|iedere|every) (?=(?:ochtend|middag|avond|morning|afternoon|evening|night)(?!\p{L}))"#, options: [.regularExpression, .caseInsensitive]) {
            let isDutch = text[range].lowercased().first != "e" || text[range].lowercased().hasPrefix("el")
            text.replaceSubrange(range, with: isDutch ? " van" : " this ")
            text = text.replacingOccurrences(of: "vanochtend", with: "morgenochtend").replacingOccurrences(of: "vanmiddag", with: "morgenmiddag").replacingOccurrences(of: "vanavond", with: "morgenavond")
            return .init(frequency: .daily)
        }
        if take(#"(?<!\p{L})(?:elke dag|iedere dag|dagelijks|every day|daily)(?!\p{L})"#, &text) != nil { return .init(frequency: .daily) }
        if let found = take(#"(?<!\p{L})(?:elke|iedere|om de|every) ([\p{L}\d-]+) (dagen|weken|maanden|jaar|days|weeks|months|years|week|maand|month|year|dag|day)(?!\p{L})"#, &text), let count = number(found[1]) {
            let unit = found[2].lowercased()
            return .init(frequency: unit.hasPrefix("da") ? .daily : unit.hasPrefix("we") ? .weekly : unit.hasPrefix("m") ? .monthly : .yearly, interval: max(1, min(99, count)))
        }
        if take(#"(?<!\p{L})(?:elke week|iedere week|wekelijks|every week|weekly)(?!\p{L})"#, &text) != nil { return .init(frequency: .weekly) }
        if take(#"(?<!\p{L})(?:elke maand|iedere maand|maandelijks|every month|monthly)(?!\p{L})"#, &text) != nil { return .init(frequency: .monthly) }
        if take(#"(?<!\p{L})(?:elk jaar|ieder jaar|jaarlijks|every year|yearly)(?!\p{L})"#, &text) != nil { return .init(frequency: .yearly) }
        return nil
    }

    /// "Een uur lang", "duurt anderhalf uur", "voor 45 minuten". Not "over een uur" or "om drie uur".
    private func duration(_ text: inout String) -> Int? {
        let amount = #"(anderhalf|anderhalve|een half|half a|half an|an hour and a half|drie kwartier|een kwartier|[\d]+(?:[.,]5)?|[\p{L}-]+) ?(uur|uren|minuten|minuut|min|hours?|minutes?|mins?|u|h)?"#
        for pattern in [#"(?<!\p{L})(?:duurt|duurt ongeveer|gedurende|voor|for|lasts|takes|duur) (?:ongeveer |about )?"# + amount + #"(?: lang)?(?![\p{L}\d])"#, #"(?<![\p{L}])(?<!over )(?<!om )(?<!in )(?<!at )"# + amount + #" (?:lang|long)(?!\p{L})"#] {
            var copy = text
            guard let found = take(pattern, &copy) else { continue }
            let value = found[1].lowercased(), unit = found[2].lowercased(), isHours = unit.hasPrefix("u") || unit.hasPrefix("h")
            let minutes: Int? = switch value {
            case "drie kwartier": 45
            case "een kwartier": 15
            case "anderhalf", "anderhalve": isHours ? 90 : nil
            case "een half", "half a", "half an": isHours ? 30 : nil
            default: if unit.isEmpty { nil } else if let half = Double(value.replacingOccurrences(of: ",", with: ".")) { Int(half * (isHours ? 60 : 1)) } else { number(value).map { $0 * (isHours ? 60 : 1) } }
            }
            if let minutes, (5...1440).contains(minutes) { text = copy; return minutes }
        }
        return nil
    }

    /// "bij de Coffee Company", "in lokaal 3.12", "op kantoor", "@ Station Zuid". A person ("bij Sanne") stays in the title.
    private func place(_ text: inout String) -> String? {
        let known = #"kantoor|school|station|het station|ziekenhuis|sportschool|gym|bibliotheek|bieb|campus|universiteit|uni|hogeschool|strand|park|supermarkt|gemeentehuis|stadhuis|kerk|zwembad|theater|bioscoop|restaurant|café|cafe|office|school|hospital|library|university|beach|airport|supermarket|town hall|theatre|cinema"#
        let room = #"(?:lokaal|zaal|kamer|ruimte|gebouw|room|building|hall) [\p{L}\d][\p{L}\d.\-]*"#
        let name = #"(?-i:\p{Lu})[\p{L}\d'&.\-]*(?: (?:(?-i:\p{Lu})[\p{L}\d'&.\-]*|\d+[\p{L}]?|van|de|der|den|het|of|the|&))*"#
        let patterns = [#"\s@\s?([^@#]+?)(?=\s*$)"#, #"\s(?:op de locatie|op locatie|locatie|location)[: ]+(.+?)(?=\s*$)"#, #"\s(?:in|bij|op|at|to) (?:de |het |the )?(\#(room))"#, #"\s(?:in|bij|op|at) (?:de |het |'t |the )(\#(name))"#, #"\s(?:in|op|at) (\#(name))"#, #"\s(?:in|bij|op|at) (?:de |het |the |mijn |my )?(\#(known))(?!\p{L})"#]
        for pattern in patterns {
            var copy = " " + text + " "
            guard let found = take(pattern, &copy) else { continue }
            let value = found[1].trimmingCharacters(in: CharacterSet(charactersIn: " ,.;:"))
            guard value.count > 1, value.count < 120 else { continue }
            text = copy.trimmingCharacters(in: .whitespaces)
            return value.capitalizedFirst
        }
        return nil
    }
}

/// Asks the server to read the text. It understands corrections ("nee, maak dat vrijdag") and loose
/// sentences better. Without a connection or on an older server the local result stays.
enum PlannerExtractor {
    static func items(in text: String, lists: [String]) async -> [PlannerDraft]? {
        let now = Date.now
        let body: JSONValue = [
            "text": .string(String(String.UnicodeScalarView(text.unicodeScalars.prefix(6000)))), "language": .string(AppLanguage.current.language.languageCode?.identifier == "nl" ? "nl" : "en"),
            "now": .string(now.formatted(.iso8601.year().month().day().timeZone(separator: .colon).time(includingFractionalSeconds: false))), "timezone": .string(TimeZone.current.identifier),
            "lists": JSONValue(Array(lists.prefix(50)).map { String($0.prefix(100)) }),
        ]
        guard let answer = try? await APIClient.shared.json("POST", "/api/planner/extract", body: body, timeout: 20) else { return nil }
        let drafts = answer.items.array.compactMap(draft)
        return drafts.isEmpty ? nil : drafts
    }

    static func draft(_ value: JSONValue) -> PlannerDraft? {
        guard let title = value.title.stringOrNil?.trimmed, !title.isEmpty else { return nil }
        var draft = PlannerDraft(kind: value.kind.string == "event" ? .event : .task, title: title)
        if let day = value["date"].stringOrNil.flatMap({ Format.day($0) }) {
            draft.start = value["time"].stringOrNil.flatMap { moment(day, $0) } ?? day
            draft.hasTime = value["time"].stringOrNil != nil
            if let clock = value.end_time.stringOrNil, draft.hasTime {
                let end = moment(value.end_date.stringOrNil.flatMap { Format.day($0) } ?? day, clock)
                draft.end = end.flatMap { end in draft.start.map { end > $0 ? end : end.addingTimeInterval(86_400) } }
            } else if let last = value.end_date.stringOrNil.flatMap({ Format.day($0) }), last > day { draft.end = last }
        }
        if draft.start == nil { draft.kind = .task }
        if let place = value.location.stringOrNil?.trimmed, !place.isEmpty { draft.place = PlannerPlace(name: place) }
        draft.priority = value.priority.intOrNil.flatMap(PlannerPriority.init) ?? .none
        draft.listName = value.list.stringOrNil
        if let frequency = value.recurrence.frequency.stringOrNil.flatMap(PlannerRepeat.Frequency.init) { draft.repeats = .init(frequency: frequency, interval: max(1, value.recurrence.interval.intOrNil ?? 1)) }
        if draft.repeats != nil, draft.start == nil { draft.start = Calendar.current.startOfDay(for: .now) }
        draft.notes = value.notes.string
        draft.source = value.source.stringOrNil ?? title
        return draft
    }
    private static func moment(_ day: Date, _ clock: String) -> Date? {
        let parts = clock.split(separator: ":").compactMap { Int($0) }
        return parts.count == 2 ? Calendar.current.date(bySettingHour: parts[0], minute: parts[1], second: 0, of: day) : nil
    }
}
