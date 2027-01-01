import Charts
import SwiftUI

/// Everything about one exercise: the next step, graphs and earlier results.
struct WorkoutExerciseHistoryView: View {
    var exerciseID: String
    @State private var measure: WorkoutMeasure?
    @State private var period = WorkoutPeriod.quarter
    private var store: WorkoutStore { .shared }

    var body: some View {
        let exercise = store.data?.exercise(exerciseID), all = store.results(for: exerciseID), tip = store.tip(for: exerciseID)
        let shown = period.filter(all), tracking = all.last?.tracking ?? exercise?.tracking ?? .weightReps
        Screen(spacing: 24) {
            VStack(alignment: .leading, spacing: 4) {
                Text(exercise?.name ?? entries.first?.entry.name ?? "").font(.app(.title2).bold()).foregroundStyle(Color.ink)
                if let exercise { Text([exercise.muscle, exercise.equipment].filter { !$0.isEmpty }.joined(separator: " · ")).font(.app(.subheadline)).foregroundStyle(Color.muted) }
            }
            if let tip { WorkoutTipCard(tip: tip) }
            if !all.isEmpty { graphs(all, shown, tracking, tip) }
            if all.contains(where: { $0.rest != nil }) { rest(shown.contains { $0.rest != nil } ? shown : all, all) }
            if let best = store.data?.statistics.records[exerciseID] {
                VStack(alignment: .leading, spacing: 10) {
                    SectionTitle("Records")
                    if tracking == .duration { WorkoutFacts(facts: [("Longest set", Format.duration(Double(best.seconds)))]) } else if tracking == .bodyweight { WorkoutFacts(facts: [("Most reps", "\(best.mostReps)")]) } else {
                        WorkoutFacts(facts: [("Heaviest", WorkoutFormat.kg(best.heaviestKg)), ("Most reps", "\(best.mostReps)"), ("Est. 1RM", WorkoutFormat.kg(all.map(\.strength).max() ?? best.oneRepMax))])
                    }
                }
            }
            if let exercise { WorkoutMuscleSection(load: MuscleLoad(planned: [(exercise.name, exercise.muscle, 1)]), title: "Muscles", showsSets: false) }
            if let exercise, !exercise.technique.isEmpty || !exercise.cues.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Technique").font(.app(.headline)).foregroundStyle(Color.ink)
                    if !exercise.technique.isEmpty { Text(exercise.technique).fontWeight(.medium) }
                    if !exercise.cues.isEmpty { Text(exercise.cues) }
                }
                .foregroundStyle(Color.inkSoft)
                .card()
            }
            if entries.isEmpty { EmptyState("No results yet", message: "Sets you complete for this exercise appear here.", icon: "clock") } else {
                VStack(alignment: .leading, spacing: 10) {
                    SectionTitle("Previous results")
                    LazyVStack(spacing: 10) { ForEach(entries, id: \.session.id) { session, entry in earlier(session, entry) } }
                }
            }
        }
        .navigationTitle("Exercise")
        .navigationBarTitleDisplayMode(.inline)
        .task { await store.loadArchive() }
    }

    private var entries: [(session: WorkoutSession, entry: WorkoutEntry)] {
        store.fullHistory.compactMap { session in session.exercises.first { $0.exerciseID == exerciseID && $0.sets.contains(where: \.completed) }.map { (session, $0) } }.map { (day: $0.0.dayDone, item: $0) }.sorted { $0.day > $1.day }.map(\.item)
    }

    // MARK: Graphs

    private func graphs(_ all: [WorkoutResult], _ shown: [WorkoutResult], _ tracking: WorkoutTracking, _ tip: WorkoutTip?) -> some View {
        let measures = WorkoutMeasure.all(for: tracking).filter { $0 != .effort || shown.contains { !$0.left.isEmpty } }, selected = measure.flatMap { measures.contains($0) ? $0 : nil } ?? measures[0]
        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                SectionTitle("Progress")
                Spacer()
                if let first = all.first, Date.now.timeIntervalSince(first.date) > 92 * 86_400 {
                    Picker("Period", selection: $period) { ForEach(WorkoutPeriod.allCases) { Text($0.name).tag($0) } }.labelsHidden().tint(.brand)
                }
            }
            VStack(alignment: .leading, spacing: 14) {
                if measures.count > 1 { Picker("Graph", selection: Binding(get: { selected }, set: { measure = $0 })) { ForEach(measures) { Text($0.name).tag($0) } }.pickerStyle(.segmented).labelsHidden() }
                WorkoutResultChart(results: (shown.isEmpty ? all : shown).filter { selected != .effort || !$0.left.isEmpty }, measure: selected, range: tip?.range ?? 8...12, ceiling: tip?.ceiling ?? 12)
                    .id(selected)
                if selected == .strength, let trend = WorkoutCoach.trend(all), abs(trend.percent) >= 1 {
                    Label { Text("\(trend.percent > 0 ? "+" : "−")\(WorkoutFormat.number(abs(trend.percent), digits: 0))% in \(trend.weeks) weeks") } icon: { Image(systemName: trend.percent > 0 ? "arrow.up.right" : "arrow.down.right").foregroundStyle(trend.percent > 0 ? Tone.success.ink : Tone.warning.ink) }
                        .font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink)
                }
                if let note = selected.note(tracking) { Text(note).font(.app(.footnote)).foregroundStyle(Color.muted) }
                if selected != .volume, shown.contains(where: \.isDeload) { Text("Grey is a deload week. It does not count for the goal.").font(.app(.footnote)).foregroundStyle(Color.muted) }
            }
            .card()
        }
    }

    private func rest(_ shown: [WorkoutResult], _ all: [WorkoutResult]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle("Rest between sets")
            VStack(alignment: .leading, spacing: 14) {
                WorkoutResultChart(results: shown.filter { $0.rest != nil }, measure: .rest, range: 8...12, ceiling: 12)
                if let effect = WorkoutCoach.restEffect(all) {
                    Label { Text("After more than \(WorkoutFormat.rest(effect.seconds)) of rest you keep \(effect.longer)% of your reps, after a shorter rest \(effect.shorter)%.") } icon: { Image(systemName: "lightbulb.fill").foregroundStyle(Tone.warning.ink) }
                        .font(.app(.subheadline)).foregroundStyle(Color.ink)
                }
                Text("Measured from the moments you check off a set, without the time of the set itself.").font(.app(.footnote)).foregroundStyle(Color.muted)
            }
            .card()
        }
    }

    private func earlier(_ session: WorkoutSession, _ entry: WorkoutEntry) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack { Text(WorkoutFormat.date(session.dayDone)).font(.app(.headline)).foregroundStyle(Color.ink); Spacer(); Text(verbatim: WorkoutFormat.kg(WorkoutMath.volume(entry, bodyweight: session.bodyweightKg), digits: 0)).font(.app(.footnote)).foregroundStyle(Color.muted) }
            WorkoutSetTable(sets: entry.sets.filter(\.completed), tracking: entry.tracking)
            if !entry.notes.isEmpty { Label(entry.notes, systemImage: "note.text").font(.app(.footnote)).foregroundStyle(Color.inkSoft) }
        }
        .card()
    }
}

