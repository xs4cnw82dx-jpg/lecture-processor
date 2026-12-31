import SwiftUI

/// What was added with this app and how, so everything that was said at once can be checked in one place.
nonisolated struct PlannerLogEntry: Codable, Identifiable, Hashable {
    enum Origin: String, Codable { case typed, voice, note, assistant, plan }
    var id = UUID()
    /// Items that were added together.
    var batch: UUID
    var date: Date
    var origin: Origin
    /// Identifier in Apple Reminders or Calendar, which stays the same when the item changes.
    var itemID: String
    var title: String
}

@Observable
final class PlannerLog {
    static let shared = PlannerLog()
    private static let key = "plannerLog"
    private(set) var entries: [PlannerLogEntry]

    init() { entries = UserDefaults.standard.data(forKey: Self.key).flatMap { try? JSONDecoder().decode([PlannerLogEntry].self, from: $0) } ?? [] }

    func add(_ entry: PlannerLogEntry) { entries = Self.kept([entry] + entries); save() }
    func remove(_ ids: Set<UUID>) { entries.removeAll { ids.contains($0.id) }; save() }
    /// Leaves out what no longer exists. Completed tasks stay until the user clears them.
    func forgetMissing(_ exists: (String) -> Bool) { let gone = entries.filter { !exists($0.itemID) }.map(\.itemID); if !gone.isEmpty { forget(gone) } }
    /// For items that the app takes away itself, such as runs of a plan that was replaced.
    func forget(_ itemIDs: [String]) { let ids = Set(itemIDs); entries.removeAll { ids.contains($0.itemID) }; save() }
    private func save() { UserDefaults.standard.set(try? JSONEncoder().encode(entries), forKey: Self.key) }

    /// Two weeks back, and never more than can be read.
    nonisolated static func kept(_ entries: [PlannerLogEntry], now: Date = .now) -> [PlannerLogEntry] { Array(entries.filter { now.timeIntervalSince($0.date) < 14 * 86_400 }.prefix(200)) }

    struct Batch: Identifiable { var id: UUID; var date: Date; var origin: PlannerLogEntry.Origin; var entries: [PlannerLogEntry] }
    /// Newest first; what was added together stays together, in the order it was said.
    nonisolated static func batches(_ entries: [PlannerLogEntry]) -> [Batch] {
        Dictionary(grouping: entries, by: \.batch).map { Batch(id: $0.key, date: $0.value.map(\.date).max() ?? .now, origin: $0.value[0].origin, entries: $0.value.sorted { $0.date < $1.date }) }.sorted { $0.date > $1.date }
    }
}

/// The items that were added last, with where they went. Everything can be changed from here.
struct PlannerRecentView: View {
    @State private var log = PlannerLog.shared
    @State private var editing: PlannerItem?
    @State private var removing: PlannerLog.Batch?
    @Environment(\.dismiss) private var dismiss
    private var store: PlannerStore { .shared }

    var body: some View {
        // Read here, so that a change in Reminders or Calendar shows at once.
        let _ = (store.tasks, store.events)
        let batches = PlannerLog.batches(log.entries)
        NavigationStack {
            List {
                ForEach(batches) { batch in
                    let found = batch.entries.map { (entry: $0, item: store.current($0.itemID)) }
                    Section {
                        ForEach(found, id: \.entry.id) { entry, item in row(entry, item).listRowBackground(Color.surface) }
                    } header: {
                        HStack {
                            Text(verbatim: "\(PlannerText.day(batch.date)) \(PlannerText.time(batch.date)) · \(name(batch.origin))").font(.subheadline.weight(.semibold)).lineLimit(1).textCase(nil)
                            Spacer()
                            if found.count(where: { $0.item != nil }) > 1 { Button("Remove all") { removing = batch }.font(.footnote).textCase(nil) } else if found.allSatisfy({ $0.item == nil }) { Button("Clear") { withAnimation { log.remove(Set(batch.entries.map(\.id))) } }.font(.footnote).textCase(nil) }
                        }
                    }
                }
            }
            .appBackground()
            .overlay { if batches.isEmpty { EmptyState("Nothing added yet", message: "What you add by voice, by typing or with the assistant stays here for two weeks.", icon: "clock.arrow.circlepath") } }
            .navigationTitle("Recently added")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", systemImage: "checkmark") { dismiss() }.labelStyle(.iconOnly).tint(.brandFill) } }
            .sheet(item: $editing) { PlannerEditor(PlannerDraft($0)) }
            .alert("Remove these items?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing) { batch in
                Button("Remove", role: .destructive) { remove(batch) }
                Button("Cancel", role: .cancel) {}
            } message: { batch in Text("\(batch.entries.count) items are deleted from Reminders and Calendar.") }
        }
        .overlay { ToastOverlay() }
        .task { await store.load(); store.clearLog() }
        .onChange(of: store.events) { store.clearLog() }
    }

