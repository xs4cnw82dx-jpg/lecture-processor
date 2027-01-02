import SwiftUI

/// How far the hours are scrolled. All pages stand at the same hour.
@Observable
final class PlannerScroll {
    var y: CGFloat
    init(y: CGFloat) { self.y = y }
}

/// One day, three days or a week, with the hours below each other. Swipe for the next ones, tap an empty hour to add something there, pinch to see more or less of the day.
struct PlannerTimeline: View {
    @Binding var day: Date
    /// 1, 3 or 7 days next to each other. A week starts on Monday.
    var count = 3
    /// Opens a day from the heading of a week.
    var onOpen: (Date) -> Void = { _ in }
    @State private var page: Int
    @State private var scroll: PlannerScroll
    @Environment(Router.self) private var router

    /// Not kept: in another country the days begin at another moment.
    private static var calendar: Calendar { var calendar = Calendar.current; calendar.firstWeekday = 2; return calendar }
    /// The first day of page 0.
    private static func origin(_ count: Int) -> Date { count == 7 ? calendar.dateInterval(of: .weekOfYear, for: .now)?.start ?? calendar.startOfDay(for: .now) : calendar.startOfDay(for: .now) }
    static func page(of day: Date, count: Int) -> Int { Int((Double(calendar.dateComponents([.day], from: origin(count), to: calendar.startOfDay(for: day)).day ?? 0) / Double(count)).rounded(.down)) }
    static func start(of page: Int, count: Int) -> Date { calendar.date(byAdding: .day, value: page * count, to: origin(count)) ?? .now }

    init(day: Binding<Date>, count: Int = 3, onOpen: @escaping (Date) -> Void = { _ in }) {
        (_day, self.count, self.onOpen) = (day, count, onOpen)
        let page = Self.page(of: day.wrappedValue, count: count), start = Self.start(of: page, count: count), calendar = Self.calendar
        _page = State(initialValue: page)
        // Opens an hour before now, or at seven on another day.
        let isNow = start <= .now && (calendar.dateComponents([.day], from: start, to: .now).day ?? count) < count
        _scroll = State(initialValue: PlannerScroll(y: CGFloat(isNow ? max(0, calendar.component(.hour, from: .now) - 1) : 7) * (UserDefaults.standard.object(forKey: "plannerHourHeight") as? Double ?? 56)))
    }

    var body: some View {
        PageTurner(page: $page) { number in
            PlannerTimelinePage(start: Self.start(of: number, count: count), count: count, scroll: scroll, onOpen: onOpen).environment(router)
        }
        .ignoresSafeArea(edges: .bottom)
        .onChange(of: page) { _, value in
            guard value != Self.page(of: day, count: count) else { return }
            // Another week keeps the weekday that was chosen.
            let calendar = Self.calendar, first = Self.start(of: Self.page(of: day, count: count), count: count), place = calendar.dateComponents([.day], from: first, to: day).day ?? 0
            day = calendar.date(byAdding: .day, value: place, to: Self.start(of: value, count: count)) ?? day
        }
        .onChange(of: day) { let next = Self.page(of: day, count: count); if page != next { page = next } }
    }
}

/// One page of the timeline: the days with what takes the whole day, and the hours below it.
private struct PlannerTimelinePage: View {
    var start: Date
    var count: Int
    var scroll: PlannerScroll
    var onOpen: (Date) -> Void
    @State private var vertical = ScrollPosition()
    /// Only after the first layout there is something to scroll.
    @State private var isPlaced = false
    @State private var y: CGFloat = 0
    @State private var pinch: Double?
    /// Every item without a time, in the view of one day.
    @State private var showsAll = false
    /// The day from which something is being dragged.
    @State private var dragged: Date?
    @AppStorage("plannerHourHeight") private var height = 56.0
    @Environment(\.dynamicTypeSize) private var typeSize
    private let calendar: Calendar = { var calendar = Calendar.current; calendar.firstWeekday = 2; return calendar }()
    private var store: PlannerStore { .shared }

    private var hour: CGFloat { height }
    /// Seven columns on a phone need smaller text than in a window.
    private var isWeek: Bool { count == 7 && !Platform.isMac }
    private var gutter: CGFloat { isWeek ? 32 : 50 }
    private func date(_ offset: Int) -> Date { calendar.date(byAdding: .day, value: offset, to: start) ?? start }

