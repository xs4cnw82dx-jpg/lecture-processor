import SwiftUI

/// Pomodoro timer and stopwatch, over the whole screen. A tap anywhere leaves only the clock on black, and a tap brings the rest back.
struct FocusView: View {
    private enum Panel: Identifiable { case label, duration, settings, statistics; var id: Self { self } }
    /// What the black screen shows. Swipe to change it.
    private enum Face: Int, CaseIterable { case dial, digits, clock }

    @State private var store = FocusStore.shared
    @State private var panel: Panel?
    @State private var isDark = false
    @AppStorage("focusFace") private var face = 0
    @State private var drag: CGFloat = 0
    @State private var confirmsStop = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var tint: Color { store.run?.phase.isBreak ?? store.nextPhase.isBreak ? Tone.success.ink : isDark ? Color(red: 0.42, green: 0.57, blue: 1) : .brandFill }
    private var shown: Face { isDark ? Face(rawValue: face) ?? .dial : .dial }

    var body: some View {
        GeometryReader { geometry in
            let isWide = geometry.size.width > geometry.size.height
            FocusClock { now in
                ZStack {
                    // The dial keeps its place in the view, so it moves instead of being replaced.
                    let side = min(330, geometry.size.width - 56, geometry.size.height * (isWide ? 0.78 : 0.5)) * (isDark ? 1.06 : 1)
                    dial(now)
                        .frame(width: side, height: side)
                        .opacity(shown == .dial ? 1 : 0)
                        .scaleEffect(shown == .dial ? 1 : 0.92)
                        .offset(x: (isWide && !isDark ? -geometry.size.width * 0.22 : 0) + (shown == .dial ? drag : 0), y: isDark || isWide ? 0 : -14)
                    if isDark { faces(now, geometry.size) }
                    chrome(now, isWide: isWide, size: geometry.size, side: side).opacity(isDark ? 0 : 1).allowsHitTesting(!isDark)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background { (isDark ? Color.black : .canvas).ignoresSafeArea() }
        .contentShape(.rect)
        .onTapGesture { toggle() }
        .gesture(DragGesture(minimumDistance: 24).onChanged { if isDark { drag = $0.translation.width } }.onEnded(swipe))
        .overlay(alignment: .bottom) { if isDark { dots } }
        .environment(\.colorScheme, isDark ? .dark : colorScheme)
        .preferredColorScheme(isDark ? .dark : nil)
        .statusBarHidden(isDark)
        .persistentSystemOverlays(isDark ? .hidden : .automatic)
        .sensoryFeedback(.success, trigger: store.finishedCount)
        .sensoryFeedback(.impact(weight: .light), trigger: isDark)
        .onAppear { store.activate(); open() }
        .task {
            // The calendar moves on while this screen is open.
            await PlannerStore.shared.load()
            while !Task.isCancelled { withAnimation { store.followCalendar(PlannerStore.shared.items(on: .now)) }; try? await Task.sleep(for: .seconds(20)) }
        }
        .onDisappear { ScreenAwake.set("focus-full", false) }
        // This screen lies over the one that shows messages.
        .overlay { ToastOverlay() }
        .onChange(of: isDark) { _, value in ScreenAwake.set("focus-full", value) }
        .onChange(of: scenePhase) { _, phase in if phase == .active { store.settle() } }
        .accessibilityAction(.escape) { if isDark { toggle() } else { dismiss() } }
        .sheet(item: $panel) { panel in
            switch panel {
            case .label: FocusLabelSheet().presentationDetents([.medium, .large])
            case .duration: FocusDurationSheet().presentationDetents([.height(380)])
            case .settings: FocusSettingsView()
            case .statistics: NavigationStack { FocusStatisticsView(isSheet: true) }
            }
        }
        .alert(stopTitle, isPresented: $confirmsStop) {
            if canSave { Button("Save focus time") { finish() } }
            Button("Discard", role: .destructive) { store.stop(keep: false) }
            Button("Keep going", role: .cancel) { store.resume() }
        } message: { if !canSave { Text("Focus time shorter than one minute is not saved.") } }
    }
    @Environment(\.colorScheme) private var colorScheme

    private func toggle() { withAnimation(reduceMotion ? .easeInOut(duration: 0.2) : .smooth(duration: 0.45)) { isDark.toggle(); drag = 0 } }
    private func swipe(_ value: DragGesture.Value) {
        if !isDark, !Platform.isMac, value.translation.height > 110, abs(value.translation.height) > abs(value.translation.width) { dismiss(); return }
        let step = value.predictedEndTranslation.width < -90 ? 1 : value.predictedEndTranslation.width > 90 ? -1 : 0
        withAnimation(.snappy(duration: 0.3)) { if isDark { face = (face + step + Face.allCases.count) % Face.allCases.count }; drag = 0 }
    }

    // MARK: Black screen

    @ViewBuilder private func faces(_ now: Date, _ size: CGSize) -> some View {
        switch shown {
        case .dial: EmptyView()
        case .digits: digits(time(now), size).offset(x: drag).transition(.opacity)
        case .clock:
            VStack(spacing: 10) {
                digits(now.formatted(.dateTime.hour(.twoDigits(amPM: .omitted)).minute(.twoDigits).locale(AppLanguage.current)), size)
                Text("\(FocusText.duration(store.today(at: now))) of focus today").font(.app(.title3)).foregroundStyle(Color(white: 0.5))
            }
            .offset(x: drag).transition(.opacity)
        }
    }
    private func digits(_ text: String, _ size: CGSize) -> some View {
        Text(verbatim: text).font(.system(size: min(size.width / (text.count > 5 ? 4.1 : 2.75), size.height * 0.7)).monospacedDigit()).foregroundStyle(Color(white: 0.82)).lineLimit(1).minimumScaleFactor(0.4).padding(.horizontal, 16)
            .contentTransition(.numericText()).animation(.snappy(duration: 0.3), value: text)
    }
    private var dots: some View {
        HStack(spacing: 8) { ForEach(Face.allCases, id: \.self) { Circle().fill(Color(white: $0.rawValue == face ? 0.55 : 0.2)).frame(width: 7, height: 7) } }.padding(.bottom, 18).accessibilityHidden(true)
    }

    // MARK: Around the dial

    @ViewBuilder private func chrome(_ now: Date, isWide: Bool, size: CGSize, side: CGFloat) -> some View {
        VStack(spacing: 0) {
            HStack {
                // A window has its own button for this.
                if Platform.isMac { Color.clear.frame(width: 46, height: 46) } else { Button("Close", systemImage: "chevron.down") { dismiss() }.labelStyle(.iconOnly).font(.app(.headline)).buttonStyle(AreaButtonStyle(width: 46, height: 46)).background(Color.surfaceSoft, in: .circle) }
                Spacer()
                Picker("Timer", selection: $store.mode) {
                    Text("Pomodoro").tag(FocusMode.pomodoro)
                    Text("Stopwatch").tag(FocusMode.stopwatch)
                }
                .pickerStyle(.segmented).labelsHidden().frame(maxWidth: 210).disabled(store.run != nil)
                Spacer()
                Menu {
                    Button("Statistics", systemImage: "chart.pie") { panel = .statistics }
                    if store.mode == .pomodoro { Button("Change duration", systemImage: "timer") { panel = .duration }.disabled(store.run != nil) }
                    Button("Timer settings", systemImage: "gearshape") { panel = .settings }
                } label: { Image(systemName: "ellipsis").font(.app(.headline)).frame(width: 46, height: 46).background(Color.surfaceSoft, in: .circle) }
                .accessibilityLabel("More")
            }
            .foregroundStyle(Color.ink)
            .padding(.horizontal, 16).padding(.top, 8)
            if isWide {
                HStack { Spacer(); VStack(spacing: 20) { labelButton; controls(now); today(now) }.frame(width: size.width * 0.4) }.frame(maxHeight: .infinity).padding(.trailing, 24)
            } else {
                Spacer(minLength: 0)
                // A fixed height, so the dial stays in place with and without a second line.
                labelButton.frame(height: 84, alignment: .bottom)
                Color.clear.frame(height: side + 36).allowsHitTesting(false)
                controls(now)
                Spacer(minLength: 0)
                today(now).padding(.horizontal, 20).padding(.bottom, 12)
            }
        }
    }

    private var labelButton: some View {
        VStack(spacing: 2) {
            Button { panel = .label } label: {
                HStack(spacing: 8) {
                    if store.link != nil { Image(systemName: "calendar").font(.app(.subheadline)).foregroundStyle(Color.brand) } else if store.label.id != FocusLabel.general.id { Circle().fill(FocusPalette.color(store.label)).frame(width: 9, height: 9) }
                    Text(verbatim: store.subject.isEmpty ? FocusText.name(store.label) : store.subject).lineLimit(1)
                    Image(systemName: "chevron.right").font(.app(.footnote).weight(.semibold)).foregroundStyle(Color.muted)
                }
                .font(.app(.title3)).foregroundStyle(Color.ink).padding(.horizontal, 24).frame(minWidth: 120, minHeight: 44).contentShape(.rect)
            }
            .accessibilityHint("Changes what you spend this time on")
            if !store.subject.isEmpty {
                Button { withAnimation { store.focus(on: "") } } label: {
                    HStack(spacing: 6) {
                        if let end = store.link?.end { Text("ends at \(PlannerText.time(end))") } else { Text(verbatim: FocusText.name(store.label)) }
                        Image(systemName: "xmark.circle.fill").imageScale(.small)
                    }
                    .font(.app(.subheadline)).foregroundStyle(Color.muted).padding(.horizontal, 24).frame(minHeight: 36).contentShape(.rect)
                }
                .accessibilityLabel(Text("Stop linking to \(store.subject)"))
            }
        }
        .buttonStyle(.plain)
    }

    private func dial(_ now: Date) -> some View {
        let run = store.run, text = time(now)
        return ZStack {
            FocusDial(run: run, isStopwatch: store.mode == .stopwatch, tint: tint, track: isDark ? Color(white: store.mode == .stopwatch ? 0.2 : 0.16) : .line)
            VStack(spacing: 6) {
                Text(verbatim: text).font(.system(size: 68).monospacedDigit()).foregroundStyle(isDark ? Color(white: 0.85) : .ink).lineLimit(1).minimumScaleFactor(0.5)
                    .contentTransition(.numericText(countsDown: store.mode == .pomodoro)).animation(.snappy(duration: 0.3), value: text)
                if let status { Text(verbatim: status).font(.app(.subheadline)).foregroundStyle(Color.muted) }
                if run == nil, store.mode == .pomodoro, !isDark { Button("Change duration") { panel = .duration }.font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.brand).buttonStyle(AreaButtonStyle(width: 44, height: 36)) }
            }
            .padding(44)
        }
        .contentShape(.circle)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(verbatim: FocusText.spoken(run?.display(at: now) ?? idleSeconds)))
    }

    @ViewBuilder private func controls(_ now: Date) -> some View {
        if let run = store.run {
            HStack(spacing: 14) {
                if run.isPaused {
                    pill("Resume", isMain: true) { store.resume() }
                    pill("Finish", isMain: false) { stop(now) }
                } else if run.phase.isBreak {
                    pill("Skip break", isMain: false) { store.skipBreak() }
                } else {
                    pill("Pause", isMain: false) { store.pause() }
                    if run.mode == .stopwatch { pill("Finish", isMain: true) { stop(now) } }
                }
            }
        } else {
            VStack(spacing: 10) {
                pill(store.nextPhase.isBreak ? "Start break" : "Start", isMain: true) { store.start() }
                if store.nextPhase.isBreak { Button("Skip break") { store.skipBreak() }.font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.brand).buttonStyle(AreaButtonStyle(width: 44, height: 44)) }
            }
        }
    }

