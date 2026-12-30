import SwiftUI

/// Three days next to each other with the hours below each other. Tap an empty hour to add something there.
struct PlannerTimeline: View {
    @Binding var day: Date
    @State private var page: Int?
    @State private var vertical = ScrollPosition()
    @Environment(\.horizontalSizeClass) private var width
    private let hour: CGFloat = 58, gutter: CGFloat = 50
    private let calendar = Calendar.current
    private var store: PlannerStore { .shared }
    private var count: Int { width == .regular ? 7 : 3 }
    private var origin: Date { calendar.startOfDay(for: .now) }
    private func date(_ offset: Int) -> Date { calendar.date(byAdding: .day, value: offset, to: origin) ?? origin }
    private var offset: Int { calendar.dateComponents([.day], from: origin, to: day).day ?? 0 }

    var body: some View {
        let start = page ?? offset
        VStack(spacing: 0) {
            heading(start)
            ScrollView {
                HStack(alignment: .top, spacing: 0) {
                    hours
                    ScrollView(.horizontal, showsIndicators: false) {
                        LazyHStack(spacing: 0) {
                            ForEach(-365...730, id: \.self) { index in column(date(index)).containerRelativeFrame(.horizontal, count: count, spacing: 0) }
                        }
                        .scrollTargetLayout()
                    }
                    .scrollTargetBehavior(.viewAligned)
                    .scrollPosition(id: $page, anchor: .leading)
                    .frame(height: hour * 24)
                }
                .padding(.top, 8)
                .padding(.bottom, 110)
            }
            .scrollPosition($vertical)
        }
        .onAppear {
            page = offset
            // Open an hour before now, or at seven on another day.
            vertical.scrollTo(y: CGFloat(calendar.isDateInToday(day) ? max(0, calendar.component(.hour, from: .now) - 1) : 7) * hour)
        }
        .onChange(of: page) { _, value in if let value, value != offset { day = date(value) } }
        .onChange(of: day) { if page != offset { withAnimation(.smooth(duration: 0.3)) { page = offset } } }
    }

    private func heading(_ start: Int) -> some View {
        HStack(alignment: .top, spacing: 0) {
            Color.clear.frame(width: gutter, height: 1)
            ForEach(start..<(start + count), id: \.self) { index in
                let value = date(index), items = store.items(on: value).filter { !$0.hasTime }, isToday = calendar.isDateInToday(value)
                VStack(spacing: 4) {
                    HStack(spacing: 5) {
                        Text(verbatim: value.formatted(.dateTime.weekday(.abbreviated).locale(AppLanguage.current)).capitalizedFirst).foregroundStyle(isToday ? Color.ink : .muted)
                        Text(verbatim: "\(calendar.component(.day, from: value))").foregroundStyle(isToday ? .white : .muted).padding(.horizontal, 6).padding(.vertical, 2).background { if isToday { Capsule().fill(Color.brandFill) } }
                    }
                    .font(.subheadline.weight(.semibold))
                    ForEach(items.prefix(2)) { item in chip(item) }
                    if items.count > 2 { Text("+\(items.count - 2)").font(.caption2.weight(.semibold)).foregroundStyle(Color.muted) }
                }
                .frame(maxWidth: .infinity)
                .padding(.horizontal, 2)
            }
        }
        .padding(.vertical, 8)
        .overlay(alignment: .bottom) { Rectangle().fill(Color.line).frame(height: 0.5) }
    }
    private func chip(_ item: PlannerItem) -> some View {
        Button { PlannerSheets.shared.sheet = .edit(item) } label: {
            HStack(spacing: 4) {
                if item.kind == .task { Circle().strokeBorder(item.priority.color, lineWidth: 1.5).frame(width: 9, height: 9) }
                Text(verbatim: item.title).lineLimit(1)
            }
            .font(.caption.weight(.medium)).foregroundStyle(Color.ink).padding(.horizontal, 6).frame(maxWidth: .infinity, minHeight: 24, alignment: .leading).background(item.kind == .event ? AnyShapeStyle(item.list.color.opacity(0.28)) : AnyShapeStyle(Color.surfaceSoft), in: .rect(cornerRadius: 7))
        }
        .buttonStyle(.plain)
    }

    private var hours: some View {
        VStack(spacing: 0) {
            ForEach(0..<24, id: \.self) { value in Text(verbatim: value == 0 ? "" : String(format: "%02d:00", value)).font(.caption.monospacedDigit()).foregroundStyle(Color.muted).frame(width: gutter, height: hour, alignment: .top).offset(y: -7) }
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
                    let width = (geometry.size.width - 4) / CGFloat(block.columns)
                    view(block).frame(width: max(8, width - 2), height: max(22, CGFloat(block.length) * hour - 2)).offset(x: 2 + CGFloat(block.column) * width, y: CGFloat(block.from) * hour + 1)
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

    private func view(_ block: PlannerBlock) -> some View {
        let item = block.item, color = item.kind == .task && item.priority != .none ? item.priority.color : item.list.color, isTall = block.length >= 0.9
        return Button { PlannerSheets.shared.sheet = .edit(item) } label: {
            HStack(alignment: .top, spacing: 5) {
                if item.kind == .task { Circle().strokeBorder(color, lineWidth: 2).frame(width: 11, height: 11).padding(.top, 2) }
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: item.title).font(.caption.weight(.semibold)).foregroundStyle(Color.ink).lineLimit(isTall ? 3 : 1)
                    if isTall, let start = item.start { Text(verbatim: PlannerText.time(start)).font(.caption2).foregroundStyle(Color.inkSoft) }
                }
                Spacer(minLength: 0)
            }
            .padding(.leading, item.kind == .event ? 9 : 5).padding(.trailing, 4).padding(.vertical, 4)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(color.opacity(0.24))
            .background(Color.canvas)
            .overlay(alignment: .leading) { if item.kind == .event { Rectangle().fill(color).frame(width: 3.5) } }
            .clipShape(.rect(cornerRadius: 8))
        }
        .buttonStyle(.plain)
        .contextMenu { PlannerMenu(item: item) }
        .accessibilityLabel(Text(verbatim: "\(item.title), \(PlannerText.times(item.start ?? .now, item.end))"))
    }
}

/// Where an item stands in a day column, in hours. Items at the same time share the width.
nonisolated struct PlannerBlock: Identifiable {
    var item: PlannerItem
    var from: Double
    var length: Double
    var column = 0
    var columns = 1
    var id: String { item.id }

    static func arrange(_ items: [PlannerItem], on day: Date, calendar: Calendar = .current) -> [PlannerBlock] {
        let start = calendar.startOfDay(for: day)
        var blocks = items.compactMap { item -> PlannerBlock? in
            guard let begin = item.start else { return nil }
            let from = max(0, begin.timeIntervalSince(start) / 3600), to = min(24, (item.end ?? begin.addingTimeInterval(1800)).timeIntervalSince(start) / 3600)
            return to > from || item.kind == .task ? PlannerBlock(item: item, from: min(from, 23.5), length: max(0.4, to - from)) : nil
        }.sorted { ($0.from, -$0.length) < ($1.from, -$1.length) }
        var group: [Int] = [], ends: [Double] = [], last = 0.0
        func close() { for index in group { blocks[index].columns = max(1, ends.count) }; group = []; ends = [] }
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
