import SwiftUI

/// One day, three days or a week, with the hours below each other. Tap an empty hour to add something there, pinch to see more or less of the day.
struct PlannerTimeline: View {
    @Binding var day: Date
    /// 1, 3 or 7 days next to each other. A week starts on Monday.
    var count = 3
    /// Opens a day from the heading of a week.
    var onOpen: (Date) -> Void = { _ in }
    @State private var page: Int?
    @State private var vertical = ScrollPosition()
    @State private var pinch: Double?
    @AppStorage("plannerHourHeight") private var height = 56.0
    private let calendar: Calendar = { var calendar = Calendar.current; calendar.firstWeekday = 2; return calendar }()
    private var store: PlannerStore { .shared }

    init(day: Binding<Date>, count: Int = 3, onOpen: @escaping (Date) -> Void = { _ in }) {
        (_day, self.count, self.onOpen) = (day, count, onOpen)
        // Known before the first layout, so it does not open at another day.
        _page = State(initialValue: offset)
    }

    private var hour: CGFloat { height }
    private var isWeek: Bool { count == 7 }
    private var gutter: CGFloat { isWeek ? 32 : 50 }
    /// Where the columns are counted from.
    private var origin: Date { isWeek ? calendar.dateInterval(of: .weekOfYear, for: .now)?.start ?? calendar.startOfDay(for: .now) : calendar.startOfDay(for: .now) }
    private func date(_ offset: Int) -> Date { calendar.date(byAdding: .day, value: offset, to: origin) ?? origin }
    /// The first column when `day` is shown.
    private var offset: Int {
        let days = calendar.dateComponents([.day], from: origin, to: day).day ?? 0
        return isWeek ? Int((Double(days) / 7).rounded(.down)) * 7 : days
    }

    var body: some View {
        let start = page ?? offset
        VStack(spacing: 0) {
            heading(start)
            ScrollView {
                HStack(alignment: .top, spacing: 0) {
                    hours
                    ScrollView(.horizontal, showsIndicators: false) {
                        LazyHStack(spacing: 0) {
                            ForEach(-364..<735, id: \.self) { index in column(date(index)).containerRelativeFrame(.horizontal, count: count, spacing: 0) }
                        }
                        .scrollTargetLayout()
                    }
                    .scrollTargetBehavior(PlannerSnap(isPaging: count != 3))
                    .scrollPosition(id: $page, anchor: .leading)
                    .frame(height: hour * 24)
                }
                .padding(.top, 8)
                .padding(.bottom, 110)
            }
            .scrollPosition($vertical)
            .simultaneousGesture(MagnifyGesture().onChanged { value in
                let from = pinch ?? height
                pinch = from
                height = min(130, max(34, from * value.magnification))
            }.onEnded { _ in pinch = nil })
        }
        .onAppear {
            page = offset
            // Open an hour before now, or at seven on another day.
            let isNow = calendar.isDateInToday(day) || isWeek && calendar.isDate(day, equalTo: .now, toGranularity: .weekOfYear)
            vertical.scrollTo(y: CGFloat(isNow ? max(0, calendar.component(.hour, from: .now) - 1) : 7) * hour)
        }
        .onChange(of: page) { _, value in
            guard let value, value != offset else { return }
            // Another week keeps the weekday that was chosen.
            let weekday = isWeek ? ((calendar.dateComponents([.day], from: origin, to: day).day ?? 0) % 7 + 7) % 7 : 0
            day = date(value + weekday)
        }
        .onChange(of: day) { if page != offset { withAnimation(.smooth(duration: 0.3)) { page = offset } } }
    }

