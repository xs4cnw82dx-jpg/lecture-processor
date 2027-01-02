#if os(macOS)
import SwiftUI

/// A month to choose a day from, with dots where something is planned. The calendar of macOS is too small for it and cannot show them.
struct MacMonth: View {
    /// The day that is chosen.
    var day: Date?
    var range: PartialRangeFrom<Date>?
    var choose: (Date) -> Void
    @State private var month: Date
    @State private var hovered: Date?
    /// Made each time, because the app can stay open in another time zone.
    private static var calendar: Calendar { var calendar = Calendar.current; calendar.firstWeekday = 2; return calendar }
    private var calendar: Calendar { Self.calendar }
    private var store: PlannerStore { .shared }

    init(day: Date?, in range: PartialRangeFrom<Date>? = nil, choose: @escaping (Date) -> Void) {
        (self.day, self.range, self.choose) = (day, range, choose)
        _month = State(initialValue: Self.start(of: day ?? .now))
    }
    private static func start(of date: Date) -> Date { calendar.dateInterval(of: .month, for: date)?.start ?? date }

    var body: some View {
        VStack(spacing: 4) {
            HStack(spacing: 2) {
                Text(verbatim: month.formatted(.dateTime.month(.wide).year().locale(AppLanguage.current)).capitalizedFirst).font(.app(.headline)).foregroundStyle(Color.ink).contentTransition(.numericText())
                Spacer()
                if !calendar.isDate(month, equalTo: .now, toGranularity: .month) { Button("Today", systemImage: "circle.fill") { show(Self.start(of: .now)) }.font(.app(.caption2)).help("Today") }
                Button("Previous month", systemImage: "chevron.left") { step(-1) }.help("Previous month")
                Button("Next month", systemImage: "chevron.right") { step(1) }.help("Next month")
            }
            .labelStyle(.iconOnly).buttonStyle(MacIconButtonStyle(size: 26))
            .padding(.leading, 8)
            let first = calendar.dateInterval(of: .weekOfYear, for: month)?.start ?? month
            HStack(spacing: 0) {
                ForEach(0..<7, id: \.self) { index in
                    Text(verbatim: date(first, index).formatted(.dateTime.weekday(.narrow).locale(AppLanguage.current))).font(.app(.caption).weight(.semibold)).foregroundStyle(Color.muted).frame(maxWidth: .infinity).frame(height: 20).accessibilityHidden(true)
                }
            }
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: 7), spacing: 0) {
                ForEach(0..<42, id: \.self) { cell(date(first, $0)) }
            }
        }
        .onChange(of: day) { _, day in if let day { show(Self.start(of: day)) } }
        .onAppear { load() }
    }

    private func date(_ first: Date, _ index: Int) -> Date { calendar.date(byAdding: .day, value: index, to: first) ?? first }
    private func step(_ count: Int) { show(calendar.date(byAdding: .month, value: count, to: month) ?? month) }
    private func show(_ next: Date) {
        guard next != month else { return }
        withAnimation(.smooth(duration: 0.2)) { month = next }
        load()
    }
    /// The dots of another month need its appointments.
    private func load() { store.show(DateInterval(start: month, end: calendar.date(byAdding: .day, value: 45, to: month) ?? month)) }

    private func cell(_ date: Date) -> some View {
        let isChosen = day.map { calendar.isDate(date, inSameDayAs: $0) } ?? false, isToday = calendar.isDateInToday(date), isOutside = !calendar.isDate(date, equalTo: month, toGranularity: .month)
        let isOpen = range.map { date >= calendar.startOfDay(for: $0.lowerBound) } ?? true, items = store.listed(on: date)
        return Button { choose(date) } label: {
            VStack(spacing: 2) {
                Text(verbatim: "\(calendar.component(.day, from: date))").font(.app(.subheadline).weight(isToday || isChosen ? .bold : .regular).monospacedDigit())
                    .foregroundStyle(isChosen ? .white : isToday ? Color.brand : isOutside || !isOpen ? Color.muted.opacity(0.5) : .ink)
                    .frame(width: 26, height: 26).background { Circle().fill(isChosen ? Color.brandFill : Color.primary.opacity(hovered == date ? 0.07 : 0)) }
                HStack(spacing: 2.5) { ForEach(Array(items.prefix(3).enumerated()), id: \.offset) { Circle().fill($0.element.kind == .task && $0.element.priority != .none ? $0.element.priority.color : $0.element.list.color).frame(width: 4, height: 4) } }.frame(height: 4).opacity(isOutside ? 0.4 : 1)
            }
            .frame(maxWidth: .infinity, minHeight: 35).contentShape(.rect)
        }
        .buttonStyle(.plain).disabled(!isOpen)
        .onHover { hovered = $0 ? date : hovered == date ? nil : hovered }
        .accessibilityLabel(Text(verbatim: date.formatted(.dateTime.weekday(.wide).day().month(.wide).locale(AppLanguage.current))))
        .accessibilityAddTraits(isChosen ? .isSelected : [])
    }
}
#endif
