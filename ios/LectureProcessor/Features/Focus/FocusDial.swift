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
struct FocusDial {
    var run: FocusRun?
    var isStopwatch: Bool
    var tint: Color
    var track: Color
}

#if os(iOS)
extension FocusDial: UIViewRepresentable {
    func makeUIView(context: Context) -> FocusDialView { FocusDialView() }
    func updateUIView(_ view: FocusDialView, context: Context) {
        view.show(run, isStopwatch: isStopwatch, tint: UIColor(tint).resolvedColor(with: view.traitCollection).cgColor, track: UIColor(track).resolvedColor(with: view.traitCollection).cgColor)
    }
}
typealias FocusDialBase = UIView
#else
extension FocusDial: NSViewRepresentable {
    func makeNSView(context: Context) -> FocusDialView { FocusDialView() }
    func updateNSView(_ view: FocusDialView, context: Context) {
        // Layers do not follow dark mode, so the colours are worked out here.
        let environment = context.environment
        view.show(run, isStopwatch: isStopwatch, tint: tint.resolve(in: environment).cgColor, track: track.resolve(in: environment).cgColor)
    }
}
typealias FocusDialBase = NSView
#endif

final class FocusDialView: FocusDialBase {
    private let track = CAShapeLayer(), progress = CAShapeLayer(), reveal = CAShapeLayer()
    private var run: FocusRun?
    private var isStopwatch = false
    private var state = ""

    init() {
        super.init(frame: .zero)
        #if os(iOS)
        isUserInteractionEnabled = false
        let canvas = layer
        #else
        let canvas = CALayer()
        layer = canvas
        wantsLayer = true
        #endif
        for shape in [track, progress] {
            shape.fillColor = nil
            shape.lineCap = .round
            canvas.addSublayer(shape)
        }
        reveal.fillColor = nil
        reveal.strokeColor = CGColor(gray: 0, alpha: 1)
        NotificationCenter.default.addObserver(self, selector: #selector(restart), name: Platform.didBecomeActive, object: nil)
    }
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    func show(_ run: FocusRun?, isStopwatch: Bool, tint: CGColor, track color: CGColor) {
        CATransaction.begin()
        CATransaction.setAnimationDuration(0.35)
        track.strokeColor = color
        progress.strokeColor = tint
        CATransaction.commit()
        // Only a change of the timer starts the movement again; a new second does not.
        let next = "\(isStopwatch)-\(run?.isPaused ?? true)-\(run?.startedAt.timeIntervalSince1970 ?? 0)-\(run.map { $0.isPaused ? $0.elapsed(at: .now) : $0.planned } ?? 0)"
        (self.run, self.isStopwatch) = (run, isStopwatch)
        guard next != state else { return }
        state = next
        restart()
    }

    #if os(iOS)
    @objc private func restart() { setNeedsLayout() }
    override func layoutSubviews() { super.layoutSubviews(); draw() }
    #else
    @objc private func restart() { needsLayout = true }
    /// Angles go clockwise and y goes down, as on the iPhone.
    override var isFlipped: Bool { true }
    override func layout() { super.layout(); draw() }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    #endif

    private func draw() {
        let side = min(bounds.width, bounds.height), center = CGPoint(x: bounds.midX, y: bounds.midY)
        guard side > 0 else { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for shape in [track, progress, reveal] { shape.frame = bounds }
        func circle(_ radius: CGFloat, from start: CGFloat = -.pi / 2) -> CGPath { let path = CGMutablePath(); path.addRelativeArc(center: center, radius: radius, startAngle: start, delta: .pi * 2); return path }
        if isStopwatch {
            let radius = side / 2, length = radius * 0.08, marks = CGMutablePath()
            for index in 0..<120 {
                let angle = Double(index) / 120 * 2 * .pi - .pi / 2
                marks.move(to: CGPoint(x: center.x + cos(angle) * (radius - length - 2), y: center.y + sin(angle) * (radius - length - 2)))
                marks.addLine(to: CGPoint(x: center.x + cos(angle) * (radius - 2), y: center.y + sin(angle) * (radius - 2)))
            }
            for shape in [track, progress] { shape.path = marks; shape.lineWidth = max(2, radius * 0.014); shape.strokeEnd = 1; shape.removeAllAnimations() }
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
        // A ring that takes 25 minutes moves a point a second. Without this it is drawn up to 120 times a second, all day long.
        animation.preferredFrameRateRange = isStopwatch ? CAFrameRateRange(minimum: 15, maximum: 30, preferred: 30) : CAFrameRateRange(minimum: 5, maximum: 15, preferred: 10)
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
