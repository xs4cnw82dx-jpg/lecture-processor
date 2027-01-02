import Charts
import SwiftUI

/// Progress over the week and per goal, as its own screen.
struct ProgressDashboardView: View {
    private var store = PlanStore.shared
    @State private var asksReset = false
    var body: some View {
        Screen(spacing: 20, maxWidth: Platform.isMac ? Metrics.wideWidth : Metrics.readableWidth) {
            PlanErrorBanner(store: store)
            LoadState(value: store.isLoaded ? store : nil, error: store.error, retry: { await store.load() }) { store in
                VStack(alignment: .leading, spacing: 20) { PlanProgressSection(store: store) }
            }
        }
        .navigationTitle("Progress")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { Menu("More", systemImage: "ellipsis") { Button("Reset streak", systemImage: "arrow.counterclockwise") { asksReset = true } }.tint(.ink) }
        }
        .alert("Reset your streak?", isPresented: $asksReset) {
            Button("Reset streak", role: .destructive) { Task { await StudyProgressStore.shared.resetStreak(); Toasts.shared.show(loc("Your streak starts again")); await store.load() } }
            Button("Cancel", role: .cancel) {}
        } message: { Text("Your streak goes back to 0, also on the website. Your answers, cards and study time stay. This cannot be undone.") }
        .reloads { await store.load() }
        .task { await store.open() }
        .onReturn { await store.open(); await StudyProgressStore.shared.refreshStreak() }
    }
}

struct PlanProgressSection: View {
    var store: PlanStore
    @State private var showsGoal = false
    @Environment(Router.self) private var router
    private var study: StudyProgressStore { .shared }
    private var home: HomeModel { .shared }

    var body: some View {
        if Platform.isMac {
            Columns {
                Group { answers; week }.column(spacing: 20)
                goals.column(spacing: 20)
            }
        } else {
            answers
            week
            goals
        }
    }

    private var answers: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle("Answers per day") { Button("Daily goal") { showsGoal = true }.buttonStyle(.roomy) }
            StudyActivityChart(streak: study.streak, today: study.today, goal: study.dailyGoal)
        }
        .task { await study.refreshStreak(); if home.due == nil { await home.load() } }
        .sheet(isPresented: $showsGoal) { DailyGoalSheet() }
    }

    private var week: some View {
        let progress = store.progress
        return VStack(alignment: .leading, spacing: 12) {
            SectionTitle("This week")
            VStack(alignment: .leading, spacing: 10) {
                let share = progress.plannedMinutes > 0 ? min(1, Double(progress.completedMinutes) / Double(progress.plannedMinutes)) : 0
                HStack(alignment: .firstTextBaseline) {
                    Text(verbatim: StudyText.minutes(progress.completedMinutes)).font(.app(.title2).bold()).foregroundStyle(Color.ink)
                    Text("studied").foregroundStyle(Color.muted)
                    Spacer()
                    Text("\(StudyText.minutes(progress.plannedMinutes)) planned").font(.app(.subheadline)).foregroundStyle(Color.muted)
                }
                ProgressView(value: share)
                if progress.loggedMinutes > 0 { Text("\(StudyText.minutes(progress.trackedMinutes)) in the app · \(StudyText.minutes(progress.loggedMinutes)) logged by you").font(.app(.footnote)).foregroundStyle(Color.muted) }
            }
            .card()
            // Six tiles: two next to each other on a phone and three in a window.
            LazyVGrid(columns: [GridItem(.adaptive(minimum: Platform.isMac ? 200 : 150), spacing: 10)], spacing: 10) {
                StatTile(title: "Cards reviewed", value: "\(progress.cards)", icon: "rectangle.on.rectangle.angled")
                StatTile(title: "Questions answered", value: "\(progress.questions)", icon: "checklist", tone: .violet)
                StatTile(title: "Accuracy", value: progress.cards + progress.questions > 0 ? "\(progress.accuracy)%" : "–", icon: "scope", tone: .success)
                StatTile(title: "Mastered", value: "\(progress.mastery)%", icon: "star.fill", tone: .warning)
                StatTile(title: "Streak", value: StudyText.days(study.streakDays(server: progress.streak)), icon: "flame.fill", tone: .warning)
                // The same cards as the number: those of the packs in the plan.
                let due = StatTile(title: "To review", value: StudyText.cards(home.due == nil ? progress.dueCards : home.dueCount), icon: "tray.full.fill", tone: .violet)
                if home.dueCount > 0 { Button { router.open(.study(home.dueReview)) } label: { due }.buttonStyle(.plain) } else { due }
            }
        }
    }

    private var goals: some View {
        let progress = store.progress
        return VStack(alignment: .leading, spacing: 12) {
            SectionTitle("Goals")
            if progress.goals.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    Text("A goal connects your packs, deadline and schedule, and shows how ready you are.").font(.app(.subheadline)).foregroundStyle(Color.muted)
                    Button("Set up my plan") { router.open(.planGoal(nil)) }.font(.app(.subheadline).weight(.semibold)).buttonStyle(.roomy).frame(minHeight: 32)
                }
                .card()
            }
            ForEach(progress.goals) { goal in
                Button { router.open(.planGoal(goal.id)) } label: {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack(alignment: .top) {
                            Text(verbatim: goal.title).font(.app(.headline)).foregroundStyle(Color.ink).multilineTextAlignment(.leading)
                            Spacer()
                            Badge("\(goal.readiness)% ready", tone: goal.isOnTrack ? .success : .warning)
                        }
                        ProgressView(value: Double(goal.readiness), total: 100).tint(goal.isOnTrack ? Tone.success.ink : Tone.warning.ink)
                        Text(verbatim: detail(goal)).font(.app(.footnote)).foregroundStyle(Color.muted).multilineTextAlignment(.leading)
                    }
                    .card()
                }
                .buttonStyle(.plain)
            }
        }
    }

    private func detail(_ goal: PlanProgress.Goal) -> String {
        [PlanText.countdown(goal.examDate, today: store.today), store.hasPersonalPace ? loc("\(StudyText.minutes(goal.remainingMinutes)) left at your pace") : nil,
         loc("\(StudyText.minutes(goal.scheduledMinutes)) scheduled"), loc("\(goal.mastery)% mastered")].compactMap { $0 }.joined(separator: " · ")
    }
}

