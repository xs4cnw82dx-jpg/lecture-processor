import Foundation
import Testing
@testable import LectureProcessor

/// Things that go on for days, said on Wednesday 30 December 2026 at 10:00.
struct PeriodTests {
    private static let now = Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 30, hour: 10))!
    private var reader: PlannerReader { PlannerReader(reference: Self.now, lists: ["Werk"], calendars: ["Persoonlijk"]) }
    private func text(_ draft: PlannerDraft) -> String {
        func clock(_ date: Date) -> String { let parts = Calendar.current.dateComponents([.hour, .minute], from: date); return String(format: "%02d:%02d", parts.hour!, parts.minute!) }
        var parts = [draft.kind.rawValue, draft.title]
        if let start = draft.start {
            parts.append(draft.hasTime ? Format.dayKey(start) + " " + clock(start) + (draft.end.map { "-" + clock($0) } ?? "") : [start, draft.end].compactMap { $0.map { Format.dayKey($0) } }.joined(separator: " to "))
        }
        if let place = draft.place { parts.append("@" + place.name) }
        if let rule = draft.repeats { parts.append("\(rule.frequency.rawValue)") }
        return parts.joined(separator: " | ")
    }

    @Test(arguments: [
        ("Vakantie van 4 tot 8 januari", "event | Vakantie | 2027-01-04 to 2027-01-08"),
        ("vakantie van 4 t/m 8 januari", "event | Vakantie | 2027-01-04 to 2027-01-08"),
        ("vakantie van 4 tot en met 8 januari", "event | Vakantie | 2027-01-04 to 2027-01-08"),
        ("vakantie 4 tot 8 januari", "event | Vakantie | 2027-01-04 to 2027-01-08"),
        ("vakantie 4-8 januari", "event | Vakantie | 2027-01-04 to 2027-01-08"),
        ("vakantie 4 – 8 januari", "event | Vakantie | 2027-01-04 to 2027-01-08"),
        ("van vier tot acht januari vakantie", "event | Vakantie | 2027-01-04 to 2027-01-08"),
        ("Van de 4e tot de 8e januari vakantie", "event | Vakantie | 2027-01-04 to 2027-01-08"),
        ("ik heb van 4 tot en met 8 januari stage in Utrecht", "event | Stage | 2027-01-04 to 2027-01-08 | @Utrecht"),
        ("vakantie van maandag 4 tot vrijdag 8 januari", "event | Vakantie | 2027-01-04 to 2027-01-08"),
        ("vakantie van maandag 4 januari tot en met vrijdag 8 januari", "event | Vakantie | 2027-01-04 to 2027-01-08"),
        // It began the day before yesterday.
        ("logeren van 28 december tot 3 januari", "event | Logeren | 2026-12-28 to 2027-01-03"),
        ("logeren van 28 tot 3 januari", "event | Logeren | 2026-12-28 to 2027-01-03"),
        ("vakantie van 26 februari tot 7 maart", "event | Vakantie | 2027-02-26 to 2027-03-07"),
        ("vakantie van 4-1 tot 8-1", "event | Vakantie | 2027-01-04 to 2027-01-08"),
        ("vakantie van maandag tot vrijdag", "event | Vakantie | 2027-01-04 to 2027-01-08"),
        ("vakantie van maandag tot en met vrijdag", "event | Vakantie | 2027-01-04 to 2027-01-08"),
        ("festival van donderdag tot zondag", "event | Festival | 2026-12-31 to 2027-01-03"),
        ("van morgen tot vrijdag bij oma logeren", "event | Bij oma logeren | 2026-12-31 to 2027-01-01"),
        ("vakantie van volgende week maandag tot en met woensdag", "event | Vakantie | 2027-01-04 to 2027-01-06"),
        ("vakantie van de 4e tot de 8e", "event | Vakantie | 2027-01-04 to 2027-01-08"),
        ("cursus maandag - woensdag", "event | Cursus | 2027-01-04 to 2027-01-06"),
        ("vakantie van 14 februari tot zaterdag", "event | Vakantie | 2027-02-14 to 2027-02-20"),
        ("vakantie van maandag tot 2 januari", "event | Vakantie | 2026-12-28 to 2027-01-02"),
        ("ik ben van 4 tot 8 januari in Londen", "event | Londen | 2027-01-04 to 2027-01-08 | @Londen"),
        ("vakantie van 28 december tot vrijdag", "event | Vakantie | 2026-12-28 to 2027-01-01"),
        ("weekendje weg van vrijdagmiddag tot zondagavond", "event | Weekendje weg | 2027-01-01 to 2027-01-03"),
        ("stage van 1 februari tot 30 juni 2028", "event | Stage | 2028-02-01 to 2028-06-30"),
        ("stage van 1 februari tot 30 juni 9:00-17:00", "event | Stage 9:00-17:00 | 2027-02-01 to 2027-06-30"),
    ]) func readsDutchPeriods(_ said: String, _ expected: String) {
        #expect(reader.drafts(in: said).map(text) == [expected])
        // Typed it is the same.
        #expect(text(reader.single(from: said)) == expected)
    }

    @Test(arguments: [
        ("Holiday from 4 to 8 January", "event | Holiday | 2027-01-04 to 2027-01-08"),
        ("Holiday from January 4 to 8", "event | Holiday | 2027-01-04 to 2027-01-08"),
        ("Holiday January 4-8", "event | Holiday | 2027-01-04 to 2027-01-08"),
        ("Holiday January 4th through 8th", "event | Holiday | 2027-01-04 to 2027-01-08"),
        ("Holiday 4–8 January", "event | Holiday | 2027-01-04 to 2027-01-08"),
        ("Holiday from the 4th to the 8th of January", "event | Holiday | 2027-01-04 to 2027-01-08"),
        ("Holiday from December 28 to January 3", "event | Holiday | 2026-12-28 to 2027-01-03"),
        ("Holiday from Monday to Friday", "event | Holiday | 2027-01-04 to 2027-01-08"),
        ("Holiday from Monday until Thursday", "event | Holiday | 2027-01-04 to 2027-01-07"),
        ("Festival from Friday through Sunday", "event | Festival | 2027-01-01 to 2027-01-03"),
        ("Conference from January 28 to 2", "event | Conference | 2027-01-28 to 2027-02-02"),
        ("Conference March 12 - March 15", "event | Conference | 2027-03-12 to 2027-03-15"),
        ("Conference 12 March - 15 March", "event | Conference | 2027-03-12 to 2027-03-15"),
        ("Holiday from January 4 until 8", "event | Holiday | 2027-01-04 to 2027-01-08"),
    ]) func readsEnglishPeriods(_ said: String, _ expected: String) {
        #expect(reader.drafts(in: said).map(text) == [expected])
        #expect(text(reader.single(from: said)) == expected)
    }

    @Test func readsTwoPeriods() {
        #expect(reader.drafts(in: "Vakantie van 4 tot 8 januari en van 11 tot 13 januari cursus in Utrecht").map(text) == ["event | Vakantie | 2027-01-04 to 2027-01-08", "event | Cursus | 2027-01-11 to 2027-01-13 | @Utrecht"])
        // Both begin on Monday.
        #expect(reader.drafts(in: "Vakantie van 4 tot 8 januari en van maandag tot woensdag cursus").map(text) == ["event | Vakantie | 2027-01-04 to 2027-01-08", "event | Cursus | 2027-01-04 to 2027-01-06"])
        #expect(reader.drafts(in: "Holiday from 4 to 8 January and internship from January 11 to 22").map(text) == ["event | Holiday | 2027-01-04 to 2027-01-08", "event | Internship | 2027-01-11 to 2027-01-22"])
        #expect(reader.drafts(in: "Ik heb van 4 tot 8 januari vakantie. Ik moet morgen melk kopen").map(text) == ["event | Vakantie | 2027-01-04 to 2027-01-08", "task | Melk kopen | 2026-12-31"])
    }

    /// A course has the same hours on each of its days. Typed it is one item, so there the hours stay in the title.
    @Test func everyDayCanHaveATime() {
        #expect(reader.drafts(in: "cursus van maandag tot woensdag van 9 tot 5 in Utrecht").map(text) == (4...6).map { "event | Cursus | 2027-01-0\($0) 09:00-17:00 | @Utrecht" })
        #expect(text(reader.single(from: "cursus van maandag tot woensdag van 9 tot 5")) == "event | Cursus van 9 tot 5 | 2027-01-04 to 2027-01-06")
        #expect(reader.drafts(in: "Vakantie van 4 tot 8 januari, vertrek om 9 uur").map(text) == ["event | Vakantie vertrek om 9 uur | 2027-01-04 to 2027-01-08"])
        #expect(reader.drafts(in: "van maandag tot woensdag vakantie en vrijdag om 3 uur tandarts").map(text) == ["event | Vakantie | 2027-01-04 to 2027-01-06", "event | Tandarts | 2027-01-01 15:00"])
        #expect(reader.drafts(in: "Ik moet morgen om 10 uur naar de tandarts en ik heb van maandag tot vrijdag vakantie").map(text) == ["event | Tandarts | 2026-12-31 10:00", "event | Vakantie | 2027-01-04 to 2027-01-08"])
    }

    /// A task has one date, and what repeats has no length of days.
    @Test func onlyAppointmentsTakeDays() throws {
        #expect(reader.drafts(in: "maak een taak verslag schrijven van 4 tot 8 januari").map(text) == ["task | Verslag schrijven | 2027-01-08"])
        let yoga = try #require(reader.drafts(in: "elke maandag yoga van 4 januari tot 1 maart").first)
        #expect(yoga.end == nil && yoga.repeats?.frequency == .weekly && yoga.start.map { Format.dayKey($0) } == "2027-01-04")
        let task = reader.single(from: "vakantie van 4 tot 8 januari").switched(now: Self.now)
        #expect(text(task) == "task | Vakantie | 2027-01-08")
        let answer = try #require(PlannerExtractor.draft(["title": "Water geven", "kind": "event", "date": "2027-01-04", "end_date": "2027-01-08", "recurrence": ["frequency": "daily", "interval": 1]]))
        #expect(answer.end == nil && answer.repeats?.frequency == .daily)
    }

    /// "Vakantie van 4 tot 15 januari" is not the one till the 8th.
    @Test func anotherLastDayIsSomethingElse() throws {
        let short = reader.single(from: "vakantie van 4 tot 8 januari"), long = reader.single(from: "vakantie van 4 tot 15 januari"), list = PlannerList(id: "a", name: "Persoonlijk", account: "", hex: 0, isWritable: true)
        // The calendar gives the last second of the last day.
        let kept = PlannerItem(id: "1", sourceID: "1", kind: .event, title: "Vakantie", start: short.start, end: short.end?.addingTimeInterval(86_399), hasTime: false, priority: .none, list: list)
        #expect(PlannerStore.isTwin(kept, of: short) && !PlannerStore.isTwin(kept, of: long))
    }

    /// The website can miss that something goes on for days, and the phone then knows it.
    @Test func keepsThePeriodWhenTheServerAnswers() throws {
        let heard = reader.drafts(in: "vakantie van 4 tot 8 januari")
        let short = try #require(PlannerExtractor.draft(["title": "Vakantie", "kind": "task", "date": "2027-01-04"])), whole = try #require(PlannerExtractor.draft(["title": "Vakantie", "kind": "event", "date": "2027-01-04", "end_date": "2027-01-08"]))
        #expect(PlannerReader.keep(of: heard, in: [short]).map(text) == ["event | Vakantie | 2027-01-04 to 2027-01-08"])
        #expect(PlannerReader.keep(of: heard, in: [whole]).map(text) == ["event | Vakantie | 2027-01-04 to 2027-01-08"])
    }

    /// Two numbers are hours when no month follows, and a day with a time stays an appointment on that day.
    @Test(arguments: [
        ("werken op 8 januari van 4 tot 8", "event | Werken | 2027-01-08 16:00-20:00"),
        ("vrijdag van 4 tot 8 werken", "event | Werken | 2027-01-01 16:00-20:00"),
        ("morgen van 9 tot 11 college", "event | College | 2026-12-31 09:00-11:00"),
        ("college 8 januari 9-11 uur", "event | College | 2027-01-08 09:00-11:00"),
        ("Meeting on January 8 from 4 to 6", "event | Meeting | 2027-01-08 16:00-18:00"),
        ("Meeting January 8 4 to 6 pm", "event | Meeting | 2027-01-08 16:00-18:00"),
        ("verslag inleveren voor 8 januari", "task | Verslag inleveren | 2027-01-08"),
        ("verslag schrijven tot vrijdag", "task | Verslag schrijven | 2027-01-01"),
        ("van maandag tot vrijdag om 9 uur stage", "event | Stage | 2026-12-31 09:00 | weekdays"),
        ("elke maandag tot vrijdag medicijnen innemen", "task | Medicijnen innemen | 2026-12-30 | weekdays"),
        ("Gym Monday to Friday at 7 am", "event | Gym | 2026-12-31 07:00 | weekdays"),
        ("maandag en vrijdag sporten", "task | Sporten | 2027-01-04"),
        // Something to do happens on each of the days.
        ("ik moet van maandag tot vrijdag medicijnen innemen", "task | Medicijnen innemen | 2026-12-30 | weekdays"),
        ("remind me to water the plants from Monday to Friday", "task | Water the plants | 2026-12-30 | weekdays"),
        ("sporten van maandag tot vrijdag", "task | Sporten | 2026-12-30 | weekdays"),
        // The time belongs to Saturday.
        ("van maandag tot vrijdag vrij en zaterdag werken om 9 uur", "event | Vrij | 2027-01-04 to 2027-01-08"),
        ("vrijdag 8 januari - tandarts", "task | Tandarts | 2027-01-08"),
        ("8 januari - vrijdag - verslag", "task | Verslag | 2027-01-08"),
        ("Gym from 4 to 8 January 8", "task | Gym from 4 to 8 | 2027-01-08"),
        ("run March 4 to 8 km", "task | Run to 8 km | 2027-03-04"),
        ("Party January 8 until 2", "task | Party until 2 | 2027-01-08"),
        ("tandarts 8 januari - 10 uur", "event | Tandarts | 2027-01-08 10:00"),
        ("opdracht 3 - 12 januari inleveren", "task | Opdracht 3 inleveren | 2027-01-12"),
        ("les 5 - 8 januari", "task | Les 5 | 2027-01-08"),
        // Hours on every weekday, in every way people say them.
        ("stage van maandag tot en met vrijdag van negen tot vijf", "event | Stage | 2026-12-31 09:00-17:00 | weekdays"),
        ("work Monday to Friday nine to five", "event | Work | 2026-12-31 09:00-17:00 | weekdays"),
        ("internship from Monday to Friday at noon", "event | Internship | 2026-12-30 12:00 | weekdays"),
        ("cursus van maandag tot vrijdag 9-12", "event | Cursus | 2026-12-31 09:00-12:00 | weekdays"),
        ("cursus maandag-vrijdag 9:00-17:00", "event | Cursus | 2026-12-31 09:00-17:00 | weekdays"),
        ("stage maandag tot vrijdag in de middag", "task | Stage in de middag | 2026-12-30 | weekdays"),
        ("werken van maandag tot vrijdag elke ochtend", "task | Werken elke ochtend | 2026-12-30 | weekdays"),
        ("college 8 januari 9-11", "event | College | 2027-01-08 09:00-11:00"),
    ]) func leavesTimesAndRepeatsAlone(_ said: String, _ expected: String) { #expect(reader.drafts(in: said).first.map(text) == expected) }
}
