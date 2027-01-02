#if os(macOS)
import SwiftUI

/// Next to the list of today in a window: the month, studying and training, the timer, and tomorrow.
struct TodaySide<Extras: View>: View {
    var now: Date
    @ViewBuilder var extras: () -> Extras
    @Environment(Router.self) private var router
    private var store: PlannerStore { .shared }
    private var focus: FocusStore { .shared }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if store.hasAnyAccess { month }
                Group(subviews: extras()) { rows in
                    if !rows.isEmpty {
                        part("Study and training") {
                            VStack(spacing: 0) {
                                ForEach(rows) { row in
                                    row.padding(.vertical, 8).padding(.trailing, 4)
                                    if row.id != rows.last?.id { Divider().padding(.leading, 56) }
                                }
                            }
                        }
                    }
                }
                timer
                if store.hasAnyAccess { tomorrow }
            }
            .padding(.leading, 6).padding(.trailing, 18).padding(.vertical, 12)
        }
        .scrollBounceBehavior(.basedOnSize)
    }

    private func part<Content: View>(_ title: LocalizedStringKey, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.app(.headline)).foregroundStyle(Color.ink).accessibilityAddTraits(.isHeader)
            content()
        }
        .card(padding: 14)
    }

    private var month: some View {
        // A day opens in Planning.
        MacMonth(day: Calendar.current.startOfDay(for: now)) { day in store.asked = day; router.show(.upcoming) }.card(padding: 10)
    }

    private var timer: some View {
        HStack(spacing: 12) {
            Image(systemName: focus.run == nil ? "timer" : "hourglass").font(.system(size: 18, weight: .medium)).foregroundStyle(Color.brand).frame(width: 38, height: 38).background(Color.brandSoft, in: .circle).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text("Focus timer").font(.app(.headline)).foregroundStyle(Color.ink)
                Text("\(FocusText.duration(focus.today(at: now))) of focus today").font(.app(.subheadline)).foregroundStyle(Color.muted)
            }
            Spacer(minLength: 0)
            if focus.run == nil { Button("Start") { focus.startNow(); router.openFocus() }.buttonStyle(.bordered) } else { Button("Show timer") { router.openFocus() }.buttonStyle(.bordered) }
        }
        .card(padding: 14)
    }

    private var tomorrow: some View {
        let day = Calendar.current.date(byAdding: .day, value: 1, to: Calendar.current.startOfDay(for: now)) ?? now, items = store.listed(on: day)
        return part("Tomorrow") {
            if items.isEmpty { Text("Nothing planned").font(.app(.subheadline)).foregroundStyle(Color.muted) }
            VStack(alignment: .leading, spacing: 9) {
                ForEach(items.prefix(6)) { item in
                    Button { PlannerSheets.shared.sheet = .edit(item) } label: {
                        HStack(spacing: 9) {
                            if item.kind == .task { Circle().strokeBorder(item.list.color, lineWidth: 1.5).frame(width: 12, height: 12) } else { Capsule().fill(item.list.color).frame(width: 4, height: 18).padding(.horizontal, 4) }
                            Text(verbatim: item.title).foregroundStyle(Color.ink).lineLimit(1)
                            Spacer(minLength: 6)
                            if let start = item.start, item.hasTime { Text(verbatim: PlannerText.time(start)).monospacedDigit().foregroundStyle(Color.muted) }
                        }
                        .font(.app(.subheadline)).contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                }
                if items.count > 6 { Button("\(items.count - 6) more") { store.asked = day; router.show(.upcoming) }.font(.app(.subheadline)) }
            }
            .padding(.top, 2)
        }
    }
}
#endif