enum WorkoutPeriod: String, CaseIterable, Identifiable {
    case quarter, year, all
    var id: String { rawValue }
    var name: LocalizedStringKey { switch self { case .quarter: "3 months"; case .year: "1 year"; case .all: "Everything" } }
    func filter(_ results: [WorkoutResult], today: Date = .now) -> [WorkoutResult] {
        let days: Double = switch self { case .quarter: 92; case .year: 366; case .all: .infinity }
        return results.filter { today.timeIntervalSince($0.date) <= days * 86_400 }
    }
}

enum WorkoutMeasure: String, Identifiable {
    case reps, weight, strength, volume, effort, time, rest
    var id: String { rawValue }
    static func all(for tracking: WorkoutTracking) -> [WorkoutMeasure] {
        switch tracking {
        case .duration: [.time]
        case .bodyweight: [.reps, .volume, .effort]
        default: [.reps, .weight, .strength, .volume, .effort]
        }
    }
    var name: LocalizedStringKey {
        switch self {
        case .reps: "Reps"
        case .weight: "Weight"
        case .strength: "Strength"
        case .volume: "Volume"
        case .effort: "RIR"
        case .time: "Time"
        case .rest: "Rest"
        }
    }
    func value(_ result: WorkoutResult) -> Double {
        switch self {
        case .reps: Double(result.reps.min() ?? 0)
        case .weight: result.kg
        case .strength: result.strength
        case .volume: result.volume
        case .effort: result.left.isEmpty ? 0 : Double(result.left.reduce(0, +)) / Double(result.left.count)
        case .time: Double(result.seconds)
        case .rest: Double(result.rest ?? 0)
        }
    }
    func text(_ result: WorkoutResult) -> String {
        switch self {
        case .reps: result.tracking == .bodyweight ? result.reps.map(String.init).joined(separator: ", ") : "\(WorkoutFormat.kg(result.kg, digits: 2)) × \(result.reps.map(String.init).joined(separator: ", "))"
        case .weight: WorkoutFormat.kg(result.kg, digits: 2)
        case .strength: WorkoutFormat.kg(result.strength)
        case .volume: WorkoutFormat.kg(result.volume, digits: 0)
        case .effort: result.left.isEmpty ? "–" : loc("\(result.left.map(WorkoutEffort.number).joined(separator: ", ")) RIR")
        case .time, .rest: Format.duration(value(result))
        }
    }
    func note(_ tracking: WorkoutTracking) -> LocalizedStringKey? {
        switch self {
        case .reps: "The dot is your lowest set, the bar runs up to your highest. When the dot reaches the dashed line, the weight goes up."
        case .strength: tracking == .weightedBodyweight || tracking == .assistedBodyweight ? "What you could lift once, estimated from your best set. Your body weight is included." : "What you could lift once, estimated from your best set."
        case .volume: "Weight times reps, of all sets together."
        case .effort: "Reps in reserve: how many you had left, on average over your sets. Muscles grow best with 0 to 3 left."
        default: nil
        }
    }
}