/// Answered cards and questions over two weeks, with the daily goal as a line.
struct StudyActivityChart: View {
    var streak: StreakData
    var today: String
    var goal: Int
    @State private var selected: Date?

    private struct Bar: Identifiable { var day: String; var date: Date; var count: Int; var id: String { day } }
    private var bars: [Bar] {
        (0..<14).reversed().compactMap { offset in
            let day = StudyDay.adding(-offset, to: today)
            return Format.day(day).map { Bar(day: day, date: $0, count: streak.count(on: day)) }
        }
    }

    var body: some View {
        let bars = bars, shown = selected.map { Format.dayKey($0) }.flatMap { day in bars.first { $0.day == day } } ?? bars.last
        VStack(alignment: .leading, spacing: 12) {
            if let shown {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(verbatim: "\(shown.count)").font(.app(.title2).bold().monospacedDigit()).foregroundStyle(Color.ink).contentTransition(.numericText())
                    Text(verbatim: PlanText.day(shown.day, today: today)).font(.app(.subheadline)).foregroundStyle(Color.muted)
                    Spacer()
                    Text("Goal: \(goal)").font(.app(.footnote).weight(.medium)).foregroundStyle(Color.muted)
                }
            }
            Chart {
                ForEach(bars) { bar in
                    BarMark(x: .value("Day", bar.date, unit: .day), y: .value("Answers", bar.count), width: .ratio(0.62))
                        .clipShape(UnevenRoundedRectangle(topLeadingRadius: 4, topTrailingRadius: 4))
                        .foregroundStyle(Color.brand.opacity(bar.day == shown?.day ? 1 : 0.45))
                        .accessibilityLabel(Text(verbatim: StudyDay.label(bar.day)))
                        .accessibilityValue(Text("\(bar.count) answers"))
                }
                RuleMark(y: .value("Goal", goal)).lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 4])).foregroundStyle(Color.muted).accessibilityHidden(true)
            }
            .chartXSelection(value: $selected)
            .chartYScale(domain: 0...Double(max(goal, bars.map(\.count).max() ?? 0)) * 1.1)
            .chartXAxis {
                AxisMarks(values: .stride(by: .day, count: 3)) { _ in AxisValueLabel(format: .dateTime.day().month(.abbreviated).locale(AppLanguage.current)).foregroundStyle(Color.muted) }
            }
            .chartYAxis {
                AxisMarks(values: .automatic(desiredCount: 3)) { _ in
                    AxisGridLine().foregroundStyle(Color.line)
                    AxisValueLabel().foregroundStyle(Color.muted)
                }
            }
            .frame(height: 150)
        }
        .card()
        .sensoryFeedback(.selection, trigger: shown?.day)
    }
}
