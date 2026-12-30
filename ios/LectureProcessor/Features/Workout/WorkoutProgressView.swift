import Charts
import SwiftUI

/// Totals, sets per week and the best results per exercise.
struct WorkoutProgressView: View {
    private var store: WorkoutStore { .shared }
    @State private var selectedWeek: Int?
    @State private var showsAllExercises = false
    @State private var showsAllStandouts = false
    @State private var weekPosition = ScrollPosition()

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
                        standouts
                        if let cycle = store.cycle { plan(statistics, cycle) } else { workoutsPerWeek }
                        exercises(statistics)
                    }
                }
            }
            .background(Color.canvas)
            .refreshable { await store.refresh() }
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

    // MARK: Weeks of the plan

    private struct Bar: Identifiable {
        var id: String
        var number: Int
        var target: Int
        var done: Int
    }

    private func plan(_ statistics: WorkoutStatistics, _ cycle: WorkoutCycle) -> some View {
        let bars = (1...cycle.weekCount).compactMap { week in statistics.weekly["\(week)"].map { Bar(id: "\(week)", number: week, target: $0.target, done: $0.done) } }
        let week = min(selectedWeek ?? max(store.week, 1), cycle.weekCount)
        return VStack(alignment: .leading, spacing: 10) {
            SectionTitle("Sets per week")
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 2) {
                    if let bar = bars.first(where: { $0.number == week }) {
                        Text("\(bar.done) of \(bar.target)").font(.title2.bold().monospacedDigit()).foregroundStyle(Color.ink)
                        Text("Sets in week \(week)").font(.subheadline).foregroundStyle(Color.muted)
                    }
                }
                .accessibilityElement(children: .combine)
                if bars.count > 12 {
                    // About ten weeks fit; the current one is in view.
                    ScrollView(.horizontal) { chart(bars, selected: week).frame(width: CGFloat(bars.count) * 32) }.scrollIndicators(.hidden).scrollPosition($weekPosition)
                        .onAppear { weekPosition = ScrollPosition(x: max(0, CGFloat(store.week) * 32 - 200)) }
                } else { chart(bars, selected: week) }
                let done = statistics.weekly["\(week)"]?.muscles ?? [:]
                VStack(spacing: 12) {
                    ForEach(statistics.muscleTargets, id: \.muscle) { target in
                        muscle(target.muscle, done[target.muscle] ?? 0, target.weeklySets.indices.contains(week - 1) ? target.weeklySets[week - 1] : 0)
                    }
                }
                if cycle.phase() != .upcoming { Text("You did \(WorkoutFormat.number(statistics.adherence, digits: 0))% of the planned workouts so far.").font(.footnote).foregroundStyle(Color.muted) }
            }
            .card()
        }
    }

    private func chart(_ bars: [Bar], selected: Int) -> some View {
        Chart(bars) { bar in
            BarMark(x: .value("Week", bar.id), y: .value("Planned", max(bar.target, bar.done)), width: .ratio(0.62), stacking: .unstacked).foregroundStyle(Color.surfaceSoft).cornerRadius(6)
            BarMark(x: .value("Week", bar.id), y: .value("Done", bar.done), width: .ratio(0.62), stacking: .unstacked).foregroundStyle(bar.number == selected ? Color.brand : Color.brand.opacity(0.4)).cornerRadius(6)
                .accessibilityLabel(Text("Week \(bar.number)"))
                .accessibilityValue(Text("\(bar.done) of \(bar.target) sets"))
        }
        .chartYAxis(.hidden)
        .chartXAxis { AxisMarks { mark in AxisValueLabel().font(.caption.weight(mark.as(String.self) == "\(selected)" ? .bold : .regular)).foregroundStyle(mark.as(String.self) == "\(selected)" ? Color.brand : Color.muted) } }
        // A tap, because a drag scrolls through a long plan.
        .chartGesture { proxy in SpatialTapGesture().onEnded { if let value = proxy.value(atX: $0.location.x, as: String.self), let week = Int(value) { selectedWeek = week } } }
        .sensoryFeedback(.selection, trigger: selectedWeek)
        .frame(height: 130)
    }

    private func muscle(_ name: String, _ done: Int, _ planned: Int) -> some View {
        HStack(spacing: 12) {
            Text(verbatim: name).foregroundStyle(Color.inkSoft).lineLimit(1).minimumScaleFactor(0.8).frame(width: 118, alignment: .leading)
            GeometryReader { proxy in
                Capsule().fill(Color.surfaceSoft).overlay(alignment: .leading) {
                    Capsule().fill(done >= planned && planned > 0 ? Tone.success.ink : Color.brand).frame(width: done > 0 ? max(8, proxy.size.width * min(1, Double(done) / Double(max(planned, 1)))) : 0)
                }
            }
            .frame(height: 8)
            Text(verbatim: "\(done)/\(planned)").foregroundStyle(Color.muted).monospacedDigit().frame(minWidth: 44, alignment: .trailing)
        }
        .font(.subheadline)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(name): \(done) of \(planned) sets")
    }

    // MARK: Without a plan

    /// The last eight weeks, from the workouts on this device.
    static func perWeek(_ history: [WorkoutSession], until date: Date = .now) -> [(monday: Date, count: Int)] {
        var calendar = Calendar(identifier: .iso8601)
        calendar.timeZone = .current
        guard let current = calendar.dateInterval(of: .weekOfYear, for: date)?.start else { return [] }
        return (0..<8).reversed().compactMap { calendar.date(byAdding: .weekOfYear, value: -$0, to: current) }.map { monday in
            (monday, history.count { session in Format.day(String(session.date.prefix(10))).flatMap { calendar.dateInterval(of: .weekOfYear, for: $0)?.start } == monday })
        }
    }

    private var workoutsPerWeek: some View {
        let weeks = Self.perWeek(store.history)
        return VStack(alignment: .leading, spacing: 10) {
            SectionTitle("Workouts per week")
            Chart(weeks, id: \.monday) { week in
                BarMark(x: .value("Week", week.monday, unit: .weekOfYear), y: .value("Workouts", week.count), width: .ratio(0.62)).foregroundStyle(week.monday == weeks.last?.monday ? Color.brand : Color.brand.opacity(0.4)).cornerRadius(6)
            }
            .chartYScale(domain: 0...max(4, weeks.map(\.count).max() ?? 0))
            .chartYAxis { AxisMarks(values: .automatic(desiredCount: 3)) { AxisGridLine().foregroundStyle(Color.line); AxisValueLabel().foregroundStyle(Color.muted) } }
            .chartXAxis { AxisMarks(values: .stride(by: .weekOfYear, count: 2)) { AxisValueLabel(format: .dateTime.day().month(.abbreviated).locale(AppLanguage.current)).foregroundStyle(Color.muted) } }
            .frame(height: 150)
            .card()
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
                    NavigationLink { WorkoutExerciseHistoryView(exerciseID: id) } label: { exercise(item, statistics.history[id] ?? []) }.buttonStyle(.plain)
                    if id != shown.last?.key || best.count > 8 { Divider().padding(.leading, 16) }
                }
                if best.count > 8 { WorkoutShowAllButton(showsAll: $showsAllExercises, count: best.count) }
            }
            .card(padding: 0)
        }
    }

    private func exercise(_ item: WorkoutStatistics.Best, _ points: [WorkoutStatistics.Point]) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(item.name).font(.body.weight(.medium)).foregroundStyle(Color.ink)
                Text(item.heaviestKg > 0 ? loc("Best \(WorkoutFormat.kg(item.heaviestKg)), \(item.mostReps) reps") : item.seconds > 0 ? Format.duration(Double(item.seconds)) : loc("\(item.mostReps) reps")).font(.footnote.monospacedDigit()).foregroundStyle(Color.muted)
            }
            Spacer(minLength: 0)
            let change = Self.change(points)
            if abs(change) >= 1 {
                Text(verbatim: "\(change > 0 ? "+" : "−")\(WorkoutFormat.number(abs(change), digits: 0))%").font(.subheadline.weight(.semibold).monospacedDigit()).foregroundStyle(change > 0 ? Tone.success.ink : Color.muted)
                    .accessibilityLabel("Estimated strength changed by \(WorkoutFormat.number(change, digits: 0))%")
            }
            WorkoutChevron()
        }
        .multilineTextAlignment(.leading)
        .padding(.horizontal, 16).padding(.vertical, 11).contentShape(.rect)
    }

    /// Change of the estimated one-rep max since the first time, in percent.
    static func change(_ points: [WorkoutStatistics.Point]) -> Double {
        guard points.count > 1, let first = points.first?.oneRepMax, let last = points.last?.oneRepMax, first > 0 else { return 0 }
        return (last - first) / first * 100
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
                    Text(verbatim: WorkoutFormat.kg(shown.value)).font(.title2.bold().monospacedDigit()).foregroundStyle(Color.ink)
                    Text(shown.date.formatted(.dateTime.day().month().locale(AppLanguage.current))).font(.footnote).foregroundStyle(Color.muted)
                    Spacer()
                    if selected == nil, abs(change) >= 0.05 {
                        Text(verbatim: "\(change > 0 ? "+" : "−")\(WorkoutFormat.kg(abs(change)))").font(.footnote.weight(.medium).monospacedDigit()).foregroundStyle(Color.muted)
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