/// One measure over time. Drag over it to read a workout.
struct WorkoutResultChart: View {
    var results: [WorkoutResult]
    var measure: WorkoutMeasure
    var range: ClosedRange<Int>
    var ceiling: Int
    @State private var selected: Date?

    /// Workouts in a row with the same weight.
    private struct Run: Identifiable { var id: Int; var kg: Double; var results: [WorkoutResult] }
    private var runs: [Run] {
        var list: [Run] = []
        for result in results { if let last = list.last, abs(last.kg - result.kg) < 0.001 { list[list.count - 1].results.append(result) } else { list.append(Run(id: list.count, kg: result.kg, results: [result])) } }
        return list
    }

    var body: some View {
        if let last = results.last {
            let shown = selected.flatMap { date in results.min { abs($0.date.timeIntervalSince(date)) < abs($1.date.timeIntervalSince(date)) } } ?? last
            VStack(alignment: .leading, spacing: 12) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(verbatim: measure.text(shown)).font(.app(.title3).bold()).foregroundStyle(Color.ink).lineLimit(1).minimumScaleFactor(0.7)
                    Spacer(minLength: 4)
                    Text(shown.date.formatted(.dateTime.day().month().locale(AppLanguage.current))).font(.app(.footnote)).foregroundStyle(Color.muted).fixedSize()
                }
                .accessibilityElement(children: .combine)
                if results.count > 1 { chart(selected == nil ? nil : shown) } else { Text("After your next workout a line appears here.").font(.app(.footnote)).foregroundStyle(Color.muted) }
            }
            .sensoryFeedback(.selection, trigger: selected == nil ? nil : shown.id)
        }
    }

    private var domain: ClosedRange<Double> {
        let values = results.map(measure.value), low = values.min() ?? 0, high = values.max() ?? 1
        switch measure {
        case .reps: return Double(max(0, min(range.lowerBound, results.flatMap(\.reps).min() ?? 0) - 2))...Double(max(ceiling, results.flatMap(\.reps).max() ?? 0) + 2)
        case .volume, .time: return 0...max(high * 1.1, 1)
        case .effort: return -0.3...4.3
        case .rest: return 0...max(high, Double(results.map(\.plannedRest).max() ?? 0)) * 1.2
        default: let margin = max((high - low) * 0.25, 1); return max(0, low - margin)...(high + margin)
        }
    }
    /// Room at the sides, so the first and last mark are not cut off.
    private var dates: ClosedRange<Date> {
        let first = results.first?.date ?? .now, last = results.last?.date ?? .now, margin = max(last.timeIntervalSince(first) * 0.05, 86_400)
        return first.addingTimeInterval(-margin)...last.addingTimeInterval(margin)
    }

    /// Whole or half minutes.
    private var seconds: AxisMarkValues {
        let step = [15.0, 30, 60, 120, 300].first { domain.upperBound / $0 <= 5 } ?? 600
        return .stride(by: step)
    }

    private func chart(_ shown: WorkoutResult?) -> some View {
        Chart {
            switch measure {
            case .reps: reps
            case .volume: bars
            case .rest: bars; planned
            default: line
            }
            if let shown { RuleMark(x: .value("Date", shown.date)).foregroundStyle(Color.muted.opacity(0.6)).lineStyle(StrokeStyle(lineWidth: 1)) }
        }
        .chartXSelection(value: $selected)
        .chartXScale(domain: dates)
        .chartYScale(domain: domain)
        .chartYAxis {
            AxisMarks(values: measure == .rest || measure == .time ? seconds : .automatic(desiredCount: 4)) { mark in
                AxisGridLine().foregroundStyle(Color.line)
                AxisValueLabel { if let value = mark.as(Double.self) { Text(verbatim: measure == .rest || measure == .time ? Format.duration(value) : WorkoutFormat.number(value)).foregroundStyle(Color.muted) } }
            }
        }
        .chartXAxis { AxisMarks(values: .automatic(desiredCount: 4)) { AxisValueLabel(format: .dateTime.day().month(.abbreviated).locale(AppLanguage.current)).foregroundStyle(Color.muted) } }
        .frame(height: measure == .reps ? 210 : 170)
        .accessibilityLabel(Text(measure.name))
    }

    private func point(_ result: WorkoutResult, _ value: Double) -> some ChartContent {
        // The ring keeps the dot clear of the line.
        ForEach([true, false], id: \.self) { isRing in
            PointMark(x: .value("Date", result.date), y: .value("Value", value)).foregroundStyle(isRing ? Color.surface : result.isDeload ? Color.muted : Color.brand).symbolSize(isRing ? 130 : 60)
                .accessibilityHidden(isRing)
                .accessibilityLabel(result.date.formatted(date: .abbreviated, time: .omitted))
                .accessibilityValue(measure.text(result))
        }
    }

    @ChartContentBuilder private var line: some ChartContent {
        ForEach(results) { result in
            LineMark(x: .value("Date", result.date), y: .value("Value", measure.value(result))).foregroundStyle(Color.brand).lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round)).interpolationMethod(measure == .weight ? .stepEnd : .linear)
        }
        ForEach(results) { point($0, measure.value($0)) }
    }

    private var bars: some ChartContent {
        ForEach(results) { result in
            BarMark(x: .value("Date", result.date), y: .value("Value", measure.value(result)), width: .fixed(results.count > 16 ? 6 : 14)).foregroundStyle(Color.brand).clipShape(.rect(topLeadingRadius: 4, topTrailingRadius: 4))
                .accessibilityLabel(result.date.formatted(date: .abbreviated, time: .omitted))
                .accessibilityValue(measure.text(result))
        }
    }

    @ChartContentBuilder private var planned: some ChartContent {
        if let rest = results.last?.plannedRest, rest > 0 {
            RuleMark(y: .value("Planned", Double(rest))).foregroundStyle(Color.muted).lineStyle(StrokeStyle(lineWidth: 1.5, dash: [6, 4]))
                .annotation(position: .top, alignment: .leading, spacing: 2) { Text("Plan \(WorkoutFormat.rest(rest))").font(.app(.caption2).weight(.medium)).foregroundStyle(Color.muted) }
        }
    }

    /// Reps climb through the band until the weight goes up; then the line starts again.
    @ChartContentBuilder private var reps: some ChartContent {
        let span = max(dates.upperBound.timeIntervalSince(dates.lowerBound), 1)
        RectangleMark(yStart: .value("From", Double(range.lowerBound)), yEnd: .value("To", Double(range.upperBound))).foregroundStyle(Color.brand.opacity(0.09)).accessibilityHidden(true)
        RuleMark(y: .value("Goal", Double(ceiling))).foregroundStyle(Color.muted).lineStyle(StrokeStyle(lineWidth: 1.5, dash: [6, 4]))
            .annotation(position: .top, alignment: .trailing, spacing: 2) { Text("\(ceiling) reps").font(.app(.caption2).weight(.medium)).foregroundStyle(Color.muted) }
        ForEach(runs) { run in
            if run.id > 0, let first = run.results.first { RuleMark(x: .value("Date", first.date.addingTimeInterval(-span * 0.012))).foregroundStyle(Color.line).lineStyle(StrokeStyle(lineWidth: 1)).accessibilityHidden(true) }
            ForEach(run.results) { result in
                LineMark(x: .value("Date", result.date), y: .value("Value", measure.value(result)), series: .value("Weight", run.id)).foregroundStyle(Color.brand).lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
            }
        }
        ForEach(results) { result in
            if let low = result.reps.min(), let high = result.reps.max(), high > low {
                BarMark(x: .value("Date", result.date), yStart: .value("Lowest", Double(low)), yEnd: .value("Highest", Double(high)), width: .fixed(6)).foregroundStyle(Color.brand.opacity(0.4)).clipShape(.capsule).accessibilityHidden(true)
            }
            point(result, measure.value(result))
        }
        // The weight below each start, when there is room for it.
        ForEach(labels(span)) { run in
            if let first = run.results.first {
                PointMark(x: .value("Date", first.date), y: .value("Value", domain.lowerBound)).symbolSize(0).accessibilityHidden(true)
                    .annotation(position: dates.upperBound.timeIntervalSince(first.date) < span * 0.16 ? .topLeading : .topTrailing, spacing: 2) { Text(verbatim: WorkoutFormat.kg(run.kg, digits: 2)).font(.app(.caption2).weight(.semibold)).foregroundStyle(Color.inkSoft).fixedSize() }
            }
        }
    }
    private func labels(_ span: Double) -> [Run] {
        guard results.last?.tracking != .bodyweight else { return [] }
        var kept: [Run] = []
        for run in runs.reversed() where kept.last.flatMap(\.results.first).map({ later in run.results.first.map { later.date.timeIntervalSince($0.date) > span * 0.16 } ?? false }) ?? true { kept.append(run) }
        return kept
    }
}

