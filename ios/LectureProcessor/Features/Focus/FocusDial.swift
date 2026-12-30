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

/// The large dial. Core Animation moves it, so it glides at the full speed of the screen and costs the app nothing.
struct FocusDial: UIViewRepresentable {
    var run: FocusRun?
    var isStopwatch: Bool
    var tint: Color
    var track: Color

    func makeUIView(context: Context) -> FocusDialView { FocusDialView() }
    func updateUIView(_ view: FocusDialView, context: Context) {
        view.show(run, isStopwatch: isStopwatch, tint: UIColor(tint).resolvedColor(with: view.traitCollection), track: UIColor(track).resolvedColor(with: view.traitCollection))
    }
}

final class FocusDialView: UIView {
    private let track = CAShapeLayer(), progress = CAShapeLayer(), reveal = CAShapeLayer()
    private var run: FocusRun?
    private var isStopwatch = false
    private var state = ""

    init() {
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        for shape in [track, progress] {
            shape.fillColor = nil
            shape.lineCap = .round
            layer.addSublayer(shape)
        }
        reveal.fillColor = nil
        reveal.strokeColor = UIColor.black.cgColor
        NotificationCenter.default.addObserver(self, selector: #selector(restart), name: UIApplication.didBecomeActiveNotification, object: nil)
    }
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    func show(_ run: FocusRun?, isStopwatch: Bool, tint: UIColor, track color: UIColor) {
        CATransaction.begin()
        CATransaction.setAnimationDuration(0.35)
        track.strokeColor = color.cgColor
        progress.strokeColor = tint.cgColor
        CATransaction.commit()
        // Only a change of the timer starts the movement again; a new second does not.
        let next = "\(isStopwatch)-\(run?.isPaused ?? true)-\(run?.startedAt.timeIntervalSince1970 ?? 0)-\(run.map { $0.isPaused ? $0.elapsed(at: .now) : $0.planned } ?? 0)"
        (self.run, self.isStopwatch) = (run, isStopwatch)
        guard next != state else { return }
        state = next
        setNeedsLayout()
    }
    @objc private func restart() { setNeedsLayout() }

    override func layoutSubviews() {
        super.layoutSubviews()
        let side = min(bounds.width, bounds.height), center = CGPoint(x: bounds.midX, y: bounds.midY)
        guard side > 0 else { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for shape in [track, progress, reveal] { shape.frame = bounds }
        func circle(_ radius: CGFloat, from start: CGFloat = -.pi / 2) -> CGPath { UIBezierPath(arcCenter: center, radius: radius, startAngle: start, endAngle: start + .pi * 2, clockwise: true).cgPath }
        if isStopwatch {
            let radius = side / 2, length = radius * 0.08, marks = UIBezierPath()
            for index in 0..<120 {
                let angle = Double(index) / 120 * 2 * .pi - .pi / 2
                marks.move(to: CGPoint(x: center.x + cos(angle) * (radius - length - 2), y: center.y + sin(angle) * (radius - length - 2)))
                marks.addLine(to: CGPoint(x: center.x + cos(angle) * (radius - 2), y: center.y + sin(angle) * (radius - 2)))
            }
            for shape in [track, progress] { shape.path = marks.cgPath; shape.lineWidth = max(2, radius * 0.014); shape.strokeEnd = 1; shape.removeAllAnimations() }
            // Starts between two marks, so that none is cut in half.
            reveal.path = circle(radius - length / 2, from: -.pi / 2 - .pi / 120)
            reveal.lineWidth = length + 10
            progress.mask = reveal
            move(reveal)
        } else {
            for shape in [track, progress] { shape.path = circle(side / 2 - 4); shape.lineWidth = 7 }
            track.strokeEnd = 1
            progress.mask = nil
            move(progress)
        }
        CATransaction.commit()
    }

    /// Fills the line from where the timer is now, for as long as it still takes.
    private func move(_ shape: CAShapeLayer) {
        shape.removeAllAnimations()
        progress.opacity = 1
        guard let run else { shape.strokeEnd = 0; progress.opacity = 0; return }
        let elapsed = run.elapsed(at: .now), length = isStopwatch ? 60 : max(1, run.planned), position = isStopwatch ? elapsed.truncatingRemainder(dividingBy: 60) : elapsed
        shape.strokeEnd = position / length
        guard !run.isPaused else { return }
        let animation = CABasicAnimation(keyPath: "strokeEnd")
        animation.fromValue = 0
        animation.toValue = 1
        animation.duration = length
        animation.timeOffset = position
        animation.repeatCount = isStopwatch ? .infinity : 1
        animation.isRemovedOnCompletion = false
        animation.fillMode = .forwards
        if !isStopwatch {
            animation.fromValue = position / length
            animation.duration = max(0.1, length - position)
            animation.timeOffset = 0
        }
        shape.add(animation, forKey: "time")
    }
}

/// Redraws while the timer runs. A paused timer costs nothing.
struct FocusClock<Content: View>: View {
    var store = FocusStore.shared
    @ViewBuilder var content: (Date) -> Content
    var body: some View {
        if let run = store.run, !run.isPaused {
            TimelineView(.periodic(from: run.startedAt, by: 1)) { context in content(max(context.date, .now)) }
        } else { content(.now) }
    }
}
