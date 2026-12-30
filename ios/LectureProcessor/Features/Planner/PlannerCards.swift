import Foundation

/// Keeps the cards on screen in step with a text that is read again after every word. The same thing can come back with
/// another title or on another place in the list, and must not appear next to the card that was changed by hand.
nonisolated enum PlannerCards {
    /// A card that was changed by hand, with how it was read.
    struct Edit: Hashable { var before: PlannerDraft; var after: PlannerDraft }

    static func next(_ found: [PlannerDraft], cards: [PlannerDraft], changed: [UUID: Edit], removed: [PlannerDraft]) -> [PlannerDraft] {
        let found = PlannerReader.unique(found).filter { draft in !removed.contains { likeness($0, draft) >= 2 } }
        var result = [PlannerDraft?](repeating: nil, count: found.count), left: [PlannerDraft] = []
        // First what was changed by hand, each with what looks most like it.
        for edit in cards.compactMap({ changed[$0.id] }) {
            let best = found.indices.filter { result[$0] == nil }.map { ($0, max(likeness(edit.before, found[$0]), likeness(edit.after, found[$0]))) }.max { $0.1 < $1.1 }
            if let best, best.1 > 0 { result[best.0] = edit.after } else if found.count == cards.count, let index = cards.firstIndex(where: { $0.id == edit.after.id }), result[index] == nil { result[index] = edit.after } else { left.append(edit.after) }
        }
        var used = Set(result.compactMap { $0?.id }), sources: Set<String> = []
        for index in found.indices {
            var draft = found[index]
            // The place in the text is the identity of a card, so it does not jump while it grows.
            if !sources.insert(draft.source).inserted { draft.source += " \(index)" }
            guard result[index] == nil else { continue }
            if let known = cards.first(where: { changed[$0.id] == nil && !used.contains($0.id) && $0.title.lowercased() == draft.title.lowercased() }) ?? (cards.indices.contains(index) && changed[cards[index].id] == nil && !used.contains(cards[index].id) ? cards[index] : nil) { draft.id = known.id }
            used.insert(draft.id)
            result[index] = draft
        }
        return result.compactMap { $0 } + left
    }

    /// How sure it is that two drafts are about one thing: 0 is not, 3 is certain.
    static func likeness(_ first: PlannerDraft, _ second: PlannerDraft) -> Int {
        func words(_ draft: PlannerDraft) -> Set<String> { Set(draft.title.lowercased().split { !$0.isLetter && !$0.isNumber }.map(String.init)) }
        let one = words(first), two = words(second), shared = one.intersection(two).count, sameMoment = first.start == second.start && first.hasTime == second.hasTime
        if one == two { return sameMoment || first.source == second.source ? 3 : 1 }
        if first.source == second.source, !first.source.isEmpty { return 3 }
        if shared > 0, shared * 2 >= min(one.count, two.count) { return sameMoment ? 2 : 1 }
        return sameMoment && first.start != nil && first.hasTime ? 1 : 0
    }
}