    private func pill(_ title: LocalizedStringKey, isMain: Bool, action: @escaping () -> Void) -> some View {
        Button { withAnimation(.snappy) { action() } } label: {
            Text(title).font(.app(.title3)).foregroundStyle(isMain ? .white : Color.ink)
                .frame(minWidth: 138, minHeight: 56).padding(.horizontal, 12)
                .background(isMain ? (store.nextPhase.isBreak && store.run == nil ? Color(light: 0x15803D, dark: 0x1F7A4D) : .brandFill) : .surfaceSoft, in: .capsule)
                .overlay { if !isMain { Capsule().strokeBorder(Color.line) } }
                .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .sensoryFeedback(.impact, trigger: store.run?.isPaused)
    }

    private func today(_ now: Date) -> some View {
        let seconds = store.today(at: now), goal = Double(store.settings.dailyGoalMinutes) * 60
        return Button { panel = .statistics } label: {
            HStack(spacing: 14) {
                FocusRing(progress: goal > 0 ? seconds / goal : 0, tint: Tone.success.ink, width: 5).frame(width: 38, height: 38)
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(FocusText.duration(seconds)) today").font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink)
                    Text("Goal: \(FocusText.duration(goal))").font(.app(.caption)).foregroundStyle(Color.muted)
                }
                Spacer(minLength: 0)
                Image(systemName: "chart.bar.xaxis").foregroundStyle(Color.brand)
            }
            .card(padding: 12)
        }
        .buttonStyle(.plain)
        .frame(maxWidth: 420)
        .accessibilityHint("Opens your statistics")
    }

