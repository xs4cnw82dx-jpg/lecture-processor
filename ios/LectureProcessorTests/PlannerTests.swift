import Foundation
import Testing
@testable import LectureProcessor

/// Every sentence is said on Wednesday 30 December 2026 at 10:00.
struct PlannerReaderTests {
    private static let now = Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 30, hour: 10))!
    private func read(_ text: String) -> [String] {
        PlannerReader(reference: Self.now, lists: ["Werk", "Boodschappen"]).drafts(in: text).map { draft in
            func clock(_ date: Date) -> String { let parts = Calendar.current.dateComponents([.hour, .minute], from: date); return String(format: "%02d:%02d", parts.hour!, parts.minute!) }
            var parts = [draft.kind.rawValue, draft.title]
            if let start = draft.start { parts.append(Format.dayKey(start) + (draft.hasTime ? " " + clock(start) + (draft.end.map { "-" + clock($0) } ?? "") : "")) }
            if let place = draft.place { parts.append("@" + place.name) }
            if draft.priority != .none { parts.append("P\(draft.priority.rawValue)") }
            if let list = draft.listName { parts.append("#" + list) }
            if let rule = draft.repeats { parts.append("\(rule.frequency.rawValue) \(rule.interval)") }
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

    /// A person is not a place, and dinner is in the evening.
    @Test func knowsPeopleAndMeals() {
        #expect(read("zaterdag om zeven uur eten bij Sanne") == ["event | Eten bij Sanne | 2027-01-02 19:00"])
        #expect(read("morgenochtend om 8 uur ontbijt met Tom") == ["task | Ontbijt met Tom | 2026-12-31 08:00"])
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
        draft.alert = .quarter
        #expect(PlannerStore.alarmDate(draft) == day.addingTimeInterval(14.75 * 3600))
        draft.alert = PlannerAlert.none
        #expect(PlannerStore.alarmDate(draft) == nil)
        draft.move(to: day, hasTime: false)
        draft.alert = .atTime
        #expect(PlannerStore.alarmDate(draft) == Calendar.current.date(bySettingHour: 9, minute: 0, second: 0, of: day))
        draft.alert = .day
        #expect(PlannerStore.alarmDate(draft) == Calendar.current.date(bySettingHour: 9, minute: 0, second: 0, of: day)?.addingTimeInterval(-86_400))
    }

    @Test func itemsAtTheSameTimeShareTheWidth() {
        let blocks = PlannerBlock.arrange([item("a", .event, 10, 12), item("b", .event, 11, 13), item("c", .event, 12, 13), item("d", .event, 15, 16), item("nacht", .event, 23, 26)], on: day)
        #expect(blocks.map(\.columns) == [2, 2, 2, 1, 1])
        #expect(blocks.map(\.column) == [0, 1, 0, 0, 0])
        #expect(blocks.last?.length == 1)
    }

    @Test func movingKeepsTimeAndLength() {
        var draft = PlannerDraft(item("a", .event, 10, 11.5))
        let next = Calendar.current.date(byAdding: .day, value: 3, to: day)!
        draft.setDay(next)
        #expect(draft.start == Calendar.current.date(bySettingHour: 10, minute: 0, second: 0, of: next) && draft.minutes == 90)
        draft.move(to: nil, hasTime: false)
        #expect(draft.start == nil && draft.kind == .task)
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
}

struct SpeechTextTests {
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
        #expect(text.text == "Ik moet morgen Sanne bellen. en vrijdag naar de tandarts. Melk kopen")
    }
}