    private func row(_ entry: PlannerLogEntry, _ item: PlannerItem?) -> some View {
        Button { editing = item } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: item?.kind == .event ? "calendar" : "circle").font(.body.weight(.medium)).foregroundStyle(item == nil ? Color.muted : item!.list.color).frame(width: 24)
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: item?.title ?? entry.title).foregroundStyle(item == nil ? Color.muted : .ink).strikethrough(item == nil)
                    FlowLayout(spacing: 10) {
                        if let item {
                            PlannerDetail(text: PlannerText.when(item.start, item.end, hasTime: item.hasTime), icon: "clock", color: item.start.map { PlannerText.color($0, hasTime: item.hasTime) } ?? .muted)
                            PlannerDetail(text: item.list.name, icon: item.kind == .task ? "tray" : "calendar")
                            if !item.place.isEmpty { PlannerDetail(text: item.place.components(separatedBy: "\n")[0], icon: "mappin.and.ellipse") }
                        } else { PlannerDetail(text: loc("Completed"), icon: "checkmark.circle") }
                    }
                    .font(.footnote)
                }
                Spacer(minLength: 0)
            }
            .multilineTextAlignment(.leading).contentShape(.rect)
        }
        .buttonStyle(.plain).disabled(item == nil)
        .swipeActions(edge: .trailing) { Button("Delete", systemImage: "trash", role: .destructive) { withAnimation { if let item { PlannerActions.delete(item, wholeSeries: true) } else { log.remove([entry.id]) } } } }
        .swipeActions(edge: .leading) { if let item { Button(item.kind == .task ? "Make appointment" : "Make task", systemImage: item.kind == .task ? "calendar" : "circle") { change(entry, item) }.tint(.brandFill) } }
    }

    private func name(_ origin: PlannerLogEntry.Origin) -> String {
        switch origin {
        case .typed: loc("typed")
        case .voice: loc("by voice")
        case .note: loc("from a voice note")
        case .assistant: loc("with the assistant")
        case .plan: loc("running plan")
        }
    }

    /// It moves to the other app, so it also gets another identifier.
    private func change(_ entry: PlannerLogEntry, _ item: PlannerItem) {
        do {
            var draft = PlannerDraft(item).switched()
            draft.original = item
            let id = try store.save(draft)
            var next = entry
            next.itemID = PlannerStore.itemID(id)
            log.remove([entry.id])
            log.add(next)
        } catch { Toasts.shared.show(error) }
    }
    private func remove(_ batch: PlannerLog.Batch) {
        for entry in batch.entries { if let item = store.current(entry.itemID) { try? store.delete(item, wholeSeries: true) } }
        log.remove(Set(batch.entries.map(\.id)))
        Toasts.shared.show(loc("Deleted"))
    }
}

/// Tasks that have no day yet, by list. They are in none of the calendars, so they need a place of their own.
struct PlannerUndatedView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var editing: PlannerItem?
    private var store: PlannerStore { .shared }

    var body: some View {
        let groups = Dictionary(grouping: store.undated, by: \.list.name).sorted { $0.key.localizedStandardCompare($1.key) == .orderedAscending }
        NavigationStack {
            List {
                ForEach(groups, id: \.key) { name, items in
                    Section {
                        ForEach(items) { item in
                            HStack(spacing: 4) {
                                PlannerCheck(item: item)
                                Button { editing = item } label: {
                                    HStack { Text(verbatim: item.title).foregroundStyle(Color.ink); if item.priority != .none { Image(systemName: "flag.fill").font(.caption).foregroundStyle(item.priority.color).accessibilityLabel(item.priority.name) }; Spacer(minLength: 0) }.multilineTextAlignment(.leading).contentShape(.rect)
                                }
                                .buttonStyle(.plain)
                                Menu("Choose a day", systemImage: "calendar.badge.plus") {
                                    Button("Today") { PlannerActions.move([item], to: .now) }
                                    Button("Tomorrow") { PlannerActions.move([item], to: Calendar.current.date(byAdding: .day, value: 1, to: .now) ?? .now) }
                                    Button("Next week") { PlannerActions.move([item], to: Calendar.current.date(byAdding: .day, value: 7, to: .now) ?? .now) }
                                    Button("Other day…") { editing = item }
                                }
                                .labelStyle(.iconOnly).foregroundStyle(Color.brand).menuStyle(.button).buttonStyle(AreaButtonStyle(width: 44, height: 44))
                            }
                            .swipeActions { Button("Delete", systemImage: "trash", role: .destructive) { PlannerActions.delete(item) } }
                            .listRowBackground(Color.surface)
                        }
                    } header: { Text(verbatim: name).textCase(nil) }
                }
            }
            .appBackground()
            .overlay { if groups.isEmpty { EmptyState("Every task has a day", message: "Tasks you add without a date appear here.", icon: "tray") } }
            .navigationTitle("Without a date")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", systemImage: "checkmark") { dismiss() }.labelStyle(.iconOnly).tint(.brandFill) } }
            .sheet(item: $editing) { PlannerEditor(PlannerDraft($0)) }
        }
        .overlay { ToastOverlay() }
    }
}
