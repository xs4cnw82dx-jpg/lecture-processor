import SwiftUI

/// The timer on a black screen that stays on. Swipe between large digits, the dial and the clock.
struct FocusFullScreen: View {
    private let store = FocusStore.shared
    @State private var page = 0
    @State private var showsControls = true
    @State private var hide: Task<Void, Never>?
    @Environment(\.dismiss) private var dismiss

    private let ink = Color(white: 0.78), faint = Color(white: 0.2)

    var body: some View {
        FocusClock { now in
            GeometryReader { geometry in
                TabView(selection: $page) {
                    digits(FocusText.clock(seconds(now), hours: store.mode == .stopwatch), geometry.size).tag(0)
                    dial(now, geometry.size).tag(1)
                    clock(now, geometry.size).tag(2)
                }
                .tabViewStyle(.page(indexDisplayMode: showsControls ? .always : .never))
            }
        }
        .background(.black)
        .overlay(alignment: .topLeading) {
            Button("Close full screen", systemImage: "chevron.down") { dismiss() }
                .labelStyle(.iconOnly).font(.title3.weight(.semibold)).foregroundStyle(ink)
                .frame(width: 50, height: 50).background(Color(white: 0.13), in: .circle)
                .padding(.leading, 20).padding(.top, 8)
                .opacity(showsControls ? 1 : 0)
        }
        .overlay(alignment: .bottom) { controls.padding(.bottom, 64).opacity(showsControls ? 1 : 0) }
        .contentShape(.rect)
        .onTapGesture { reveal() }
        .statusBarHidden(!showsControls)
        .persistentSystemOverlays(.hidden)
        .preferredColorScheme(.dark)
        .sensoryFeedback(.success, trigger: store.finishedCount)
        .onAppear { ScreenAwake.set("focus-full", true); reveal() }
        .onDisappear { ScreenAwake.set("focus-full", false); hide?.cancel() }
        .onChange(of: store.run?.isPaused) { reveal() }
        .accessibilityAction(.escape) { dismiss() }
    }

    private func seconds(_ now: Date) -> Double { store.run?.display(at: now) ?? (store.mode == .stopwatch ? 0 : store.settings.seconds(store.nextPhase)) }

    private func digits(_ text: String, _ size: CGSize) -> some View {
        Text(verbatim: text).font(.system(size: min(size.width / (text.count > 5 ? 4.1 : 2.75), size.height * 0.7), weight: .regular).monospacedDigit())
            .foregroundStyle(ink).lineLimit(1).minimumScaleFactor(0.4).padding(.horizontal, 16)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func dial(_ now: Date, _ size: CGSize) -> some View {
        let side = min(size.width, size.height) * 0.78
        let tint = store.run?.phase.isBreak == true ? Color(red: 0.3, green: 0.75, blue: 0.5) : Color(red: 0.42, green: 0.55, blue: 1)
        return ZStack {
            if store.mode == .pomodoro { FocusRing(progress: store.run?.progress(at: now) ?? 0, tint: tint, track: faint) } else { FocusTicks(seconds: store.run?.elapsed(at: now) ?? 0, isStarted: store.run != nil, tint: tint, track: faint) }
            VStack(spacing: 8) {
                Text(verbatim: FocusText.clock(seconds(now), hours: store.mode == .stopwatch)).font(.system(size: side * 0.22).monospacedDigit()).lineLimit(1).minimumScaleFactor(0.5)
                Text(verbatim: store.run?.phase.isBreak == true ? FocusText.phase(store.run!.phase) : FocusText.name(store.label)).font(.headline).foregroundStyle(ink.opacity(0.6)).lineLimit(1)
            }
            .foregroundStyle(ink)
            .padding(side * 0.12)
        }
        .frame(width: side, height: side)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func clock(_ now: Date, _ size: CGSize) -> some View {
        VStack(spacing: 10) {
            digits(now.formatted(.dateTime.hour(.twoDigits(amPM: .omitted)).minute(.twoDigits).locale(AppLanguage.current)), size).fixedSize(horizontal: false, vertical: true).frame(maxHeight: size.height * 0.6)
            Text("\(FocusText.duration(store.today(at: now))) of focus today").font(.title3).foregroundStyle(ink.opacity(0.6))
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    @ViewBuilder private var controls: some View {
        if let run = store.run {
            button(run.isPaused ? "Resume" : "Pause", run.isPaused ? "play.fill" : "pause.fill") { run.isPaused ? store.resume() : store.pause() }
        } else {
            button(store.nextPhase.isBreak ? "Start break" : "Start", "play.fill") { store.start() }
        }
    }
    private func button(_ title: LocalizedStringKey, _ icon: String, action: @escaping () -> Void) -> some View {
        Button(title, systemImage: icon, action: action).labelStyle(.iconOnly).font(.title2).foregroundStyle(ink)
            .frame(width: 64, height: 64).background(Color(white: 0.13), in: .circle)
    }

    /// Controls leave after a moment, but stay when the timer stands still or VoiceOver needs them.
    private func reveal() {
        withAnimation { showsControls = true }
        hide?.cancel()
        guard store.run?.isPaused == false, !UIAccessibility.isVoiceOverRunning else { return }
        hide = Task {
            try? await Task.sleep(for: .seconds(4))
            if !Task.isCancelled { withAnimation { showsControls = false } }
        }
    }
}
