import SwiftUI

/// The running timer on every tab. Tap it to go back to the timer.
struct FocusBar: View {
    private let store = FocusStore.shared
    @Environment(Router.self) private var router

    var body: some View {
        FocusClock { now in
            if let run = store.run {
                HStack(spacing: 12) {
                    Button { router.openFocus() } label: {
                        HStack(spacing: 10) {
                            FocusRing(progress: run.mode == .pomodoro ? run.progress(at: now) : run.elapsed(at: now).truncatingRemainder(dividingBy: 60) / 60, tint: run.phase.isBreak ? Tone.success.ink : .brand, width: 4).frame(width: 24, height: 24)
                            Text(verbatim: run.phase.isBreak ? FocusText.phase(run.phase) : store.title).font(.app(.subheadline).weight(.medium)).lineLimit(1)
                            Spacer(minLength: 4)
                            Text(verbatim: FocusText.clock(run.display(at: now), hours: run.mode == .stopwatch)).font(.app(.headline).monospacedDigit()).lineLimit(1).fixedSize()
                        }
                        .foregroundStyle(Color.ink)
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityElement(children: .combine)
                    .accessibilityHint("Opens the focus timer")
                    Button(run.isPaused ? "Resume" : "Pause", systemImage: run.isPaused ? "play.fill" : "pause.fill") { run.isPaused ? store.resume() : store.pause() }
                        .labelStyle(.iconOnly).foregroundStyle(Color.ink).buttonStyle(AreaButtonStyle(width: Platform.isMac ? 36 : 44, height: Platform.isMac ? 36 : 44))
                }
                .padding(.horizontal, 14)
            }
        }
    }
}

#if os(iOS)
extension View {
    /// Above the tab bar on iOS 26, and as a bar at the bottom of the page before that.
    @ViewBuilder func focusBar(isShown: Bool) -> some View {
        if #available(iOS 26.1, *) {
            tabViewBottomAccessory(isEnabled: isShown) { FocusBar() }
        } else {
            self
        }
    }
    @ViewBuilder func focusBarInset(isShown: Bool) -> some View {
        if #available(iOS 26.1, *) { self } else {
            safeAreaInset(edge: .bottom) {
                if isShown {
                    FocusBar().frame(height: 48).background(.regularMaterial, in: .capsule).overlay(Capsule().strokeBorder(Color.line)).padding(.horizontal, 12).padding(.bottom, 6)
                }
            }
        }
    }
}
#endif