    var body: some View {
        VStack(spacing: 0) {
            heading
            ScrollView {
                HStack(alignment: .top, spacing: 0) {
                    hours
                    ForEach(0..<count, id: \.self) { index in column(date(index)).frame(maxWidth: .infinity).zIndex(dragged == date(index) ? 1 : 0) }
                }
                .padding(.top, 8)
                .padding(.bottom, Platform.isMac ? 16 : 170)
            }
            .scrollPosition($vertical)
            .onScrollGeometryChange(for: CGFloat.self) { $0.contentOffset.y } action: { _, value in y = value }
            .onScrollGeometryChange(for: Bool.self) { $0.contentSize.height > $0.containerSize.height && $0.containerSize.height > 0 } action: { _, isReady in
                guard isReady, !isPlaced else { return }
                vertical.scrollTo(y: scroll.y)
                isPlaced = true
            }
            .onScrollPhaseChange { old, phase in if phase == .idle, isPlaced, old != .animating, abs(scroll.y - y) > 1 { scroll.y = y } }
            .simultaneousGesture(MagnifyGesture().onChanged { value in
                let from = pinch ?? height
                pinch = from
                height = min(130, max(34, from * value.magnification))
            }.onEnded { _ in pinch = nil })
        }
        .onChange(of: scroll.y) { _, value in if isPlaced, abs(value - y) > 1 { vertical.scrollTo(y: value) } }
    }

