import Charts
import SwiftUI

struct WorkoutProgressView: View {
    private var store: WorkoutStore { .shared }
    @State private var trend = ""
    @State private var muscleWeek = 0
    @State private var logsWeight = false
    @State private var selectedWeek: String?
    @State private var showsAllRecords = false

    var body: some View {
        if let statistics = store.data?.statistics {
            Screen(spacing: 18) {
                if !store.unsentWorkouts.isEmpty { Banner("Totals include your last workout as soon as it has been sent.", icon: "icloud.slash") }
                tiles(statistics)
                weekly(statistics)
                muscles(statistics)
                exerciseTrend(statistics)
                weight
                records(statistics)
                history
            }
            .refreshable { await store.refresh() }
            .sheet(isPresented: $logsWeight) { WorkoutWeightView() }
        }
    }

    private func tiles(_ statistics: WorkoutStatistics) -> some View {
        Grid(horizontalSpacing: 10, verticalSpacing: 10) {
            GridRow {
                StatTile(title: "Adherence", value: "\(WorkoutFormat.number(statistics.adherence, digits: 0))%", icon: "target")
                StatTile(title: "Workouts (\(statistics.optionalCompleted) optional)", value: "\(statistics.completedWorkouts)", icon: "figure.strengthtraining.traditional")
            }
            GridRow {
                StatTile(title: "Total volume", value: statistics.volumeKg >= 10_000 ? "\(WorkoutFormat.number(statistics.volumeKg / 1000)) t" : WorkoutFormat.kg(statistics.volumeKg, digits: 0), icon: "scalemass")
                StatTile(title: "Training time", value: WorkoutFormat.hours(statistics.seconds), icon: "clock")
            }
        }
    }

    // MARK: Weekly sets

    private struct WeekBar: Identifiable {
        var id: String
        var week: Int
        var target: Int
        var done: Int
    }

    private func weekly(_ statistics: WorkoutStatistics) -> some View {
        let bars = (1...10).compactMap { week -> WeekBar? in
            guard let item = statistics.weekly["\(week)"] else { return nil }
            return WeekBar(id: loc("W\(week)"), week: week, target: item.target, done: item.done)
        }
        return section("Weekly sets", isEmpty: bars.isEmpty, empty: "Complete a workout to see weekly progress.") {
            HStack(spacing: 14) {
                legend("Done", .brand)
                legend("Planned", .line)
                Spacer()
                if let bar = bars.first(where: { $0.id == selectedWeek }) { Text("Week \(bar.week): \(bar.done) of \(bar.target)").font(.footnote.weight(.medium).monospacedDigit()).foregroundStyle(Color.ink) }
            }
            Chart(bars) { bar in
                BarMark(x: .value("Week", bar.id), y: .value("Planned", bar.target), width: .fixed(14), stacking: .unstacked).foregroundStyle(Color.line).cornerRadius(4)
                BarMark(x: .value("Week", bar.id), y: .value("Done", bar.done), width: .fixed(14), stacking: .unstacked).foregroundStyle(Color.brand).cornerRadius(4)
                    .accessibilityLabel(Text("Week \(bar.week)"))
                    .accessibilityValue(Text("\(bar.done) of \(bar.target) sets"))
            }
            .chartXSelection(value: $selectedWeek)
            .chartYAxis { AxisMarks(values: .automatic(desiredCount: 4)) { AxisGridLine().foregroundStyle(Color.line); AxisValueLabel().foregroundStyle(Color.muted) } }
            .chartXAxis { AxisMarks { AxisValueLabel().foregroundStyle(Color.muted) } }
            .frame(height: 180)
        }
    }

    private func legend(_ title: LocalizedStringKey, _ color: Color) -> some View {
        HStack(spacing: 5) { RoundedRectangle(cornerRadius: 3).fill(color).frame(width: 10, height: 10); Text(title).font(.caption).foregroundStyle(Color.muted) }
    }

    // MARK: Muscle groups

