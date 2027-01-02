import Foundation

/// What a change does to the other days of something that repeats. It decides before anything is saved, and no other day changes than the answer says.
nonisolated enum PlannerSeries {
    enum Question: Equatable {
        /// It does not repeat, or it is a task, which is one item with all its repeats.
        case none
        case oneOrLater
        /// Another rule cannot be about one day.
        case laterOnly
        /// The other app cannot get this rule, so the later days have to stay where they are.
        case oneOnly
        /// A task with such a rule becomes one appointment, and the rest of it is gone.
        case losesRule
    }
    static func question(_ draft: PlannerDraft) -> Question {
        guard let original = draft.original, original.isRepeating else { return .none }
        let keepsOther = original.hasOtherRepeat && draft.repeats == nil
        guard original.kind == .event else { return draft.kind == .event && keepsOther ? .losesRule : .none }
        if draft.kind == .task { return keepsOther ? .oneOnly : .oneOrLater }
        return draft.repeats == original.repeats ? .oneOrLater : .laterOnly
    }

    /// Whether the rule is written again. For one day of a series only when the answer was about the later ones too: with that, they all change.
    static func writesRule(_ draft: PlannerDraft, wholeSeries: Bool) -> Bool {
        guard let original = draft.original else { return true }
        guard original.repeats != draft.repeats, !(original.hasOtherRepeat && draft.repeats == nil) else { return false }
        return wholeSeries || !original.isRepeating
    }

    /// What is made in the other app when a task becomes an appointment, or the other way around. One day of a series does not repeat there.
    static func copy(_ draft: PlannerDraft, wholeSeries: Bool) -> PlannerDraft {
        var copy = draft
        copy.original = nil
        if let original = draft.original, original.kind == .event, !wholeSeries, draft.repeats == original.repeats { copy.repeats = nil }
        return copy
    }

    /// Puts something off for once. What comes back every Monday still comes on Mondays after that, and the rent still on the first.
    /// `keepsRepeat` is false when the rule can move along: every year, or a rule that this app does not know.
    static func moved(_ item: PlannerItem, to day: Date) -> (draft: PlannerDraft, keepsRepeat: Bool) {
        var draft = PlannerDraft(item)
        draft.setDay(day)
        return kept(draft)
    }
    static func kept(_ draft: PlannerDraft) -> (draft: PlannerDraft, keepsRepeat: Bool) {
        let calendar = Calendar.current
        guard let item = draft.original, item.kind == .task, item.isRepeating, let old = item.start, let new = draft.start, !calendar.isDate(old, inSameDayAs: new) else { return (draft, true) }
        guard let rule = item.repeats else { return (draft, false) }
        var draft = draft
        switch rule.frequency {
        case .daily, .weekdays: break
        case .weekly: if rule.days.isEmpty { draft.repeats?.days = [weekday(old)] }
        case .monthly: draft.repeats?.monthDay = rule.monthDay ?? calendar.component(.day, from: old)
        case .yearly: return (draft, false)
        }
        return (draft, true)
    }
    /// 1 is Monday.
    static func weekday(_ date: Date) -> Int { (Calendar.current.component(.weekday, from: date) + 5) % 7 + 1 }

    /// A deleted series of appointments cannot be made again from one of its days, and neither can a rule that this app does not know. Those are only deleted after a question.
    static func canUndoDelete(_ item: PlannerItem) -> Bool { item.kind == .task ? !item.hasOtherRepeat : !item.isRepeating }
}