    // MARK: Values

    private var idleSeconds: Double { store.nextSeconds() }
    private func time(_ now: Date) -> String { FocusText.clock(store.run?.display(at: now) ?? idleSeconds, hours: store.mode == .stopwatch) }
    private var status: String? {
        if store.run?.isPaused == true { return loc("Paused") }
        let phase = store.run?.phase ?? store.nextPhase
        if phase.isBreak { return FocusText.phase(phase) }
        guard store.mode == .pomodoro else { return nil }
        return loc("Round \(store.rounds.done + 1) of \(store.rounds.of)")
    }

    // MARK: Stopping

    private var canSave: Bool { store.run.map { $0.phase == .focus && $0.elapsed(at: .now) >= FocusStore.minimum } ?? false }
    private var stopTitle: String { canSave ? loc("Save \(FocusText.duration(store.run?.elapsed(at: .now) ?? 0)) of focus time?") : loc("Stop the timer?") }

    private func stop(_ now: Date) {
        if store.run?.phase.isBreak == true { store.skipBreak(); return }
        // The time stands still while the question is open.
        store.pause()
        if store.mode == .stopwatch, canSave { finish() } else { confirmsStop = true }
    }
    private func finish() {
        let seconds = store.run?.elapsed(at: .now) ?? 0
        if store.stop() { Toasts.shared.show(loc("\(FocusText.duration(seconds)) saved")) }
    }

    private func open() {
        #if DEBUG
        guard AppConfig.usesPreviewServer, let state = UserDefaults.standard.string(forKey: "LPFocus") else { return }
        store.fillSample()
        store.stop(keep: false)
        store.mode = state.hasPrefix("stopwatch") ? .stopwatch : .pomodoro
        if state.contains("-") { store.start(at: .now.addingTimeInterval(state.hasPrefix("stopwatch") ? -3_994 : -1_520)) }
        if state.hasSuffix("paused") { store.pause() }
        switch state {
        case "statistics": panel = .statistics
        case "settings": panel = .settings
        case "label": panel = .label
        case "duration": panel = .duration
        case "pomodoro-full", "stopwatch-full": isDark = true
        default: break
        }
        #endif
    }
}
