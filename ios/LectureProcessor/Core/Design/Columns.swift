import SwiftUI

/// Two columns next to each other in a window that is wide enough, and one below the other everywhere else.
/// It is a layout and not two different views, so nothing that was typed gets lost when the window changes its size.
struct Columns: Layout {
    var side: CGFloat = 330
    var spacing: CGFloat = 22
    /// From this width there is room for both.
    var room: CGFloat = 800

    private func isWide(_ width: CGFloat?) -> Bool { Platform.isMac && (width ?? 0) >= room }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? room, sizes = widths(width, subviews.count).enumerated().map { subviews[$0.offset].sizeThatFits(ProposedViewSize(width: $0.element, height: nil)).height }
        return CGSize(width: width, height: isWide(width) ? sizes.max() ?? 0 : sizes.reduce(0, +) + spacing * CGFloat(max(0, sizes.count - 1)))
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var point = CGPoint(x: bounds.minX, y: bounds.minY)
        for (index, width) in widths(bounds.width, subviews.count).enumerated() {
            let size = ProposedViewSize(width: width, height: nil)
            subviews[index].place(at: point, proposal: size)
            if isWide(bounds.width) { point.x += width + spacing } else { point.y += subviews[index].sizeThatFits(size).height + spacing }
        }
    }
    private func widths(_ width: CGFloat, _ count: Int) -> [CGFloat] {
        guard isWide(width), count == 2 else { return Array(repeating: width, count: count) }
        return [width - side - spacing, side]
    }
}

extension View {
    /// One of the two in `Columns`.
    func column(spacing: CGFloat = 22) -> some View { VStack(alignment: .leading, spacing: spacing) { self }.frame(maxWidth: .infinity, alignment: .topLeading) }
}