// MARK: The next step

/// The goal for next time with the reason.
struct WorkoutTipCard: View {
    var tip: WorkoutTip
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) { Text("Next time"); Text(verbatim: "·"); Label { Text(tip.step.name) } icon: { Image(systemName: tip.step.icon) }.labelStyle(WorkoutRestLabelStyle()).foregroundStyle(tip.step.tone.ink) }
                .font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.muted)
            Text(verbatim: tip.goalText).font(.app(.title2).bold()).foregroundStyle(Color.ink)
            Text(tip.reason).font(.app(.subheadline)).foregroundStyle(Color.inkSoft).fixedSize(horizontal: false, vertical: true)
            if let next = tip.nextKg, [.addReps, .settle, .restLonger, .pushHarder].contains(tip.step) {
                VStack(alignment: .leading, spacing: 6) {
                    Capsule().fill(Color.brandSoft).frame(height: 8).overlay(alignment: .leading) { GeometryReader { proxy in Capsule().fill(Color.brand).frame(width: max(8, proxy.size.width * tip.progress)) } }
                    HStack { Text("On the way to \(WorkoutFormat.kg(next, digits: 2))"); Spacer(); Text(verbatim: "\(Int((tip.progress * 100).rounded()))%").monospacedDigit() }.font(.app(.footnote)).foregroundStyle(Color.muted)
                }
                .padding(.top, 2)
                .accessibilityElement(children: .combine)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
    }
}

