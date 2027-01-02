import SwiftUI

/// What a block in the timeline can show in the room it has: the title first, then the start and end time, then the place.
/// A repeating item has a small icon in the corner, and the title makes room for it.
nonisolated struct PlannerBlockText: Equatable {
    enum Clock: Equatable {
        case none
        /// Only when it starts.
        case start
        /// Start and end on one line.
        case line
        /// The end below the start, for a narrow column.
        case stack
        /// Next to the title, for a wide block that is one line high.
        case beside
    }
    enum Corner: Equatable { case top, bottom }

    /// With a line break when the first line is shorter because of the icon.
    var title: String
    var lines = 1
    var clock = Clock.none
    /// The picture of a clock, when it fits too.
    var showsClock = false
    var corner: Corner?
    var showsPlace = false
    /// A little smaller when that keeps the longest word whole.
    var scale: CGFloat = 1

    struct Style {
        var title: PlatformFont
        var time: PlatformFont
        /// Width of the repeat icon and of the clock, with the space next to them.
        var icon: CGFloat
        /// In a narrow column a cut title says too little, so the time only comes when the whole title is there.
        var needsWholeTitle = false
        var titleHeight: CGFloat { ceil(title.lineHeight) }
        var timeHeight: CGFloat { ceil(time.lineHeight) }

        static func make(isWeek: Bool, size: DynamicTypeSize) -> Style {
            if isWeek { return Style(title: .systemFont(ofSize: 11, weight: .semibold), time: .monospacedDigitSystemFont(ofSize: 10, weight: .regular), icon: 10, needsWholeTitle: true) }
            #if os(macOS)
            let title = PlatformFont.app(.subheadline), time = PlatformFont.app(.caption)
            #else
            let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(size))
            let title = UIFont.preferredFont(forTextStyle: .caption1, compatibleWith: traits), time = UIFont.preferredFont(forTextStyle: .caption2, compatibleWith: traits)
            #endif
            return Style(title: .systemFont(ofSize: title.pointSize, weight: .semibold), time: .monospacedDigitSystemFont(ofSize: time.pointSize, weight: .regular), icon: ceil(time.pointSize * 1.3))
        }
    }

    static func fit(title: String, start: String, end: String?, hasPlace: Bool = false, isRepeating: Bool, size: CGSize, style normal: Style) -> PlannerBlockText {
        let width = max(1, size.width), height = max(normal.titleHeight, size.height)
        var style = normal, scale: CGFloat = 1
        let longest = title.split(separator: " ").map { measure(String($0), normal.title) }.max() ?? 0
        if normal.needsWholeTitle, longest > width, longest * 0.85 <= width - 0.5 {
            scale = max(0.85, (width - 0.5) / longest)
            style.title = normal.title.withSize(normal.title.pointSize * scale)
        }
        // The icon stands in the top corner when a whole word still fits next to it.
        let first = title.split(separator: " ").first.map { measure(String($0), style.title) } ?? 0
        let isTop = isRepeating && first <= width - style.icon
        var rows = wrap(title, first: isTop ? width - style.icon : width, rest: width, font: style.title)
        var result = PlannerBlockText(title: isTop && rows.count > 1 ? rows[0] + "\n" + rows.dropFirst().joined(separator: " ") : title, corner: isTop ? .top : nil, scale: scale)

        let room = Int(height / style.titleHeight)
        // The start of every word says more than one word in pieces.
        if style.needsWholeTitle, rows.count > room, room > 1, first > width {
            rows = title.split(separator: " ").map { cut(String($0), to: width, style.title) }
            result.title = rows.joined(separator: "\n")
        }
        result.lines = max(1, min(rows.count, room))
        let times = [start] + (end.map { [$0] } ?? []), line = measure(times.joined(separator: "–"), style.time), widest = times.map { measure($0, style.time) }.max() ?? 0
        if height < style.titleHeight + 1 + style.timeHeight {
            if rows.count == 1, measure(title, style.title) + 8 + style.icon + line + (isTop ? style.icon : 0) <= width { (result.clock, result.showsClock) = (.beside, true) }
        } else {
            let keep = style.needsWholeTitle ? rows.count : readable(rows, style.title)
            var options: [(Clock, Bool, CGFloat, CGFloat)] = [(.line, true, line + style.icon, 1), (.line, false, line, 1)]
            if end != nil { options += [(.stack, true, widest + style.icon, 2), (.stack, false, widest, 2), (.start, true, measure(start, style.time) + style.icon, 1), (.start, false, measure(start, style.time), 1)] }
            for (clock, showsClock, wide, count) in options where wide <= width {
                let left = Int((height - 1 - count * style.timeHeight) / style.titleHeight)
                guard left >= keep else { continue }
                (result.clock, result.showsClock, result.lines) = (clock, showsClock, min(rows.count, left))
                break
            }
        }
        var used = CGFloat(result.lines) * style.titleHeight
        switch result.clock {
        case .line, .start: used += 1 + style.timeHeight
        case .stack: used += 1 + 2 * style.timeHeight
        case .none, .beside: break
        }
        if hasPlace, result.clock == .line, height - used >= style.timeHeight + 1 { result.showsPlace = true; used += style.timeHeight + 1 }
        // Otherwise below the text, when a corner is left there.
        if isRepeating, !isTop, height - used >= style.icon * 0.8 { result.corner = .bottom }
        return result
    }

    /// The number of lines that shows most of a title. The time does not take those away.
    private static func readable(_ rows: [String], _ font: PlatformFont) -> Int {
        let widths = rows.map { measure($0, font) }, all = widths.reduce(0, +)
        var seen: CGFloat = 0
        for (index, width) in widths.enumerated() { seen += width; if seen >= all * 0.6 { return index + 1 } }
        return max(1, rows.count)
    }

    /// Breaks a title between words, and a word that is wider than a line between letters.
    static func wrap(_ text: String, first: CGFloat, rest: CGFloat, font: PlatformFont) -> [String] {
        var rows: [String] = [], row = ""
        var limit: CGFloat { rows.isEmpty ? first : rest }
        for word in text.split(separator: " ").map(String.init) {
            let longer = row.isEmpty ? word : row + " " + word
            if measure(longer, font) <= limit { row = longer; continue }
            if !row.isEmpty { rows.append(row); row = "" }
            guard measure(word, font) > limit else { row = word; continue }
            for letter in word {
                if !row.isEmpty, measure(row + String(letter), font) > limit { rows.append(row); row = "" }
                row.append(letter)
            }
        }
        if !row.isEmpty || rows.isEmpty { rows.append(row) }
        return rows
    }

    private static func cut(_ word: String, to width: CGFloat, _ font: PlatformFont) -> String {
        var word = word
        while word.count > 1, measure(word, font) > width { word.removeLast() }
        return word
    }

    /// Kept, because every block asks again while the hours are pinched.
    private static let widths = NSCache<NSString, NSNumber>()
    static func measure(_ text: String, _ font: PlatformFont) -> CGFloat {
        let key = "\(font.fontName) \(font.pointSize) \(text)" as NSString
        if let known = widths.object(forKey: key) { return CGFloat(known.doubleValue) }
        let width = ceil((text as NSString).size(withAttributes: [.font: font]).width * 2) / 2
        widths.setObject(NSNumber(value: Double(width)), forKey: key)
        return width
    }
}