    private var heading: some View {
        HStack(alignment: .top, spacing: 0) {
            Group {
                if count == 7 { Text(verbatim: "\(calendar.component(.weekOfYear, from: start))").font(.app(.caption2).weight(.semibold).monospacedDigit()).foregroundStyle(Color.muted).padding(.top, 2).accessibilityLabel("Week \(calendar.component(.weekOfYear, from: start))") } else { Color.clear.frame(height: 1) }
            }
            .frame(width: gutter)
            ForEach(0..<count, id: \.self) { index in
                let value = date(index), items = store.items(on: value).filter { !$0.hasTime }, isToday = calendar.isDateInToday(value), limit = count > 1 ? 2 : showsAll ? items.count : 4
                VStack(spacing: 4) {
                    if count > 1 {
                        Button { onOpen(value) } label: {
                            Group {
                                if isWeek { VStack(spacing: 3) { weekday(value, isToday); number(value, isToday) } } else { HStack(spacing: 5) { weekday(value, isToday); number(value, isToday) } }
                            }
                            .font(isWeek ? .app(.footnote).weight(.semibold) : .app(.subheadline).weight(.semibold)).frame(maxWidth: .infinity, minHeight: Platform.isMac ? 28 : 44).contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(Text(verbatim: value.formatted(.dateTime.weekday(.wide).day().month(.wide).locale(AppLanguage.current)))).accessibilityHint("Opens this day")
                    }
                    if items.count > 10, showsAll, count == 1 { ScrollView { VStack(spacing: 4) { ForEach(items) { item in chip(item) } } }.frame(height: 280) } else { ForEach(items.prefix(limit)) { item in chip(item) } }
                    if items.count > limit || showsAll && count == 1 && items.count > 4 {
                        // Next to other days there is no room for all of them, so the day itself opens.
                        Button { if count == 1 { withAnimation(.snappy) { showsAll.toggle() } } else { onOpen(value) } } label: {
                            Group { if count == 1 { if showsAll { Text("Show less") } else { Text("\(items.count - limit) more") } } else { Text("+\(items.count - limit)") } }
                                .font(count == 1 ? .app(.caption).weight(.semibold) : .app(.caption2).weight(.semibold)).foregroundStyle(count == 1 ? Color.brand : .muted).frame(maxWidth: .infinity, minHeight: count == 1 ? Platform.isMac ? 24 : 36 : 18).contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(showsAll && count == 1 ? Text("Show less") : Text("\(items.count - limit) more"))
                    }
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
                if isWeek {
                    // In a narrow column the whole title goes first.
                    ViewThatFits(in: .horizontal) {
                        if item.isRepeating { HStack(spacing: 2) { Text(verbatim: item.title).fixedSize(); Spacer(minLength: 0); PlannerRepeatMark(color: item.list.color, size: 7.5) } }
                        Text(verbatim: item.title).lineLimit(1)
                    }
                } else {
                    Text(verbatim: item.title).lineLimit(1)
                    if item.isRepeating { Spacer(minLength: 2); PlannerRepeatMark(color: item.list.color, size: 10) }
                }
            }
            .font(isWeek ? .app(.caption2).weight(.medium) : .app(.caption).weight(.medium)).foregroundStyle(Color.ink).padding(.horizontal, isWeek ? 3 : 6).frame(maxWidth: .infinity, minHeight: isWeek ? 20 : 24, alignment: .leading).background(item.kind == .event ? AnyShapeStyle(item.list.color.opacity(0.28)) : AnyShapeStyle(Color.surfaceSoft), in: .rect(cornerRadius: 7))
        }
        .buttonStyle(.plain)
    }

    private var hours: some View {
        VStack(spacing: 0) {
            ForEach(0..<24, id: \.self) { value in Text(verbatim: value == 0 ? "" : String(format: isWeek ? "%02d" : "%02d:00", value)).font(.app(.caption).monospacedDigit()).foregroundStyle(Color.muted).frame(width: gutter, height: hour, alignment: .top).offset(y: -7) }
        }
        .accessibilityHidden(true)
    }

    private func column(_ day: Date) -> some View {
        // Next to other days one line of text is enough to stay readable above a block that lies on top.
        let blocks = PlannerBlock.arrange(store.items(on: day).filter(\.hasTime), on: day, titleRoom: count == 1 ? 0.5 : Double((PlannerBlockText.Style.make(isWeek: isWeek, size: typeSize).titleHeight - 1.5) / hour))
        return GeometryReader { geometry in
            ZStack(alignment: .topLeading) {
                Path { path in for index in 0...24 { path.move(to: CGPoint(x: 0, y: CGFloat(index) * hour)); path.addLine(to: CGPoint(x: geometry.size.width, y: CGFloat(index) * hour)) } }.stroke(Color.line, lineWidth: 0.6)
                Rectangle().fill(Color.line).frame(width: 0.6)
                Color.clear.contentShape(.rect).gesture(SpatialTapGesture(count: Platform.isMac ? 2 : 1).onEnded { value in
                    let half = max(0, min(47, Int(value.location.y / hour * 2)))
                    var draft = PlannerDraft(kind: .event)
                    draft.move(to: calendar.date(bySettingHour: half / 2, minute: half % 2 * 30, second: 0, of: day), hasTime: true)
                    PlannerSheets.shared.sheet = .add(draft)
                })
                ForEach(blocks) { block in
                    let all = geometry.size.width - 4, left = edge(block.column, block), right = count == 1 ? edge(block.column + 1, block) : edge(block.right, block)
                    let size = CGSize(width: max(8, (right - left) * all - 2), height: max(isWeek ? 16 : 22, CGFloat(block.length) * hour - 2))
                    view(block, size, narrow: max(8, (edge(block.column + 1, block) - left) * all - 2))
                        #if os(macOS)
                        .modifier(MacTimelineDrag(item: block.item, size: size, hour: hour, day: geometry.size.width) { dragged = $0 ? day : nil })
                        #else
                        .frame(width: size.width, height: size.height)
                        #endif
                        .offset(x: 2 + left * all, y: CGFloat(block.from) * hour + 1)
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
        count > 1 && block.columns == 2 && column == 1 ? (block.isTucked ? 0.08 : isWeek ? 0.4 : 0.5) : CGFloat(column) / CGFloat(block.columns)
    }
    private func view(_ block: PlannerBlock, _ size: CGSize, narrow: CGFloat) -> some View {
        let item = block.item, color = item.kind == .task && item.priority != .none ? item.priority.color : item.list.color
        let style = PlannerBlockText.Style.make(isWeek: isWeek, size: typeSize)
        let leading: CGFloat = item.kind == .event ? (isWeek ? 5 : 9) : (isWeek ? 3 : 5), trailing: CGFloat = isWeek ? 1 : 5
        // The height in which the text is not covered. A single line stands in the middle of it.
        let free = count == 1 ? size.height : min(size.height, block.cover.map { CGFloat($0) * hour - 1 } ?? size.height), vertical = min(isWeek ? 2 : 4, max(0, (free - style.titleHeight) / 2))
        let circle: CGFloat = item.kind == .task && !isWeek ? 16 : 0
        func fit(_ width: CGFloat, _ height: CGFloat) -> PlannerBlockText {
            PlannerBlockText.fit(title: item.title, start: item.start.map(PlannerText.time) ?? "", end: item.end.flatMap { end in item.start.flatMap { end > $0 ? PlannerText.time(end) : nil } }, hasPlace: count == 1 && !item.place.isEmpty,
                                 isRepeating: item.isRepeating, size: CGSize(width: width - leading - trailing - circle, height: height - 2 * vertical), style: style)
        }
        var width = size.width, height = size.height, text = fit(width, height)
        // What starts later lies on top of the lower part. The text stays above it, or next to it when that shows more.
        if count > 1, let cover = block.cover {
            height = min(height, CGFloat(cover) * hour - 1)
            text = fit(width, height)
            let beside = fit(narrow, size.height)
            if text.clock == .none, beside.clock != .none { (width, height, text) = (narrow, size.height, beside) }
        }
        return Button { PlannerSheets.shared.sheet = .edit(item) } label: {
            HStack(alignment: .top, spacing: 5) {
                if circle > 0 { Circle().strokeBorder(color, lineWidth: 2).frame(width: 11, height: 11).frame(height: style.titleHeight) }
                PlannerBlockLabel(item: item, text: text, style: style, color: color)
            }
            .padding(.leading, leading).padding(.trailing, trailing).padding(.vertical, vertical)
            .frame(width: width, height: height, alignment: .topLeading)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(color.opacity(0.24))
            .background(Color.canvas)
            .overlay(alignment: .leading) { if item.kind == .event { Rectangle().fill(color).frame(width: isWeek ? 2.5 : 3.5) } }
            .clipShape(.rect(cornerRadius: isWeek ? 5 : 8))
            .background { if block.column > 0 { RoundedRectangle(cornerRadius: isWeek ? 6 : 9).fill(Color.canvas).padding(-1.5) } }
        }
        .buttonStyle(.plain)
        .contextMenu { PlannerMenu(item: item) }
        .accessibilityLabel(Text(verbatim: [item.title, PlannerText.times(item.start ?? .now, item.end), item.isRepeating ? loc("Repeats") : ""].filter { !$0.isEmpty }.joined(separator: ", ")))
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
    /// How many hours after the start another block begins that lies on top of this one.
    var cover: Double?
    /// Only touches the end of an earlier block, so it can take nearly the whole width.
    var isTucked = false
    var id: String { item.id }

    static func arrange(_ items: [PlannerItem], on day: Date, titleRoom: Double = 0.5, calendar: Calendar = .current) -> [PlannerBlock] {
        let start = calendar.startOfDay(for: day), next = calendar.date(byAdding: .day, value: 1, to: start) ?? start.addingTimeInterval(86_400)
        /// The place on the clock. On a day on which the clock changes, that is not the time since midnight.
        func hour(_ date: Date) -> Double {
            guard date > start else { return 0 }
            guard date < next else { return 24 }
            let parts = calendar.dateComponents([.hour, .minute, .second], from: date)
            return Double(parts.hour ?? 0) + Double(parts.minute ?? 0) / 60 + Double(parts.second ?? 0) / 3600
        }
        var blocks = items.compactMap { item -> PlannerBlock? in
            guard let begin = item.start else { return nil }
            let from = hour(begin), to = hour(item.end ?? begin.addingTimeInterval(1800))
            // A deadline can begin and end at the same minute.
            return to > from || item.kind == .task || item.end == begin ? PlannerBlock(item: item, from: min(from, 23.5), length: max(0.4, to - from)) : nil
        }.sorted { ($0.from, -$0.length) < ($1.from, -$1.length) }
        var group: [Int] = [], ends: [Double] = [], last = 0.0
        func close() {
            for index in group {
                let block = blocks[index]
                blocks[index].columns = max(1, ends.count)
                blocks[index].right = group.map { blocks[$0] }.filter { $0.column > block.column && $0.from < block.from + titleRoom && $0.from + $0.length > block.from }.map(\.column).min() ?? max(1, ends.count)
                blocks[index].cover = group.map { blocks[$0] }.filter { $0.column > block.column && $0.column < blocks[index].right && $0.from < block.from + block.length && $0.from >= block.from + titleRoom }.map { $0.from - block.from }.min()
            }
            for index in group where blocks[index].column > 0 {
                let block = blocks[index], under = group.map { blocks[$0] }.filter { $0.column < block.column && $0.from < block.from + block.length && $0.from + $0.length > block.from }
                blocks[index].isTucked = !under.isEmpty && under.allSatisfy { $0.right > block.column && $0.from + $0.length - block.from <= 0.25 }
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
