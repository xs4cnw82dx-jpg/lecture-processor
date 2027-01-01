import Charts
import SwiftUI

/// Totals, the muscles that were trained, every week and the best results per exercise.
struct WorkoutProgressView: View {
    private var store: WorkoutStore { .shared }
    @State private var showsAllExercises = false
    @State private var showsAllStandouts = false

    var body: some View {
        if let statistics = store.data?.statistics {
            Group {
                if statistics.completedWorkouts == 0 { EmptyState("No results yet", message: "Your progress appears here after your first workout.", icon: "chart.line.uptrend.xyaxis") } else {
                    Screen(spacing: 24) {
                        if !store.unsentWorkouts.isEmpty { Banner("Totals include your last workout as soon as it has been sent.", icon: "icloud.slash") }
                        WorkoutFacts(facts: [
                            ("Workouts", "\(statistics.completedWorkouts)"),
                            ("Volume", statistics.volumeKg >= 10_000 ? "\(WorkoutFormat.number(statistics.volumeKg / 1000)) t" : WorkoutFormat.kg(statistics.volumeKg, digits: 0)),
                            ("Time", WorkoutFormat.hours(statistics.seconds)),
                        ])
                        WorkoutMusclePeriodSection()
                        standouts
                        WorkoutWeeksSection(weeks: WorkoutWeekTotal.all(store.fullHistory, store.occurrences, store.data?.exercises ?? [], warmups: store.settings.warmupsInStatistics), adherence: store.cycle.flatMap { $0.phase() == .upcoming ? nil : statistics.adherence })
                        exercises(statistics)
                    }
                }
            }
            .background(Color.canvas)
            .reloads { await store.refresh() }
            .navigationTitle("Progress")
            .navigationBarTitleDisplayMode(.inline)
        }
    }

    // MARK: What stands out

    @ViewBuilder private var standouts: some View {
        let all = store.standouts, shown = showsAllStandouts ? all : Array(all.prefix(4))
        if !all.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle("What stands out")
                VStack(spacing: 0) {
                    ForEach(shown, id: \.id) { item in
                        NavigationLink { WorkoutExerciseHistoryView(exerciseID: item.id) } label: { HStack { WorkoutTipLine(name: item.name, tip: item.tip); WorkoutChevron() }.padding(.horizontal, 16).padding(.vertical, 12).contentShape(.rect) }.buttonStyle(.plain)
                        if item.id != shown.last?.id || all.count > 4 { Divider().padding(.leading, 50) }
                    }
                    if all.count > 4 { WorkoutShowAllButton(showsAll: $showsAllStandouts, count: all.count) }
                }
                .card(padding: 0)
            }
        }
    }

    // MARK: Exercises

    private func exercises(_ statistics: WorkoutStatistics) -> some View {
        // What you train most comes first.
        let best = statistics.records.sorted { (statistics.history[$1.key]?.count ?? 0, $0.value.name) < (statistics.history[$0.key]?.count ?? 0, $1.value.name) }
        let shown = showsAllExercises ? best : Array(best.prefix(8))
        return VStack(alignment: .leading, spacing: 10) {
            SectionTitle("Exercises")
            VStack(spacing: 0) {
                ForEach(shown, id: \.key) { id, item in
                    NavigationLink { WorkoutExerciseHistoryView(exerciseID: id) } label: { exercise(id, item, statistics.history[id] ?? []) }.buttonStyle(.plain)
                    if id != shown.last?.key || best.count > 8 { Divider().padding(.leading, 16) }
                }
                if best.count > 8 { WorkoutShowAllButton(showsAll: $showsAllExercises, count: best.count) }
            }
            .card(padding: 0)
        }
    }

    private func exercise(_ id: String, _ item: WorkoutStatistics.Best, _ points: [WorkoutStatistics.Point]) -> some View {
        let results = store.results(for: id)
        return HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(item.name).font(.app(.body).weight(.medium)).foregroundStyle(Color.ink)
                Text(Self.best(results) ?? (item.seconds > 0 ? Format.duration(Double(item.seconds)) : loc("\(item.mostReps) reps"))).font(.app(.footnote).monospacedDigit()).foregroundStyle(Color.muted)
            }
            Spacer(minLength: 0)
            let change = Self.change(points)
            VStack(alignment: .trailing, spacing: 3) {
                if results.count > 1 { WorkoutSparkline(values: results.suffix(12).map { $0.tracking == .duration ? Double($0.seconds) : $0.strength }) }
                if abs(change) >= 1 {
                    Text(verbatim: "\(change > 0 ? "+" : "−")\(WorkoutFormat.number(abs(change), digits: 0))%").font(.app(.footnote).weight(.semibold).monospacedDigit()).foregroundStyle(change > 0 ? Tone.success.ink : Color.muted)
                        .accessibilityLabel("Estimated strength changed by \(WorkoutFormat.number(change, digits: 0))%")
                }
            }
            WorkoutChevron()
        }
        .multilineTextAlignment(.leading)
        .padding(.horizontal, 16).padding(.vertical, 11).contentShape(.rect)
    }

    /// "Best 45 kg × 10": the set with the heaviest weight, and of those the one with the most reps.
    static func best(_ results: [WorkoutResult]) -> String? {
        guard let last = results.last, last.tracking != .duration else { return nil }
        let helps = last.tracking == .assistedBodyweight
        guard let set = results.flatMap(\.sets).max(by: { (helps ? -$0.kg : $0.kg, $0.reps) < (helps ? -$1.kg : $1.kg, $1.reps) }) else { return nil }
        return loc("Best \(WorkoutFormat.result(kg: set.kg, reps: set.reps, tracking: last.tracking))")
    }

    /// Change of the estimated one-rep max since the first time, in percent.
    static func change(_ points: [WorkoutStatistics.Point]) -> Double {
        guard points.count > 1, let first = points.first?.oneRepMax, let last = points.last?.oneRepMax, first > 0 else { return 0 }
        return (last - first) / first * 100
    }
}

