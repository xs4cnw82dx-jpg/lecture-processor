import Foundation
import Testing
@testable import LectureProcessor

/// No other day of a series changes than the answer of the user says.
struct PlannerSeriesTests {
    private let list = PlannerList(id: "a", name: "Werk", account: "", hex: 0, isWritable: true)
    /// Monday 4 January 2027.
    private let monday = Calendar.current.date(from: DateComponents(year: 2027, month: 1, day: 4))!
    private func day(_ count: Int) -> Date { Calendar.current.date(byAdding: .day, value: count, to: monday)! }
    private func item(_ kind: PlannerItem.Kind, _ rule: PlannerRepeat? = nil, other: Bool = false, on day: Date? = nil) -> PlannerItem {
        PlannerItem(id: "x", sourceID: "x", kind: kind, title: "Rubbish", start: day ?? monday, hasTime: false, list: list, repeats: rule, hasOtherRepeat: other)
    }
    private func draft(_ item: PlannerItem, _ change: (inout PlannerDraft) -> Void = { _ in }) -> PlannerDraft { var draft = PlannerDraft(item); change(&draft); return draft }
    private let weekly = PlannerRepeat(frequency: .weekly)

    @Test func asksWhatFits() {
        let series = item(.event, weekly), lectures = item(.event, other: true)
        #expect(PlannerSeries.question(draft(item(.event)) { $0.title = "Other" }) == .none)
        #expect(PlannerSeries.question(draft(series) { $0.title = "Other" }) == .oneOrLater)
        // Another rule, or none any more, cannot be about one day.
        #expect(PlannerSeries.question(draft(series) { $0.repeats = nil }) == .laterOnly && PlannerSeries.question(draft(series) { $0.repeats?.interval = 2 }) == .laterOnly && PlannerSeries.question(draft(lectures) { $0.repeats = self.weekly }) == .laterOnly)
        // As a task: the lectures until June have a rule that a task cannot get, so they stay.
        #expect(PlannerSeries.question(draft(series) { $0.kind = .task }) == .oneOrLater && PlannerSeries.question(draft(lectures) { $0.kind = .task }) == .oneOnly)
        // A task is one item with all its repeats.
        #expect(PlannerSeries.question(draft(item(.task, weekly)) { $0.repeats = nil }) == .none && PlannerSeries.question(draft(item(.task, weekly)) { $0.kind = .event }) == .none && PlannerSeries.question(draft(item(.task, other: true)) { $0.kind = .event }) == .losesRule)
    }

    /// Writing a rule changes every later day, so for one day it stays away.
    @Test func oneDayNeverWritesARule() {
        let series = item(.event, weekly)
        #expect(!PlannerSeries.writesRule(draft(series) { $0.repeats = nil }, wholeSeries: false) && PlannerSeries.writesRule(draft(series) { $0.repeats = nil }, wholeSeries: true))
        #expect(!PlannerSeries.writesRule(draft(series) { $0.title = "Other" }, wholeSeries: true) && !PlannerSeries.writesRule(draft(item(.event, other: true)), wholeSeries: true))
        #expect(PlannerSeries.writesRule(draft(item(.event)) { $0.repeats = self.weekly }, wholeSeries: false) && PlannerSeries.writesRule(PlannerDraft(title: "New"), wholeSeries: false))
    }
    @Test func oneDayBecomesATaskWithoutRepeats() {
        let changed = draft(item(.event, weekly)) { $0.kind = .task }
        #expect(PlannerSeries.copy(changed, wholeSeries: false).repeats == nil && PlannerSeries.copy(changed, wholeSeries: true).repeats == weekly && PlannerSeries.copy(changed, wholeSeries: true).original == nil)
        // A rule that was chosen for the task, and a task that becomes an appointment, keep theirs.
        #expect(PlannerSeries.copy(draft(item(.event, weekly)) { $0.kind = .task; $0.repeats?.interval = 2 }, wholeSeries: false).repeats?.interval == 2)
        #expect(PlannerSeries.copy(draft(item(.task, weekly)) { $0.kind = .event }, wholeSeries: false).repeats == weekly)
    }

    /// The rubbish of Monday, put off until Tuesday, still comes on Mondays.
    @Test func puttingOffOnceKeepsTheDays() {
        let rubbish = PlannerSeries.moved(item(.task, weekly), to: day(1))
        #expect(rubbish.keepsRepeat && rubbish.draft.start == day(1) && rubbish.draft.repeats == PlannerRepeat(frequency: .weekly, days: [1]))
        // Put off again: the rule already names its day.
        #expect(PlannerSeries.moved(item(.task, rubbish.draft.repeats, on: day(1)), to: day(2)).draft.repeats?.days == [1])
        let rent = PlannerSeries.moved(item(.task, PlannerRepeat(frequency: .monthly)), to: day(3))
        #expect(rent.keepsRepeat && rent.draft.repeats?.monthDay == 4)
        #expect(PlannerSeries.moved(item(.task, PlannerRepeat(frequency: .daily)), to: day(1)).draft.repeats == PlannerRepeat(frequency: .daily))
        // These can move along, and then the message says so.
        #expect(!PlannerSeries.moved(item(.task, PlannerRepeat(frequency: .yearly)), to: day(1)).keepsRepeat && !PlannerSeries.moved(item(.task, other: true), to: day(1)).keepsRepeat)
        // An appointment changes for one day only, and another hour on the same day is no other day.
        #expect(PlannerSeries.moved(item(.event, weekly), to: day(1)).draft.repeats == weekly && PlannerSeries.moved(item(.task, weekly), to: monday).draft.repeats == weekly)
    }

    @Test func asksBeforeWhatCannotComeBack() {
        #expect(PlannerSeries.canUndoDelete(item(.event)) && PlannerSeries.canUndoDelete(item(.task, weekly)))
        #expect(!PlannerSeries.canUndoDelete(item(.event, weekly)) && !PlannerSeries.canUndoDelete(item(.task, other: true)))
    }
}
