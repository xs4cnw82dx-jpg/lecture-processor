#if os(macOS)
import SwiftUI

/// What stands in the menu bar. A `TimelineView` there makes macOS draw it without end, so this sets the text itself.
@Observable
final class MacMenuBarClock {
    static let shared = MacMenuBarClock()
    private(set) var icon = ""
    private(set) var text = ""
    @ObservationIgnored private var ticks: Task<Void, Never>?

    private init() { update(); follow() }

    /// Once a second while the timer runs, and otherwise only when something changes.
    private func follow() {
        withObservationTracking { _ = FocusStore.shared.run } onChange: { Task { @MainActor in MacMenuBarClock.shared.follow() } }
        update()
        ticks?.cancel()
        ticks = Task { [weak self] in
            while !Task.isCancelled {
                let isRunning = FocusStore.shared.run?.isPaused == false
                // Just after the whole second, and at midnight for the date.
                let wait = isRunning ? 1.02 - Date.now.timeIntervalSince1970.truncatingRemainder(dividingBy: 1) : 60
                try? await Task.sleep(for: .seconds(wait))
                if !Task.isCancelled { self?.update() }
            }
        }
    }
    private func update() {
        let now = Date.now, run = FocusStore.shared.run
        let icon = run.map { $0.isPaused ? "pause.fill" : $0.phase.isBreak ? "cup.and.saucer.fill" : "timer" } ?? "\(Calendar.current.component(.day, from: now)).calendar"
        let text = run.map { FocusText.clock($0.display(at: now), hours: $0.mode == .stopwatch) } ?? ""
        if icon != self.icon { self.icon = icon }
        if text != self.text { self.text = text }
    }
}

/// In the menu bar: the clock while the timer runs, and otherwise the date of today.
struct MacMenuBarLabel: View {
    private var clock: MacMenuBarClock { .shared }
    @Environment(\.openWindow) private var openWindow
    var body: some View {
        Image(systemName: clock.icon).accessibilityLabel("Management").onAppear { AppDelegate.openWindow = { [openWindow] in openWindow(id: $0) } }
        if !clock.text.isEmpty { Text(verbatim: clock.text).monospacedDigit() }
    }
}

/// The timer and what is next, without opening the window.
struct MacMenuBar: View {
    @Environment(Router.self) private var router
    @Environment(AuthStore.self) private var auth
    @Environment(\.openWindow) private var openWindow
    @Environment(\.dismiss) private var dismiss
    private var focus: FocusStore { .shared }
    private var planner: PlannerStore { .shared }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            // Without an account the time would not be kept.
            if auth.isSignedIn { timer; Divider(); day; Divider() }
            buttons
        }
        .padding(14)
        .frame(width: 320)
        .overlay { ToastOverlay() }
        .task { if auth.isSignedIn, planner.hasAnyAccess { await planner.open() } }
    }

    private var timer: some View {
        FocusClock { now in
            HStack(spacing: 12) {
                Button { dismiss(); router.openFocus() } label: { clock(now).contentShape(.rect) }.buttonStyle(.plain).accessibilityElement(children: .combine).accessibilityHint("Opens the focus timer")
                if let run = focus.run {
                    Button(run.isPaused ? "Resume" : "Pause", systemImage: run.isPaused ? "play.fill" : "pause.fill") { run.isPaused ? focus.resume() : focus.pause() }
                    Button("Finish", systemImage: "stop.fill") { focus.stop() }
                } else { Button("Start") { focus.startNow() }.labelStyle(.titleOnly).buttonStyle(.borderedProminent).tint(.brandFill) }
            }
            .labelStyle(.iconOnly)
        }
    }
    private func clock(_ now: Date) -> some View {
        HStack(spacing: 12) {
            if let run = focus.run {
                FocusRing(progress: run.mode == .pomodoro ? run.progress(at: now) : run.elapsed(at: now).truncatingRemainder(dividingBy: 60) / 60, tint: run.phase.isBreak ? Tone.success.ink : .brand, width: 5).frame(width: 40, height: 40)
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: FocusText.clock(run.display(at: now), hours: run.mode == .stopwatch)).font(.system(size: 22, weight: .medium).monospacedDigit())
                    Text(verbatim: run.phase.isBreak ? FocusText.phase(run.phase) : focus.title).font(.app(.subheadline)).foregroundStyle(Color.muted).lineLimit(1)
                }
            } else {
                Image(systemName: "timer").font(.system(size: 20)).foregroundStyle(Color.brand).frame(width: 40, height: 40).background(Color.brandSoft, in: .circle)
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: FocusText.phase(focus.nextPhase)).font(.app(.headline))
                    Text("\(FocusText.duration(focus.today(at: now))) of focus today").font(.app(.subheadline)).foregroundStyle(Color.muted)
                }
            }
            Spacer(minLength: 0)
        }
    }

    private var day: some View {
        TimelineView(.everyMinute) { context in
            let now = max(context.date, .now), items = next(at: now)
            VStack(alignment: .leading, spacing: 8) {
                if !planner.hasAnyAccess { Button("Connect your calendar and tasks") { inWindow { router.show(AppTab.today) } }.buttonStyle(.link) } else if items.isEmpty { Text("Nothing else today").font(.app(.subheadline)).foregroundStyle(Color.muted) }
                ForEach(items.prefix(7)) { row($0, now) }
                if items.count > 7 { Text("\(items.count - 7) more").font(.app(.subheadline)).foregroundStyle(Color.muted) }
            }
        }
    }
    /// What is late, and what is still to come today.
    private func next(at now: Date) -> [PlannerItem] {
        let rest = planner.listed(on: now).filter { item in
            if item.isDone { return false }
            guard item.kind == .event, item.hasTime, let end = item.end ?? item.start else { return true }
            return end > now
        }
        return planner.overdue(at: now) + rest
    }
    private func row(_ item: PlannerItem, _ now: Date) -> some View {
        HStack(spacing: 9) {
            if item.kind == .task {
                Button("Complete \(item.title)", systemImage: "circle") { PlannerActions.complete(item) }.labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(item.list.color)
            } else { Capsule().fill(item.list.color).frame(width: 4, height: 22).padding(.horizontal, 5) }
            Button { inWindow { PlannerSheets.shared.sheet = .edit(item) } } label: {
                HStack(spacing: 6) {
                    Text(verbatim: item.title).lineLimit(1)
                    Spacer(minLength: 0)
                    if let start = item.start, item.hasTime { Text(verbatim: PlannerText.time(start)).monospacedDigit().foregroundStyle(item.isOverdue(at: now) ? Tone.danger.ink : Color.muted) }
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
        }
        .font(.app(.body))
    }

    private var buttons: some View {
        HStack {
            if auth.isSignedIn {
                Button("New", systemImage: "plus") { inWindow { PlannerSheets.shared.add() } }
                Button("By voice", systemImage: "waveform") { inWindow { PlannerSheets.shared.sheet = .voice } }
            }
            Spacer()
            Button("Open") { inWindow() }
        }
    }

    /// As `MacCommands.go`: an open sheet keeps its place, and comes to the front.
    private func inWindow(_ action: (() -> Void)? = nil) {
        dismiss()
        openWindow(id: MacWindow.main)
        NSApplication.shared.activate()
        guard let action else { return }
        if Platform.isCovered { NSSound.beep() } else { action() }
    }
}
#endif
