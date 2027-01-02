import Foundation

/// Turns what someone says or types into tasks and appointments, in Dutch and English. Works
/// at once and without a connection; `PlannerExtractor` can improve the result afterwards.
nonisolated struct PlannerReader {
    /// When the words were spoken.
    var reference = Date.now
    var lists: [String] = []
    var calendars: [String] = []
    /// Sentences that the user joined with the one before, by how they begin.
    var joined: Set<String> = []

    // MARK: Several items

    /// "Ik moet morgen Sanne bellen en ik moet nog melk kopen" gives two drafts.
    func drafts(in text: String) -> [PlannerDraft] {
        var result: [PlannerDraft] = [], forAll: [PlannerAlert]?
        for marked in sentences(text) {
            var said = marked
            let alerts = SpokenAlerts.take(&said)
            var clause = said, plain = said
            _ = SpokenRepeats.take(&plain)
            let corrects = Self.isCorrection(clause) && take(Self.correction, &clause) != nil
            let target = target(&clause)
            if alerts?.isForAll == true { forAll = alerts?.alerts }
            defer { if let alerts, let last = result.indices.last { result[last].alerts = alerts.alerts } }
            // "Add all of these to my personal calendar" is about what was said before.
            if let target, target.isReference || !clause.contains(where: \.isLetter) {
                for index in (target.isAll ? result.indices : result.indices.suffix(1)) { apply(target, to: &result[index]); result[index].source += " " + said }
                if !result.isEmpty { continue }
            }
            let first = result.count
            defer { if let target { for index in result.indices where index >= first { apply(target, to: &result[index]) } } }
            let dates = SpokenDateReader(reference: reference)
            // Two moments in one sentence. "Maandag en woensdag sporten" names what happens only once.
            let moments = clause == plain && !Self.isOddRepeat(clause) ? moments(in: clause, dates) : []
            if moments.count > 1, let shared = moments.map(\.title).filter(Self.saysWhat).max(by: { $0.count < $1.count }), shared.count > 2 {
                for moment in moments {
                    // "Ik heb donderdag en vrijdag stage": "Ik heb" says nothing about Thursday.
                    var draft = draft(from: Self.saysWhat(moment.title) ? moment.title : shared)
                    apply(moment, to: &draft)
                    draft.source = clause
                    draft.alerts = alerts?.alerts
                    result.append(draft)
                }
                continue
            }
            var draft = draft(from: clause)
            draft.source = clause
            // "Tomorrow at five. No, at six."
            if corrects, let last = result.last, Self.isAddition(draft.title), let start = draft.start {
                let calendar = Calendar.current
                var changed = last
                if draft.hasTime, !Self.namesDay(clause), let day = last.start {
                    let clock = calendar.dateComponents([.hour, .minute], from: start), length = last.end.flatMap { end in last.start.map { end.timeIntervalSince($0) } }
                    changed.start = calendar.date(bySettingHour: clock.hour ?? 9, minute: clock.minute ?? 0, second: 0, of: day)
                    changed.end = draft.end.map { $0.addingTimeInterval((changed.start ?? start).timeIntervalSince(start)) } ?? length.flatMap { changed.start?.addingTimeInterval($0) }
                    changed.hasTime = true
                } else if draft.hasTime { (changed.start, changed.end, changed.hasTime) = (start, draft.end, true) } else { changed.setDay(start) }
                changed.kind = target?.kind ?? Self.kind(changed)
                changed.source += " " + said
                result[result.count - 1] = changed
                continue
            }
            // "Vrijdag heb ik de tandarts. Ik moet er om drie uur zijn."
            if let last = result.last, Self.isAddition(draft.title), draft.start != nil || draft.place != nil {
                var merged = last
                if let start = draft.start {
                    if let day = last.start, !last.hasTime, draft.hasTime, !Self.namesDay(clause) || Calendar.current.isDate(start, inSameDayAs: day) {
                        let clock = Calendar.current.dateComponents([.hour, .minute], from: start)
                        merged.start = Calendar.current.date(bySettingHour: clock.hour ?? 9, minute: clock.minute ?? 0, second: 0, of: day)
                        merged.hasTime = true
                        merged.end = draft.end.map { $0.addingTimeInterval((merged.start ?? start).timeIntervalSince(start)) }
                    } else if last.start == nil { (merged.start, merged.end, merged.hasTime) = (start, draft.end, draft.hasTime) } else if draft.hasTime, draft.place == nil {
                        // "Gym tomorrow at nine. Friday at ten." is the same thing twice.
                        (merged.start, merged.end, merged.source) = (start, draft.end, clause)
                        merged.id = draft.id
                        result.append(merged)
                        continue
                    }
                }
                merged.place = merged.place ?? draft.place
                merged.kind = Self.kind(merged)
                merged.source += " " + clause
                result[result.count - 1] = merged
                continue
            }
            if draft.title.count <= 1, target?.kind == .event, draft.start != nil { draft.title = Self.isDutch(said) ? "Afspraak" : "Event" }
            // "Add an appointment with Sanne" is not called "With Sanne".
            if target?.kind == .event, let match = draft.title.firstMatch(of: Self.onlyWith) { draft.title = (match.1 == "With" ? "Appointment " : "Afspraak ") + draft.title.prefix(1).lowercased() + draft.title.dropFirst() }
            if draft.title.count > 1 { result.append(draft) }
        }
        if let forAll { for index in result.indices { result[index].alerts = forAll } }
        return Array(Self.unique(result).prefix(30))
    }

    // MARK: Where it goes

    /// "Put it in my personal calendar", "add a task", "zet dit in de agenda".
    struct Target {
        var kind: PlannerItem.Kind
        /// Name of a calendar or list.
        var name: String?
        var isReference = false
        var isAll = false
    }
    private static let references = #"(?:all of (?:it|this|that|these|those|them)|both of (?:these|them)|it all|everything|all|it|this|that|these|those|them|allemaal|alles|allebei|het|dit|dat|deze|die|ze)"#
    /// Names people use for the same calendar in both languages.
    private static let sameNames: [[String]] = [["personal", "persoonlijk", "persoonlijke", "privé", "prive", "private"], ["work", "werk", "job"], ["home", "thuis", "huis"], ["school", "studie", "study", "university", "uni"], ["family", "familie", "gezin"], ["sport", "sports", "gym", "fitness", "training"], ["holiday", "holidays", "vakantie"]]

    private func calendar(named said: String) -> String? {
        let word = said.lowercased().trimmingCharacters(in: .whitespaces)
        guard !word.isEmpty else { return nil }
        if let exact = calendars.first(where: { $0.lowercased() == word }) ?? calendars.first(where: { $0.lowercased().hasPrefix(word) && word.count > 2 }) { return exact }
        guard let group = Self.sameNames.first(where: { $0.contains(word) }) else { return nil }
        return calendars.first { name in !Set(name.lowercased().split { !$0.isLetter }.map(String.init)).isDisjoint(with: group) }
    }

    func target(_ text: inout String) -> Target? {
        text = " " + text.replacingOccurrences(of: "’", with: "'") + " "
        defer { text = text.trimmingCharacters(in: CharacterSet(charactersIn: " ,.;")) }
        let put = #"(?:(?<!\p{L})(?:(?:and|en|then|dan) )?(?:please )?(?:add|put|save|place|move|zet|doe|plaats|voeg|sla) (\#(Self.references)(?!\p{L})(?: (?:also|too|ook|dan|maar|allemaal|all))? )?)?"#
        // The verb can stand at the start while the calendar comes at the end: "put dentist on Friday in my work calendar".
        for pattern in [#"\#(put)(?<!\p{L})(?:to|in|into|on|onto|aan|op|naar) (?:my |the |our |mijn |de |onze |het )?((?:[\p{L}\d'&-]+ ){0,3}?)(?:calendar|agenda|kalender)(?: ([\p{L}\d'&-]+)(?=\s*(?:toe)?\s*[.,]?\s*$))?(?: toe)?(?!\p{L})"#,
                        #"\#(put)(?<!\p{L})(?:to|in|into|on|aan|op) (?:my |the |our |mijn |de |onze )?()(\p{L}{3,})(?:agenda|kalender)(?: toe)?(?!\p{L})"#] {
            guard let found = take(pattern, &text) else { continue }
            let name = calendar(named: found[2]) ?? calendar(named: found.count > 3 ? found[3] : "")
            // "in de agenda om drie uur": the word after it belongs to the sentence.
            if name == nil, found.count > 3, !found[3].isEmpty, found[2].trimmingCharacters(in: .whitespaces).isEmpty, !pattern.contains("{3,}") { text += found[3] + " " }
            // "Add an event to my calendar for tomorrow".
            _ = take(#"^\s*(?:(?:can|could|will) you (?:please |just )*|(?:kun|kan|wil) je (?:even )?)?(?:please )?(?:add|create|make|schedule|plan|voeg|zet|maak) (?:an? |the |een |de |nog een )?(?:new |nieuwe )?(?:event|appointment|afspraak|evenement|agendapunt)(?: toe)?(?: (?:called|named|for|to|genaamd|om|voor))?(?!\p{L})"#, &text)
            _ = take(#"^\s*(?:please )?(?:add|put|save|place|schedule|plan|zet|voeg|doe|plaats) (?=.*\p{L})"#, &text)
            let isReference = !found[1].isEmpty && !text.contains(where: \.isLetter)
            return Target(kind: .event, name: name, isReference: isReference, isAll: isReference && found[1].lowercased().firstMatch(of: Self.several) != nil)
        }
        // "Add an event called run club", "maak een taak".
        if let found = take(#"^\s*(?:(?:hey|hi|hoi|ok|okay|oké|so|dus|en|and|then|dan),? )*(?:(?:can|could|will) you (?:please |just )*|(?:kun|kan|wil|zou) je (?:even )?)?(?:please )?(?:add|create|make|schedule|plan|new|voeg|zet|maak|plan|nieuwe?) (?:the |an? |another |my |een |de |nog een )?(?:new |nieuwe )?(event|appointment|calendar event|task|to-?do|to do|reminder|afspraak|evenement|agendapunt|taak|herinnering)(?: toe)?(?: (?:called|named|titled|for|to|genaamd|met de naam|met als titel|om|voor|dat ik|that i))?(?![\p{L}'])"#, &text) {
            let isTask = ["task", "todo", "to-do", "to do", "reminder", "taak", "herinnering"].contains(found[1].lowercased())
            // "Maak een afspraak bij de tandarts" is something to do.
            if !isTask, found[0].lowercased().contains("maak een afspraak") || found[0].lowercased().contains("make an appointment") { text = " " + found[0].trimmingCharacters(in: .whitespaces) + " " + text; return nil }
            return Target(kind: isTask ? .task : .event)
        }
        if take(#"^\s*(?:(?:hey|hi|hoi|ok|okay|oké|so|dus),? )*(?:(?:can|could|will) you (?:please |just )*|(?:kun|kan|wil|zou) je (?:even )?)?(?:please )?(?:add|schedule|voeg|zet)(?= )(?=.*\p{L})"#, &text) != nil { _ = take(#"(?<!\p{L})toe(?=\s*[.,]?\s*$)"#, &text) }
        return nil
    }

    private func apply(_ target: Target, to draft: inout PlannerDraft) {
        if let name = target.name { draft.listName = name; draft.listID = nil } else if draft.kind != target.kind { draft.listName = nil }
        draft.kind = target.kind
        // An appointment needs a day. Without one it is today, and the card shows that.
        if target.kind == .event, draft.start == nil { draft.start = Calendar.current.startOfDay(for: reference) }
        draft.keepsOneDay()
    }
    private static func isDutch(_ text: String) -> Bool { !Set(text.lowercased().split { !$0.isLetter }.map(String.init)).isDisjoint(with: ["van", "tot", "een", "zet", "voeg", "afspraak", "morgen", "om", "uur"]) }

    static func isAddition(_ title: String) -> Bool {
        let text = title.lowercased()
        return text.isEmpty || text.count < 25 && RegexCache.shared(#"^(?:daar|er|there|dat is|it's|it is|dat|this|that|dit|het|be there|er zijn|daar zijn|zijn|that's|this is|dit is|the event|the appointment|de afspraak)(?: (?:zijn|is|be))?$"#)?.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
    }

    /// "Tomorrow", "On Monday at 9" and "can you" say nothing yet, so "I need to" goes on.
    /// - Parameter inList: Another day follows, so "ik heb donderdag" and "we gaan zaterdag" say nothing yet either.
    private static func isOpening(_ text: Substring, inList: Bool = false) -> Bool {
        let last = String(text.split { ".!?;…\n".contains($0) }.last ?? ""), words = last.lowercased().split { !$0.isLetter && !$0.isNumber && $0 != "'" }.map(String.init)
        guard words.count < 8 else { return false }
        if [["can", "you"], ["could", "you"], ["please"], ["can", "you", "please"], ["kun", "je"], ["today"], ["vandaag"]].contains(words) { return true }
        return SpokenDateReader(reference: .now).moments(in: last).first.map { $0.title.isEmpty || inList && !saysWhat($0.title) } ?? false
    }

    /// Splits on punctuation and on the words with which people start the next thing.
    static func clauses(_ text: String) -> [String] {
        var clean = text.replacingOccurrences(of: "’", with: "'")
        let starters = #"(?:oh ja|o ja|verder|daarnaast|daarna|vervolgens|tot slot|ook nog|en ook|en dan|en nog|also|and also|and then|after that|finally|next)?,?\s*(?:en\s+|and\s+)?(?:ik moet|we moeten|ik wil|ik ga|ik heb|vergeet niet|niet vergeten|herinner me|denk eraan|i need to|i have to|i must|i also need to|i also have to|i want to|we need to|we have to|remind me|don't forget|remember to)"#
        if let regex = RegexCache.shared(#"(?<=[\p{L}\d]),?\s+(?="# + starters + #"\b)"#) {
            for match in regex.matches(in: clean, range: NSRange(clean.startIndex..., in: clean)).reversed() {
                guard let range = Range(match.range, in: clean), !isOpening(clean[..<range.lowerBound]) else { continue }
                clean.replaceSubrange(range, with: "\n")
            }
        }
        // "… en vrijdag heb ik de tandarts", "… en elke maandag het vuilnis".
        let day = #"(?:op )?(?:(?:volgende week |komende |aanstaande )?(?:maandag|dinsdag|woensdag|donderdag|vrijdag|zaterdag|zondag)|morgen|overmorgen|vandaag|volgende week|daarna|dan|verder|ook)(?:avond|middag|ochtend)?(?: om [\p{L}\d:.]+(?: [\p{L}]+)? uur)?"#
        if let regex = RegexCache.shared(#"(?<=[\p{L}\d])(?<!volgende week)(?<!komende)(?<!aanstaande),?\s+(?:en\s+)?(?=(?:"# + day + #"\s+(?:moet ik|heb ik|moeten we|hebben we|wil ik|ga ik|gaan we))\b)|(?<=[\p{L}\d]),?\s+(?:en|and)\s+(?=(?:elke|iedere|elk|ieder|every)\b)"#) {
            for match in regex.matches(in: clean, range: NSRange(clean.startIndex..., in: clean)).reversed() {
                // "Maandag en dinsdag heb ik stage" is about both days.
                guard let range = Range(match.range, in: clean), !isOpening(clean[..<range.lowerBound], inList: true) else { continue }
                clean.replaceSubrange(range, with: cut(clean[..<range.lowerBound], clean[range.upperBound...]))
            }
        }
        clean = splitDays(clean)
        if let regex = RegexCache.shared(#",?\s+(?:oh ja|o ja|verder nog|daarnaast|tot slot|and also|en ook nog|en verder|en dan nog|en dan|and then)\s+"#) {
            clean = regex.stringByReplacingMatches(in: clean, range: NSRange(clean.startIndex..., in: clean), withTemplate: "\n")
        }
        // A full stop ends a sentence, but not in "3.30" or "p.m.".
        if let regex = fullStop {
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

    private static let fullStop = try? NSRegularExpression(pattern: #"(?<![ap]\.m|\d)[.!?;]+(?=\s|$)|(?<=\d)[.!?;]+(?=\s+\p{Lu}|$)"#)

    /// A new line between two things. What comes on a later day of "volgende week" stays in that week: "volgende week dinsdag om 7 uur gym en donderdag om 8 uur hardlopen".
    private static func cut(_ before: Substring, _ after: Substring) -> String {
        func number(_ name: String) -> Int? { SpokenDateReader.weekdays[name].map { ($0 + 5) % 7 } }
        guard let week = RegexCache.shared(#"(volgende|next) week (?:op |on )?(\p{L}+?)(?:ochtend|middag|avond)?(?!\p{L})(?!.*(?:volgende|next) week)"#), let day = RegexCache.shared(#"^\s*(?:en |and )?(?:op |on )?(\p{L}+?)(?:ochtend|middag|avond)?(?!\p{L})"#) else { return "\n" }
        // Only what stands in the same sentence. A time such as "9.30" does not end it.
        let line = String(before.split(separator: "\n").last ?? "").components(separatedBy: ". ").last ?? "", rest = String(after.prefix(40))
        guard let first = week.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)), let second = day.firstMatch(in: rest, range: NSRange(rest.startIndex..., in: rest)),
              let said = number((line as NSString).substring(with: first.range(at: 2)).lowercased()), let next = number((rest as NSString).substring(with: second.range(at: 1)).lowercased()), next > said else { return "\n" }
        return "\n" + (line as NSString).substring(with: first.range(at: 1)) + " week "
    }

    /// "Morgen Sanne bellen en vrijdag om half vier overleg": the second day starts the next item, unless it only names another day ("maandag en woensdag sporten").
    private static func splitDays(_ text: String) -> String {
        let day = #"(?:(?:op |volgende week |komende |aanstaande |next |on )?(?:maandag|dinsdag|woensdag|donderdag|vrijdag|zaterdag|zondag|monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?:avond|middag|ochtend)?|morgen(?:avond|middag|ochtend)?|overmorgen|vandaag|vanavond|vanmiddag|tomorrow|today|tonight)"#
        guard let regex = RegexCache.shared(#",?\s+(?:en|and)\s+(?="# + day + #"\s+(?!en\b|and\b)(?:\S+\s+)*?\p{L}{3,})"#), let word = RegexCache.shared(#"\b"# + day + #"\b"#) else { return text }
        return text.components(separatedBy: "\n").map { line in
            var result = line
            for match in regex.matches(in: line, range: NSRange(line.startIndex..., in: line)).reversed() {
                guard let range = Range(match.range, in: line) else { continue }
                let before = String(line[..<range.lowerBound])
                let named = word.matches(in: before, range: NSRange(before.startIndex..., in: before))
                // Something has to be planned before it: a day and at least two other words, or no day at all.
                let others = before.split(separator: " ").count - named.reduce(0) { $0 + (before as NSString).substring(with: $1.range).split(separator: " ").count }
                guard others >= 2, !isOpening(line[..<range.lowerBound], inList: true) else { continue }
                // "Ik werk donderdag en vrijdag van 9 tot 5": the second day has nothing of its own.
                let isList = named.last.map { $0.range.location + $0.range.length == (before as NSString).length } ?? false
                if isList, !(SpokenDateReader(reference: .now).moments(in: String(line[range.upperBound...])).first.map { saysWhat($0.title) } ?? true) { continue }
                result.replaceSubrange(range, with: cut(line[..<range.lowerBound], line[range.upperBound...]))
            }
            return result
        }.joined(separator: "\n")
    }

    // MARK: One item

    /// One typed line, with where it should go: "gym Friday 9 till 11 in my personal calendar".
    func single(from text: String) -> PlannerDraft {
        var rest = SpokenRepeats.marked(SpokenAlerts.marked(Self.namedDays(text)))
        let alerts = SpokenAlerts.take(&rest), target = target(&rest)
        var draft = draft(from: rest)
        draft.alerts = alerts?.alerts
        if let target { apply(target, to: &draft) }
        draft.source = text
        return draft
    }

    /// The same, for who adds to a day of a list or timeline. That day counts when the words name a time but no day: "kapper om 16:00".
    func single(from text: String, on day: Date?) -> PlannerDraft {
        let now = single(from: text), calendar = Calendar.current
        guard let day, let start = now.start, now.hasTime, now.repeats == nil, !calendar.isDate(day, inSameDayAs: reference), !Self.namesDay(text) else { return now }
        // Read again as if that day begins, so that nothing has passed yet.
        var reader = self
        reader.reference = calendar.startOfDay(for: day)
        let there = reader.single(from: text)
        guard let moment = there.start, calendar.isDate(moment, inSameDayAs: day) else { return now }
        // "In an hour" is about now, and is another time there. Three o'clock can be read as 3:00 or 15:00.
        func minutes(_ date: Date) -> Int { calendar.component(.hour, from: date) * 60 + calendar.component(.minute, from: date) }
        return (minutes(moment) - minutes(start)) % 720 == 0 ? there : now
    }

    // Made once: a pattern that stands in a function is read again for every item and every word.
    nonisolated(unsafe) private static let loosePreposition = /[ ,]+(?:before|by|uiterlijk|voor|until|tot|on|op)$/.ignoresCase(), called = /^(?:called|named|titled|genaamd) (?=\S)/.ignoresCase()
    nonisolated(unsafe) private static let goingTo = /^(?:for |voor )?(?:that )?(?:i'm|i am|we're|we are) (?:going to|gonna)(?: the| a)? (?=\S)/.ignoresCase(), ikGa = /^(?:dat )?(?:ik|we|wij) (?:ga|gaan) (?=\S)/.ignoresCase()
    nonisolated(unsafe) private static let onlyWith = /^(Met|Bij|With) (?=\S)/, several = /all|alle|every|these|those|them|deze|ze|both/, toDo = /herinner m|vergeet niet|niet vergeten|denk eraan|remind me|remember to|don't forget|\b(?:task|to-?do|reminder|taak|herinnering)\b/, digital = /\d{1,2}[:.]\d{2}/, lateHour = /(?:^|\D)(?:1[3-9]|2[0-4])(?:\D|$)/
    nonisolated(unsafe) private static let datIk = /^dat (?:ik|we|wij) (.+) (?:ga|gaan|heb|hebben|moet|moeten)$/.ignoresCase(), naar = /^[Nn]aar (de|het) (?=\p{L})/, te = #/ te (?=\p{L}+$)/#

    /// What does not change while somebody goes on talking is read once.
    func draft(from text: String) -> PlannerDraft {
        var draft = Self.drafts(text, in: context) { readDraft(text) }
        draft.id = UUID()
        return draft
    }
    private func moments(in clause: String, _ dates: SpokenDateReader) -> [SpokenMoment] { Self.moments(clause, in: context) { dates.moments(in: clause) } }

    /// "Elke eerste maandag van de maand". This app has no such rule, and a guess would be on the wrong day.
    static func isOddRepeat(_ text: String) -> Bool { !SpokenRepeats.odd(in: text).isEmpty }

    private func readDraft(_ text: String) -> PlannerDraft {
        if Self.isOddRepeat(text) {
            var draft = PlannerDraft(), rest = " " + text.replacingOccurrences(of: "’", with: "'") + " "
            draft.source = rest.trimmingCharacters(in: .whitespacesAndNewlines)
            (draft.priority, draft.listName) = (priority(&rest), list(&rest))
            draft.title = SpokenDateReader(reference: reference).plainTitle(rest).capitalizedFirst
            return draft
        }
        var draft = PlannerDraft(), rest = " " + text.replacingOccurrences(of: "’", with: "'") + " "
        let often = SpokenRepeats.take(&rest)
        draft.source = rest.trimmingCharacters(in: .whitespacesAndNewlines)
        draft.priority = priority(&rest)
        draft.listName = list(&rest)
        draft.repeats = often?.rule ?? repeats(&rest)
        // "Repeat gym every week" is called "Gym".
        if often != nil { _ = take(#"^\s*(?:please )?(?:repeat|herhaal)(?: (?:the|de|het))? (?=\p{L})"#, &rest) }
        // What repeats can also start later today or tomorrow, so its time is read from midnight.
        let reader = SpokenDateReader(reference: draft.repeats == nil ? reference : Calendar.current.startOfDay(for: reference), joinsPeriods: draft.repeats == nil, splitsPeriods: false), length = duration(&rest)
        let found = reader.moments(in: rest)
        if let moment = found.first {
            rest = moment.title.isEmpty || found.count > 1 && !Self.saysWhat(moment.title) ? found.map(\.title).max { $0.count < $1.count } ?? "" : moment.title
            apply(moment, to: &draft)
        } else {
            if take(#"(?<!\p{L})(?:vandaag|today)(?!\p{L})"#, &rest) != nil { draft.start = Calendar.current.startOfDay(for: reference) }
            rest = reader.plainTitle(rest)
        }
        if let often { place(&draft, often) }
        if let rule = draft.repeats, draft.hasTime, let start = draft.start, start <= reference || rule.frequency == .weekdays && Calendar.current.isDateInWeekend(start) { shift(&draft, rule) }
        if let length, draft.hasTime, draft.end == nil { draft.minutes = length }
        // "Elke dag" without a day starts today, or tomorrow when the hour has passed.
        if draft.repeats != nil, draft.start == nil { draft.start = Calendar.current.startOfDay(for: firstDay(draft.repeats)) }
        // "Until ten o'clock in the evening": the time already says so.
        if draft.hasTime { _ = take(#"(?<!\p{L})(?:in the (?:morning|afternoon|evening)|at night|'s (?:ochtends|morgens|middags|avonds|nachts))(?!\p{L})"#, &rest) }
        let withPlace = rest
        draft.place = place(&rest).map { PlannerPlace(name: $0) }
        // "Write the report before Friday" is not called "Write the report before".
        // "That I'm going to gourmet with my family", "dat ik naar oma ga".
        let title = reader.plainTitle(rest).replacing(Self.loosePreposition, with: "").replacing(Self.called, with: "").replacing(Self.goingTo, with: "").replacing(Self.ikGa, with: "").replacing(Self.datIk) { String($0.1) }
        draft.title = title.count > 1 ? title.replacing(Self.naar, with: "").replacing(Self.te, with: " ").capitalizedFirst : reader.plainTitle(withPlace).capitalizedFirst
        // "Ik ben van 4 tot 8 januari in Londen" is called "Londen".
        if let place = draft.place, draft.title.isEmpty || draft.title.wholeMatch(of: Self.onlySomebody) != nil { draft.title = place.name }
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
        if let start = draft.start, draft.hasTime, (5...11).contains(Calendar.current.component(.hour, from: start)), !words.isDisjoint(with: ["eten", "uiteten", "diner", "borrel", "borrelen", "film", "bioscoop", "concert", "feest", "feestje", "avondeten", "dineren", "dinner", "drinks", "party", "movie"]),
           words.isDisjoint(with: ["ochtend", "ochtends", "morgens", "am", "morning", "vanochtend", "ontbijt", "breakfast"]), moment.phrase.firstMatch(of: Self.digital) == nil {
            draft.start = start.addingTimeInterval(43_200)
            draft.end = draft.end.map { $0.addingTimeInterval(43_200) }
        }
        // And getting up at six is in the morning.
        let calendar = Calendar.current
        if let start = draft.start, draft.hasTime, draft.end == nil, (13...18).contains(calendar.component(.hour, from: start)), !words.isDisjoint(with: ["opstaan", "wekker", "ontbijt", "ontbijten", "breakfast"]),
           words.isDisjoint(with: ["middag", "middags", "avond", "avonds", "vanmiddag", "vanavond", "vandaag", "pm", "afternoon", "evening", "tonight", "today"]), moment.phrase.firstMatch(of: Self.digital) == nil, moment.phrase.firstMatch(of: Self.lateHour) == nil,
           let early = calendar.date(bySettingHour: calendar.component(.hour, from: start) - 12, minute: calendar.component(.minute, from: start), second: 0, of: start) {
            draft.start = early > reference ? early : calendar.date(byAdding: .day, value: 1, to: early) ?? early
        }
    }

    /// Moves the start to a weekday or a day of the month that was named with the repeating.
    private func place(_ draft: inout PlannerDraft, _ often: SpokenRepeats.Found) {
        let calendar = Calendar.current, today = calendar.startOfDay(for: reference), clock = draft.start.map { calendar.dateComponents([.hour, .minute], from: $0) }
        func weekday(_ date: Date) -> Int { (calendar.component(.weekday, from: date) + 5) % 7 + 1 }
        func fits(_ date: Date) -> Bool { often.monthDay.map { calendar.component(.day, from: date) == $0 } ?? often.days.contains(weekday(date)) }
        guard !often.days.isEmpty || often.monthDay != nil else { return }
        draft.repeats?.days = often.days.count > 1 ? often.days : []
        let before = draft.start
        if let start = draft.start, fits(start), start > reference || !draft.hasTime { return }
        for offset in 0..<62 {
            guard let day = calendar.date(byAdding: .day, value: offset, to: today), fits(day) else { continue }
            let start = draft.hasTime ? calendar.date(bySettingHour: clock?.hour ?? 9, minute: clock?.minute ?? 0, second: 0, of: day) ?? day : day
            if draft.hasTime, start <= reference { continue }
            draft.end = draft.end.flatMap { end in before.map { start.addingTimeInterval(end.timeIntervalSince($0)) } }
            draft.start = start
            return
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

    /// Something with a time is an appointment, unless it is clearly something to do: "remind me", "call the bank at ten".
    static func kind(_ draft: PlannerDraft) -> PlannerItem.Kind {
        // A holiday or an internship: whole days, one after the other.
        if draft.start != nil, !draft.hasTime, draft.end != nil { return .event }
        guard draft.start != nil, draft.hasTime else { return .task }
        if draft.end != nil || draft.place != nil { return .event }
        let source = draft.source.lowercased(), words = Set((draft.title + " " + source).lowercased().split { !$0.isLetter && $0 != "'" }.map(String.init))
        if source.firstMatch(of: toDo) != nil { return .task }
        if !words.isDisjoint(with: meetings) { return .event }
        let title = draft.title.lowercased().split { !$0.isLetter && $0 != "'" }.map(String.init)
        // The verb is first in English and usually last in Dutch.
        return [title.first, title.last].compactMap { $0 }.contains(where: chores.contains) ? .task : .event
    }
    nonisolated(unsafe) private static let onlySomebody = /(?:ik ben|ben ik|we zijn|zijn we|i'm|i am|we're|we are)/.ignoresCase()
    static let chores: Set<String> = [
        "bellen", "bel", "terugbellen", "mailen", "mail", "appen", "app", "sturen", "stuur", "versturen", "terugsturen", "opsturen", "kopen", "koop", "halen", "ophalen", "betalen", "betaal", "inleveren", "afmaken", "schrijven", "regelen", "boeken", "reserveren", "opruimen", "schoonmaken",
        "stofzuigen", "wassen", "strijken", "afwassen", "buitenzetten", "vuilnis", "controleren", "checken", "nakijken", "invullen", "printen", "uploaden", "downloaden", "bestellen", "bedanken", "vragen", "opzeggen", "verlengen", "aanvragen", "opladen", "inpakken", "innemen", "nemen", "maken", "doen", "geven", "water",
        "call", "phone", "email", "e-mail", "text", "message", "send", "buy", "get", "pick", "pay", "submit", "hand", "finish", "write", "book", "order", "clean", "wash", "vacuum", "iron", "take", "check", "review", "fill", "print", "upload", "return", "reply", "ask", "renew", "cancel", "charge", "pack",
    ]
    static let meetings: Set<String> = [
        "afspraak", "overleg", "vergadering", "meeting", "gesprek", "bespreking", "college", "hoorcollege", "werkgroep", "les", "lunch", "lunchen", "diner", "borrel", "verjaardag", "feest", "feestje", "tandarts", "dokter", "huisarts", "kapper",
        "ziekenhuis", "fysio", "training", "wedstrijd", "concert", "film", "bioscoop", "vlucht", "trein", "tentamen", "examen", "stage", "dienst", "uiteten", "eten", "koffie", "sollicitatie", "sollicitatiegesprek", "presentatie", "workshop", "borrelen", "date",
        "uitje", "voorstelling", "appointment", "dentist", "doctor", "lecture", "class", "dinner", "drinks", "birthday", "party", "exam", "interview", "flight", "train", "presentation", "coffee", "seminar", "match", "game", "standup", "sync",
    ]

    // MARK: Parts of a sentence

    /// Removes the first match and returns its groups.
    private func take(_ pattern: String, _ text: inout String) -> [String]? {
        guard let regex = RegexCache.shared(pattern), let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)), let range = Range(match.range, in: text) else { return nil }
        let groups = (0..<match.numberOfRanges).map { Range(match.range(at: $0), in: text).map { String(text[$0]) } ?? "" }
        text.replaceSubrange(range, with: " ")
        return groups
    }

    func priority(_ text: inout String) -> PlannerPriority {
        if let found = take(#"(?<![\p{L}\d])!?p([1-4])(?![\p{L}\d])"#, &text) { return PlannerPriority(rawValue: Int(found[1]) ?? 4) ?? .none }
        if let found = take(#"(?<!\p{L})(?:met |with )?(?:prioriteit|priority) (1|2|3|4|een|één|twee|drie|vier|one|two|three|four)(?!\p{L})"#, &text) {
            return [["1", "een", "één", "one"], ["2", "twee", "two"], ["3", "drie", "three"]].firstIndex { $0.contains(found[1].lowercased()) }.flatMap { PlannerPriority(rawValue: $0 + 1) } ?? .none
        }
        if take(#"(?<!\p{L})(?:(?:met |with )?(?:hoge|hoogste|high|top) (?:prioriteit|priority)|(?:dit |dat |het |this |that |it )?(?:is |'s )?(?:heel |erg |zeer |very |really )?(?:belangrijk|dringend|urgent|important)|met spoed|asap|zo snel mogelijk)(?!\p{L})"#, &text) != nil { return .high }
        if take(#"(?<!\p{L})(?:(?:met |with )?(?:lage|low) (?:prioriteit|priority)|(?:geen haast|no rush))(?!\p{L})"#, &text) != nil { return .low }
        return .none
    }

    func list(_ text: inout String) -> String? {
        if let range = text.range(of: #"#[\p{L}\d_-]+"#, options: .regularExpression) {
            let name = text[range].dropFirst().lowercased()
            guard let match = lists.first(where: { $0.lowercased() == name }) ?? lists.first(where: { $0.lowercased().filter { !$0.isWhitespace }.hasPrefix(name) }) else { return nil }
            text.replaceSubrange(range, with: " ")
            return match
        }
        for name in lists.sorted(by: { $0.count > $1.count }) where name.count > 1 {
            let escaped = NSRegularExpression.escapedPattern(for: name)
            if take(#"(?<!\p{L})(?:zet (?:het |dat |dit )?|put (?:it |that )?)?(?:op|in|bij|aan|on|to)\s+(?:de |het |mijn |the |my )?(?:lijst(?:je)? |project |list )\#(escaped)(?!\p{L})|(?<!\p{L})(?:op|in|on|to|into|aan)\s+(?:de |het |mijn |the |my )?\#(escaped)[- ]?(?:lijst(?:je)?|list|project)(?: toe)?(?!\p{L})"#, &text) != nil { return name }
        }
        return nil
    }

    private static let counts = ["een": 1, "één": 1, "twee": 2, "drie": 3, "vier": 4, "vijf": 5, "zes": 6, "zeven": 7, "acht": 8, "tien": 10, "vijftien": 15, "twintig": 20, "dertig": 30, "vijfenveertig": 45, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "ten": 10, "fifteen": 15, "twenty": 20, "thirty": 30, "forty-five": 45, "one": 1, "a": 1, "an": 1, "other": 2, "andere": 2]
    private func number(_ text: String) -> Int? { Int(text) ?? Self.counts[text.lowercased()] }

    func repeats(_ text: inout String) -> PlannerRepeat? {
        if take(#"(?<!\p{L})(?:elke werkdag|iedere werkdag|op werkdagen|doordeweeks|every weekday|every workday|on weekdays)(?!\p{L})"#, &text) != nil { return .init(frequency: .weekdays) }
        // "Elke ochtend" keeps the part of the day.
        if let range = text.range(of: #"(?<!\p{L})(?:elke|iedere|every) (?=(?:ochtend|middag|avond|morning|afternoon|evening|night)(?!\p{L}))"#, options: [.regularExpression, .caseInsensitive]) {
            let isDutch = text[range].lowercased().first != "e" || text[range].lowercased().hasPrefix("el")
            text.replaceSubrange(range, with: isDutch ? " van" : " this ")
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
    func duration(_ text: inout String) -> Int? {
        let amount = #"(anderhalf|anderhalve|een half|half a|half an|an hour and a half|drie kwartier|een kwartier|[\d]+(?:[.,]5)?|[\p{L}-]+) ?(uur|uren|minuten|minuut|min|hours?|minutes?|mins?|u|h)?"#
        for pattern in [#"(?<!\p{L})(?:duurt|duurt ongeveer|gedurende|voor|for|lasts|takes|duur) (?:ongeveer |about )?"# + amount + #"(?: lang)?(?![\p{L}\d])"#, #"(?<![\p{L}])(?<!over )(?<!om )(?<!in )(?<!at )"# + amount + #" (?:lang|long)(?!\p{L})"#] {
            var copy = text
            guard let found = take(pattern, &copy) else { continue }
            let value = found[1].lowercased(), unit = found[2].lowercased(), isHours = unit.hasPrefix("u") || unit.hasPrefix("h")
            let minutes: Int? = switch value {
            case "drie kwartier": 45
            case "een kwartier": 15
            case "an hour and a half": 90
            case "anderhalf", "anderhalve": isHours ? 90 : nil
            case "een half", "half a", "half an": isHours ? 30 : nil
            default: if unit.isEmpty { nil } else if let half = Double(value.replacingOccurrences(of: ",", with: ".")) { Int(half * (isHours ? 60 : 1)) } else { number(value).map { $0 * (isHours ? 60 : 1) } }
            }
            if let minutes, (5...1440).contains(minutes) { text = copy; return minutes }
        }
        return nil
    }

    /// "bij de Coffee Company", "in lokaal 3.12", "op kantoor", "@ Station Zuid". A person ("bij Sanne") stays in the title.
    func place(_ text: inout String) -> String? {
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
    static func items(in text: String, lists: [String], calendars: [String] = []) async -> [PlannerDraft]? {
        let now = Date.now
        let body: JSONValue = [
            "text": .string(String(String.UnicodeScalarView(text.unicodeScalars.prefix(6000)))), "language": .string(AppLanguage.current.language.languageCode?.identifier == "nl" ? "nl" : "en"),
            "now": .string(now.formatted(.iso8601.year().month().day().timeZone(separator: .colon).time(includingFractionalSeconds: false))), "timezone": .string(TimeZone.current.identifier),
            "lists": JSONValue(Array(lists.prefix(50)).map { String($0.prefix(100)) }), "calendars": JSONValue(Array(calendars.prefix(50)).map { String($0.prefix(100)) }),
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
        draft.listName = draft.kind == .event ? value.calendar.stringOrNil : value.list.stringOrNil
        if let frequency = value.recurrence.frequency.stringOrNil.flatMap(PlannerRepeat.Frequency.init) { draft.repeats = .init(frequency: frequency, interval: max(1, value.recurrence.interval.intOrNil ?? 1)) }
        if draft.repeats != nil, draft.start == nil { draft.start = Calendar.current.startOfDay(for: .now) }
        draft.keepsOneDay()
        draft.notes = value.notes.string
        draft.source = value.source.stringOrNil ?? title
        return draft
    }
    private static func moment(_ day: Date, _ clock: String) -> Date? {
        let parts = clock.split(separator: ":").compactMap { Int($0) }
        return parts.count == 2 ? Calendar.current.date(bySettingHour: parts[0], minute: parts[1], second: 0, of: day) : nil
    }
}
