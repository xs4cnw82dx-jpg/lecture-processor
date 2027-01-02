import Foundation
import Testing
import SwiftUI
@testable import LectureProcessor

/// Every sentence is said on Wednesday 30 December 2026 at 10:00.
struct PlannerReaderTests {
    private static let now = Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 30, hour: 10))!
    private func read(_ text: String) -> [String] {
        PlannerReader(reference: Self.now, lists: ["Werk", "Boodschappen"], calendars: ["Persoonlijk", "Werk"]).drafts(in: text).map { draft in
            func clock(_ date: Date) -> String { let parts = Calendar.current.dateComponents([.hour, .minute], from: date); return String(format: "%02d:%02d", parts.hour!, parts.minute!) }
            var parts = [draft.kind.rawValue, draft.title]
            if let start = draft.start { parts.append(Format.dayKey(start) + (draft.hasTime ? " " + clock(start) + (draft.end.map { "-" + clock($0) } ?? "") : "")) }
            if let place = draft.place { parts.append("@" + place.name) }
            if draft.priority != .none { parts.append("P\(draft.priority.rawValue)") }
            if let list = draft.listName { parts.append("#" + list) }
            if let alerts = draft.alerts { parts.append("!" + alerts.map { String($0.rawValue) }.joined(separator: ",")) }
            if let rule = draft.repeats { parts.append("\(rule.frequency.rawValue) \(rule.interval)" + (rule.days.isEmpty ? "" : " " + rule.days.map(String.init).joined(separator: ","))) }
            return parts.joined(separator: " | ")
        }
    }

    @Test(arguments: [
        ("vrijdag om drie uur naar de tandarts in Utrecht", ["event | Tandarts | 2027-01-01 15:00 | @Utrecht"]),
        ("donderdag van 10 tot 12 college in lokaal 3.12", ["event | College | 2026-12-31 10:00-12:00 | @Lokaal 3.12"]),
        ("afspraak op 31 december om 8 uur in het Amsterdam UMC", ["event | Afspraak | 2026-12-31 08:00 | @Amsterdam UMC"]),
        ("rapport schrijven morgen 14:00 p1 #werk", ["task | Rapport schrijven | 2026-12-31 14:00 | P1 | #Werk"]),
        ("maandag 9 uur training op de sportschool anderhalf uur lang", ["event | Training | 2027-01-04 09:00-10:30 | @Sportschool"]),
        ("tomorrow at 3 pm meeting with Tom at the office", ["event | Meeting with Tom | 2026-12-31 15:00 | @Office"]),
        ("bel oma", ["task | Bel oma"]),
    ]) func readsPlacesPrioritiesAndLength(_ text: String, _ expected: [String]) { #expect(read(text) == expected) }

    @Test(arguments: [
        ("elke werkdag om 7 uur medicijnen innemen", ["task | Medicijnen innemen | 2026-12-31 07:00 | weekdays 1"]),
        ("elke twee weken de badkamer schoonmaken", ["task | Badkamer schoonmaken | 2026-12-30 | weekly 2"]),
        ("elke dag om 22:00 magnesium nemen", ["task | Magnesium nemen | 2026-12-30 22:00 | daily 1"]),
        ("elke vrijdag om 9 uur weekplanning maken", ["task | Weekplanning maken | 2027-01-01 09:00 | weekly 1"]),
    ]) func repeatsStartAtTheirNextTime(_ text: String, _ expected: [String]) { #expect(read(text) == expected) }

    @Test func splitsWhatIsSaidInOneBreath() {
        #expect(read("ik moet morgen Sanne bellen en vrijdag om half vier overleg met de stagebegeleider bij de Coffee Company en elke maandag vuilnis buiten zetten en ik moet het verslag inleveren dat is dringend") == [
            "task | Sanne bellen | 2026-12-31", "event | Overleg met de stagebegeleider | 2027-01-01 15:30 | @Coffee Company",
            "task | Vuilnis buiten zetten | 2027-01-04 | weekly 1", "task | Verslag inleveren | P1",
        ])
        #expect(read("Vrijdag heb ik de tandarts. Ik moet er om drie uur zijn.") == ["event | Tandarts | 2027-01-01 15:00"])
        #expect(read("maandag en woensdag sporten") == ["task | Sporten | 2027-01-04", "task | Sporten | 2027-01-06"])
        #expect(read("melk en brood kopen") == ["task | Melk en brood kopen"])
    }

    /// Two days in one sentence are two items, whatever the sentence begins with.
    @Test(arguments: [
        ("ik heb donderdag en vrijdag stage van 8 tot 5", ["event | Stage | 2026-12-31 08:00-17:00", "event | Stage | 2027-01-01 08:00-17:00"]),
        ("maandag en dinsdag heb ik stage van 8 tot 5", ["event | Stage | 2027-01-04 08:00-17:00", "event | Stage | 2027-01-05 08:00-17:00"]),
        ("ik werk maandag, dinsdag en woensdag van 9 tot 5", ["event | Ik werk | 2027-01-04 09:00-17:00", "event | Ik werk | 2027-01-05 09:00-17:00", "event | Ik werk | 2027-01-06 09:00-17:00"]),
        ("we gaan zaterdag en zondag kamperen", ["task | Kamperen | 2027-01-02", "task | Kamperen | 2027-01-03"]),
        ("I have Monday and Tuesday classes at 9", ["event | Classes | 2027-01-04 09:00", "event | Classes | 2027-01-05 09:00"]),
        // A short title is a title.
        ("morgen gym om 7 uur en tandarts om 10 uur", ["event | Gym | 2026-12-31 07:00", "event | Tandarts | 2026-12-31 10:00"]),
        ("maandag les en vrijdag tentamen", ["task | Les | 2027-01-04", "task | Tentamen | 2027-01-01"]),
        // The time is about one of them.
        ("maandag gym en woensdag hardlopen om 8 uur", ["task | Gym | 2027-01-04", "event | Hardlopen | 2027-01-06 08:00"]),
        ("vrijdag om 3 uur tandarts en zaterdag", ["event | Tandarts | 2027-01-01 15:00"]),
        // All of it is in that week.
        ("volgende week dinsdag en donderdag om 7 uur gym", ["event | Gym | 2027-01-05 07:00", "event | Gym | 2027-01-07 07:00"]),
        ("volgende week maandag tentamen, woensdag presentatie en vrijdag borrel", ["task | Tentamen | 2027-01-04", "task | Presentatie | 2027-01-06", "task | Borrel | 2027-01-08"]),
        ("volgende week dinsdag om 7 uur gym en donderdag om 8 uur hardlopen", ["event | Gym | 2027-01-05 07:00", "event | Hardlopen | 2027-01-07 08:00"]),
        ("donderdag en vrijdag volgende week vrij", ["task | Vrij | 2027-01-07", "task | Vrij | 2027-01-08"]),
    ] as [(String, [String])]) func readsTwoDaysInOneSentence(_ text: String, _ expected: [String]) { #expect(read(text) == expected) }

    /// Short names of days, which are also words of their own.
    @Test(arguments: [
        ("vr 14:00 tandarts", ["event | Tandarts | 2027-01-01 14:00"]), ("tandarts ma 10:30", ["event | Tandarts | 2027-01-04 10:30"]), ("vr 15-1 tentamen", ["task | Tentamen | 2027-01-15"]), ("do 9 uur college", ["event | College | 2026-12-31 09:00"]),
        ("gym za 10-12", ["event | Gym | 2027-01-02 10:00-12:00"]), ("Fri 3 pm dentist", ["event | Dentist | 2027-01-01 15:00"]), ("elke ma en wo om 9 uur sporten", ["event | Sporten | 2027-01-04 09:00 | weekly 1 1,3"]),
        ("bel ma om 3 uur", ["task | Bel ma | 2026-12-30 15:00"]), ("ik ga zo om 3 uur naar de tandarts", ["event | Zo naar de tandarts | 2026-12-30 15:00"]), ("do the dishes at 5", ["event | Do the dishes | 2026-12-30 17:00"]), ("we sat down at 9:00 tomorrow", ["event | We sat down | 2026-12-31 09:00"]),
    ] as [(String, [String])]) func readsShortNamesOfDays(_ text: String, _ expected: [String]) { #expect(read(text) == expected) }

    @Test(arguments: [
        // Minutes have two digits.
        ("morgen om 10 uur 2 broden kopen", ["task | 2 broden kopen | 2026-12-31 10:00"]), ("morgen om 9 uur 45 vergadering", ["event | Vergadering | 2026-12-31 09:45"]), ("morgen om negen uur dertig vergadering", ["event | Vergadering | 2026-12-31 09:30"]),
        // Chapters are no hours, and no date.
        ("vrijdag hoofdstuk 4 tot 6 lezen", ["task | Hoofdstuk 4 tot 6 lezen | 2027-01-01"]), ("vrijdag pagina 4-6 lezen", ["task | Pagina 4-6 lezen | 2027-01-01"]),
        // Dinner is in the evening and getting up in the morning.
        ("morgen om 7 uur avondeten", ["event | Avondeten | 2026-12-31 19:00"]), ("morgen om 6 uur ontbijt met Tom", ["event | Ontbijt met Tom | 2026-12-31 06:00"]), ("om 6 uur opstaan", ["event | Opstaan | 2026-12-31 06:00"]), ("morgen om 18 uur wekker zetten", ["event | Wekker zetten | 2026-12-31 18:00"]),
        ("morgen over een week verslag inleveren", ["task | Verslag inleveren | 2027-01-07"]),
        // Without a guess about the day.
        ("elke eerste maandag van de maand teamoverleg om 10 uur", ["task | Elke eerste maandag van de maand teamoverleg om 10 uur"]), ("on the last Friday of every month drinks", ["task | Last Friday of every month drinks"]),
        ("elke maandag om de week om 9 uur overleg", ["event | Overleg | 2027-01-04 09:00 | weekly 2"]), ("elke maandag- en woensdagochtend om 9 uur sporten", ["event | Sporten | 2027-01-04 09:00 | weekly 1 1,3"]),
        ("meeting tomorrow 9am-11am", ["event | Meeting | 2026-12-31 09:00-11:00"]), ("morgen trainen om 18u", ["event | Trainen | 2026-12-31 18:00"]), ("morgen 9u-11u college", ["event | College | 2026-12-31 09:00-11:00"]), ("morgen 14u30 college", ["event | College | 2026-12-31 14:30"]),
    ] as [(String, [String])]) func readsTimesAsPeopleMeanThem(_ text: String, _ expected: [String]) { #expect(read(text) == expected) }

    /// A typed line with two things. Nothing of it may disappear.
    @Test func aTypedLineCanHoldMoreThanOne() {
        let calendar = Calendar.current, reader = PlannerReader(reference: Self.now), today = calendar.startOfDay(for: Self.now)
        func several(_ text: String, on day: Int = 0, fixed: Set<QuickAddReading.Part> = []) -> [String] {
            QuickAddReading(base: PlannerDraft(start: calendar.date(byAdding: .day, value: day, to: today)), fixed: fixed).several(text, reader: reader).map { "\($0.title) \($0.start.map { Format.dayKey($0) } ?? "-") \($0.hasTime ? calendar.component(.hour, from: $0.start!) : 0)" }
        }
        #expect(several("maandag les en vrijdag tentamen") == ["Les 2027-01-04 0", "Tentamen 2027-01-01 0"])
        #expect(several("donderdag en vrijdag stage van 8 tot 5") == ["Stage 2026-12-31 8", "Stage 2027-01-01 8"])
        // What has no day goes to the day the screen was opened from, and so does a time without a day.
        #expect(several("Melk kopen. Morgen Sanne bellen") == ["Melk kopen 2026-12-30 0", "Sanne bellen 2026-12-31 0"])
        #expect(several("gym om 7 uur en tandarts om 10 uur", on: 5) == ["Gym 2027-01-04 7", "Tandarts 2027-01-04 10"])
        // One thing, a line without a day, and a day that was chosen by hand stay one.
        #expect(several("Tandarts morgen om 14:00").isEmpty && several("Mail Tom. Vraag naar het verslag").isEmpty && several("maandag les en vrijdag tentamen", fixed: [.date]).isEmpty)
    }

    /// The add screen, opened from a day, typed letter by letter as a person does.
    private func type(_ text: String, on day: Int?) -> String {
        let calendar = Calendar.current, reader = PlannerReader(reference: Self.now, lists: ["Werk"], calendars: ["Persoonlijk"])
        let base = PlannerDraft(start: day.map { calendar.date(byAdding: .day, value: $0, to: calendar.startOfDay(for: Self.now))! })
        let reading = QuickAddReading(base: base)
        var draft = base
        for count in 1...text.count { draft = reading.draft(String(text.prefix(count)), from: draft, reader: reader) }
        let clock = draft.start.map { calendar.dateComponents([.hour, .minute], from: $0) }
        return [draft.kind.rawValue, draft.title, draft.start.map { Format.dayKey($0) + (draft.hasTime ? String(format: " %02d:%02d", clock!.hour!, clock!.minute!) : "") } ?? "-"].joined(separator: " | ")
    }
    /// The plus of Today (0), of Monday 4 January (5) and of nowhere in particular.
    @Test(arguments: [
        ("Tandarts morgen om 14:00", 0, "event | Tandarts | 2026-12-31 14:00"),
        ("Tandarts om 16:00", 0, "event | Tandarts | 2026-12-30 16:00"),
        ("Melk kopen", 0, "task | Melk kopen | 2026-12-30"),
        ("Kapper om 16:00", 5, "event | Kapper | 2027-01-04 16:00"),
        // It is ten o'clock now, but not yet on Monday.
        ("Kapper om 9:00", 5, "event | Kapper | 2027-01-04 09:00"),
        ("Dentist at 4 pm", 5, "event | Dentist | 2027-01-04 16:00"),
        ("Boeken inleveren", 5, "task | Boeken inleveren | 2027-01-04"),
        // A day in the text goes before the day of the list.
        ("Kapper vrijdag om 16:00", 5, "event | Kapper | 2027-01-01 16:00"),
        ("Kapper 7 januari om 16:00", 5, "event | Kapper | 2027-01-07 16:00"),
        // An hour from now is today.
        ("Oma bellen over een uur", 5, "task | Oma bellen | 2026-12-30 11:00"),
        ("Tandarts morgen om 14:00", nil, "event | Tandarts | 2026-12-31 14:00"),
        ("Bel oma", nil, "task | Bel oma | -"),
        // Short words are words as well.
        ("TV", nil, "task | TV | -"),
        ("ui", nil, "task | ui | -"),
        ("TV kijken morgen om 20:00", nil, "event | TV kijken | 2026-12-31 20:00"),
    ]) func typingKeepsTheTimeAndTheDayOfTheList(_ text: String, _ day: Int?, _ expected: String) { #expect(type(text, on: day) == expected) }

    @Test func whatWasChosenByHandStays() {
        let calendar = Calendar.current, reader = PlannerReader(reference: Self.now), chosen = calendar.date(from: DateComponents(year: 2027, month: 1, day: 8, hour: 12))!
        var reading = QuickAddReading(base: PlannerDraft())
        reading.fixed = [.date]
        let draft = reading.draft("Lunch morgen om 13:00", from: PlannerDraft(kind: .event, start: chosen, hasTime: true), reader: reader)
        #expect(draft.start == chosen && draft.title == "Lunch")
        // A tap at two o'clock in the timeline stays two o'clock.
        let slot = PlannerDraft(kind: .event, start: calendar.date(from: DateComponents(year: 2027, month: 1, day: 8, hour: 14))!, hasTime: true)
        #expect(QuickAddReading(base: slot).draft("Overleg", from: slot, reader: reader).start == slot.start)
    }

    /// "From 9 till 11" is one appointment with an end, in every way people say it.
    @Test(arguments: [
        ("Add the event from 9 till 11", "09:00-11:00"), ("Tomorrow gym 9 till 11", "09:00-11:00"), ("Tomorrow gym from 9-11", "09:00-11:00"), ("Tomorrow gym 9:00–11:00", "09:00-11:00"),
        ("Schedule deep work on Monday from 9 in the morning till 12", "09:00-12:00"), ("Friday between 2 and 4 deep work", "14:00-16:00"),
        ("Zet morgen sporten van 9 tot 11 in mijn agenda", "09:00-11:00"), ("Vrijdag tussen 2 en 4 hoofdstuk 3 lezen", "14:00-16:00"),
    ]) func readsFromTill(_ text: String, _ times: String) {
        let found = read(text)
        #expect(found.count == 1 && found[0].hasPrefix("event") && found[0].hasSuffix(times), "\(found)")
    }

    @Test func putsItInTheCalendarThatWasNamed() {
        #expect(read("Lunch with Tom on Friday at 1. Add this to my personal calendar") == ["event | Lunch with Tom | 2027-01-01 13:00 | #Persoonlijk"])
        #expect(read("Gym tomorrow from 7 till 8. Dinner with Anna on Friday at 7. Add all of these to my personal calendar.").allSatisfy { $0.hasPrefix("event") && $0.hasSuffix("#Persoonlijk") })
        #expect(read("Put dentist on Friday at 3 in my work calendar") == ["event | Dentist | 2027-01-01 15:00 | #Werk"])
    }

    /// A pause to think does not make a new item. The stop comes from speech recognition, not from the speaker.
    @Test(arguments: [
        ("Gym… tomorrow… from 9… till 11", ["event | Gym | 2026-12-31 09:00-11:00"]),
        ("Dinner with. Anna. On Friday at 7.", ["event | Dinner with Anna | 2027-01-01 19:00"]),
        ("Team meeting tomorrow at 9… with Tom… about the budget", ["event | Team meeting with Tom about the budget | 2026-12-31 09:00"]),
        ("Overleg met… met Sanne… morgen om half vier… in lokaal 3.12", ["event | Overleg met Sanne | 2026-12-31 15:30 | @Lokaal 3.12"]),
        ("Ik moet… morgen… Sanne bellen", ["task | Sanne bellen | 2026-12-31"]),
        ("Het verslag… inleveren… voor vrijdag", ["task | Verslag inleveren | 2027-01-01"]),
        ("Uhm… morgen… uh… hardlopen… om 8 uur", ["event | Hardlopen | 2026-12-31 08:00"]),
        ("Buy… milk and eggs", ["task | Buy milk and eggs"]),
        ("Lunch… Sanne… vrijdag om een uur", ["event | Lunch Sanne | 2027-01-01 13:00"]),
    ]) func goesOnAfterAPause(_ text: String, _ expected: [String]) { #expect(read(text) == expected) }

    /// Real new items stay apart, with the same pauses.
    @Test func startsSomethingNewAfterAPause() {
        for stop in [".", "…"] {
            #expect(read("Buy milk\(stop) Call mum\(stop) Gym tomorrow at 7") == ["task | Buy milk", "task | Call mum", "event | Gym | 2026-12-31 07:00"])
            #expect(read("Melk kopen\(stop) Oma bellen\(stop) Vrijdag naar de kapper om 11 uur") == ["task | Melk kopen", "task | Oma bellen", "event | Kapper | 2027-01-01 11:00"])
        }
        #expect(read("Gym tomorrow at 9. Friday at 10.") == ["event | Gym | 2026-12-31 09:00", "event | Gym | 2027-01-01 10:00"])
    }

    @Test func joinsWhatTheUserJoins() {
        var reader = PlannerReader(reference: Self.now)
        #expect(reader.drafts(in: "Running… Vondelpark… Friday at 1").count == 2)
        reader.joined = ["Vondelpark"]
        let drafts = reader.drafts(in: "Running… Vondelpark… Friday at 1")
        #expect(drafts.count == 1 && drafts[0].title == "Running Vondelpark" && drafts[0].hasTime)
    }

    @Test(arguments: [
        ("Dentist on Friday at 3. Remind me a day before and an hour before", ["event | Dentist | 2027-01-01 15:00 | !1440,60"]),
        ("Meeting tomorrow from 2 till 4 with two notifications, one a day before and one 30 minutes before", ["event | Meeting | 2026-12-31 14:00-16:00 | !1440,30"]),
        ("Dentist on Friday at 3 remind me… 1 day… and 2 hours before. Buy milk", ["event | Dentist | 2027-01-01 15:00 | !1440,120", "task | Buy milk"]),
        ("Dinner Friday at 7 remind me two hours before and call mum tomorrow at 5 remind me 10 minutes before", ["event | Dinner | 2027-01-01 19:00 | !120", "task | Call mum | 2026-12-31 17:00 | !10"]),
        ("Tentamen anatomie dinsdag om 13 uur, geef me een week, een dag en twee uur van tevoren een melding", ["event | Tentamen anatomie | 2027-01-05 13:00 | !10080,1440,120"]),
        ("Kapper zaterdag om 11 uur en stuur me een seintje op het moment zelf en 45 minuten van tevoren", ["event | Kapper | 2027-01-02 11:00 | !45,0"]),
        ("Vergadering maandag om 10 uur zonder melding", ["event | Vergadering | 2027-01-04 10:00 | !"]),
        ("Gym tomorrow from 7 till 8. Dinner with Anna on Friday at 7. Remind me an hour before for all of them.", ["event | Gym | 2026-12-31 07:00-08:00 | !60", "event | Dinner with Anna | 2027-01-01 19:00 | !60"]),
        // Not a notification.
        ("Remind me to call mum tomorrow at 5", ["task | Call mum | 2026-12-31 17:00"]),
        ("Meeting an hour before lunch", ["task | Meeting an hour before lunch"]),
    ]) func readsSeveralNotifications(_ text: String, _ expected: [String]) { #expect(read(text) == expected) }

    /// However it is said, the words do not end up in the title and it stays one item.
    @Test(arguments: [
        "Gym on Monday at 7, repeat every week", "Gym on Monday at 7. Repeat every week.", "Gym on Monday at 7… repeat it every single… week", "Gym every single week on Monday at 7", "Gym every weak on Monday at 7", "Gym on Monday at 7 and make it repeat every week",
        "Gym on Monday at 7 each week", "Gym on Mondays at 7", "Every single Monday at 7 gym", "Repeat gym every week on Monday at 7", "Gym on Monday at 7. Every week.", "Gym on Monday at 7 repeat weekly", "Gym Monday at 7 repeat every",
        "Gym maandag om 7 uur, herhaal dit elke week", "Gym elke week op maandag om 7 uur", "Gym maandag om 7 uur… iedere week", "Gym maandag om 7 uur en herhaal dat wekelijks",
    ]) func repeatsEveryWeek(_ text: String) { #expect(read(text) == ["event | Gym | 2027-01-04 07:00 | weekly 1"]) }

    @Test(arguments: [
        ("Gym every Monday and Wednesday at 7", ["event | Gym | 2027-01-04 07:00 | weekly 1 1,3"]),
        ("Run every Tuesday, Thursday and Sunday at 8", ["event | Run | 2026-12-31 08:00 | weekly 1 2,4,7"]),
        ("Gym on Monday at 7 every other week", ["event | Gym | 2027-01-04 07:00 | weekly 2"]),
        ("Om de week op dinsdag papier buiten zetten", ["task | Papier buiten zetten | 2027-01-05 | weekly 2"]),
        ("Pay rent on the 1st of every month", ["task | Pay rent | 2027-01-01 | monthly 1"]),
        ("Clean the kitchen every weekend", ["task | Clean the kitchen | 2027-01-02 | weekly 1 6,7"]),
        ("Gym every Monday at 7 and call mum tomorrow at 5", ["event | Gym | 2027-01-04 07:00 | weekly 1", "task | Call mum | 2026-12-31 17:00"]),
        ("Every time I run I should stretch", ["task | Every time I run I should stretch"]),
    ]) func repeatsInOtherWays(_ text: String, _ expected: [String]) { #expect(read(text) == expected) }

    /// From a sentence that was saved twice under a strange name.
    @Test(arguments: [
        "Add an event for tomorrow… from 5 o'clock… until 10 o'clock… that I'm going to gourmet with my family", "Add an event to my calendar for tomorrow at 5 till 10 pm that I'm going to gourmet with my family",
        "Can you add an event for New Year's Eve that I'm going to gourmet with my family from 5 till 10", "Add an event that I'm going to gourmet with my family tomorrow at 5. Tomorrow at 5 till 10.",
    ]) func saysTheSameOnce(_ text: String) { #expect(read(text) == ["event | Gourmet with my family | 2026-12-31 17:00-22:00"]) }

    @Test func correctsWhatWasSaid() {
        #expect(read("Dentist tomorrow at 5. No, at 6.") == ["event | Dentist | 2026-12-31 18:00"])
        #expect(read("Dentist tomorrow at 5. Sorry, Friday at 6.") == ["event | Dentist | 2027-01-01 18:00"])
    }

    /// The server gets whole sentences and does not know about notifications.
    @Test func keepsNotificationsWhenTheServerAnswers() throws {
        let reader = PlannerReader(reference: Self.now), text = "Dinner with… Anna… on Friday at 7, remind me a day and an hour before. Buy milk"
        #expect(reader.whole(text) == "Dinner with Anna on Friday at 7. Buy milk")
        let answer = [try #require(PlannerExtractor.draft(["title": "Buy milk"])), try #require(PlannerExtractor.draft(["title": "Dinner with Anna", "kind": "event", "date": "2027-01-01", "time": "19:00"]))]
        #expect(PlannerReader.keep(of: reader.drafts(in: text), in: answer).map { $0.alerts?.map(\.rawValue) } == [nil, [1440, 60]])
    }

    /// Something with a time is an appointment, unless it is clearly something to do.
    @Test func choosesBetweenAppointmentAndTask() {
        #expect(read("Run club on Sunday at 9:45").first?.hasPrefix("event") == true)
        #expect(read("Haircut on Saturday at 11").first?.hasPrefix("event") == true)
        #expect(read("Remind me to call mum tomorrow at 5").first?.hasPrefix("task") == true)
        #expect(read("Call the bank tomorrow at 10").first?.hasPrefix("task") == true)
    }

    /// A person is not a place, and dinner is in the evening.
    @Test func knowsPeopleAndMeals() {
        #expect(read("zaterdag om zeven uur eten bij Sanne") == ["event | Eten bij Sanne | 2027-01-02 19:00"])
        #expect(read("morgenochtend om 8 uur ontbijt met Tom") == ["event | Ontbijt met Tom | 2026-12-31 08:00"])
    }

    /// A place that is mentioned in a voice note becomes the place of the appointment.
    @Test func momentsInVoiceNotesKeepTheirPlace() throws {
        let moment = try #require(SpokenDateReader(reference: Self.now).moments(in: "Morgen om acht uur heb ik een afspraak in het Amsterdam UMC.").first)
        let draft = PlannerReader(reference: Self.now).draft(for: moment)
        #expect(draft.title == "Afspraak" && draft.kind == .event && draft.place?.name == "Amsterdam UMC" && draft.start == moment.start)
    }

    @Test func takesTheAnswerOfTheServer() throws {
        let value: JSONValue = ["kind": "event", "title": "Overleg", "date": "2027-01-01", "time": "23:30", "end_time": "00:30", "location": "Coffee Company", "priority": 2, "recurrence": ["frequency": "weekly", "interval": 2]]
        let draft = try #require(PlannerExtractor.draft(value))
        #expect(draft.kind == .event && draft.hasTime && draft.minutes == 60 && draft.place?.name == "Coffee Company" && draft.priority == .medium && draft.repeats == .init(frequency: .weekly, interval: 2))
        #expect(PlannerExtractor.draft(["title": " "]) == nil)
        // An appointment without a day cannot be in a calendar.
        #expect(PlannerExtractor.draft(["title": "Kapper", "kind": "event"])?.kind == .task)
    }
}

struct PlannerItemTests {
    private let list = PlannerList(id: "a", name: "Werk", account: "", hex: 0, isWritable: true)
    private let day = Calendar.current.startOfDay(for: Date(timeIntervalSince1970: 1_798_600_000))
    private func item(_ title: String, _ kind: PlannerItem.Kind, _ from: Double?, _ to: Double? = nil, priority: PlannerPriority = .none, hasTime: Bool = true) -> PlannerItem {
        PlannerItem(id: title, sourceID: title, kind: kind, title: title, start: from.map { day.addingTimeInterval($0 * 3600) }, end: to.map { day.addingTimeInterval($0 * 3600) }, hasTime: hasTime, priority: priority, list: list)
    }

    @Test func ordersADay() {
        let items = [item("los", .task, 0, hasTime: false), item("belangrijk", .task, 0, priority: .high, hasTime: false), item("middag", .task, 14), item("ochtend", .event, 9, 10), item("feestdag", .event, 0, 24, hasTime: false)]
        #expect(items.sorted(by: PlannerItem.order).map(\.title) == ["feestdag", "ochtend", "middag", "belangrijk", "los"])
    }

    @Test func lateOnlyWhenTheDayHasPassed() {
        let noon = day.addingTimeInterval(12 * 3600)
        #expect(!item("vanochtend", .task, 9).isOverdue(at: noon))
        #expect(item("gisteren", .task, -3).isOverdue(at: noon))
        #expect(item("gisteren, hele dag", .task, -24, hasTime: false).isOverdue(at: noon))
        #expect(!item("afspraak", .event, -3, -2).isOverdue(at: noon))
    }

    /// A time warns before it starts, a whole day at nine in the morning.
    @Test func alertsComeOnTime() {
        var draft = PlannerDraft(item("a", .event, 15))
        draft.alerts = [.quarter, .day, .quarter]
        #expect(PlannerStore.alarmDates(draft) == [day.addingTimeInterval(-9 * 3600), day.addingTimeInterval(14.75 * 3600)])
        draft.alerts = []
        #expect(PlannerStore.alarmDates(draft).isEmpty)
        // A whole day warns at nine in the morning, once a day.
        draft.move(to: day, hasTime: false)
        draft.alerts = [.day, .hour, .atTime]
        let morning = Calendar.current.date(bySettingHour: 9, minute: 0, second: 0, of: day)!
        #expect(PlannerStore.alarmDates(draft) == [Calendar.current.date(byAdding: .day, value: -1, to: morning)!, morning])
    }

    @Test func itemsAtTheSameTimeShareTheWidth() {
        let blocks = PlannerBlock.arrange([item("a", .event, 10, 12), item("b", .event, 11, 13), item("c", .event, 12, 13), item("d", .event, 15, 16), item("nacht", .event, 23, 26)], on: day)
        #expect(blocks.map(\.columns) == [2, 2, 2, 1, 1])
        #expect(blocks.map(\.column) == [0, 1, 0, 0, 0])
        // The first runs on under the second, which starts an hour later. The third would cover the second.
        #expect(blocks.map(\.right) == [2, 2, 1, 1, 1])
        #expect(blocks.last?.length == 1)
    }

    /// On 28 March 2027 the clock goes from two to three. An appointment at ten still stands at ten.
    @Test func blocksStandOnTheClock() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "Europe/Amsterdam"))
        for (month, date) in [(3, 28), (10, 31), (1, 4)] {
            func at(_ hour: Int, _ minute: Int = 0) -> Date { calendar.date(from: DateComponents(year: 2027, month: month, day: date, hour: hour, minute: minute))! }
            func event(_ title: String, _ start: Date, _ end: Date) -> PlannerItem { PlannerItem(id: title, sourceID: title, kind: .event, title: title, start: start, end: end, hasTime: true, list: list) }
            let blocks = PlannerBlock.arrange([event("ten", at(10), at(11, 30)), event("night", at(0).addingTimeInterval(-7_200), at(7)), event("late", at(23), at(23, 59)), event("deadline", at(17), at(17))], on: at(12), calendar: calendar)
            #expect(blocks.map(\.item.title) == ["night", "ten", "deadline", "late"])
            #expect(blocks.map(\.from) == [0, 10, 17, 23] && blocks[0].length == 7 && blocks[1].length == 1.5 && blocks[2].length == 0.4)
        }
    }

    /// A holiday of five days keeps its length on another day.
    @Test func aMovedPeriodKeepsItsDays() throws {
        var draft = PlannerDraft(item("Holiday", .event, 0, 4 * 24, hasTime: false))
        let next = try #require(Calendar.current.date(byAdding: .day, value: 7, to: day))
        draft.move(to: next, hasTime: false)
        #expect(draft.start == next && draft.end.map { Calendar.current.dateComponents([.day], from: next, to: $0).day } == 4)
    }

    /// The later block lies on top of the lower part of the first, so the text of the first stays above it.
    @Test func aBlockKnowsWhereItIsCovered() {
        let blocks = PlannerBlock.arrange([item("a", .event, 10, 12), item("b", .event, 11, 13), item("d", .event, 15, 16)], on: day)
        #expect(blocks.map(\.cover) == [1, nil, nil] && !blocks.contains(where: \.isTucked))
        // Travel that ends five minutes into the workout: both keep nearly the whole width when one line is readable in between.
        func morning(home: Double) -> [PlannerItem] { [item("Travel", .event, 5.75, 6.1), item("Gym", .event, 6, 6.75), item("Home", .event, home, 7.1)] }
        #expect(PlannerBlock.arrange(morning(home: 6.75), on: day, titleRoom: 0.24).map(\.isTucked) == [false, true, false])
        // Not when the next one begins before the workout ends, and not when there is no room for a line in between.
        #expect(PlannerBlock.arrange(morning(home: 6.7), on: day, titleRoom: 0.24).allSatisfy { !$0.isTucked } && PlannerBlock.arrange(morning(home: 6.75), on: day).allSatisfy { !$0.isTucked })
    }

    private func fit(_ title: String, _ width: CGFloat, _ height: CGFloat, repeats: Bool = false, isWeek: Bool = false, place: Bool = false) -> PlannerBlockText {
        PlannerBlockText.fit(title: title, start: "09:00", end: "13:00", hasPlace: place, isRepeating: repeats, size: CGSize(width: width, height: height), style: .make(isWeek: isWeek, size: .large))
    }
    @Test func aBlockShowsTheTimesWhenThereIsRoom() {
        // A day: start and end with a clock, then the place. Without room for a second line they stand next to the title.
        let wide = fit("Work", 300, 220, place: true)
        #expect(wide.clock == .line && wide.showsClock && wide.showsPlace && wide.lines == 1 && wide.corner == nil)
        #expect(fit("Travel", 300, 16).clock == .beside && fit("Travel", 60, 16).clock == .none)
        // A week: the end stands below the start, and a long title is not cut off for it.
        let narrow = fit("Work", 39, 200, isWeek: true)
        #expect(narrow.clock == .stack && narrow.showsClock)
        let short = fit("Meal prep and cooking", 39, 42, isWeek: true)
        #expect(short.clock == .none && short.lines == 3)
        #if os(iOS)
        // A Mac has wider columns, and measures a line a little lower.
        #expect(fit("Dinner with Anna", 39, 52, isWeek: true).clock == .none && fit("Dinner with Anna", 39, 60, isWeek: true).clock == .start)
        #endif
        // A word that is just too wide gets smaller. When there is no room for all pieces, every word shows how it starts.
        #expect(fit("Lecture on pain", 39, 100, isWeek: true).scale < 1 && fit("Work", 39, 100, isWeek: true).scale == 1)
        #expect(fit("Physiotherapy practice", 34, 32, isWeek: true).title.components(separatedBy: "\n").map { $0.prefix(3) } == ["Phy", "pra"])
        // A task has no end.
        #expect(PlannerBlockText.fit(title: "Call", start: "09:00", end: nil, isRepeating: false, size: CGSize(width: 200, height: 60), style: .make(isWeek: false, size: .large)).clock == .line)
    }
    @Test func theTitleMakesRoomForTheRepeatIcon() {
        let style = PlannerBlockText.Style.make(isWeek: false, size: .large), title = "Strength training with the group"
        let text = fit(title, 120, 120, repeats: true)
        let rows = text.title.components(separatedBy: "\n")
        #expect(text.corner == .top && rows.count == 2 && PlannerBlockText.measure(rows[0], style.title) <= 120 - style.icon && rows.joined(separator: " ") == title)
        #expect(fit(title, 120, 120).title == title && fit("Gym", 120, 120, repeats: true).title == "Gym")
        // A first word that needs the whole line keeps it, and the icon goes to the lower corner when that is free.
        #expect(fit("Morning", 46, 100, repeats: true, isWeek: true).corner == .bottom && fit("Morning", 46, 14, repeats: true, isWeek: true).corner == nil)
    }
    @Test func wrapsBetweenWordsAndLongWordsBetweenLetters() {
        let font = PlatformFont.systemFont(ofSize: 11, weight: .semibold)
        #expect(PlannerBlockText.wrap("Run Club", first: 30, rest: 30, font: font) == ["Run", "Club"])
        let rows = PlannerBlockText.wrap("Verjaardagsfeest", first: 40, rest: 40, font: font)
        #expect(rows.count > 1 && rows.joined() == "Verjaardagsfeest" && rows.allSatisfy { PlannerBlockText.measure($0, font) <= 40 })
        #expect(PlannerBlockText.wrap("", first: 40, rest: 40, font: font) == [""])
    }

    /// The corner shows the assistant when today is in view, and the way back to today when it is not.
    @Test func knowsWhenTodayIsInView() {
        let calendar = Calendar.current, today = calendar.startOfDay(for: .now)
        func day(_ count: Int) -> Date { calendar.date(byAdding: .day, value: count, to: today)! }
        for layout in UpcomingView.Layout.allCases { #expect(layout.showsToday(from: today) && !layout.showsToday(from: day(7)) && !layout.showsToday(from: day(-7))) }
        #expect(!UpcomingView.Layout.day.showsToday(from: day(1)) && !UpcomingView.Layout.agenda.showsToday(from: day(1)))
        #expect(UpcomingView.Layout.timeline.showsToday(from: day(2)) && !UpcomingView.Layout.timeline.showsToday(from: day(3)))
        let monday = PlannerTimeline.start(of: 0, count: 7)
        for index in 0..<7 { #expect(UpcomingView.Layout.week.showsToday(from: calendar.date(byAdding: .day, value: index, to: monday)!)) }
    }

    /// A public holiday in two calendars is one line. Two real appointments in one calendar stay two.
    @Test func showsTheSameAppointmentOnce() {
        let other = PlannerList(id: "b", name: "Feestdagen", account: "", hex: 0, isWritable: false)
        func copy(_ item: PlannerItem, _ id: String, in list: PlannerList) -> PlannerItem { var item = item; (item.id, item.list) = (id, list); return item }
        let day = item("Nieuwjaarsdag", .event, 0, 24, hasTime: false), gym = item("Gym", .event, 9, 10)
        let found = PlannerStore.once([copy(day, "x", in: other), day, gym, copy(gym, "y", in: list), item("Gym", .event, 11, 12)])
        #expect(found.map(\.id) == ["Nieuwjaarsdag", "Gym", "y", "Gym"])
    }

    @Test func turnsWholePages() {
        let monday = PlannerTimeline.start(of: 0, count: 7)
        #expect(PlannerTimeline.page(of: monday.addingTimeInterval(6.5 * 86_400), count: 7) == 0 && PlannerTimeline.page(of: monday.addingTimeInterval(-3600), count: 7) == -1)
        for count in [1, 3, 7] { for page in [-20, -1, 0, 1, 30] { #expect(PlannerTimeline.page(of: PlannerTimeline.start(of: page, count: count), count: count) == page) } }
    }

    @Test func movingKeepsTimeAndLength() {
        var draft = PlannerDraft(item("a", .event, 10, 11.5))
        let next = Calendar.current.date(byAdding: .day, value: 3, to: day)!
        draft.setDay(next)
        #expect(draft.start == Calendar.current.date(bySettingHour: 10, minute: 0, second: 0, of: next) && draft.minutes == 90)
        draft.move(to: nil, hasTime: false)
        #expect(draft.start == nil && draft.kind == .task)
    }

    /// A holiday as a task is due on its last day, also when the switch comes before the rest of the words.
    @Test func aPeriodBecomesATaskOnItsLastDay() throws {
        let last = try #require(Calendar.current.date(byAdding: .day, value: 4, to: day))
        var draft = PlannerDraft(item("Holiday", .event, 0, 4 * 24, hasTime: false))
        draft.original = nil
        #expect(draft.chosen(.task).start == last && draft.chosen(.task).end == nil)
        var reading = QuickAddReading(base: PlannerDraft())
        reading.fixed = [.kind]
        let typed = reading.draft("vakantie van 4 tot 8 januari", from: PlannerDraft(kind: .task), reader: PlannerReader(reference: day))
        #expect(typed.kind == .task && typed.end == nil && typed.start.map { Calendar.current.component(.day, from: $0) } == 8)
    }
    /// There and back again is no change: it stays in its list, with its own notification.
    @Test func switchingBackChangesNothing() {
        var mine = item("a", .task, 10)
        mine.alerts = [.hour]
        let draft = PlannerDraft(mine), back = draft.chosen(.event).chosen(.task)
        #expect(draft.chosen(.event).alerts == nil && back.listID == "a" && back.alerts == [.hour] && back.start == draft.start)
    }
    /// Somebody has to see on which day a festival ends. A night out needs only the clock.
    @Test func severalDaysNameTheLastOne() {
        let friday = item("Festival", .event, 18, 18 + 42), night = item("Night", .event, 23, 25)
        #expect(PlannerText.times(friday.start!, friday.end).contains(" – ") && !PlannerText.times(night.start!, night.end).contains(" – "))
        let weekday = Date.FormatStyle.dateTime.weekday(.abbreviated).locale(AppLanguage.current)
        #expect(PlannerText.times(friday.start!, friday.end).contains(friday.end!.formatted(weekday)) && PlannerText.when(friday.start, friday.end, hasTime: true).contains(friday.end!.formatted(weekday)))
    }

    @Test func switchingKeepsTheMoment() {
        let draft = PlannerDraft(item("a", .task, 10)), event = draft.switched(now: day)
        #expect(event.kind == .event && event.start == draft.start && event.switched(now: day).kind == .task)
        // A calendar cannot hold something without a day.
        #expect(PlannerDraft(kind: .task, title: "x").switched(now: day).start == day)
    }

    @Test func whatWasAddedTogetherStaysTogether() {
        let one = UUID(), two = UUID()
        func entry(_ title: String, _ batch: UUID, _ ago: Double) -> PlannerLogEntry { .init(batch: batch, date: day.addingTimeInterval(-ago), origin: .voice, itemID: title, title: title) }
        let entries = [entry("c", two, 0), entry("b", one, 99), entry("a", one, 100), entry("oud", UUID(), 15 * 86_400)]
        let batches = PlannerLog.batches(PlannerLog.kept(entries, now: day))
        #expect(batches.map { $0.entries.map(\.title) } == [["c"], ["a", "b"]])
    }
}

@Suite(.serialized) struct SavedPackTests {
    /// Studying starts from the copy on the phone and does not wait for the network.
    @Test func cardsStartWithoutWaiting() async throws {
        let store = StudyProgressStore.shared, id = "test-saved-pack"
        store.activate()
        let pack: JSONValue = ["study_pack_id": .string(id), "title": "Test", "content_revision": "1", "flashcards": [["front": "Vraag", "back": "Antwoord"], ["front": "Twee", "back": "Drie"]]]
        SessionPackLoader.keep(pack, in: store.cache)
        defer { store.cache.remove("pack-" + id) }
        let model = StudySessionModel(StudyRequest(packIDs: [id], mode: .flashcards)), start = ContinuousClock.now
        await model.load()
        #expect(start.duration(to: .now) < .seconds(1))
        guard case .studying = model.phase else { Issue.record("The session is not open"); return }
        #expect(model.flashcards.order.count == 2)
    }

    /// With this order the cards come as they were added, also when another round was left halfway or many are known already.
    @Test func cardsComeAsInTheList() async throws {
        let store = StudyProgressStore.shared, id = "test-list-order"
        store.activate()
        let cards: [JSONValue] = (0..<30).map { ["front": .string("Card \($0)"), "back": .string("Answer \($0)")] }, pack: JSONValue = ["study_pack_id": .string(id), "title": "Test", "content_revision": "1", "flashcards": .array(cards)]
        SessionPackLoader.keep(pack, in: store.cache)
        let kept: StudySettings? = store.files.read("settings")
        defer { store.forget(id); store.files.remove("place-\(id)-flashcards"); if let kept { store.files.write("settings") { kept } } else { store.files.remove("settings") } }
        func open(_ mode: StudyRequest.Mode = .flashcards) async -> StudySessionModel { let model = StudySessionModel(StudyRequest(packIDs: [id], mode: mode)); await model.load(); return model }
        func fronts(_ model: StudySessionModel) -> [String] { model.flashcards.order.compactMap { model.card($0)?.front } }
        let list = (0..<30).map { "Card \($0)" }

        var settings = StudySettings()
        settings.slots = ReviewPreset.random.slots
        store.files.write("settings") { [settings] in settings }
        let shuffled = await open()
        #expect(fronts(shuffled) != list && Set(fronts(shuffled)) == Set(list))
        shuffled.show(cardAt: 7)
        shuffled.savePlace()

        settings.keepsListOrder = true
        store.files.write("settings") { [settings] in settings }
        let listed = await open()
        #expect(fronts(listed) == list && listed.flashcards.index == 0)
        // A round in this order goes on where it was left.
        listed.show(cardAt: 4)
        listed.savePlace()
        let again = await open()
        #expect(fronts(again) == list && again.flashcards.index == 4)
        // Learn takes twenty at a time: first the ones that are not known yet.
        store.files.remove("place-\(id)-flashcards")
        for index in 0..<5 { store.review(id, "fc_\(index)", .easy) }
        let learn = await open(.learn)
        #expect(Set(learn.learn.steps.compactMap { learn.card($0.id)?.front }) == Set(list[5..<25]))
    }

    /// Thirty questions, twenty at a time. And cards that are typed right but stay hard are done for today.
    @Test func everyKindOfRoundEnds() async throws {
        let store = StudyProgressStore.shared, id = "test-rounds"
        store.activate()
        let cards: [JSONValue] = (0..<12).map { ["front": .string("Card \($0)"), "back": .string("Answer \($0)")] }
        let questions: [JSONValue] = (0..<30).map { ["question": .string("Question \($0)"), "options": ["a", "b", "c", "d"], "answer": "a", "explanation": ""] }
        SessionPackLoader.keep(["study_pack_id": .string(id), "title": "Test", "content_revision": "1", "flashcards": .array(cards), "test_questions": .array(questions)], in: store.cache)
        let kept: StudySettings? = store.files.read("settings")
        defer { store.forget(id); store.files.remove("place-\(id)-test"); store.files.remove("place-\(id)-write"); if let kept { store.files.write("settings") { kept } } else { store.files.remove("settings") } }
        var settings = StudySettings()
        settings.limit = 20
        store.files.write("settings") { [settings] in settings }
        let test = StudySessionModel(StudyRequest(packIDs: [id], mode: .test))
        await test.load()
        func round() -> [String] { let ids = test.test.order; for _ in ids { test.answer("a"); test.nextQuestion() }; if case .studying = test.phase { test.conclude() }; return ids }
        let first = round()
        #expect(first.count == 20 && test.itemsLeft == 10)
        test.begin(.test, fresh: true, goesOn: true)
        let second = round()
        #expect(second.count == 10 && Set(second).isDisjoint(with: first) && test.itemsLeft == 0)

        for index in 0..<12 { store.review(id, "fc_\(index)", .hard) }
        let write = StudySessionModel(StudyRequest(packIDs: [id], mode: .flashcards))
        await write.load()
        #expect(write.itemsLeft == 0)
    }

    /// Twenty at a time: the next round has other cards, also in a random order, until none is left.
    @Test func aLimitGoesOnWithTheNextCards() async throws {
        let store = StudyProgressStore.shared, id = "test-next-round"
        store.activate()
        // A run that just ended can be closed before its files are gone.
        store.forget(id)
        store.files.remove("place-\(id)-flashcards")
        let cards: [JSONValue] = (0..<50).map { ["front": .string("Card \($0)"), "back": .string("Answer \($0)")] }, pack: JSONValue = ["study_pack_id": .string(id), "title": "Test", "content_revision": "1", "flashcards": .array(cards)]
        SessionPackLoader.keep(pack, in: store.cache)
        let kept: StudySettings? = store.files.read("settings")
        defer { store.forget(id); store.files.remove("place-\(id)-flashcards"); if let kept { store.files.write("settings") { kept } } else { store.files.remove("settings") } }
        var settings = StudySettings()
        (settings.limit, settings.slots) = (20, ReviewPreset.random.slots)
        store.files.write("settings") { [settings] in settings }
        let model = StudySessionModel(StudyRequest(packIDs: [id], mode: .flashcards))
        await model.load()
        func round(_ action: ReviewAction = .good) -> Set<String> {
            let cards = Set(model.flashcards.order)
            for _ in cards { model.rate(action) }
            return cards
        }
        let first = round()
        #expect(first.count == 20 && model.itemsLeft == 30)
        model.begin(.flashcards, fresh: true, goesOn: true)
        let second = round()
        #expect(second.count == 20 && second.isDisjoint(with: first) && model.itemsLeft == 10)
        // What was not known comes back in the round after it.
        model.begin(.flashcards, fresh: true, goesOn: true)
        let third = round(.retry)
        #expect(third.count == 10 && model.itemsLeft == 10)
        model.begin(.flashcards, fresh: true, goesOn: true)
        #expect(round() == third && model.itemsLeft == 0)
    }
}

struct SpeechTextTests {
    /// The check mark stops the recogniser, which then gives its last sentence once more.
    @Test(arguments: ["Gym on Monday at 7 repeat every week", "Gym on Monday at 7, repeat every week.", "Gym on Monday at seven. Repeat every week"])
    func theLastSentenceComesOnce(again: String) {
        var text = SpeechText()
        text.take("Gym on Monday", ends: false, from: 1)
        text.take("Gym on Monday at 7 repeat every weak", ends: false, from: 1)
        text.close()
        text.take(again, ends: true, from: 1)
        #expect(text.text == again)
        // Going on after the pause adds to it.
        text.take("Buy milk", ends: false, from: 2)
        #expect(text.text.hasPrefix(again) && text.text.hasSuffix(" Buy milk"))
    }
    @Test func aFinishedSentenceComesOnceToo() {
        var text = SpeechText()
        text.take("Dentist on Tuesday at 3", ends: true, from: 1)
        text.take("Dentist on Tuesday at 3", ends: true, from: 1)
        #expect(text.text == "Dentist on Tuesday at 3")
        text.close()
        text.take("Dentist on Tuesday at 3.", ends: true, from: 1)
        #expect(text.text == "Dentist on Tuesday at 3.")
    }
    /// Some versions of iOS repeat everything after each sentence, others only give the new one.
    @Test func bothKindsOfRecogniserGiveTheSame() {
        var whole = SpeechText(), parts = SpeechText()
        whole.take("Gym on Monday at 7", ends: true, from: 1)
        whole.take("Gym on Monday at 7 buy", ends: false, from: 1)
        whole.take("Gym on Monday at 7 buy milk", ends: true, from: 1)
        whole.take("Gym on Monday at 7 buy milk call mum tomorrow", ends: true, from: 1)
        #expect(whole.text == "Gym on Monday at 7 buy milk call mum tomorrow")
        for said in ["Gym", "Gym on Monday", "Gym on Monday at 7"] { parts.take(said, ends: said.hasSuffix("7"), from: 1) }
        for said in ["buy", "buy milk"] { parts.take(said, ends: said.hasSuffix("milk"), from: 1) }
        parts.close()
        parts.take("buy milk", ends: true, from: 1)
        #expect(parts.text == "Gym on Monday at 7… buy milk")
    }
    @Test func aNewSentenceWithTheSameWordsStays() {
        var text = SpeechText()
        text.take("Gym on Monday at 7", ends: true, from: 1)
        for said in ["Gym", "Gym on", "Gym on Wednesday at 7"] { text.take(said, ends: false, from: 1) }
        #expect(text.text == "Gym on Monday at 7… Gym on Wednesday at 7")
        #expect(!SpeechText.isAgain("Gym on Wednesday at 7", "Gym on Monday at 7") && !SpeechText.isAgain("Gym on Monday at 8", "Gym on Monday at 7") && SpeechText.isAgain("Gym on Monday at 7:30", "Gym on Monday at 7"))
    }
    /// What was said just before stays when only the last sentence comes again.
    @Test func aShortSentenceBeforeItStays() {
        var text = SpeechText()
        for said in ["Buy milk", "Gym on Monday at 7", "gym on Monday at seven."] { text.take(said, ends: true, from: 1) }
        #expect(text.text == "Buy milk… gym on Monday at seven.")
        text.close()
        text.take("Gym on Monday at 7", ends: true, from: 1)
        #expect(text.text == "Buy milk… Gym on Monday at 7")
        text.take("Buy milk gym on Monday at 7", ends: true, from: 1)
        #expect(text.text == "Buy milk gym on Monday at 7")
    }
    @Test func theLastWordsAreNotLost() {
        var text = SpeechText()
        text.take("Buy milk", ends: true, from: 1)
        text.close()
        // Said just before the check mark, and only now recognised.
        text.take("Call mum tomorrow", ends: true, from: 1)
        #expect(text.text == "Buy milk… Call mum tomorrow")
        text.take("mum tomorrow", ends: true, from: 1)
        #expect(text.text == "Buy milk… Call mum tomorrow")
    }
    @Test func laterVersionsReplaceEarlierOnes() {
        var text = SpeechText()
        for said in ["Ik moet", "Ik moet morgen", "Ik moet morgen Sanne bellen"] { text.take(said, ends: false) }
        #expect(text.text == "Ik moet morgen Sanne bellen")
        // The recogniser also shortens what it heard.
        text.take("Ik moet morgen Sanne", ends: false)
        #expect(text.text == "Ik moet morgen Sanne")
    }
    @Test func nothingIsLostAfterASilence() {
        var text = SpeechText()
        text.take("Ik moet morgen Sanne bellen", ends: false)
        // Starts again without saying that the sentence ended.
        text.take("en", ends: false)
        text.take("en vrijdag naar de tandarts", ends: true)
        text.take("Melk kopen", ends: false)
        #expect(text.text == "Ik moet morgen Sanne bellen… en vrijdag naar de tandarts… Melk kopen")
    }
}

struct PlannerCardTests {
    private let monday = Calendar.current.date(from: DateComponents(year: 2027, month: 1, day: 4, hour: 7))!
    private func draft(_ title: String, _ start: Date? = nil, source: String = "") -> PlannerDraft {
        var draft = PlannerDraft(kind: start == nil ? .task : .event, title: title, start: start, hasTime: start != nil)
        draft.source = source.isEmpty ? title : source
        return draft
    }

    /// The server reads the text again and gives other titles and another order.
    @Test func aChangedCardDoesNotComeBackNextToItself() {
        let cards = [draft("Milk"), draft("Gym", monday)]
        var edited = cards[1]
        edited.title = "Gym with Tom"
        edited.move(to: monday.addingTimeInterval(3600), hasTime: true)
        let changed = [edited.id: PlannerCards.Edit(before: cards[1], after: edited)], shown = [cards[0], edited]
        for found in [[draft("Go to the gym", monday), draft("Buy milk")], [draft("Eggs"), draft("Milk"), draft("Gym", monday)], [draft("Workout", monday), draft("Milk"), draft("Eggs")]] {
            let next = PlannerCards.next(found, cards: shown, changed: changed, removed: [])
            #expect(next.count == found.count && next.count { $0.start != nil } == 1 && next.contains(edited), "\(next.map(\.title))")
            #expect(Set(next.map(\.id)).count == next.count)
        }
    }
    @Test func whatWasRemovedStaysAway() {
        let gym = draft("Gym", monday, source: "Gym on Monday at 7"), other = draft("Gym", monday.addingTimeInterval(2 * 86_400), source: "Gym on Wednesday at 7")
        #expect(PlannerCards.next([draft("Gym session", monday), other], cards: [], changed: [:], removed: [gym]).map(\.start) == [other.start])
    }
    @Test func theSameThingIsNotAddedTwice() {
        var item = PlannerItem(id: "1", sourceID: "1", kind: .event, title: "gym ", start: monday, hasTime: true, list: PlannerList(id: "a", name: "A", account: "", hex: 0, isWritable: true))
        var weekly = draft("Gym", monday)
        #expect(PlannerStore.isTwin(item, of: weekly) && !PlannerStore.isTwin(item, of: draft("Gym", monday.addingTimeInterval(3600))) && !PlannerStore.isTwin(item, of: draft("Gym")))
        weekly.repeats = PlannerRepeat(frequency: .weekly)
        #expect(!PlannerStore.isTwin(item, of: weekly))
        item.repeats = weekly.repeats
        #expect(PlannerStore.isTwin(item, of: weekly))
    }
    /// "Added for tomorrow 14:00", but a weekday keeps its capital in English.
    @Test func daysInsideASentence() {
        let english = Locale(identifier: "en_GB"), dutch = Locale(identifier: "nl_NL")
        #expect(["Tomorrow 14:00", "Monday 16:00", "Saturday", "1 Jan", "Mon 4 – Fri 8 Jan"].map { PlannerText.inSentence($0, locale: english) } == ["tomorrow 14:00", "Monday 16:00", "Saturday", "1 Jan", "Mon 4 – Fri 8 Jan"])
        #expect(["Morgen 14:00", "Maandag 16:00", "Zaterdag", "1 jan", "ma 4 – vr 8 jan"].map { PlannerText.inSentence($0, locale: dutch) } == ["morgen 14:00", "maandag 16:00", "zaterdag", "1 jan", "ma 4 – vr 8 jan"])
    }
}