/// The goal above the sets while training. A tap opens the graphs.
struct WorkoutTipRow: View {
    var tip: WorkoutTip
    var action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: tip.step.icon).foregroundStyle(tip.step.tone.ink).padding(.top, 1)
                VStack(alignment: .leading, spacing: 1) {
                    Text("Goal: \(tip.goalText)").font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink)
                    Text(tip.reason).font(.app(.footnote)).foregroundStyle(Color.muted).lineLimit(2)
                }
                Spacer(minLength: 0)
                Image(systemName: "chart.xyaxis.line").font(.app(.subheadline)).foregroundStyle(Color.brand).padding(.top, 1)
            }
            .multilineTextAlignment(.leading)
            .padding(.horizontal, 4).padding(.vertical, 6).frame(minHeight: 44).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityHint("Shows graphs and earlier results")
    }
}

/// One exercise in a list of next steps.
struct WorkoutTipLine: View {
    var name: String
    var tip: WorkoutTip
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Image(systemName: tip.step.icon).foregroundStyle(tip.step.tone.ink).frame(width: 22)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: name).font(.app(.body).weight(.medium)).foregroundStyle(Color.ink)
                Text(verbatim: tip.goalText).font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.inkSoft)
                Text(tip.reason).font(.app(.footnote)).foregroundStyle(Color.muted)
            }
            Spacer(minLength: 0)
        }
        .multilineTextAlignment(.leading)
        .accessibilityElement(children: .combine)
    }
}
