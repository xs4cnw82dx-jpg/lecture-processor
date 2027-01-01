#if os(macOS)
import SwiftUI

/// Moves an appointment or task in the timeline with the mouse, in steps of a quarter of an hour and to other days.
/// The lower edge makes an appointment longer or shorter.
struct MacTimelineDrag: ViewModifier {
    var item: PlannerItem
    var size: CGSize
    /// Height of an hour and width of a day.
    var hour: CGFloat
    var day: CGFloat
    /// Lets the column of this block lie above the others.
    var onDrag: (Bool) -> Void
    @State private var moved = CGSize.zero
    @State private var grown: CGFloat = 0
    @State private var isHovered = false

    private var canMove: Bool { item.list.isWritable && item.hasTime && item.start != nil }
    private var isChanging: Bool { moved != .zero || grown != 0 }

    func body(content: Content) -> some View {
        content
            .frame(width: size.width, height: max(hour / 4, size.height + grown))
            .overlay(alignment: .bottom) { if canMove, item.kind == .event, size.height > 24 { handle } }
            .overlay(alignment: .topTrailing) { if isChanging { clock } }
            .shadow(color: .black.opacity(isChanging ? 0.25 : 0), radius: 8, y: 3)
            .offset(moved)
            .highPriorityGesture(canMove ? DragGesture(minimumDistance: 5, coordinateSpace: .global).onChanged { value in
                onDrag(true)
                moved = CGSize(width: (value.translation.width / day).rounded() * day, height: Self.snap(value.translation.height, hour))
            }.onEnded { _ in finish() } : nil)
            .onChange(of: item) { reset() }
    }

    private var handle: some View {
        Color.clear.frame(height: 7).contentShape(.rect)
            .pointerStyle(.frameResize(position: .bottom))
            .highPriorityGesture(DragGesture(minimumDistance: 3, coordinateSpace: .global).onChanged { value in
                onDrag(true)
                grown = max(hour / 4 - size.height, Self.snap(value.translation.height, hour))
            }.onEnded { _ in finish() })
    }
    private var clock: some View {
        Text(verbatim: PlannerText.times(target.start, target.end)).font(.app(.caption).weight(.bold).monospacedDigit()).foregroundStyle(.white).padding(.horizontal, 7).padding(.vertical, 3).background(Color.brandFill, in: .capsule).fixedSize().offset(x: 6, y: -12)
    }

    private static func snap(_ distance: CGFloat, _ hour: CGFloat) -> CGFloat { (distance / hour * 4).rounded() * hour / 4 }
    private var target: (start: Date, end: Date?) { Self.target(of: item, days: Int((moved.width / day).rounded()), minutes: Int((moved.height / hour * 60).rounded()), longer: Int((grown / hour * 60).rounded())) }

    /// Days first and then the clock, so nine o'clock stays nine o'clock when the clock changes in between.
    static func target(of item: PlannerItem, days: Int, minutes: Int, longer: Int, calendar: Calendar = .current) -> (start: Date, end: Date?) {
        let old = item.start ?? .now
        let start = (calendar.date(byAdding: .day, value: days, to: old) ?? old).addingTimeInterval(Double(minutes) * 60)
        let end = item.end.map { start.addingTimeInterval(max(900, $0.timeIntervalSince(old) + Double(longer) * 60)) }
        return (start, end)
    }

    private func finish() {
        onDrag(false)
        guard isChanging else { return }
        let (start, end) = target
        PlannerActions.reschedule(item, start: start, end: end)
        // The block waits at its new place until the calendar answers.
        Task { try? await Task.sleep(for: .seconds(1)); reset() }
    }
    private func reset() { (moved, grown) = (.zero, 0) }
}
#endif