    private func muscles(_ statistics: WorkoutStatistics) -> some View {
        let week = muscleWeek > 0 ? muscleWeek : max(store.week, 1)
        let done = statistics.weekly["\(week)"]?.muscles ?? [:]
        return section("Muscle groups", isEmpty: statistics.muscleTargets.isEmpty, empty: "No targets in this plan.") {
            HStack {
                Text("Sets per week").font(.caption).foregroundStyle(Color.muted)
                Spacer()
                Picker("Week", selection: Binding(get: { week }, set: { muscleWeek = $0 })) { ForEach(1...10, id: \.self) { Text("Week \($0)").tag($0) } }.pickerStyle(.menu).font(.subheadline)
            }
            ForEach(statistics.muscleTargets, id: \.muscle) { target in
                let planned = target.weeklySets.indices.contains(week - 1) ? target.weeklySets[week - 1] : 0
                let count = done[target.muscle] ?? 0
                VStack(spacing: 5) {
                    HStack {
                        Text(verbatim: target.muscle).foregroundStyle(Color.ink)
                        Spacer()
                        Text(verbatim: "\(count)/\(planned)").foregroundStyle(count >= planned && planned > 0 ? Tone.success.ink : Color.muted).monospacedDigit()
                    }
                    .font(.subheadline)
                    ProgressView(value: Double(min(count, max(planned, 1))), total: Double(max(planned, 1))).tint(.brand)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(target.muscle): \(count) of \(planned) sets")
            }
        }
    }

    // MARK: Trends

    private func exerciseTrend(_ statistics: WorkoutStatistics) -> some View {
        let names = statistics.history.filter { !$0.value.isEmpty }.map { (id: $0.key, name: $0.value.last?.name ?? $0.key, count: $0.value.count) }.sorted { ($1.count, $0.name) < ($0.count, $1.name) }
        let selected = names.contains { $0.id == trend } ? trend : names.first?.id ?? ""
        let points = (statistics.history[selected] ?? []).map { WorkoutTrendPoint(date: $0.date, value: $0.oneRepMax > 0 ? $0.oneRepMax : $0.bestKg) }
        return section("Exercise trend", isEmpty: names.isEmpty, empty: "Complete repeated exercises to see a trend.") {
            Picker("Exercise", selection: Binding(get: { selected }, set: { trend = $0 })) { ForEach(names, id: \.id) { Text(verbatim: $0.name).tag($0.id) } }
                .pickerStyle(.menu).labelsHidden().padding(.leading, -12)
            WorkoutTrendChart(points: points, label: loc("Estimated one-rep max"))
        }
    }

    private var weight: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle("Body weight") { Button("Log weight", systemImage: "plus") { logsWeight = true }.frame(minHeight: 44) }
            Group {
                if let weights = store.data?.weights, !weights.isEmpty {
                    WorkoutTrendChart(points: weights.map { WorkoutTrendPoint(date: $0.date, value: $0.kg) }, label: loc("Body weight"))
                } else { Text("No entries yet.").font(.subheadline).foregroundStyle(Color.muted) }
            }
            .card()
        }
    }

    // MARK: Records and history

    @ViewBuilder private func records(_ statistics: WorkoutStatistics) -> some View {
        let best = statistics.records.sorted { ($1.value.oneRepMax, $0.value.name) < ($0.value.oneRepMax, $1.value.name) }
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle("Personal records") { if best.count > 8 { Button(showsAllRecords ? "Show less" : "Show all") { showsAllRecords.toggle() }.frame(minHeight: 44) } }
            if best.isEmpty { Text("Your records appear after completed workouts.").font(.subheadline).foregroundStyle(Color.muted).card() } else {
                VStack(spacing: 0) {
                    ForEach(showsAllRecords ? best : Array(best.prefix(8)), id: \.key) { id, item in
                        NavigationLink { WorkoutExerciseHistoryView(exerciseID: id) } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(item.name).font(.subheadline.weight(.semibold)).foregroundStyle(Color.ink)
                                    Text("\(WorkoutFormat.kg(item.heaviestKg)) · \(item.mostReps) reps").font(.footnote.monospacedDigit()).foregroundStyle(Color.muted)
                                }
                                Spacer(minLength: 8)
                                VStack(alignment: .trailing, spacing: 2) {
                                    Text(verbatim: item.oneRepMax > 0 ? WorkoutFormat.kg(item.oneRepMax) : "–").font(.subheadline.weight(.semibold).monospacedDigit()).foregroundStyle(Color.ink)
                                    Text("Est. 1RM").font(.caption2).foregroundStyle(Color.muted)
                                }
                            }
                            .multilineTextAlignment(.leading)
                            .padding(.horizontal, 14).padding(.vertical, 10).contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        Divider().padding(.leading, 14)
                    }
                    Text("One-rep max estimated with the Epley formula.").font(.caption).foregroundStyle(Color.muted).padding(12)
                }
                .card(padding: 0)
            }
        }
    }

    private var history: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle("History") { if !store.history.isEmpty { NavigationLink("Show all") { WorkoutHistoryView() }.frame(minHeight: 44) } }
            if store.history.isEmpty { Text("Completed workouts stay here, also after you start a new plan.").font(.subheadline).foregroundStyle(Color.muted).card() } else {
                VStack(spacing: 0) {
                    ForEach(store.history.prefix(5)) { session in
                        NavigationLink { WorkoutSessionView(session: session) } label: {
                            HStack { WorkoutSessionRow(session: session); Spacer(); Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Color.muted) }
                                .padding(.horizontal, 14).padding(.vertical, 8).contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        if session.id != store.history.prefix(5).last?.id { Divider().padding(.leading, 14) }
                    }
                }
                .card(padding: 0)
            }
        }
    }

    private func section<Content: View>(_ title: LocalizedStringKey, isEmpty: Bool, empty: LocalizedStringKey, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle(title)
            VStack(alignment: .leading, spacing: 12) {
                if isEmpty { Text(empty).font(.subheadline).foregroundStyle(Color.muted) } else { content() }
            }
            .card()
        }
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

/// Logs body weight. Works without a connection.
struct WorkoutWeightView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var date = Date.now
    @State private var kg = WorkoutStore.shared.data?.profile.bodyweightKg ?? 70

    var body: some View {
        NavigationStack {
            Screen {
                WorkoutStepper(title: "kg", value: WorkoutFormat.number(kg), decimal: true) { up in kg = min(max(((kg + (up ? 0.1 : -0.1)) * 10).rounded() / 10, 20), 400) } onType: { kg = $0 }
                DatePicker("Date", selection: $date, in: ...Date.now, displayedComponents: .date).frame(minHeight: 44).card(padding: 12)
                Button("Save weight") {
                    WorkoutStore.shared.logWeight(kg, on: Format.dayKey(date))
                    Toasts.shared.show(loc("Weight saved"))
                    dismiss()
                }
                .buttonStyle(.primary)
                .disabled(!(20...400).contains(kg))
            }
            .navigationTitle("Body weight")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        .presentationDetents([.medium])
    }
}