/// The course of a value without axes, for in a list.
struct WorkoutSparkline: View {
    var values: [Double]
    var body: some View {
        let low = values.min() ?? 0, span = max((values.max() ?? 1) - low, 0.001)
        Canvas { context, size in
            guard values.count > 1 else { return }
            let area = CGRect(origin: .zero, size: size).insetBy(dx: 3, dy: 3)
            let points = values.enumerated().map { CGPoint(x: area.minX + area.width * Double($0) / Double(values.count - 1), y: area.maxY - area.height * ($1 - low) / span) }
            var line = Path()
            line.addLines(points)
            context.stroke(line, with: .color(.brand), style: StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
            if let last = points.last { context.fill(Path(ellipseIn: CGRect(x: last.x - 3, y: last.y - 3, width: 6, height: 6)), with: .color(.brand)) }
        }
        .frame(width: 64, height: 24)
        .accessibilityHidden(true)
    }
}

struct WorkoutTrendPoint: Identifiable, Hashable {
    var date: String
    var value: Double
    var id: String { date }
}

/// A line over the last 16 measurements. Drag over it to read single values.
struct WorkoutTrendChart: View {
    var points: [WorkoutTrendPoint]
    var label: String
    @State private var selected: Date?

    private var recent: [(date: Date, value: Double)] { points.suffix(16).compactMap { point in Format.day(point.date).map { ($0, point.value) } } }

    var body: some View {
        let values = recent
        if let last = values.last {
            let shown = selected.flatMap { date in values.min { abs($0.date.timeIntervalSince(date)) < abs($1.date.timeIntervalSince(date)) } } ?? last
            let change = values.count > 1 ? last.value - values[values.count - 2].value : 0
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(verbatim: WorkoutFormat.kg(shown.value)).font(.app(.title2).bold().monospacedDigit()).foregroundStyle(Color.ink)
                    Text(shown.date.formatted(.dateTime.day().month().locale(AppLanguage.current))).font(.app(.footnote)).foregroundStyle(Color.muted)
                    Spacer()
                    if selected == nil, abs(change) >= 0.05 {
                        Text(verbatim: "\(change > 0 ? "+" : "−")\(WorkoutFormat.kg(abs(change)))").font(.app(.footnote).weight(.medium).monospacedDigit()).foregroundStyle(Color.muted)
                            .accessibilityLabel("Changed by \(WorkoutFormat.kg(change)) since the entry before")
                    }
                }
                if values.count > 1 { chart(values, shown: selected == nil ? nil : shown) }
            }
        }
    }

    private func chart(_ values: [(date: Date, value: Double)], shown: (date: Date, value: Double)?) -> some View {
        let low = values.map(\.value).min() ?? 0, high = values.map(\.value).max() ?? 0
        let margin = max((high - low) * 0.2, 0.5)
        return Chart {
            ForEach(values, id: \.date) { point in
                LineMark(x: .value("Date", point.date), y: .value(label, point.value)).foregroundStyle(Color.brand).lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
                PointMark(x: .value("Date", point.date), y: .value(label, point.value)).foregroundStyle(Color.brand).symbolSize(values.count > 10 ? 24 : 44)
                    .accessibilityLabel(point.date.formatted(date: .abbreviated, time: .omitted))
                    .accessibilityValue(WorkoutFormat.kg(point.value))
            }
            if let shown { RuleMark(x: .value("Date", shown.date)).foregroundStyle(Color.muted.opacity(0.5)).lineStyle(StrokeStyle(lineWidth: 1)) }
        }
        .chartXSelection(value: $selected)
        .chartYScale(domain: (low - margin)...(high + margin))
        .chartYAxis { AxisMarks(values: .automatic(desiredCount: 4)) { AxisGridLine().foregroundStyle(Color.line); AxisValueLabel().foregroundStyle(Color.muted) } }
        .chartXAxis { AxisMarks(values: .automatic(desiredCount: 4)) { AxisGridLine().foregroundStyle(Color.line); AxisValueLabel(format: .dateTime.day().month(.abbreviated).locale(AppLanguage.current)).foregroundStyle(Color.muted) } }
        .frame(height: 160)
        .accessibilityLabel(label)
    }
}
