import SwiftUI

/// What the planner shows on top of the app. One place, so that every tab, link and voice note opens the same screens.
@Observable
final class PlannerSheets {
    enum Sheet: Identifiable {
        case add(PlannerDraft), edit(PlannerItem), voice, recent, undated
        var id: String {
            switch self {
            case .add(let draft): draft.id.uuidString
            case .edit(let item): item.id
            case .voice: "voice"
            case .recent: "recent"
            case .undated: "undated"
            }
        }
    }
    static let shared = PlannerSheets()
    var sheet: Sheet?

    func add(on day: Date? = nil) { sheet = .add(PlannerDraft(start: day.map { Calendar.current.startOfDay(for: $0) })) }
}

/// Changes that several screens offer, with undo.
enum PlannerActions {
    static func complete(_ item: PlannerItem) {
        do {
            try PlannerStore.shared.setDone(item, true)
            Toasts.shared.show(item.isRepeating ? loc("Done. The next one is planned.") : loc("Done"), action: item.isRepeating ? nil : ("Undo", { try? PlannerStore.shared.setDone(item, false) }))
        } catch { Toasts.shared.show(error) }
    }
    static func move(_ items: [PlannerItem], to day: Date) {
        do {
            var keepsRepeat = true
            for item in items { if try !PlannerStore.shared.move(item, to: day) { keepsRepeat = false } }
            let text = PlannerText.inSentence(PlannerText.day(day))
            Toasts.shared.show(keepsRepeat ? loc("Moved to \(text)") : loc("Moved to \(text). The repeat can move along."), action: ("Undo", {
                // An appointment is found by what stays the same: the time is part of its identifier in the list.
                for item in items {
                    var draft = PlannerDraft(item)
                    draft.original = PlannerStore.shared.current(PlannerStore.itemID(item.id))
                    if draft.original != nil { _ = try? PlannerStore.shared.save(draft) }
                }
            }))
        } catch { Toasts.shared.show(error) }
    }
    /// Another time, such as after dragging. Of something that repeats only this one.
    static func reschedule(_ item: PlannerItem, start: Date, end: Date?) {
        do {
            var draft = PlannerDraft(item)
            (draft.start, draft.end, draft.hasTime) = (start, end, true)
            // A task that is dragged to another day keeps its own days after that.
            try PlannerStore.shared.save(PlannerSeries.kept(draft).draft)
            // One day of a series cannot be found again by its identifier: all days share it.
            let canUndo = item.kind == .task || !item.isRepeating
            Toasts.shared.show(loc("Moved to \(PlannerText.inSentence(PlannerText.when(start, end, hasTime: true)))"), action: canUndo ? ("Undo", {
                var back = PlannerDraft(item)
                back.original = PlannerStore.shared.current(PlannerStore.itemID(item.id))
                if back.original != nil { _ = try? PlannerStore.shared.save(back) }
            }) : nil)
        } catch { Toasts.shared.show(error) }
    }
    static func delete(_ item: PlannerItem, wholeSeries: Bool = false) {
        do {
            try PlannerStore.shared.delete(item, wholeSeries: wholeSeries)
            Toasts.shared.show(loc("Deleted"), action: PlannerSeries.canUndoDelete(item) ? ("Undo", {
                var draft = PlannerDraft(item)
                draft.original = nil
                _ = try? PlannerStore.shared.save(draft)
                // A planned workout that was deleted stays out of the calendar, unless it is put back.
                if let key = item.training { TrainingCalendar.shared.putBack([key]) }
            }) : nil)
        } catch { Toasts.shared.show(error) }
    }
    /// For what was added a moment ago: as if it was never there.
    static func takeBack(_ ids: [String]) {
        let ids = ids.map(PlannerStore.itemID)
        do {
            for item in ids.compactMap(PlannerStore.shared.current) { try PlannerStore.shared.delete(item, wholeSeries: true) }
            PlannerLog.shared.forget(ids)
        } catch { Toasts.shared.show(error) }
    }
}

nonisolated extension String {
    var lowercasedFirst: String { prefix(1).lowercased() + dropFirst() }
}

