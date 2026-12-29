import Foundation
import Testing
@testable import LectureProcessor

/// Every sentence is said on Tuesday 29 December 2026 at 13:00 in Amsterdam.
struct SpokenDateTests {
    private var calendar: Calendar {
        var value = Calendar(identifier: .gregorian)
        value.timeZone = TimeZone(identifier: "Europe/Amsterdam")!
        return value
    }
    private func read(_ text: String) -> [String] {
        let reference = calendar.date(from: DateComponents(year: 2026, month: 12, day: 29, hour: 13))!
        return SpokenDateReader(reference: reference, calendar: calendar).moments(in: text).map { moment in
            func clock(_ date: Date) -> String { let parts = calendar.dateComponents([.hour, .minute], from: date); return String(format: "%02d:%02d", parts.hour!, parts.minute!) }
            let end = moment.end.map { "-" + clock($0) } ?? ""
            return Format.dayKey(moment.start, timeZone: calendar.timeZone) + (moment.hasTime ? " " + clock(moment.start) + end : "") + (moment.isWeekly ? " weekly" : "") + " | " + moment.title
        }
    }

    @Test(arguments: [
        ("Vrijdag om 3 uur naar de tandarts.", ["2027-01-01 15:00 | Naar de tandarts"]),
        ("Morgen om half vier overleg met de groep.", ["2026-12-30 15:30 | Overleg met de groep"]),
        ("Op 12 januari om 15:30 uur tentamen anatomie.", ["2027-01-12 15:30 | Tentamen anatomie"]),
        ("Volgende week dinsdag om tien uur college.", ["2027-01-05 10:00 | College"]),
        ("Ik moet overmorgen om kwart over negen Anna bellen.", ["2026-12-31 09:15 | Anna bellen"]),
        ("Zondagavond om tien voor acht bellen met opa.", ["2027-01-03 19:50 | Bellen met opa"]),
        ("Vandaag om 8 uur eten bij Tom.", ["2026-12-29 20:00 | Eten bij Tom"]),
        ("Over drie dagen moet het verslag af.", ["2027-01-01 | Verslag af"]),
        ("Over een half uur de pizza uit de oven halen.", ["2026-12-29 13:30 | Pizza uit de oven halen"]),
        ("Vergadering van 3 tot 5 op maandag 4 januari.", ["2027-01-04 15:00-17:00 | Vergadering"]),
        ("Elke maandag om 9 uur is er college.", ["2027-01-04 09:00 weekly | College"]),
        ("Deadline scriptie: 2027-03-01, 17:00.", ["2027-03-01 17:00 | Deadline scriptie"]),
    ])
    func readsDutch(_ text: String, _ expected: [String]) { #expect(read(text) == expected) }

    @Test(arguments: [
        ("Call Anna tomorrow at 3 pm.", ["2026-12-30 15:00 | Call Anna"]),
        ("The exam is on January 12th at half past two.", ["2027-01-12 14:30 | Exam"]),
        ("Lunch with Sara on the 3rd of February at noon.", ["2027-02-03 12:00 | Lunch with Sara"]),
        ("I have a meeting from 9:30 to 11 tomorrow.", ["2026-12-30 09:30-11:00 | Meeting"]),
        ("In two hours I need to leave.", ["2026-12-29 15:00 | Leave"]),
        ("I'll see you Saturday evening at seven thirty.", ["2027-01-02 19:30 | I'll see you"]),
    ])
    func readsEnglish(_ text: String, _ expected: [String]) { #expect(read(text) == expected) }

    @Test func oneSentenceCanHoldTwoAppointments() {
        #expect(read("Morgenavond om 7 uur film kijken en zaterdag om elf uur hardlopen.") == ["2026-12-30 19:00 | Film kijken", "2027-01-02 11:00 | Hardlopen"])
        #expect(read("The dentist is tomorrow at 8:15 a.m. and the gym at 6 p.m.") == ["2026-12-30 08:15 | Dentist", "2026-12-30 18:00 | Gym"])
    }

    @Test func theTimeCanFollowInTheNextSentence() {
        #expect(read("Vrijdag heb ik een afspraak bij de fysio. Ik moet er om vijf voor half vier zijn.") == ["2027-01-01 15:25 | Afspraak bij de fysio"])
    }

    @Test(arguments: [
        "Ik heb vandaag drie uur geleerd.", "Gisteren om drie uur was het druk.", "Goedemorgen, ik wil iets zeggen over pijn.", "In de morgen heb ik meestal koffie.",
        "De tweede keer duurde het 3 uur.", "Elke keer dat ik om 3 mensen vraag, komen er 5.", "Om de drie uur een pauze nemen.", "Het is nu 3 uur en ik ben moe.",
        "Pain is an output of the brain. In 20 percent of cases it lasts 3 hours.", "We may 3 people invite.", "Remember to review the difference between nociception and pain.", "",
    ])
    func leavesOtherNumbersAlone(_ text: String) { #expect(read(text).isEmpty) }

    @Test func alertsForAWholeDayComeInTheMorning() {
        let day = Calendar.current.startOfDay(for: Date(timeIntervalSince1970: 1_800_000_000))
        func item(_ hasTime: Bool, _ alert: AppleCalendar.Alert) -> AppleCalendar.Item { .init(title: "x", start: hasTime ? day.addingTimeInterval(54_000) : day, hasTime: hasTime, isWeekly: false, alert: alert, notes: "") }
        #expect(AppleCalendar.alertDate(item(true, .quarter)) == day.addingTimeInterval(54_000 - 900))
        #expect(AppleCalendar.alertDate(item(false, .atTime)) == Calendar.current.date(bySettingHour: 9, minute: 0, second: 0, of: day))
        #expect(AppleCalendar.alertDate(item(true, .none)) == nil)
    }
}
