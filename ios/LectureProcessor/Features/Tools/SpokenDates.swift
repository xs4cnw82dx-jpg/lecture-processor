import Foundation

/// A moment that someone mentions in a transcript, such as "vrijdag om half vier".
nonisolated struct SpokenMoment: Identifiable, Codable, Hashable, Sendable {
    var start: Date
    var end: Date?
    /// False when only a day was mentioned.
    var hasTime: Bool
    /// "Friday afternoon": the hour is a guess.
    var isApproximate = false
    /// "Every Monday".
    var isWeekly = false
    /// What was said about the time.
    var phrase: String
    /// The rest of the sentence.
    var title: String
    var id: String { "\(Int(start.timeIntervalSince1970))-\(title)" }
}

/// Reads dates and times from Dutch and English speech. The system's detector misses much of what
/// people say ("half vier", "over drie dagen") and counts from today instead of from the recording.
nonisolated struct SpokenDateReader {
    /// When the words were spoken.
    var reference: Date
    var calendar = Calendar.current
    /// Reads "4 tot 8 januari" as one period. Something that repeats has no length of days.
    var joinsPeriods = true
    /// Gives each day of a short period its own time: "cursus van maandag tot woensdag van 9 tot 5". Otherwise the hours stay in the title.
    var splitsPeriods = true

    // MARK: Words

    private struct Token { var text: String; var range: NSRange; var isBreak: Bool }
    private enum DayPart { case morning, afternoon, evening, night }
    private struct Day { var date: Date; var part: DayPart?; var from: Int; var to: Int; var isToday = false; var exact: Date?; var isWeekly = false; /** The last day of something that goes on for days. */ var last: Date? }
    private struct Clock { var hour: Int; var minute: Int; var isFixed: Bool; var part: DayPart?; var from: Int; var to: Int; var endHour: Int?; var endMinute = 0; var endFixed = false; var needsDay = false }

    private static let numbers: [String: Int] = {
        let dutch = ["nul", "een", "twee", "drie", "vier", "vijf", "zes", "zeven", "acht", "negen", "tien", "elf", "twaalf", "dertien", "veertien", "vijftien", "zestien", "zeventien", "achttien", "negentien", "twintig", "eenentwintig", "tweeëntwintig", "drieëntwintig", "vierentwintig"]
        let english = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"]
        var result = ["één": 1, "a": 1, "an": 1, "dertig": 30, "thirty": 30, "vijfenveertig": 45, "vijfentwintig": 25]
        for (index, word) in dutch.enumerated() { result[word] = index }
        for (index, word) in english.enumerated() { result[word] = index }
        return result
    }()
    /// Calendar numbering: Sunday is 1.
    static let weekdays = ["zondag": 1, "maandag": 2, "dinsdag": 3, "woensdag": 4, "donderdag": 5, "vrijdag": 6, "zaterdag": 7,
                                   "sunday": 1, "monday": 2, "tuesday": 3, "wednesday": 4, "thursday": 5, "friday": 6, "saturday": 7]
    /// As people type them: "vr 14:00 tandarts". Many are words of their own too, so they only count where a day fits; see `short`.
    static let shortDays = ["zo": 1, "ma": 2, "di": 3, "wo": 4, "do": 5, "vr": 6, "za": 7, "sun": 1, "mon": 2, "tue": 3, "tues": 3, "wed": 4, "thu": 5, "thurs": 5, "fri": 6, "sat": 7]
    /// These mean nothing else.
    private static let clearDays: Set<String> = ["di", "wo", "vr", "za", "tue", "tues", "thu", "thurs", "fri"]
    private static let months: [String: Int] = {
        let names = [["januari", "january", "jan"], ["februari", "february", "feb"], ["maart", "march", "mrt"], ["april", "apr"], ["mei", "may"], ["juni", "june", "jun"], ["juli", "july", "jul"],
                     ["augustus", "august", "aug"], ["september", "sept", "sep"], ["oktober", "october", "okt", "oct"], ["november", "nov"], ["december", "dec"]]
        var result: [String: Int] = [:]
        for (index, words) in names.enumerated() { for word in words { result[word] = index + 1 } }
        return result
    }()
    private static let dutchUnits: [String: Calendar.Component] = ["dag": .day, "dagen": .day, "week": .weekOfYear, "weken": .weekOfYear, "maand": .month, "maanden": .month, "uur": .hour, "uren": .hour, "minuut": .minute, "minuten": .minute]
    private static let englishUnits: [String: Calendar.Component] = ["day": .day, "days": .day, "week": .weekOfYear, "weeks": .weekOfYear, "month": .month, "months": .month, "hour": .hour, "hours": .hour, "minute": .minute, "minutes": .minute]
    private static let parts: [String: DayPart] = ["ochtend": .morning, "morgen": .morning, "voormiddag": .morning, "middag": .afternoon, "namiddag": .afternoon, "avond": .evening, "nacht": .night,
                                                   "ochtends": .morning, "morgens": .morning, "middags": .afternoon, "avonds": .evening, "nachts": .night,
                                                   "morning": .morning, "afternoon": .afternoon, "evening": .evening, "night": .evening]
    /// After one of these a number is an amount.
    private static let counted: Set<String> = Set(dutchUnits.keys).union(englishUnits.keys).union(months.keys).union(["procent", "percent", "euro", "euros", "keer", "times", "mensen", "people", "kilometer", "kilometers", "km", "meter", "meters", "graden", "degrees", "herhalingen", "reps", "sets", "jaar", "years", "out"])
    private static let before: Set<String> = ["om", "rond", "tegen", "vanaf", "at", "around", "by", "from", "van", "omstreeks", "tussen", "between"]
    private static let until: Set<String> = ["tot", "until", "till", "til", "to", "through"]
    private static let past: Set<String> = ["gisteren", "eergisteren", "gisteravond", "gistermiddag", "gisterochtend", "yesterday", "geleden", "ago"]
    private static let last: Set<String> = ["vorige", "afgelopen", "last"]
    /// Parts of a book or a task: "hoofdstuk 4 tot 6" are no hours.
    private static let pieces: Set<String> = ["hoofdstuk", "hoofdstukken", "paragraaf", "paragrafen", "pagina", "pagina's", "bladzijde", "bladzijden", "bladzijdes", "vraag", "vragen", "opdracht", "opdrachten", "opgave", "opgaven", "opgaves", "oefening", "oefeningen", "stap", "stappen", "dia", "dia's", "slide", "slides",
                                              "chapter", "chapters", "paragraph", "paragraphs", "page", "pages", "question", "questions", "assignment", "assignments", "exercise", "exercises", "problem", "problems", "step", "steps", "section", "sections"]
    private static let halves: Set<String> = ["am", "pm", "a.m", "p.m", "a.m.", "p.m."]

    // Made once. A pattern that stands in a function is read again for every word.
    nonisolated(unsafe) private static let hoursWithDash = /(\d{1,2})-(\d{1,2})/, hoursWithU = /(\d{1,2})u(\d{2})?/.ignoresCase(), firstWord = /\s*(\p{L}+)/, hourWord = /\s*(?:uur|u\b|am\b|pm\b|a\.m|p\.m|o'clock)/
    nonisolated(unsafe) private static let dayOfMonth = /(\d{1,2})(?:ste|de|e|st|nd|rd|th)?/, yearFirst = /(\d{4})-(\d{1,2})-(\d{1,2})/, dayFirst = /(\d{1,2})[-\/](\d{1,2})(?:[-\/](\d{2,4}))?/
    nonisolated(unsafe) private static let digitalTime = /(\d{1,2})([:.])(\d{2})/, halfOfDay = /([ap])\.?m\.?/

    // MARK: Reading

    func moments(in text: String) -> [SpokenMoment] {
        let source = text as NSString
        var result: [SpokenMoment] = [], openDay: (day: Day, index: Int)?
        for sentence in sentences(source) {
            guard !sentence.contains(where: { Self.past.contains($0.text) }) else { openDay = nil; continue }
            var days = days(in: sentence)
            let periods = joinsPeriods ? joined(days, in: sentence) : nil
            var clocks = clocks(in: sentence, days: periods ?? days)
            if let periods {
                days = periods
                clocks.removeAll { clock in periods.contains { $0.last != nil && $0.from < clock.to && clock.from < $0.to } }
                // For more than a week the hours stay in the title too: "stage van 1 februari tot 30 juni 9-17". And who goes on a holiday at nine leaves once.
                let isAway = sentence.contains { Self.away.contains($0.text) || $0.text.hasSuffix("vakantie") }
                clocks.removeAll { clock in nearest(days, clock).map { dates($0).count > (splitsPeriods && !isAway ? 7 : 1) } == true }
            }
            days.removeAll { day in clocks.contains { $0.from <= day.from && $0.to >= day.to } }
            clocks.removeAll { clock in days.contains { $0.exact != nil && $0.from <= clock.from && clock.to <= $0.to } }
            clocks.removeAll { $0.needsDay && days.isEmpty }

            // "Friday I have the dentist. I must be there at three."
            if days.isEmpty, let clock = clocks.first, let open = openDay, result.indices.contains(open.index), let start = date(open.day, clock) {
                result[open.index].start = start
                result[open.index].end = end(open.day, clock, start)
                result[open.index].hasTime = true
                result[open.index].isApproximate = false
                result[open.index].phrase += ", " + phrase([(clock.from, clock.to)], sentence, source)
                openDay = nil
                continue
            }
            openDay = nil

            let spans = (days.map { ($0.from, $0.to) } + clocks.map { ($0.from, $0.to) }).sorted { $0.0 < $1.0 }
            var positions: [(index: Int, from: Int, to: Int)] = []
            func add(_ start: Date, end: Date? = nil, hasTime: Bool, isApproximate: Bool = false, isWeekly: Bool = false, _ used: [(Int, Int)]) {
                guard start > reference || (end ?? .distantPast) > reference || (!hasTime && (end ?? start) >= calendar.startOfDay(for: reference)) else { return }
                result.append(SpokenMoment(start: start, end: end, hasTime: hasTime, isApproximate: isApproximate, isWeekly: isWeekly, phrase: phrase(used, sentence, source), title: ""))
                // A day that belongs to more times counts for the first one only.
                let own = used.filter { span in !positions.contains { $0.to >= span.1 } }
                positions.append((result.count - 1, own.map(\.0).min() ?? 0, own.map(\.1).max() ?? 0))
            }
            for day in days where day.last != nil && !clocks.contains(where: { nearest(days, $0)?.from == day.from }) { add(day.date, end: day.last, hasTime: false, [(day.from, day.to)]) }
            func addDay(_ day: Day) {
                if let part = day.part {
                    let hour = part == .morning ? 9 : part == .afternoon ? 14 : 19
                    if let start = calendar.date(bySettingHour: hour, minute: 0, second: 0, of: day.date) { add(start, hasTime: true, isApproximate: true, isWeekly: day.isWeekly, [(day.from, day.to)]) }
                } else { add(day.date, hasTime: false, isWeekly: day.isWeekly, [(day.from, day.to)]) }
            }
            if clocks.isEmpty {
                for day in days where day.last == nil {
                    if let exact = day.exact { add(exact, hasTime: true, [(day.from, day.to)]); continue }
                    if sentence[day.from].text == "vannacht" || day.part == nil && day.isToday { continue }
                    addDay(day)
                    openDay = (day, result.count - 1)
                }
            }
            /// Days that got a time.
            var timed: Set<Int> = []
            var more: [(start: Date, end: Date?, day: Day, of: Int, isBefore: Bool)] = []
            for clock in clocks {
                let day = nearest(days, clock)
                if let day { timed.insert(day.from) }
                if let day, day.last != nil {
                    // "Van maandag tot woensdag van 9 tot 5": every day has its own.
                    let all = dates(day).compactMap { date in self.date(Day(date: date, part: day.part, from: day.from, to: day.to), clock).map { (day: date, start: $0) } }.filter { $0.start > reference }
                    guard let first = all.first else { continue }
                    func ending(_ one: (day: Date, start: Date)) -> Date? { end(Day(date: one.day, from: 0, to: 0), clock, one.start) }
                    add(first.start, end: ending(first), hasTime: true, [(day.from, day.to), (clock.from, clock.to)].sorted { $0.0 < $1.0 })
                    for one in all.dropFirst() { more.append((one.start, ending(one), day, result.count - 1, false)) }
                } else if let day {
                    if let start = date(day, clock) { add(start, end: end(day, clock, start), hasTime: true, isWeekly: day.isWeekly, [(day.from, day.to), (clock.from, clock.to)].sorted { $0.0 < $1.0 }) }
                    // "Monday, Wednesday and Friday at 7".
                    for other in days where other.exact == nil && other.last == nil && other.from != day.from && isListed(other, day, days, sentence) && !clocks.contains(where: { distance(other, $0) < distance(other, clock) }) { timed.insert(other.from); if let start = date(other, clock) { more.append((start, end(other, clock, start), other, result.count - 1, other.from < day.from)) } }
                } else {
                    let today = Day(date: calendar.startOfDay(for: reference), from: clock.from, to: clock.to, isToday: true)
                    guard var start = date(today, clock) else { continue }
                    if start <= reference, (end(today, clock, start) ?? .distantPast) <= reference { start = calendar.date(byAdding: .day, value: 1, to: start) ?? start }
                    add(start, end: end(Day(date: calendar.startOfDay(for: start), from: 0, to: 0), clock, start), hasTime: true, [(clock.from, clock.to)])
                }
            }
            // "Maandag gym en woensdag om 8 uur hardlopen": the time is only about one of the two.
            let known = result.count
            if !clocks.isEmpty, periods == nil, more.isEmpty {
                // Right after "and": not "melk en brood kopen voor zaterdag om 8 uur".
                func begins(_ day: Day) -> Bool { let before = ["op", "on"].contains(word(sentence, day.from - 1)) ? 2 : 1; return ["en", "and", "dan", "then", "daarna"].contains(word(sentence, day.from - before)) }
                for day in days where day.exact == nil && !day.isWeekly && !timed.contains(day.from) && days.contains(where: { timed.contains($0.from) && begins($0.from > day.from ? $0 : day) }) { addDay(day) }
            }
            if periods != nil || result.count > known { positions.sort { $0.from < $1.from } }
            // Two appointments in one sentence each get their own part of it.
            func divide() {
                for (number, position) in positions.enumerated() {
                    let first = number == 0 ? 0 : border(sentence, after: positions[number - 1].to, before: position.from)
                    let last = number == positions.count - 1 ? sentence.count : border(sentence, after: position.to, before: positions[number + 1].from)
                    guard first < last else { continue }
                    let inside = spans.filter { $0.0 >= first && $0.1 <= last }.map { ($0.0 - first, $0.1 - first) }
                    result[position.index].title = title(Array(sentence[first..<last]), without: inside, source)
                }
            }
            divide()
            if result.count > known {
                // Without words of its own, that day only says more about the same thing.
                if positions.contains(where: { !result[$0.index].title.contains(where: \.isLetter) }) {
                    result.removeSubrange(known...)
                    positions.removeAll { $0.index >= known }
                    divide()
                } else {
                    let own = positions.map(\.index), moments = own.map { result[$0] }
                    for (place, moment) in zip(own.sorted(), moments) { result[place] = moment }
                }
            }
            for item in more.reversed() where item.start > reference && result.indices.contains(item.of) {
                result.insert(SpokenMoment(start: item.start, end: item.end, hasTime: true, isWeekly: item.day.isWeekly, phrase: phrase([(item.day.from, item.day.to)], sentence, source), title: result[item.of].title), at: item.isBefore ? item.of : item.of + 1)
            }
        }
        var seen: Set<DateInterval> = []
        return Array(result.filter { seen.insert(DateInterval(start: $0.start, end: $0.hasTime ? $0.start : max($0.start, $0.end ?? $0.start))).inserted }.prefix(8))
    }

    private func border(_ tokens: [Token], after start: Int, before end: Int) -> Int {
        guard start < end else { return end }
        return (start..<end).last { ["en", "and", "dan", "then", "daarna"].contains(tokens[$0].text) } ?? end
    }

    /// Whether only "and" and other days stand between two days.
    private func isListed(_ one: Day, _ two: Day, _ days: [Day], _ tokens: [Token]) -> Bool {
        let (first, last) = one.from < two.from ? (one, two) : (two, one)
        // "Tuesday in a week" is one day.
        guard !["over", "in"].contains(tokens[one.from].text), !["over", "in"].contains(tokens[two.from].text) else { return false }
        return (first.to..<max(first.to, last.from)).allSatisfy { index in ["en", "and", "op", "on"].contains(tokens[index].text) || days.contains { $0.from <= index && index < $0.to } }
    }
    /// The nearest day in the sentence belongs to a time.
    private func nearest(_ days: [Day], _ clock: Clock) -> Day? { days.filter { $0.exact == nil }.min { distance($0, clock) < distance($1, clock) } }
    /// Every day of a period, or the day itself.
    private func dates(_ day: Day) -> [Date] {
        (0...min(366, day.last.flatMap { calendar.dateComponents([.day], from: day.date, to: $0).day } ?? 0)).compactMap { calendar.date(byAdding: .day, value: $0, to: day.date) }
    }
    private func distance(_ day: Day, _ clock: Clock) -> Int { day.to <= clock.from ? clock.from - day.to : max(0, day.from - clock.to) }

    private func sentences(_ text: NSString) -> [[Token]] {
        let pattern = #"\d{1,2}u(?:\d{2})?(?![\p{L}\d])|\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[-/]\d{1,2}(?:[-/]\d{2,4})?(?!\d)|\d{1,2}[:.]\d{2}(?!\d)|\d+(?:ste|de|e|st|nd|rd|th)?(?=[^\p{L}\d]|$|[ap]\.?m)|[ap]\.m\.?|[\p{L}]+(?:['’][\p{L}]+)*|['’]s|[.!?;\n]"#
        guard let regex = RegexCache.shared(pattern) else { return [] }
        var result: [[Token]] = [[]]
        for match in regex.matches(in: text as String, range: NSRange(location: 0, length: text.length)) {
            var word = Self.plainDigits(text.substring(with: match.range).lowercased().replacingOccurrences(of: "’", with: "'"))
            // "hoofdstuk 4-6" is not the fourth of June.
            if word.contains("-"), let before = result.last?.last?.text, Self.pieces.contains(before) { word = word.replacingOccurrences(of: "-", with: "–") }
            // "18u", "9u-11u", "14u30".
            if let hour = word.wholeMatch(of: Self.hoursWithU) {
                let length = hour.1.count
                if let last = result.last?.last, last.text == "uur" {
                    let end = last.range.location + last.range.length, gap = text.substring(with: NSRange(location: end, length: max(0, match.range.location - end))).trimmingCharacters(in: .whitespaces)
                    if ["-", "–", "—"].contains(gap) { result[result.count - 1].append(Token(text: "tot", range: NSRange(location: end, length: match.range.location - end), isBreak: false)) }
                }
                if let minutes = hour.2 { result[result.count - 1].append(Token(text: "\(hour.1):\(minutes)", range: match.range, isBreak: false)) } else {
                    result[result.count - 1] += [Token(text: String(hour.1), range: NSRange(location: match.range.location, length: length), isBreak: false), Token(text: "uur", range: NSRange(location: match.range.location + length, length: 1), isBreak: false)]
                }
                continue
            }
            // "9-11", "9:00–11:00": a range, not the ninth of November.
            if word.contains("-"), let hours = word.wholeMatch(of: Self.hoursWithDash), let from = Int(hours.1), let to = Int(hours.2), from < to, to <= 24, Self.isRange(before: result.last?.last?.text, after: text.substring(from: match.range.location + match.range.length)) {
                let middle = NSRange(location: match.range.location, length: hours.1.count), rest = NSRange(location: match.range.location + hours.1.count + 1, length: hours.2.count)
                if result.last?.last.map({ Self.before.contains($0.text) || Self.months[$0.text] != nil }) != true { result[result.count - 1].append(Token(text: "van", range: NSRange(location: middle.location, length: 0), isBreak: false)) }
                result[result.count - 1] += [Token(text: String(hours.1), range: middle, isBreak: false), Token(text: "tot", range: NSRange(location: rest.location - 1, length: 1), isBreak: false), Token(text: String(hours.2), range: rest, isBreak: false)]
                continue
            }
            // "9 - 11", "12 maart - 15 maart", "maandag - vrijdag".
            func isDay(_ text: String) -> Bool { Self.months[text] != nil || Self.weekdays[text] != nil }
            func isBeforeMonth() -> Bool { text.substring(from: match.range.location + match.range.length).lowercased().prefixMatch(of: Self.firstWord).map { Self.months[String($0.1)] != nil } ?? false }
            // "9am-11am" has a word between the two numbers.
            if let last = result.last?.last, case let isAfterNumber = last.text.first?.isNumber == true || Self.halves.contains(last.text) && word.first?.isNumber == true, word.first?.isNumber == true ? isAfterNumber || Self.months[last.text] != nil && isBeforeMonth() : isDay(word) && (isAfterNumber || isDay(last.text)) {
                let end = last.range.location + last.range.length, gap = text.substring(with: NSRange(location: end, length: max(0, match.range.location - end))).trimmingCharacters(in: .whitespaces)
                if ["-", "–", "—"].contains(gap) { result[result.count - 1].append(Token(text: "tot", range: NSRange(location: end, length: match.range.location - end), isBreak: false)) }
            }
            if word.count == 1, ".!?;\n".contains(word) { if result.last?.isEmpty == false { result.append([]) } } else {
                result[result.count - 1].append(Token(text: word, range: match.range, isBreak: false))
            }
        }
        return result.filter { !$0.isEmpty }
    }

    /// Whether two numbers with a dash are hours: "from 9-11", "9-11 uur", "9-11 am".
    private static func isRange(before word: String?, after rest: String) -> Bool {
        if let word, ["van", "from", "tussen", "between", "om", "at", "rond"].contains(word) { return true }
        if rest.prefixMatch(of: hourWord) != nil { return true }
        // Or days: "4-8 januari".
        if let word = rest.prefixMatch(of: firstWord), months[word.1.lowercased()] != nil { return true }
        // After a day a second date makes no sense: "tomorrow 9-11".
        // "January 4-8" are days.
        return word.map { ["morgen", "overmorgen", "vandaag", "tomorrow", "today", "tonight", "vanavond", "vanmiddag"].contains($0) || weekdays[$0] != nil || shortDays[$0] != nil || months[$0] != nil } ?? false
    }
    /// Digits of another script, such as "١٠:٣٠", as 0 to 9.
    private static func plainDigits(_ word: String) -> String {
        guard word.unicodeScalars.contains(where: { !$0.isASCII && $0.properties.numericType == .decimal }) else { return word }
        return String(word.map { letter in letter.unicodeScalars.first?.properties.numericType == .decimal ? letter.wholeNumberValue.map { Character(String($0)) } ?? letter : letter })
    }

    // MARK: Days

    private func days(in tokens: [Token]) -> [Day] {
        var result: [Day] = [], index = 0
        while index < tokens.count {
            if let day = day(tokens, index) { result.append(day); index = max(day.to, index + 1) } else { index += 1 }
        }
        return sameWeek(result, in: tokens)
    }
    /// "Volgende week dinsdag en donderdag": the week goes on for the later days behind it, and for the ones listed before it ("donderdag en vrijdag volgende week").
    private func sameWeek(_ days: [Day], in tokens: [Token]) -> [Day] {
        func weekday(_ day: Day) -> Int? { calendar.component(.weekday, from: day.date) }
        let next = days.indices.filter { index in
            let words = tokens[days[index].from..<min(days[index].to, tokens.count)].map(\.text)
            return words.contains { ["volgende", "next"].contains($0) } && words.contains { self.weekday($0) != nil } && days[index].date == inNextWeek(calendar.component(.weekday, from: days[index].date))
        }
        guard !next.isEmpty else { return days }
        var result = days
        for index in days.indices where !next.contains(index) {
            let day = days[index]
            // Only a weekday of its own: not "vrijdag 15 januari" or "deze vrijdag".
            guard day.exact == nil, !day.isWeekly, self.weekday(tokens[day.from].text) != nil, !tokens[day.from..<min(day.to, tokens.count)].contains(where: { $0.text.first?.isNumber == true || ["over", "in"].contains($0.text) }) else { continue }
            let date = inNextWeek(calendar.component(.weekday, from: day.date))
            if let before = next.last(where: { $0 < index }) { if date > days[before].date { result[index].date = date } } else if let after = next.first(where: { $0 > index }), date < days[after].date, isListed(day, days[after], days, tokens) { result[index].date = date }
        }
        return result
    }

    // MARK: Periods

    /// The days with every "van 4 tot 8 januari", "from Monday until Friday" or "January 4 to 8" as one. The last day counts
    /// too, as people mean it. Nil when there is no such period.
    private func joined(_ days: [Day], in tokens: [Token]) -> [Day]? {
        // "Van vrijdagmiddag tot zondagavond" are three whole days.
        let whole = days.filter { $0.exact == nil && !$0.isWeekly }
        var result = days, isFound = false
        /// Whether another week is possible: a weekday without a date.
        func moves(_ day: Day) -> Bool { !namesMonth(day, tokens) && tokens[day.from..<min(day.to, tokens.count)].contains { Self.weekdays[$0.text] != nil } }
        func join(_ first: Date?, _ last: Date?, _ from: Int, _ to: Int, firstMoves: Bool = false, lastMoves: Bool = false) {
            guard let first, let last, let (first, last) = inOrder(first, last, firstMoves: firstMoves, lastMoves: lastMoves) else { return }
            let start = ["de", "the"].contains(word(tokens, from - 1)) ? from - 1 : from
            let from = ["van", "from", "vanaf"].contains(word(tokens, start - 1)) ? start - 1 : from
            result.removeAll { $0.from < to && from < $0.to }
            result.append(Day(date: first, from: from, to: to, last: last))
            isFound = true
        }
        for last in whole {
            guard let end = joint(tokens, endingAt: ["de", "the"].contains(word(tokens, last.from - 1)) ? last.from - 1 : last.from), end > 0 else { continue }
            if let first = whole.first(where: { $0.to == end }) { join(first.date, last.date, first.from, last.to, firstMoves: moves(first), lastMoves: moves(last)) } else if let number = dayNumber(word(tokens, end - 1)), !Self.numbered.contains(word(tokens, end - 2)), namesMonth(last, tokens) || isOrdinal(word(tokens, end - 1)) && isOrdinal(word(tokens, last.to - 1)) {
                // "28 tot 3 januari" begins in the month before. "Maandag 4 tot vrijdag 8 januari" names the weekday too.
                let isBefore = number > calendar.component(.day, from: last.date), weekday = whole.first { $0.to == end - 1 }
                join(day(number, inMonthOf: last.date, adding: isBefore ? -1 : 0), last.date, weekday?.from ?? end - 1, last.to)
            }
        }
        // English can name the month first: "January 4 to 8".
        for first in whole where Self.months[tokens[first.from].text] != nil && !result.contains(where: { $0.last != nil && $0.from <= first.from && first.from < $0.to }) {
            guard var next = joint(tokens, startingAt: first.to) else { continue }
            if word(tokens, next) == "the" { next += 1 }
            guard let number = ordinal(word(tokens, next)), !Self.units.contains(word(tokens, next + 1)) else { continue }
            // "Party January 8 until 2" ends at two o'clock. Only near the end of a month a lower number is in the next one.
            let start = calendar.component(.day, from: first.date), isHour = ["until", "till", "til"].contains(word(tokens, first.to)) && word(tokens, first.from - 1) != "from" && Int(word(tokens, next)) != nil && number <= 12
            guard !isHour, number > start || start > 20 && number < 15 else { continue }
            join(first.date, day(number, inMonthOf: first.date, adding: number < start ? 1 : 0), first.from, next + 1)
        }
        return isFound ? result.sorted { $0.from < $1.from } : nil
    }
    private func namesMonth(_ day: Day, _ tokens: [Token]) -> Bool {
        tokens[day.from..<min(day.to, tokens.count)].contains { Self.months[$0.text] != nil || $0.text.contains { "-/".contains($0) } }
    }
    /// "De 4e tot de 8e", without a month.
    private func isOrdinal(_ text: String) -> Bool { ordinal(text) != nil && Int(text) == nil }
    private func dayNumber(_ text: String) -> Int? { ordinal(text) ?? Self.numbers[text].flatMap { text.count > 2 && (1...31).contains($0) ? $0 : nil } }
    private func day(_ number: Int, inMonthOf date: Date, adding months: Int) -> Date? {
        guard let first = calendar.dateInterval(of: .month, for: date)?.start, let month = calendar.date(byAdding: .month, value: months, to: first), let found = calendar.date(byAdding: .day, value: number - 1, to: month) else { return nil }
        return calendar.isDate(found, equalTo: month, toGranularity: .month) ? found : nil
    }
    /// The nearest period with these two ends. "Van maandag tot vrijdag", said on a Thursday, ends a week later, and "van 28 december tot 3 januari" can have begun.
    private func inOrder(_ first: Date, _ last: Date, firstMoves: Bool, lastMoves: Bool) -> (Date, Date)? {
        var first = first, last = last
        if last <= first {
            let days = calendar.dateComponents([.day], from: last, to: first).day ?? 0, weeks = (days / 7 + 1) * 7
            // "8 januari - vrijdag" only says which day that is.
            if lastMoves, !firstMoves, days % 7 == 0 { return nil }
            let earlier = calendar.date(byAdding: .year, value: -1, to: first) ?? first
            // "Van 28 december tot vrijdag", said on the 30th: it has begun already.
            let hasBegun = !firstMoves && earlier < last && (calendar.dateComponents([.day], from: earlier, to: last).day ?? 0) < 60
            if hasBegun || !lastMoves && !firstMoves && last < first { first = earlier } else if lastMoves { last = calendar.date(byAdding: .day, value: weeks, to: last) ?? last } else if firstMoves { first = calendar.date(byAdding: .day, value: -weeks, to: first) ?? first }
        }
        func length() -> Int { calendar.dateComponents([.day], from: first, to: last).day ?? 0 }
        // "Van 1 februari tot 30 juni 2029": the year counts for both.
        while !firstMoves, length() > 366, let next = calendar.date(byAdding: .year, value: 1, to: first), next < last { first = next }
        return (1...366).contains(length()) ? (first, last) : nil
    }
    /// "January 4 to 8 pm", "March 4 to 8 km": the second number is no day.
    private static let units: Set<String> = ["uur", "am", "pm", "a.m", "p.m", "a.m.", "p.m.", "o'clock", "hours", "minutes", "min", "km", "k", "miles", "kg", "reps", "sets", "times", "people", "persons", "guests", "pages", "euro", "euros", "dollars", "percent", "mensen", "personen"]
    private static let away: Set<String> = ["holiday", "holidays", "vacation", "trip", "weekend", "weekendje", "reis", "citytrip", "festival", "kamp", "camp", "camping", "vrij", "off", "logeren", "weg", "away"]
    /// "Opdracht 3 - 12 januari": the first number belongs to the word before it.
    private static let numbered: Set<String> = ["opdracht", "hoofdstuk", "les", "blok", "week", "module", "kamer", "lokaal", "zaal", "deel", "taak", "paragraaf", "pagina", "bladzijde", "vraag", "college", "hoorcollege", "werkgroep", "toets", "oefening", "stap", "ronde", "fase", "groep", "team", "jaar", "nummer", "nr", "versie", "sessie",
                                                "chapter", "lesson", "assignment", "block", "room", "part", "task", "paragraph", "page", "question", "lecture", "seminar", "quiz", "test", "exercise", "step", "round", "phase", "group", "year", "number", "no", "version", "session", "section", "problem", "lab", "unit", "sprint"]
    private static let englishJoints: Set<String> = ["to", "till", "til", "until", "through", "thru"]
    private static let joints = [["up", "to", "and", "including"], ["to", "and", "including"], ["until", "and", "including"], ["tot", "en", "met"], ["up", "to"], ["t", "m"], ["tot"], ["until"], ["till"], ["til"], ["through"], ["thru"], ["to"]]
    /// Where "tot", "t/m" or "until" begins that stands right before this word.
    private func joint(_ tokens: [Token], endingAt index: Int) -> Int? {
        Self.joints.first { words in words.indices.allSatisfy { word(tokens, index - words.count + $0) == words[$0] } }.map { index - $0.count }
    }
    /// The word after it.
    private func joint(_ tokens: [Token], startingAt index: Int) -> Int? {
        Self.joints.first { words in words.indices.allSatisfy { word(tokens, index + $0) == words[$0] } }.map { index + $0.count }
    }

    private func word(_ tokens: [Token], _ index: Int) -> String { tokens.indices.contains(index) ? tokens[index].text : "" }
    private func number(_ text: String) -> Int? { Int(text) ?? Self.numbers[text] }
    private func ordinal(_ text: String) -> Int? {
        guard text.first?.isNumber == true, let match = text.wholeMatch(of: Self.dayOfMonth), let value = Int(match.1), (1...31).contains(value) else { return nil }
        return value
    }
    private var today: Date { calendar.startOfDay(for: reference) }
    private func adding(_ days: Int) -> Date { calendar.date(byAdding: .day, value: days, to: today) ?? today }

    /// A part of the day right after a date: "morgen middag", "Friday in the afternoon".
    private func part(_ tokens: [Token], _ index: Int) -> (DayPart, Int)? {
        var next = index
        if word(tokens, next) == "in", ["de", "the"].contains(word(tokens, next + 1)) { next += 2 } else if word(tokens, next) == "'s" { next += 1 }
        let text = word(tokens, next)
        if let part = Self.parts[text], !(text == "morgen" && next == index) { return (part, next + 1) }
        return nil
    }

    /// The same in front of a time: "'s ochtends om 5 uur", "in the morning at 5".
    private func partBefore(_ tokens: [Token], _ index: Int) -> (DayPart, Int)? {
        guard let part = Self.parts[word(tokens, index - 1)] else { return nil }
        if word(tokens, index - 2) == "'s" { return (part, index - 2) }
        return ["the", "de"].contains(word(tokens, index - 2)) && word(tokens, index - 3) == "in" ? (part, index - 3) : nil
    }

    private func day(_ tokens: [Token], _ index: Int) -> Day? {
        let text = tokens[index].text, previous = word(tokens, index - 1)
        func make(_ date: Date, to: Int, part given: DayPart? = nil, isToday: Bool = false) -> Day {
            if given == nil, let (part, end) = part(tokens, to) { return Day(date: date, part: part, from: index, to: end, isToday: isToday) }
            return Day(date: date, part: given, from: index, to: to, isToday: isToday)
        }
        switch text {
        case "vandaag", "today": return make(today, to: index + 1, isToday: true)
        case "vanochtend", "vanmorgen": return make(today, to: index + 1, part: .morning, isToday: true)
        case "vanmiddag": return make(today, to: index + 1, part: .afternoon, isToday: true)
        case "vanavond", "tonight": return make(today, to: index + 1, part: .evening, isToday: true)
        case "this":
            if let part = ["morning": DayPart.morning, "afternoon": .afternoon, "evening": .evening][word(tokens, index + 1)] { return make(today, to: index + 2, part: part, isToday: true) }
        case "morgen":
            // "Goede morgen" and "in de morgen" are not tomorrow.
            if ["goede", "goeie", "de", "'s", "elke", "iedere"].contains(previous) { return nil }
            if word(tokens, index + 1) == "vroeg" { return make(adding(1), to: index + 2, part: .morning) }
            if let (date, to) = later(adding(1), tokens, index + 1) { return make(date, to: to) }
            return make(adding(1), to: index + 1)
        case "tomorrow": return make(adding(1), to: index + 1)
        case "vannacht": return make(calendar.component(.hour, from: reference) < 6 ? today : adding(1), to: index + 1, part: .night)
        case "morgenvroeg", "morgenochtend": return make(adding(1), to: index + 1, part: .morning)
        case "morgenmiddag": return make(adding(1), to: index + 1, part: .afternoon)
        case "morgenavond": return make(adding(1), to: index + 1, part: .evening)
        case "overmorgen": return make(adding(2), to: index + 1)
        case "day" where word(tokens, index + 1) == "after" && word(tokens, index + 2) == "tomorrow": return make(adding(2), to: index + 3)
        case "over", "in":
            if let relative = relative(tokens, index) { return relative }
        case "elke", "iedere", "every":
            guard let (weekday, part) = weekday(word(tokens, index + 1)) else { return nil }
            var day = make(upcoming(weekday), to: index + 2, part: part)
            day.isWeekly = true
            return day
        default: break
        }
        if let explicit = explicit(tokens, index) { return make(explicit.date, to: explicit.to) }

        // "volgende week (op) vrijdag", "volgende vrijdag", "aanstaande vrijdag"
        if ["volgende", "next", "komende", "aanstaande", "deze", "this", "coming"].contains(text) {
            let isNext = text == "volgende" || text == "next"
            var next = index + 1, week = false
            if word(tokens, next) == "week", isNext { week = true; next += 1; if ["op", "on"].contains(word(tokens, next)) { next += 1 } }
            guard let (weekday, part) = weekday(word(tokens, next)) else { return nil }
            if let explicit = explicit(tokens, next + 1) { return make(explicit.date, to: explicit.to) }
            return make(week || isNext ? inNextWeek(weekday) : upcoming(weekday), to: next + 1, part: part)
        }
        if let (weekday, part) = weekday(text) ?? short(tokens, index).map({ ($0, nil) }) {
            guard !Self.last.contains(previous) else { return nil }
            // "vrijdag 12 januari": the date decides.
            var next = index + 1
            if ["de", "the"].contains(word(tokens, next)) { next += 1 }
            if let explicit = explicit(tokens, next) { return make(explicit.date, to: explicit.to, part: part) }
            // "Dinsdag over een week" is the Tuesday a week after the first one.
            if next == index + 1, let (date, to) = later(upcoming(weekday), tokens, next) { return make(date, to: to, part: part) }
            if next == index + 2, let number = ordinal(word(tokens, next)), Int(word(tokens, next)) == nil, let date = calendar.nextDate(after: today.addingTimeInterval(-1), matching: DateComponents(day: number, weekday: weekday), matchingPolicy: .strict) {
                return make(calendar.startOfDay(for: date), to: next + 1, part: part)
            }
            if ["volgende", "next"].contains(word(tokens, index + 1)), word(tokens, index + 2) == "week" { return make(inNextWeek(weekday), to: index + 3, part: part) }
            return make(upcoming(weekday), to: index + 1, part: part)
        }
        // "op de 12e", "on the 12th"
        if ["op", "on"].contains(text), ["de", "the"].contains(word(tokens, index + 1)), let number = ordinal(word(tokens, index + 2)), Int(word(tokens, index + 2)) == nil, Self.months[word(tokens, index + 3)] == nil, word(tokens, index + 3) != "of",
           let date = calendar.nextDate(after: today.addingTimeInterval(-1), matching: DateComponents(day: number), matchingPolicy: .strict) {
            return make(calendar.startOfDay(for: date), to: index + 3)
        }
        // The same without "op", when a time follows or nothing: "kapper de 12e om 3 uur".
        if ["de", "the"].contains(text), let number = ordinal(word(tokens, index + 1)), Int(word(tokens, index + 1)) == nil, tokens.count == index + 2 || Self.before.contains(word(tokens, index + 2)),
           let date = calendar.nextDate(after: today.addingTimeInterval(-1), matching: DateComponents(day: number), matchingPolicy: .strict) {
            return make(calendar.startOfDay(for: date), to: index + 2)
        }
        return nil
    }

    private func weekday(_ text: String) -> (Int, DayPart?)? {
        if let day = Self.weekdays[text] { return (day, nil) }
        for (name, day) in Self.weekdays where text.hasPrefix(name) { if let part = Self.parts[String(text.dropFirst(name.count))] { return (day, part) } }
        return nil
    }
    /// "vr 14:00", "ma 11 jan", "gym za": a short name in front of a time or a date. Only one that is no other word can do without.
    private func short(_ tokens: [Token], _ index: Int) -> Int? {
        guard let day = Self.shortDays[tokens[index].text] else { return nil }
        let isClear = Self.clearDays.contains(tokens[index].text), isFirst = index == 0
        var next = index + 1
        // Typed as "9-11", so the word was put there.
        let isRange = word(tokens, next) == "van" && tokens[next].range.length == 0
        if ["om", "van", "tussen", "at", "from"].contains(word(tokens, next)) { next += 1 }
        let hasSign = next > index + 1, clock = time(tokens, next, isEnd: hasSign)
        // "Bel ma om 3 uur" and "ik ga zo om 3 uur" are about somebody and about soon.
        if isClear || isFirst && (tokens[index].text != "zo" || !hasSign || isRange) { if clock != nil || !hasSign && explicit(tokens, next) != nil { return day } } else if let clock, isRange || !hasSign && !clock.needsDay, !["bel", "bellen", "app", "mail", "call", "text"].contains(word(tokens, index - 1)) { return day }
        // Di can be somebody too.
        return isClear && tokens[index].text != "di" && tokens.count > 1 && (isFirst || index == tokens.count - 1) ? day : nil
    }
    /// "Dinsdag over een week", "morgen over een week": that much later than the day itself.
    private func later(_ day: Date, _ tokens: [Token], _ index: Int) -> (date: Date, to: Int)? {
        guard word(tokens, index) == "over", let more = relative(tokens, index), more.exact == nil else { return nil }
        return calendar.date(byAdding: .day, value: calendar.dateComponents([.day], from: today, to: more.date).day ?? 0, to: day).map { ($0, more.to) }
    }
    /// The first one after today.
    private func upcoming(_ weekday: Int) -> Date {
        let distance = (weekday - calendar.component(.weekday, from: today) + 7) % 7
        return adding(distance == 0 ? 7 : distance)
    }
    private func inNextWeek(_ weekday: Int) -> Date {
        // Weeks start on Monday in both languages here, whatever the phone says.
        let sinceMonday = (calendar.component(.weekday, from: today) + 5) % 7
        return adding(7 - sinceMonday + (weekday + 5) % 7)
    }

    private func relative(_ tokens: [Token], _ index: Int) -> Day? {
        let isDutch = tokens[index].text == "over", units = isDutch ? Self.dutchUnits : Self.englishUnits
        func exact(_ seconds: Double, to: Int) -> Day { Day(date: today, from: index, to: to, exact: reference.addingTimeInterval(seconds)) }
        var next = index + 1
        if isDutch {
            if word(tokens, next) == "een", word(tokens, next + 1) == "half", word(tokens, next + 2) == "uur" { return exact(1_800, to: next + 3) }
            if word(tokens, next) == "een", word(tokens, next + 1) == "kwartier" { return exact(900, to: next + 2) }
            if word(tokens, next) == "anderhalf", word(tokens, next + 1) == "uur" { return exact(5_400, to: next + 2) }
        } else if word(tokens, next) == "half", ["a", "an"].contains(word(tokens, next + 1)), word(tokens, next + 2) == "hour" { return exact(1_800, to: next + 3) }
        guard let count = number(word(tokens, next)), count > 0, count < 400 else { return nil }
        next += 1
        guard let unit = units[word(tokens, next)], isDutch || word(tokens, index + 1) != "een" else { return nil }
        if isDutch, ["lang", "gedaan"].contains(word(tokens, next + 1)) { return nil }
        guard let date = calendar.date(byAdding: unit, value: count, to: reference) else { return nil }
        if unit == .hour || unit == .minute { return Day(date: today, from: index, to: next + 1, exact: date) }
        return Day(date: calendar.startOfDay(for: date), from: index, to: next + 1)
    }

    /// "12 januari 2027", "January 12th", "the 12th of January", "12-1-2027" and "2027-01-12".
    private func explicit(_ tokens: [Token], _ index: Int) -> (date: Date, to: Int)? {
        let text = word(tokens, index), isNumber = text.first?.isNumber == true
        if isNumber, let match = text.wholeMatch(of: Self.yearFirst) { return date(Int(match.3) ?? 0, Int(match.2) ?? 0, Int(match.1)).map { ($0, index + 1) } }
        if isNumber, let match = text.wholeMatch(of: Self.dayFirst) {
            let year = match.3.flatMap { Int($0) }.map { $0 < 100 ? 2000 + $0 : $0 }
            return date(Int(match.1) ?? 0, Int(match.2) ?? 0, year).map { ($0, index + 1) }
        }
        func year(_ position: Int) -> (Int?, Int) {
            if let value = Int(word(tokens, position)), (2020...2100).contains(value) { return (value, position + 1) }
            return (nil, position)
        }
        if let day = ordinal(text) ?? (Self.numbers[text].flatMap { text.count > 2 && $0 > 0 ? $0 : nil }) {
            let next = word(tokens, index + 1) == "of" ? index + 2 : index + 1
            // "Gym from 4 to 8 January 8": the hours, and then the day.
            if Self.englishJoints.contains(word(tokens, index - 1)), let day = ordinal(word(tokens, next + 1)), next + 2 >= tokens.count || Int(word(tokens, next + 1)) == nil || ["at", "in", "with", "for", "on", "and"].contains(word(tokens, next + 2)), let month = Self.months[word(tokens, next)], date(day, month, nil) != nil { return nil }
            if let month = Self.months[word(tokens, next)] { let (value, to) = year(next + 1); return date(day, month, value).map { ($0, to) } }
        }
        if let month = Self.months[text], let day = ordinal(word(tokens, index + 1)) {
            // "may 3 people come" is not a date, "May 3rd" is.
            if text == "may", Int(word(tokens, index + 1)) != nil, index == 0 || !["on", "by", "before", "friday", "monday", "tuesday", "wednesday", "thursday", "saturday", "sunday"].contains(word(tokens, index - 1)) { return nil }
            let (value, to) = year(index + 2)
            return date(day, month, value).map { ($0, to) }
        }
        return nil
    }

    private func date(_ day: Int, _ month: Int, _ year: Int?) -> Date? {
        guard (1...12).contains(month), (1...31).contains(day) else { return nil }
        func make(_ year: Int) -> Date? {
            let date = calendar.date(from: DateComponents(year: year, month: month, day: day))
            return date.flatMap { calendar.component(.day, from: $0) == day ? $0 : nil }
        }
        if let year { return make(year) }
        let current = calendar.component(.year, from: reference)
        guard let date = make(current) else { return make(current + 1) }
        return date < today ? make(current + 1) : date
    }

    // MARK: Times

    private func clocks(in tokens: [Token], days: [Day]) -> [Clock] {
        var result: [Clock] = [], index = 0
        while index < tokens.count {
            guard var clock = clock(tokens, index, days) else { index += 1; continue }
            if clock.part == nil, let (part, from) = partBefore(tokens, clock.from), !days.contains(where: { $0.from < clock.from && $0.to > from }) { clock.part = part; clock.from = from }
            // "van 3 tot 5", "from three to five"
            var next = clock.to
            // "from nine in the morning till twelve"
            if clock.part == nil, let (part, to) = part(tokens, next), Self.until.contains(word(tokens, to)) { clock.part = part; next = to }
            let isBetween = ["tussen", "between"].contains(word(tokens, index)) && ["en", "and"].contains(word(tokens, next))
            if isBetween || Self.until.contains(word(tokens, next)) {
                next += 1
                if word(tokens, next) == "en", word(tokens, next + 1) == "met" { next += 2 }
                if let end = self.time(tokens, next, isEnd: true) { clock.endHour = end.hour; clock.endMinute = end.minute; clock.endFixed = end.isFixed; clock.part = clock.part == .morning && end.hour <= clock.hour ? nil : clock.part ?? end.part; clock.to = end.to; clock.needsDay = false } else if Self.counted.contains(word(tokens, next + 1)) { index = next + 1; continue }
            }
            // "'s middags" or "in the evening" can follow.
            if clock.part == nil, let (part, to) = part(tokens, clock.to) { clock.part = part; clock.to = to }
            result.append(clock)
            index = clock.to
        }
        return result
    }

    private func clock(_ tokens: [Token], _ index: Int, _ days: [Day]) -> Clock? {
        guard !days.contains(where: { $0.from <= index && index < $0.to }) else { return nil }
        if Self.before.contains(tokens[index].text) {
            var next = index + 1
            if ["ongeveer", "about", "around"].contains(word(tokens, next)) { next += 1 }
            guard !days.contains(where: { $0.from <= next && next < $0.to }), var clock = time(tokens, next) else { return nil }
            // "van drie" and "from three" are only times in a range or with a clear form.
            let follows = part(tokens, clock.to).map { word(tokens, $0.1) } ?? word(tokens, clock.to)
            if ["van", "from", "by"].contains(tokens[index].text), clock.needsDay, !Self.until.contains(follows), part(tokens, clock.to) == nil { return nil }
            if ["tussen", "between"].contains(tokens[index].text), !["en", "and"].contains(word(tokens, clock.to)) { return nil }
            clock.from = index
            clock.needsDay = false
            // "at seven thirty"
            if clock.minute == 0, clock.to == next + 1, let minutes = ["fifteen": 15, "thirty": 30][word(tokens, clock.to)] { clock.minute = minutes; clock.to += 1 }
            return clock
        }
        // "9 till 11" without "from": only when both sides are hours.
        if let value = number(word(tokens, index)), (0...24).contains(value), Self.until.contains(word(tokens, index + 1)), !Self.pieces.contains(word(tokens, index - 1)), var clock = time(tokens, index, isEnd: true), Self.until.contains(word(tokens, clock.to)), time(tokens, clock.to + 1, isEnd: true) != nil {
            clock.needsDay = false
            return clock
        }
        guard let clock = time(tokens, index) else { return nil }
        if clock.needsDay {
            // "vrijdag drie uur": without "om" only right after a day, and not "vandaag drie uur geleerd".
            guard days.contains(where: { $0.to == index && !$0.isToday && $0.exact == nil }), !["lang", "nodig", "geleerd", "gewerkt", "aan"].contains(word(tokens, clock.to)) else { return nil }
        }
        return clock
    }

    /// The time itself. `needsDay` marks forms that can also be an amount.
    /// - Parameter isEnd: The number is known to belong to a range, so a bare one is an hour.
    private func time(_ tokens: [Token], _ index: Int, isEnd: Bool = false) -> Clock? {
        let text = word(tokens, index)
        func make(_ hour: Int, _ minute: Int, to: Int, fixed: Bool = false, needsDay: Bool = false) -> Clock? {
            guard (0...24).contains(hour), (0..<60).contains(minute) else { return nil }
            var clock = Clock(hour: hour, minute: minute, isFixed: fixed || hour > 12 || hour == 0, part: nil, from: index, to: to, needsDay: needsDay)
            if ["uur", "o'clock", "hours", "uhr"].contains(word(tokens, clock.to)) { clock.to += 1 }
            if let match = word(tokens, clock.to).wholeMatch(of: Self.halfOfDay) {
                clock.part = match.1 == "a" ? .morning : .afternoon
                if match.1 == "a", clock.hour == 12 { clock.hour = 0; clock.isFixed = true }
                clock.to += 1
                clock.needsDay = false
            }
            return clock
        }
        /// The hour that "over", "voor", "past" or "to" refers to.
        func shifted(_ hour: Int, _ minutes: Int, to: Int) -> Clock? {
            guard (1...12).contains(hour) else { return nil }
            return minutes < 0 ? make(hour == 1 ? 12 : hour - 1, 60 + minutes, to: to) : make(hour, minutes, to: to)
        }
        switch text {
        case "noon": return make(12, 0, to: index + 1, fixed: true)
        case "midnight", "middernacht": return make(24, 0, to: index + 1, fixed: true)
        case "half":
            if word(tokens, index + 1) == "past", let hour = number(word(tokens, index + 2)) { return shifted(hour, 30, to: index + 3) }
            if !["a", "an"].contains(word(tokens, index + 1)), let hour = number(word(tokens, index + 1)) { return shifted(hour, -30, to: index + 2) }
            return nil
        case "kwart", "quarter":
            guard let hour = number(word(tokens, index + 2)) else { return nil }
            switch word(tokens, index + 1) {
            case "over", "past", "after": return shifted(hour, 15, to: index + 3)
            case "voor", "to", "before": return shifted(hour, -15, to: index + 3)
            default: return nil
            }
        case "a" where word(tokens, index + 1) == "quarter": return time(tokens, index + 1)
        default: break
        }
        if text.first?.isNumber == true, let match = text.wholeMatch(of: Self.digitalTime) {
            guard let hour = Int(match.1), let minute = Int(match.3) else { return nil }
            // "3.30" can be a number, "3.30 uur" and "3:30" are times.
            let isClear = match.2 == ":" || ["uur", "am", "pm"].contains(word(tokens, index + 1))
            return make(hour, minute, to: index + 1, fixed: match.1.hasPrefix("0"), needsDay: !isClear)
        }
        guard let value = number(text), text != "a", text != "an" else { return nil }
        // "tien over drie", "vijf voor half vier", "ten past three"
        var next = index + 1
        if ["minuten", "minutes", "minuut", "minute"].contains(word(tokens, next)) { next += 1 }
        if let sign = ["over": 1, "past": 1, "voor": -1, "to": -1][word(tokens, next)], (1..<30).contains(value) {
            if word(tokens, next + 1) == "half", let hour = number(word(tokens, next + 2)) { return shifted(hour, -30 + sign * value, to: next + 3) }
            if let hour = number(word(tokens, next + 1)), Self.dutchUnits[word(tokens, next + 2)].map({ $0 == .hour }) ?? true, word(tokens, next) != "to" || next > index + 1 || value % 5 == 0, !isEnd, !(["van", "from", "tussen", "between"].contains(word(tokens, index - 1))) { return shifted(hour, sign * value, to: next + 2) }
        }
        guard (0...24).contains(value) else { return nil }
        if word(tokens, index + 1) == "uur" || word(tokens, index + 1) == "o'clock" {
            // "15 uur 30"
            // Not "10 uur 2 broden kopen": minutes have two digits.
            let after = word(tokens, index + 2), minute = after.count == 2 ? Int(after) : ["vijftien": 15, "dertig": 30, "vijfenveertig": 45][after]
            if let minute, (1..<60).contains(minute), !Self.counted.contains(word(tokens, index + 3)) { return make(value, minute, to: index + 3) }
            return make(value, 0, to: index + 1, needsDay: word(tokens, index + 1) == "uur")
        }
        if word(tokens, index + 1).wholeMatch(of: Self.halfOfDay) != nil { return make(value, 0, to: index + 1) }
        // After "om" or "at" a bare number is a time, unless it counts something.
        guard isEnd || Self.before.contains(word(tokens, index - 1)) || ["tot", "until", "till", "to", "met", "ongeveer", "about"].contains(word(tokens, index - 1)) else { return nil }
        let following = word(tokens, index + 1)
        if Self.counted.contains(following) { return nil }
        return make(value, 0, to: index + 1, needsDay: true)
    }

    private func hour(_ hour: Int, fixed: Bool, _ part: DayPart?) -> Int {
        guard !fixed, hour <= 12 else { return hour }
        switch part {
        case .morning: return hour
        case .night: return hour == 12 ? 24 : hour
        case .afternoon: return hour == 12 ? 12 : hour + 12
        case .evening: return hour == 12 ? 24 : hour + 12
        // People say "drie uur" for the afternoon and "negen uur" for the morning.
        case nil: return hour < 7 ? hour + 12 : hour
        }
    }

    private func date(_ day: Day, _ clock: Clock) -> Date? {
        let part = clock.part ?? day.part
        var value = hour(clock.hour, fixed: clock.isFixed, part)
        func make(_ hour: Int) -> Date? { calendar.date(bySettingHour: hour % 24, minute: clock.minute, second: 0, of: hour >= 24 ? calendar.date(byAdding: .day, value: 1, to: day.date) ?? day.date : day.date) }
        guard let start = make(value) else { return nil }
        // "From nine till eleven", said at ten, is going on now.
        if day.isToday, part == nil, start <= reference, let end = end(day, clock, start), end > reference { return start }
        // "Vandaag om acht uur", said at noon, is tonight.
        if day.isToday, part == nil, !clock.isFixed, start <= reference, value < 12 { value += 12; return make(value) }
        return start
    }

    private func end(_ day: Day, _ clock: Clock, _ start: Date) -> Date? {
        guard let endHour = clock.endHour else { return nil }
        let begin = calendar.component(.hour, from: start)
        var value = hour(endHour, fixed: clock.endFixed, clock.part ?? day.part)
        if value <= begin, endHour <= 12, !clock.endFixed { value = endHour + 12 }
        guard let end = calendar.date(bySettingHour: value % 24, minute: clock.endMinute, second: 0, of: value >= 24 ? calendar.date(byAdding: .day, value: 1, to: start) ?? start : start) else { return nil }
        if end > start { return end }
        // "From ten till two" at night.
        guard let morning = calendar.date(byAdding: .day, value: 1, to: start).flatMap({ calendar.date(bySettingHour: endHour % 24, minute: clock.endMinute, second: 0, of: $0) }) else { return nil }
        return morning.timeIntervalSince(start) <= 12 * 3600 ? morning : nil
    }

    // MARK: Text

    private func phrase(_ spans: [(Int, Int)], _ tokens: [Token], _ text: NSString) -> String {
        spans.map { span in
            let from = tokens[span.0].range.location, last = tokens[min(span.1, tokens.count) - 1].range
            return text.substring(with: NSRange(location: from, length: last.location + last.length - from))
        }.joined(separator: " ")
    }

    /// A sentence without a date, as a title: "ik moet nog melk kopen" becomes "Melk kopen".
    func plainTitle(_ text: String) -> String {
        let source = text as NSString, tokens = sentences(source).flatMap { $0 }
        return tokens.isEmpty ? text.trimmingCharacters(in: .whitespacesAndNewlines) : title(tokens, without: [], source)
    }

    /// The sentence without the time and without "I have to" or "herinner me eraan dat ik".
    private func title(_ tokens: [Token], without spans: [(Int, Int)], _ text: NSString) -> String {
        var pieces: [String] = [], cursor = tokens[0].range.location
        func take(to end: Int) { if end > cursor { pieces.append(text.substring(with: NSRange(location: cursor, length: end - cursor))) } }
        for span in spans {
            let from = span.0 > 0 && ["op", "on"].contains(tokens[span.0 - 1].text) ? span.0 - 1 : span.0
            take(to: tokens[from].range.location)
            let last = tokens[min(span.1, tokens.count) - 1].range
            cursor = max(cursor, last.location + last.length)
        }
        if let last = tokens.last?.range { take(to: last.location + last.length) }
        var words = pieces.joined(separator: " ").components(separatedBy: .whitespacesAndNewlines).filter { !$0.trimmingCharacters(in: .punctuationCharacters).isEmpty }
        let fillers = ["herinner me er aan dat ik", "herinner me er aan om", "herinner me er aan", "herinner me om", "herinner me aan", "me eraan herinneren om", "me herinneren om", "me herinneren aan", "remind me about", "wil ik", "willen we", "i want to", "herinner me eraan dat ik", "herinner me eraan om", "herinner me eraan", "herinner mij eraan", "vergeet niet om", "vergeet niet", "niet vergeten om", "niet vergeten", "denk eraan om", "denk eraan", "onthoud dat ik", "onthoud dat",
                       "ik moet ook nog", "ik moet ook", "ik moet nog", "ik moet", "we moeten", "ik wil", "ik heb", "we hebben", "ik ga", "heb ik", "hebben we", "moet ik", "moeten we", "moet", "is er", "er is", "ga ik", "gaan we", "remind me to", "remind me that", "remember to", "remember that", "don't forget to", "do not forget to",
                       "i also need to", "i also have to", "i have to", "i need to", "i must", "i have", "we have to", "we have", "i will", "there is", "there's", "let's", "oké", "oke", "okay", "ok", "ehm", "eh", "uhm", "uh", "um", "hey", "hi", "hoi", "hé", "hallo", "hello", "can you just", "can you please", "can you", "could you please", "could you", "kun je", "kan je", "wil je", "zou je", "please", "alsjeblieft", "just", "even", "ja", "nou", "nou ja", "well", "dus", "dat", "en", "dan", "and", "so", "then", "op", "on", "de", "het", "the", "te", "a", "an", "een", "to", "om", "daarna"]
        var isChanged = true
        while isChanged {
            isChanged = false
            let start = words.prefix(5).map { $0.lowercased().replacingOccurrences(of: "’", with: "'").trimmingCharacters(in: CharacterSet(charactersIn: ",.:-")) }
            for filler in fillers {
                let parts = filler.components(separatedBy: " ")
                if words.count > parts.count, start.count >= parts.count, Array(start.prefix(parts.count)) == parts { words.removeFirst(parts.count); isChanged = true; break }
            }
        }
        // What stands before a removed time at the end: "bellen op", "meet on".
        while let last = words.last?.lowercased().trimmingCharacters(in: .punctuationCharacters), ["op", "om", "on", "at", "in", "de", "the", "of", "van", "voor", "is", "are", "zijn", "en", "and", "er", "dan", "then", "ook", "from", "please", "alsjeblieft"].contains(last), words.count > 1 { words.removeLast() }
        let title = words.joined(separator: " ").trimmingCharacters(in: CharacterSet(charactersIn: " ,.:;-–"))
        // Two letters are what is left of a sentence, such as "om". Unless they are a word of their own: "TV".
        guard title.count > 2 || title.count == 2 && title.allSatisfy(\.isUppercase) else { return "" }
        let short = title.count > 90 ? String(title.prefix(90)).split(separator: " ").dropLast().joined(separator: " ") + "…" : title
        return short.prefix(1).uppercased() + short.dropFirst()
    }
}
