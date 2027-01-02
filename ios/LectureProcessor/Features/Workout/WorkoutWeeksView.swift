import Charts
import SwiftUI

/// Training for each calendar week. It counts every workout by the day it was done, next to what the plan asks.
struct WorkoutWeeksSection: View {
    enum Measure: String, CaseIterable, Identifiable {
        case sets, volume, time, workouts
        var id: Self { self }
        var name: LocalizedStringKey { switch self { case .sets: "Sets"; case .volume: "Volume"; case .time: "Time"; case .workouts: "Workouts" } }
    }
    var weeks: [WorkoutWeekTotal]
    /// Share of the planned workouts that was done, once the plan runs.
    var adherence: Double?
    @State private var measure = Measure.sets
    @State private var chosen: Date?
    /// Only the sets of one muscle group.
    @State private var group: String?
    @State private var position = ScrollPosition()
    @State private var width = 0.0
    private static let column = 34.0

    private var current: Date { WorkoutMath.monday(.now) }

    private func done(_ week: WorkoutWeekTotal) -> Double {
        switch measure {
        case .sets: Double(group.map { week.muscles[$0] ?? 0 } ?? week.sets)
        case .volume: week.volume
        case .time: Double(week.seconds) / 60
        case .workouts: Double(week.workouts)
        }
    }
    private func planned(_ week: WorkoutWeekTotal) -> Double {
        switch measure {
        case .sets: Double(group.map { week.plannedMuscles[$0] ?? 0 } ?? week.planned)
        case .workouts: Double(week.plannedWorkouts)
        default: 0
        }
    }