/// The text of a block, as it was fitted.
struct PlannerBlockLabel: View {
    var item: PlannerItem
    var text: PlannerBlockText
    var style: PlannerBlockText.Style
    var color: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(verbatim: text.title).font(Font(style.title.withSize(style.title.pointSize * text.scale))).foregroundStyle(Color.ink).lineLimit(text.lines).fixedSize(horizontal: false, vertical: true)
                    // The dots of a title that is cut on its first line stay clear of the icon.
                    .padding(.trailing, text.corner == .top && text.lines == 1 && text.clock != .beside ? style.icon : 0)
                if text.clock == .beside { times(joined) }
            }
            switch text.clock {
            case .line: times(joined)
            case .start: times(start)
            case .stack: times(start + "\n" + end)
            case .none, .beside: EmptyView()
            }
            if text.showsPlace { Label(item.place.components(separatedBy: "\n")[0], systemImage: "mappin.and.ellipse").labelStyle(PlannerIconLabel(width: style.icon)).font(Font(style.time)).foregroundStyle(Color.inkSoft).lineLimit(1) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .overlay(alignment: text.corner == .bottom ? .bottomTrailing : .topTrailing) {
            if text.corner != nil { PlannerRepeatMark(color: color, size: style.icon * 0.78).frame(height: text.corner == .top ? style.titleHeight : nil) }
        }
    }

    private var start: String { item.start.map(PlannerText.time) ?? "" }
    private var end: String { item.end.map(PlannerText.time) ?? "" }
    /// Only the clock, as it was measured.
    private var joined: String { item.start.map { start in item.end.map { $0 > start } == true ? "\(self.start)–\(end)" : self.start } ?? "" }
    private func times(_ value: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 0) {
            if text.showsClock { Image(systemName: "clock").font(.system(size: style.icon * 0.74, weight: .medium)).frame(width: style.icon, alignment: .leading) }
            Text(verbatim: value).font(Font(style.time)).lineSpacing(0).lineLimit(value.contains("\n") ? 2 : 1).fixedSize()
        }
        .foregroundStyle(Color.inkSoft)
    }
}

/// Tells that something comes back, in the colour of its calendar but dark enough to read.
struct PlannerRepeatMark: View {
    var color = Color.muted
    var size: CGFloat = 11
    var body: some View {
        Image(systemName: "repeat").font(.system(size: size, weight: .bold)).foregroundStyle(color.mix(with: .ink, by: 0.4)).accessibilityLabel(Text("Repeats"))
    }
}

private struct PlannerIconLabel: LabelStyle {
    var width: CGFloat
    func makeBody(configuration: Configuration) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 0) { configuration.icon.imageScale(.small).frame(width: width, alignment: .leading); configuration.title }
    }
}
