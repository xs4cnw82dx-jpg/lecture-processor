import SwiftUI

/// The ring of the Pomodoro timer: it fills while the time runs.
struct FocusRing: View {
    var progress: Double
    var tint: Color
    var track = Color.line
    var width: CGFloat = 7
    var body: some View {
        ZStack {
            Circle().stroke(track, lineWidth: width)
            Circle().trim(from: 0, to: min(1, max(0, progress)))
                .stroke(tint, style: StrokeStyle(lineWidth: width, lineCap: .round))
                .rotationEffect(.degrees(-90))
        }
        .padding(width / 2)
        .accessibilityHidden(true)
    }
}

/// The dial of the stopwatch: 120 marks, one for every half second of the current minute.
struct FocusTicks: View {
    var seconds: Double
    var isStarted: Bool
    var tint: Color
    var track = Color.line
    var body: some View {
        Canvas { context, size in
            let count = 120, radius = min(size.width, size.height) / 2, length = radius * 0.075
            let lit = isStarted ? Int(seconds.truncatingRemainder(dividingBy: 60) * 2) : -1
            for index in 0..<count {
                let angle = Double(index) / Double(count) * 2 * .pi - .pi / 2
                let direction = CGPoint(x: cos(angle), y: sin(angle)), center = CGPoint(x: size.width / 2, y: size.height / 2)
                var mark = Path()
                mark.move(to: CGPoint(x: center.x + direction.x * (radius - length), y: center.y + direction.y * (radius - length)))
                mark.addLine(to: CGPoint(x: center.x + direction.x * (radius - 1), y: center.y + direction.y * (radius - 1)))
                context.stroke(mark, with: .color(index <= lit ? tint : track), style: StrokeStyle(lineWidth: max(2, radius * 0.014), lineCap: .round))
            }
        }
        .accessibilityHidden(true)
    }
}

/// Redraws while the timer runs. A paused timer costs nothing.
struct FocusClock<Content: View>: View {
    var store = FocusStore.shared
    @ViewBuilder var content: (Date) -> Content
    var body: some View {
        if let run = store.run, !run.isPaused {
            TimelineView(.periodic(from: run.startedAt, by: run.mode == .stopwatch ? 0.5 : 1)) { context in content(max(context.date, .now)) }
        } else { content(.now) }
    }
}