/// The circle that completes a task.
struct PlannerCheck: View {
    var item: PlannerItem
    @State private var isDone = false
    var body: some View {
        Button {
            guard !isDone else { return }
            withAnimation(.snappy(duration: 0.2)) { isDone = true }
            Task {
                try? await Task.sleep(for: .milliseconds(350))
                withAnimation(.smooth) { PlannerActions.complete(item) }
                // A repeating task stays in the list with its next date.
                isDone = false
            }
        } label: {
            ZStack {
                Circle().fill(item.priority.color.opacity(isDone ? 1 : item.priority == .none ? 0 : 0.16))
                Circle().strokeBorder(item.priority.color, lineWidth: item.priority == .none ? 1.6 : 2.2)
                if isDone { Image(systemName: "checkmark").font(.system(size: 12, weight: .bold)).foregroundStyle(Color.canvas) }
            }
            .frame(width: 24, height: 24)
            .frame(width: 44, height: Platform.isMac ? 36 : 44)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .sensoryFeedback(.success, trigger: isDone) { _, done in done }
        .accessibilityLabel(Text("Complete \(item.title)"))
        .accessibilityValue(item.priority == .none ? "" : item.priority.name)
    }
}

/// One line with a small icon, in the colour of its meaning.
struct PlannerDetail: View {
    var text: String
    var icon: String?
    var color = Color.muted
    var body: some View {
        HStack(spacing: 4) {
            if let icon { Image(systemName: icon).imageScale(.small) }
            Text(verbatim: text).lineLimit(1)
        }
        .foregroundStyle(color)
    }
}

struct PlannerRow: View {
    var item: PlannerItem
    /// Shows the day too, for lists that are not grouped by day.
    var showsDay = false
    var now = Date.now
    /// What a tap does, instead of opening it to change.
    var onOpen: (() -> Void)?

    var body: some View {
        HStack(alignment: .top, spacing: 2) {
            if item.kind == .task { PlannerCheck(item: item).padding(.top, Platform.isMac ? -8 : -10) } else {
                Capsule().fill(item.list.color).frame(width: 4).frame(minHeight: 34).frame(width: 44)
            }
            Button { if let onOpen { onOpen() } else { PlannerSheets.shared.sheet = .edit(item) } } label: {
                HStack(alignment: .top, spacing: 8) { VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: item.title.isEmpty ? loc("Untitled") : item.title).font(.app(.body)).foregroundStyle(isOver ? Color.muted : .ink).lineLimit(3).multilineTextAlignment(.leading)
                    if !item.notes.trimmed.isEmpty, item.kind == .task { Text(verbatim: item.notes.trimmed).font(.app(.footnote)).foregroundStyle(Color.muted).lineLimit(1) }
                    if hasDetails { FlowLayout(spacing: 10) { details }.font(.app(.footnote)) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if item.isRepeating { PlannerRepeatMark(color: isOver ? .muted : item.list.color, size: 12).padding(.top, 5) } }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityHint(onOpen == nil ? "Opens it to change" : "Opens your training")
        }
        .contextMenu { PlannerMenu(item: item) }
    }

    /// An appointment that has passed steps back.
    private var isOver: Bool { item.kind == .event && item.hasTime && (item.end ?? item.start ?? now) < now }
    private var hasDetails: Bool { item.kind == .event || item.hasTime || (showsDay && item.start != nil) || item.isRepeating || !item.place.isEmpty || item.list.id != PlannerStore.shared.defaultList?.id }

    @ViewBuilder private var details: some View {
        if let start = item.start {
            if item.kind == .event {
                PlannerDetail(text: (showsDay ? PlannerText.day(start, now: now) + " " : "") + (item.hasTime ? PlannerText.times(start, item.end) : loc("All day")), icon: item.hasTime ? "clock" : nil, color: isOver ? .muted : .inkSoft)
            } else if item.hasTime || showsDay || item.isRepeating {
                PlannerDetail(text: showsDay ? PlannerText.when(start, item.hasTime ? nil : item.end, hasTime: item.hasTime, now: now) : item.hasTime ? PlannerText.time(start) : item.repeats?.name ?? loc("Repeats"), icon: showsDay ? "calendar" : item.hasTime ? "clock" : nil, color: PlannerText.color(start, hasTime: item.hasTime, now: now))
            }
        }
        if !item.place.isEmpty { PlannerDetail(text: item.place.components(separatedBy: "\n")[0], icon: "mappin.and.ellipse") }
        if item.kind == .task, item.list.id != PlannerStore.shared.defaultList?.id {
            HStack(spacing: 5) { Circle().fill(item.list.color).frame(width: 8, height: 8); Text(verbatim: item.list.name).lineLimit(1) }.foregroundStyle(Color.muted)
        }
    }
}

/// What can be done with an item, for a long press.
struct PlannerMenu: View {
    var item: PlannerItem
    @Environment(Router.self) private var router
    var body: some View {
        if item.kind == .task { Button("Complete task", systemImage: "checkmark.circle") { PlannerActions.complete(item) } }
        Button("Edit", systemImage: "pencil") { PlannerSheets.shared.sheet = .edit(item) }
        if item.list.isWritable, item.kind == .task || !item.isRepeating {
            Menu("Move to", systemImage: "calendar") {
                ForEach(PlannerDay.shortcuts(), id: \.name) { day in Button(day.name, systemImage: day.icon) { PlannerActions.move([item], to: day.date) } }
            }
        }
        if item.kind == .task {
            Button("Focus on this", systemImage: "timer") { FocusStore.shared.focus(on: item.title); PlannerSheets.shared.sheet = nil; router.openFocus() }
        }
        // The editor asks, when it cannot be undone.
        if item.list.isWritable, PlannerSeries.canUndoDelete(item) { Button("Delete", systemImage: "trash", role: .destructive) { withAnimation { PlannerActions.delete(item) } } }
    }
}

/// The days people move things to most.
struct PlannerDay {
    var name: String
    var icon: String
    var color: Color
    var date: Date