    var body: some View {
        // The plan has no volume or time, so for those the weeks to come are empty.
        let shown = measure == .sets || measure == .workouts ? weeks : weeks.filter { $0.monday <= current }
        if let week = shown.first(where: { $0.monday == chosen }) ?? shown.last(where: { $0.monday <= current }) ?? shown.first {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle("Per week")
                VStack(alignment: .leading, spacing: 16) {
                    Picker("Graph", selection: $measure) { ForEach(Measure.allCases) { Text($0.name).tag($0) } }.pickerStyle(.segmented).labelsHidden()
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: headline(week)).font(.app(.title2).bold().monospacedDigit()).foregroundStyle(Color.ink)
                        Text(verbatim: [name(week), measure == .sets ? group : nil].compactMap { $0 }.joined(separator: " · ")).font(.app(.subheadline)).foregroundStyle(Color.muted)
                    }
                    .accessibilityElement(children: .combine)
                    if shown.count > 9 {
                        ScrollView(.horizontal) { chart(shown, week).frame(width: max(width, Double(shown.count) * Self.column)) }.scrollIndicators(.hidden).scrollBounceBehavior(.basedOnSize, axes: .horizontal).scrollPosition($position)
                            .onGeometryChange(for: CGFloat.self, of: \.size.width) { width = $0 }
                            .onAppear { position = ScrollPosition(x: max(0, Double(shown.firstIndex { $0.monday >= current } ?? 0) * Self.column - 190)) }
                    } else { chart(shown, week) }
                    if measure == .sets { muscles(week) }
                    if measure == .workouts, let adherence { Text("You did \(WorkoutFormat.number(adherence, digits: 0))% of the planned workouts so far.").font(.app(.footnote)).foregroundStyle(Color.muted) }
                }
                .card()
            }
            .sensoryFeedback(.selection, trigger: chosen)
        }
    }

    private func headline(_ week: WorkoutWeekTotal) -> String {
        let value = done(week), target = planned(week)
        return switch measure {
        case .sets: target > 0 ? loc("\(Int(value)) of \(Int(target)) sets") : loc("\(Int(value)) sets")
        case .volume: value >= 10_000 ? "\(WorkoutFormat.number(value / 1000)) t" : WorkoutFormat.kg(value, digits: 0)
        case .time: WorkoutFormat.hours(week.seconds)
        case .workouts: target > 0 ? loc("\(Int(value)) of \(Int(target)) workouts") : loc("\(Int(value)) workouts")
        }
    }
    /// "This week · 28 Dec – 3 Jan"
    private func name(_ week: WorkoutWeekTotal) -> String {
        let style = Date.FormatStyle.dateTime.day().month(.abbreviated).locale(AppLanguage.current), end = Calendar.current.date(byAdding: .day, value: 6, to: week.monday) ?? week.monday
        let dates = "\(week.monday.formatted(style)) – \(end.formatted(style))"
        return week.monday == current ? loc("This week") + " · " + dates : dates
    }

    private func chart(_ weeks: [WorkoutWeekTotal], _ selected: WorkoutWeekTotal) -> some View {
        Chart(weeks) { week in
            let isSelected = week.monday == selected.monday, key = Format.dayKey(week.monday)
            BarMark(x: .value("Week", key), y: .value("Planned", max(planned(week), done(week))), width: .ratio(0.62), stacking: .unstacked).foregroundStyle(Color.surfaceSoft).cornerRadius(6)
            BarMark(x: .value("Week", key), y: .value("Done", done(week)), width: .ratio(0.62), stacking: .unstacked).foregroundStyle(isSelected ? Color.brand : Color.brand.opacity(0.4)).cornerRadius(6)
                .accessibilityLabel(Text(verbatim: name(week)))
                .accessibilityValue(Text(verbatim: headline(week)))
        }
        .chartYAxis(.hidden)
        .chartXAxis {
            AxisMarks { mark in
                if let key = mark.as(String.self), let date = Format.day(key) {
                    // The day of the month under each Monday, with the month where a new one begins.
                    let day = Calendar.current.component(.day, from: date), isFirst = day <= 7 || key == weeks.first.map { Format.dayKey($0.monday) }
                    AxisValueLabel {
                        VStack(spacing: 0) {
                            Text(verbatim: "\(day)").font(.app(.caption).weight(date == selected.monday ? .bold : .regular).monospacedDigit())
                            Text(verbatim: isFirst ? date.formatted(.dateTime.month(.abbreviated).locale(AppLanguage.current)) : " ").font(.app(.caption2))
                        }
                        .foregroundStyle(date == selected.monday ? Color.brand : Color.muted)
                        .fixedSize()
                    }
                }
            }
        }
        // A tap, because a drag scrolls through a long plan.
        .chartGesture { proxy in SpatialTapGesture().onEnded { if let key = proxy.value(atX: $0.location.x, as: String.self), let date = Format.day(key) { chosen = date } } }
        .frame(height: 150)
    }

    // MARK: Muscle groups

    @ViewBuilder private func muscles(_ week: WorkoutWeekTotal) -> some View {
        let names = Set(week.muscles.keys).union(week.plannedMuscles.keys).sorted(), most = max(week.muscles.values.max() ?? 1, 1)
        if !names.isEmpty {
            VStack(spacing: 2) {
                ForEach(names, id: \.self) { name in
                    let done = week.muscles[name] ?? 0, planned = week.plannedMuscles[name] ?? 0
                    Button { group = group == name ? nil : name } label: { row(name, done, planned, share: Double(done) / Double(planned > 0 ? planned : most)) }.buttonStyle(WorkoutPressStyle())
                        .accessibilityAddTraits(group == name ? .isSelected : [])
                }
            }
            Text(group == nil ? "Tap a muscle group to see only its sets in the graph." : "The graph shows only this muscle group. Tap it again for everything.").font(.app(.footnote)).foregroundStyle(Color.muted)
        } else { Text("No workouts in this week.").font(.app(.footnote)).foregroundStyle(Color.muted) }
    }

    private func row(_ name: String, _ done: Int, _ planned: Int, share: Double) -> some View {
        HStack(spacing: 12) {
            Text(verbatim: name).fontWeight(group == name ? .semibold : .regular).foregroundStyle(group == name ? Color.brand : Color.inkSoft).lineLimit(1).minimumScaleFactor(0.8).frame(width: 118, alignment: .leading)
            GeometryReader { proxy in
                Capsule().fill(Color.surfaceSoft).overlay(alignment: .leading) {
                    Capsule().fill(planned > 0 && done >= planned ? Tone.success.ink : Color.brand).frame(width: done > 0 ? max(8, proxy.size.width * min(1, share)) : 0)
                }
            }
            .frame(height: 8)
            Text(verbatim: planned > 0 ? "\(done)/\(planned)" : "\(done)").foregroundStyle(Color.muted).monospacedDigit().frame(minWidth: 44, alignment: .trailing)
        }
        .font(.app(.subheadline))
        .frame(minHeight: 32)
        .contentShape(.rect)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(planned > 0 ? "\(name): \(done) of \(planned) sets" : "\(name): \(done) sets")
    }
}