    private func heading(_ start: Int) -> some View {
        HStack(alignment: .top, spacing: 0) {
            Group {
                if isWeek { Text(verbatim: "\(calendar.component(.weekOfYear, from: date(start)))").font(.caption2.weight(.semibold).monospacedDigit()).foregroundStyle(Color.muted).padding(.top, 2).accessibilityLabel("Week \(calendar.component(.weekOfYear, from: date(start)))") } else { Color.clear.frame(height: 1) }
            }
            .frame(width: gutter)
            ForEach(start..<(start + count), id: \.self) { index in
                let value = date(index), items = store.items(on: value).filter { !$0.hasTime }, isToday = calendar.isDateInToday(value)
                VStack(spacing: 4) {
                    if count > 1 {
                        Button { onOpen(value) } label: {
                            Group {
                                if isWeek { VStack(spacing: 3) { weekday(value, isToday); number(value, isToday) } } else { HStack(spacing: 5) { weekday(value, isToday); number(value, isToday) } }
                            }
                            .font(isWeek ? .footnote.weight(.semibold) : .subheadline.weight(.semibold)).frame(maxWidth: .infinity, minHeight: isWeek ? 44 : 28).contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(Text(verbatim: value.formatted(.dateTime.weekday(.wide).day().month(.wide).locale(AppLanguage.current)))).accessibilityHint("Opens this day")
                    }
                    ForEach(items.prefix(count == 1 ? 4 : 2)) { item in chip(item) }
                    if items.count > (count == 1 ? 4 : 2) { Text("+\(items.count - (count == 1 ? 4 : 2))").font(.caption2.weight(.semibold)).foregroundStyle(Color.muted) }
                }
                .frame(maxWidth: .infinity)
                .padding(.horizontal, isWeek ? 1 : 2)
            }
        }
        .padding(.vertical, 6)
        .overlay(alignment: .bottom) { Rectangle().fill(Color.line).frame(height: 0.5) }
    }
    private func weekday(_ value: Date, _ isToday: Bool) -> some View {
        Text(verbatim: value.formatted(.dateTime.weekday(.abbreviated).locale(AppLanguage.current)).capitalizedFirst).foregroundStyle(isToday ? Color.brand : .muted).lineLimit(1).minimumScaleFactor(0.7)
    }
    private func number(_ value: Date, _ isToday: Bool) -> some View {
        Text(verbatim: "\(calendar.component(.day, from: value))").foregroundStyle(isToday ? .white : isWeek ? Color.ink : .muted).padding(.horizontal, 6).padding(.vertical, 2).background { if isToday { Capsule().fill(Color.brandFill) } }
    }
    private func chip(_ item: PlannerItem) -> some View {
        Button { PlannerSheets.shared.sheet = .edit(item) } label: {
            HStack(spacing: 4) {
                if item.kind == .task, !isWeek { Circle().strokeBorder(item.priority.color, lineWidth: 1.5).frame(width: 9, height: 9) }
                Text(verbatim: item.title).lineLimit(1)
            }
            .font(isWeek ? .caption2.weight(.medium) : .caption.weight(.medium)).foregroundStyle(Color.ink).padding(.horizontal, isWeek ? 3 : 6).frame(maxWidth: .infinity, minHeight: isWeek ? 20 : 24, alignment: .leading).background(item.kind == .event ? AnyShapeStyle(item.list.color.opacity(0.28)) : AnyShapeStyle(Color.surfaceSoft), in: .rect(cornerRadius: 7))
        }
        .buttonStyle(.plain)
    }

    private var hours: some View {
        VStack(spacing: 0) {
            ForEach(0..<24, id: \.self) { value in Text(verbatim: value == 0 ? "" : String(format: isWeek ? "%02d" : "%02d:00", value)).font(.caption.monospacedDigit()).foregroundStyle(Color.muted).frame(width: gutter, height: hour, alignment: .top).offset(y: -7) }
        }
        .accessibilityHidden(true)
    }

    private func column(_ day: Date) -> some View {
        let blocks = PlannerBlock.arrange(store.items(on: day).filter(\.hasTime), on: day)
        return GeometryReader { geometry in
            ZStack(alignment: .topLeading) {
                Path { path in for index in 0...24 { path.move(to: CGPoint(x: 0, y: CGFloat(index) * hour)); path.addLine(to: CGPoint(x: geometry.size.width, y: CGFloat(index) * hour)) } }.stroke(Color.line, lineWidth: 0.6)
                Rectangle().fill(Color.line).frame(width: 0.6)
                Color.clear.contentShape(.rect).gesture(SpatialTapGesture().onEnded { value in
                    let half = max(0, min(47, Int(value.location.y / hour * 2)))
                    var draft = PlannerDraft(kind: .event)
                    draft.move(to: calendar.date(bySettingHour: half / 2, minute: half % 2 * 30, second: 0, of: day), hasTime: true)
                    PlannerSheets.shared.sheet = .add(draft)
                })
                ForEach(blocks) { block in
                    let all = geometry.size.width - 4, left = edge(block.column, block), right = count == 1 ? edge(block.column + 1, block) : edge(block.right, block)
                    view(block).frame(width: max(8, (right - left) * all - 2), height: max(isWeek ? 16 : 22, CGFloat(block.length) * hour - 2)).offset(x: 2 + left * all, y: CGFloat(block.from) * hour + 1)
                }
                if calendar.isDateInToday(day) {
                    TimelineView(.everyMinute) { _ in
                        let now = calendar.dateComponents([.hour, .minute], from: .now), y = (CGFloat(now.hour ?? 0) + CGFloat(now.minute ?? 0) / 60) * hour
                        HStack(spacing: 0) { Circle().frame(width: 8, height: 8); Rectangle().frame(height: 1.5) }.foregroundStyle(PlannerPriority.high.color).offset(x: -4, y: y - 4)
                    }
                    .allowsHitTesting(false)
                }
            }
        }
        .frame(height: hour * 24)
    }

    /// Where a column begins, as a part of the width. In a week the second column gets more room, because it lies on top of the first.
    private func edge(_ column: Int, _ block: PlannerBlock) -> CGFloat {
        isWeek && block.columns == 2 && column == 1 ? 0.4 : CGFloat(column) / CGFloat(block.columns)
    }
    private func view(_ block: PlannerBlock) -> some View {
        let item = block.item, color = item.kind == .task && item.priority != .none ? item.priority.color : item.list.color
        // How many lines of text fit in the block.
        let points = CGFloat(block.length) * hour - 8, line: CGFloat = isWeek ? 13 : 16, lines = max(1, Int(points / line)), showsTime = !isWeek && lines >= 2
        return Button { PlannerSheets.shared.sheet = .edit(item) } label: {
            HStack(alignment: .top, spacing: isWeek ? 0 : 5) {
                if item.kind == .task, !isWeek { Circle().strokeBorder(color, lineWidth: 2).frame(width: 11, height: 11).padding(.top, 2) }
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: item.title).font(isWeek ? .system(size: 11, weight: .semibold) : .caption.weight(.semibold)).foregroundStyle(Color.ink).lineLimit(max(1, lines - (showsTime ? 1 : 0)))
                    if showsTime, let start = item.start { Text(verbatim: count == 1 ? PlannerText.times(start, item.end) : PlannerText.time(start)).font(.caption2).foregroundStyle(Color.inkSoft).lineLimit(1) }
                    if count == 1, lines >= 3, !item.place.isEmpty { Label(item.place.components(separatedBy: "\n")[0], systemImage: "mappin.and.ellipse").font(.caption2).foregroundStyle(Color.inkSoft).lineLimit(1) }
                }
                Spacer(minLength: 0)
            }
            .padding(.leading, item.kind == .event ? (isWeek ? 5 : 9) : (isWeek ? 3 : 5)).padding(.trailing, isWeek ? 1 : 4).padding(.vertical, isWeek ? 2 : 4)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(color.opacity(0.24))
            .background(Color.canvas)
            .overlay(alignment: .leading) { if item.kind == .event { Rectangle().fill(color).frame(width: isWeek ? 2.5 : 3.5) } }
            .clipShape(.rect(cornerRadius: isWeek ? 5 : 8))
            .background { if block.column > 0 { RoundedRectangle(cornerRadius: isWeek ? 6 : 9).fill(Color.canvas).padding(-1.5) } }
        }
        .buttonStyle(.plain)
        .contextMenu { PlannerMenu(item: item) }
        .accessibilityLabel(Text(verbatim: "\(item.title), \(PlannerText.times(item.start ?? .now, item.end))"))
    }
}