    static func shortcuts(from now: Date = .now) -> [PlannerDay] {
        let calendar = Calendar.current, today = calendar.startOfDay(for: now)
        func day(_ count: Int) -> Date { calendar.date(byAdding: .day, value: count, to: today) ?? today }
        // Monday is 0.
        let weekday = (calendar.component(.weekday, from: today) + 5) % 7
        var result = [PlannerDay(name: loc("Today"), icon: "calendar", color: PlannerText.color(today, hasTime: false), date: today), PlannerDay(name: loc("Tomorrow"), icon: "sun.max", color: PlannerText.color(day(1), hasTime: false), date: day(1))]
        if weekday < 3 { result.append(PlannerDay(name: loc("Later this week"), icon: "calendar.day.timeline.right", color: Tone.violet.ink, date: day(4 - weekday > 2 ? 2 : 4 - weekday))) }
        if weekday < 5 { result.append(PlannerDay(name: loc("This weekend"), icon: "sofa", color: PlannerPriority.low.color, date: day(5 - weekday))) }
        result.append(PlannerDay(name: loc("Next week"), icon: "arrow.right.square", color: Tone.violet.ink, date: day(7 - weekday)))
        return result
    }
}

/// A study session, a workout or cards that are due, next to tasks and appointments.
struct PlannerExtraRow: View {
    var icon: String
    var tone: Tone
    var title: String
    var detail: String
    var isDone = false
    var action: () -> Void
    var body: some View {
        Button(action: action) {
            // On a phone the text begins where that of the tasks and appointments does.
            HStack(spacing: Platform.isMac ? 12 : 2) {
                IconTile(icon: isDone ? "checkmark" : icon, tone: isDone ? .success : tone, size: Platform.isMac ? 34 : 32).frame(width: 44)
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: title).font(.app(.body)).foregroundStyle(isDone ? Color.muted : .ink).lineLimit(2).multilineTextAlignment(.leading)
                    if !detail.isEmpty { Text(verbatim: detail).font(.app(.footnote)).foregroundStyle(Color.muted).lineLimit(1) }
                }
                Spacer(minLength: 4)
                if !isDone { Image(systemName: "play.fill").font(.app(.footnote)).foregroundStyle(tone.ink).frame(width: 32, height: 32).background(tone.soft, in: .circle).accessibilityHidden(true) }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
    }
}

/// Add by voice or by typing, above the tab bar.
struct PlannerAddButtons: View {
    var day: Date?
    var body: some View {
        HStack(spacing: 12) {
            FloatingVoiceButton("Add by voice") { PlannerSheets.shared.sheet = .voice }
            // Without a day it is today at the moment of the tap, because this can be on screen since yesterday.
            Button("Add task", systemImage: "plus") { PlannerSheets.shared.add(on: day ?? .now) }
                .buttonStyle(AreaButtonStyle(width: 60, height: 60)).background(Color.brandFill, in: .circle).foregroundStyle(.white)
        }
        .floatingButtons()
    }
}

#if os(macOS)
/// The same in the bar of a window.
struct PlannerAddItems: ToolbarContent {
    var day: Date?
    var body: some ToolbarContent {
        ToolbarItemGroup(placement: .primaryAction) {
            Button("Add by voice", systemImage: "waveform") { PlannerSheets.shared.sheet = .voice }.help("Add by voice")
            Button("Add task", systemImage: "plus") { PlannerSheets.shared.add(on: day ?? .now) }.help("Add task")
        }
    }
}
#endif

/// Gives round buttons a soft press.
struct PressButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.scaleEffect(configuration.isPressed ? 0.93 : 1).opacity(configuration.isPressed ? 0.85 : 1).animation(.snappy(duration: 0.15), value: configuration.isPressed).contentShape(.circle)
    }
}
