import SwiftUI

/// Pomodoro timer and stopwatch.
struct FocusView: View {
    private enum Panel: Identifiable { case label, duration, settings, statistics; var id: Self { self } }

    @State private var store = FocusStore.shared
    @State private var panel: Panel?
    @State private var isFullScreen = false
    @State private var confirmsStop = false
    @Environment(\.verticalSizeClass) private var height
    @Environment(\.scenePhase) private var scenePhase

    private var tint: Color { store.run?.phase.isBreak ?? store.nextPhase.isBreak ? Tone.success.ink : .brandFill }

    var body: some View {
        FocusClock { now in
            Group {
                if height == .compact {
                    HStack(spacing: 40) { dial(now); VStack(spacing: 22) { labelButton; controls(now); today(now) }.frame(maxWidth: 300) }
                } else {
                    VStack(spacing: 0) {
                        Spacer(minLength: 8)
                        labelButton
                        dial(now).padding(.vertical, 28)
                        controls(now)
                        Spacer(minLength: 12)
                        today(now)
                    }
                }
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 16)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(Color.canvas)
        .navigationTitle("Focus")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { toolbar }
        .sensoryFeedback(.success, trigger: store.finishedCount)
        .onAppear { store.activate(); open() }
        .onChange(of: scenePhase) { _, phase in if phase == .active { store.settle() } }
        .sheet(item: $panel) { panel in
            switch panel {
            case .label: FocusLabelSheet().presentationDetents([.medium, .large])
            case .duration: FocusDurationSheet().presentationDetents([.height(380)])
            case .settings: FocusSettingsView()
            case .statistics: NavigationStack { FocusStatisticsView(isSheet: true) }
            }
        }
        .fullScreenCover(isPresented: $isFullScreen) { FocusFullScreen() }
        .alert(stopTitle, isPresented: $confirmsStop) {
            if canSave { Button("Save focus time") { finish() } }
            Button("Discard", role: .destructive) { store.stop(keep: false) }
            Button("Keep going", role: .cancel) { store.resume() }
        } message: { if !canSave { Text("Focus time shorter than one minute is not saved.") } }
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .principal) {
            Picker("Timer", selection: $store.mode) {
                Text("Pomodoro").tag(FocusMode.pomodoro)
                Text("Stopwatch").tag(FocusMode.stopwatch)
            }
            .pickerStyle(.segmented)
            .frame(width: 210)
            .disabled(store.run != nil)
        }
        ToolbarItemGroup(placement: .topBarTrailing) {
            Menu("More", systemImage: "ellipsis") {
                Button("Statistics", systemImage: "chart.pie") { panel = .statistics }
                Button("Full screen", systemImage: "arrow.up.left.and.arrow.down.right") { isFullScreen = true }
                if store.mode == .pomodoro {
                    Button("Change duration", systemImage: "timer") { panel = .duration }.disabled(store.run != nil)
                }
                Button("Timer settings", systemImage: "gearshape") { panel = .settings }
            }
        }
    }

    // MARK: Parts

    private var labelButton: some View {
        Button { panel = .label } label: {
            HStack(spacing: 8) {
                if store.label.id != FocusLabel.general.id { Circle().fill(FocusPalette.color(store.label)).frame(width: 9, height: 9) }
                Text(verbatim: FocusText.name(store.label))
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Color.muted)
            }
            .font(.title3)
            .foregroundStyle(Color.ink)
            .frame(minWidth: 120, minHeight: 44)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityHint("Changes what you spend this time on")
    }

    private func dial(_ now: Date) -> some View {
        let run = store.run
        return Button { if run == nil { if store.mode == .pomodoro { panel = .duration } } else { isFullScreen = true } } label: {
            ZStack {
                if store.mode == .pomodoro { FocusRing(progress: run?.progress(at: now) ?? 0, tint: tint) } else { FocusTicks(seconds: run?.elapsed(at: now) ?? 0, isStarted: run != nil, tint: tint) }
                VStack(spacing: 6) {
                    Text(verbatim: time(now)).font(.system(size: 68, weight: .regular).monospacedDigit()).foregroundStyle(Color.ink)
                        .lineLimit(1).minimumScaleFactor(0.5)
                    if let status { Text(status).font(.subheadline).foregroundStyle(Color.muted) }
                }
                .padding(44)
            }
            .aspectRatio(1, contentMode: .fit)
            .frame(maxWidth: 330)
            .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: FocusText.spoken(run?.display(at: now) ?? idleSeconds)))
        .accessibilityHint(run == nil ? "Changes the duration" : "Shows the timer full screen")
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
                if store.nextPhase.isBreak { Button("Skip break") { store.skipBreak() }.font(.subheadline.weight(.medium)).frame(minHeight: 44) }
            }
        }
    }

    private func pill(_ title: LocalizedStringKey, isMain: Bool, action: @escaping () -> Void) -> some View {
        Button { withAnimation(.snappy) { action() } } label: {
            Text(title).font(.title3).foregroundStyle(isMain ? .white : Color.ink)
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
                    Text("\(FocusText.duration(seconds)) today").font(.subheadline.weight(.semibold)).foregroundStyle(Color.ink)
                    Text("Goal: \(FocusText.duration(goal))").font(.caption).foregroundStyle(Color.muted)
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

    private var idleSeconds: Double { store.mode == .stopwatch ? 0 : store.settings.seconds(store.nextPhase) }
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
        case "pomodoro-full", "stopwatch-full": isFullScreen = true
        default: break
        }
        #endif
    }
}