/// Whole pages for a day or a week, single days for three days.
private struct PlannerSnap: ScrollTargetBehavior {
    var isPaging: Bool
    func updateTarget(_ target: inout ScrollTarget, context: TargetContext) {
        if isPaging { PagingScrollTargetBehavior().updateTarget(&target, context: context) } else { ViewAlignedScrollTargetBehavior().updateTarget(&target, context: context) }
    }
}

/// Where an item stands in a day column, in hours. Items at the same time share the width.
nonisolated struct PlannerBlock: Identifiable {
    var item: PlannerItem
    var from: Double
    var length: Double
    var column = 0
    var columns = 1
    /// The column where the free room to the right ends. A block may run on under one that starts later, as long as its own title stays readable.
    var right = 1
    var id: String { item.id }

    static func arrange(_ items: [PlannerItem], on day: Date, calendar: Calendar = .current) -> [PlannerBlock] {
        let start = calendar.startOfDay(for: day)
        var blocks = items.compactMap { item -> PlannerBlock? in
            guard let begin = item.start else { return nil }
            let from = max(0, begin.timeIntervalSince(start) / 3600), to = min(24, (item.end ?? begin.addingTimeInterval(1800)).timeIntervalSince(start) / 3600)
            return to > from || item.kind == .task ? PlannerBlock(item: item, from: min(from, 23.5), length: max(0.4, to - from)) : nil
        }.sorted { ($0.from, -$0.length) < ($1.from, -$1.length) }
        var group: [Int] = [], ends: [Double] = [], last = 0.0
        func close() {
            for index in group {
                let block = blocks[index]
                blocks[index].columns = max(1, ends.count)
                blocks[index].right = group.map { blocks[$0] }.filter { $0.column > block.column && $0.from < block.from + 0.5 && $0.from + $0.length > block.from }.map(\.column).min() ?? max(1, ends.count)
            }
            group = []; ends = []
        }
        for index in blocks.indices {
            if blocks[index].from >= last - 0.001 { close() }
            let end = blocks[index].from + blocks[index].length
            if let free = ends.firstIndex(where: { $0 <= blocks[index].from + 0.001 }) { blocks[index].column = free; ends[free] = end } else { blocks[index].column = ends.count; ends.append(end) }
            group.append(index)
            last = max(last, end)
        }
        close()
        return blocks
    }
}
