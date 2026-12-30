import Charts
import SwiftUI

/// Where the time went: per day, week, month or year, with the history below it.
struct FocusStatisticsView: View {
    private enum Period: String, CaseIterable {
        case day, week, month, year
        var title: LocalizedStringKey {
            switch self { case .day: "Day"; case .week: "Week"; case .month: "Month"; case .year: "Year" }
        }
        var unit: Calendar.Component {
            switch self { case .day: .day; case .week: .weekOfYear; case .month: .month; case .year: .year }
        }
        /// What one bar stands for.
        var bar: Calendar.Component {
            switch self { case .day: .hour; case .week, .month: .day; case .year: .month }
        }
    }
    private struct Bar: Identifiable { var start: Date; var labelID: String; var seconds: Double; var id: String { "\(start.timeIntervalSince1970)-\(labelID)" } }

    var isSheet = false
    @State private var store = FocusStore.shared
    @State private var period = Period.week
    @State private var anchor = Date.now
    @State private var editing: FocusRecord?
    @State private var shared: SharedFile?
    @State private var selection: Date?
    @Environment(\.dismiss) private var dismiss

    private var calendar: Calendar { var value = Calendar.current; value.locale = AppLanguage.current; return value }
    private var statistics: FocusStatistics { FocusStatistics(calendar: calendar) }
    private var interval: DateInterval { calendar.dateInterval(of: period.unit, for: anchor) ?? DateInterval(start: anchor, duration: 86_400) }

    var body: some View {
        let now = Date.now, records = store.recordsWithRun(at: now), interval = interval
        let total = statistics.seconds(records, in: interval)
        List {
            Group {
                Section {
                    VStack(alignment: .leading, spacing: 16) {
                        Picker("Period", selection: $period.animation(.snappy)) { ForEach(Period.allCases, id: \.self) { Text($0.title).tag($0) } }.pickerStyle(.segmented)
                        header(total, records, interval, now)
                        chart(records, interval)
                    }
                    .padding(.vertical, 6)
                }
                Section {
                    HStack(spacing: 0) {
                        fact("Per day", FocusText.short(total / Double(max(1, days(interval, now)))))
                        Divider()
                        fact("Rounds", "\(store.records.filter { $0.isComplete && $0.end >= interval.start && $0.end < interval.end }.count)")
                        Divider()
                        fact("Streak", loc("\(statistics.streak(records, today: now)) days"))
                    }
                }
                labels(records, interval, total)
                history(interval)
            }
            .listRowBackground(Color.surface)
        }
        .appBackground()
        .navigationTitle("Focus time")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if isSheet { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } } }
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button("Add time", systemImage: "plus") {
                    let end = now, start = end.addingTimeInterval(-Double(store.settings.focusMinutes) * 60)
                    editing = FocusRecord(start: start, end: end, seconds: end.timeIntervalSince(start), source: .manual, labelID: store.label.id)
                }
                Button("Export as CSV", systemImage: "square.and.arrow.up", action: export).disabled(store.records.isEmpty)
            }
        }
        .sheet(item: $editing) { FocusRecordEditor(record: $0) }
        .sheet(item: $shared) { ShareSheet(items: [$0.url]).presentationDetents([.medium, .large]) }
    }

    // MARK: Chart

    private func header(_ total: Double, _ records: [FocusRecord], _ interval: DateInterval, _ now: Date) -> some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: FocusText.duration(total)).font(.largeTitle.bold()).foregroundStyle(Color.ink).contentTransition(.numericText()).minimumScaleFactor(0.6).lineLimit(1)
                Text(verbatim: title(interval)).font(.subheadline).foregroundStyle(Color.muted)
                if let change = change(total, records, interval, now) { Text(change).font(.caption).foregroundStyle(Color.muted) }
            }
            Spacer()
            HStack(spacing: 8) {
                arrow("Previous period", "chevron.left") { move(-1) }
                arrow("Next period", "chevron.right") { move(1) }.disabled(interval.end > now)
            }
        }
    }

    private func arrow(_ title: LocalizedStringKey, _ icon: String, action: @escaping () -> Void) -> some View {
        Button(title, systemImage: icon, action: action).labelStyle(.iconOnly).buttonStyle(.borderless).font(.body.weight(.semibold))
            .frame(width: 44, height: 44).background(Color.surfaceSoft, in: .circle).contentShape(.circle)
    }

    private func chart(_ records: [FocusRecord], _ interval: DateInterval) -> some View {
        let bars = bars(records, interval), inHours = (Dictionary(grouping: bars, by: \.start).values.map { $0.reduce(0) { $0 + $1.seconds } }.max() ?? 0) > 5_400
        let scale = inHours ? 3600.0 : 60.0, goal = Double(store.settings.dailyGoalMinutes) * 60 / scale
        let ids = store.recordsWithRun(at: .now).map(\.labelID).reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
        return Chart {
            ForEach(bars) { bar in
                BarMark(x: .value("Time", bar.start, unit: period.bar), y: .value("Focus", bar.seconds / scale))
                    .foregroundStyle(by: .value("Label", bar.labelID))
                    .cornerRadius(3)
            }
            if period == .week || period == .month {
                RuleMark(y: .value("Daily goal", goal)).lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 4])).foregroundStyle(Color.muted.opacity(0.7))
            }
        }
        .chartForegroundStyleScale(domain: ids, range: ids.map { FocusPalette.color(store.label($0)) })
        .chartLegend(.hidden)
        .chartXScale(domain: interval.start...interval.end)
        .chartXAxis {
            switch period {
            case .day: AxisMarks(values: .stride(by: .hour, count: 6)) { AxisGridLine(); AxisValueLabel(format: .dateTime.hour()) }
            case .week: AxisMarks(values: .stride(by: .day)) { AxisValueLabel(format: .dateTime.weekday(.narrow), centered: true) }
            case .month: AxisMarks(values: .stride(by: .day, count: 7)) { AxisGridLine(); AxisValueLabel(format: .dateTime.day()) }
            case .year: AxisMarks(values: .stride(by: .month)) { AxisValueLabel(format: .dateTime.month(.narrow), centered: true) }
            }
        }
        .chartYAxis {
            AxisMarks(position: .trailing, values: .automatic(desiredCount: 4)) { value in
                AxisGridLine()
                AxisValueLabel { if let number = value.as(Double.self) { Text(inHours ? "\(number.formatted()) h" : "\(Int(number)) m") } }
            }
        }
        .environment(\.locale, AppLanguage.current)
        .frame(height: 190)
        .accessibilityLabel("Focus time per bar")
        .overlay { if bars.isEmpty { Text("No focus time in this period").font(.subheadline).foregroundStyle(Color.muted) } }
    }

    private func bars(_ records: [FocusRecord], _ interval: DateInterval) -> [Bar] {
        var totals: [String: Bar] = [:]
        for record in records where record.end >= interval.start && record.start < interval.end {
            for part in statistics.portions(record, by: period.bar) where interval.contains(part.start) && part.start < interval.end {
                let start = calendar.dateInterval(of: period.bar, for: part.start)?.start ?? part.start
                let empty = Bar(start: start, labelID: part.labelID, seconds: 0)
                totals[empty.id, default: empty].seconds += part.seconds
            }
        }
        return totals.values.sorted { ($0.start, $0.labelID) < ($1.start, $1.labelID) }
    }

    private func title(_ interval: DateInterval) -> String {
        let locale = AppLanguage.current
        switch period {
        case .day: return interval.start.formatted(.dateTime.weekday(.wide).day().month(.wide).locale(locale))
        case .week: return (interval.start..<interval.end.addingTimeInterval(-1)).formatted(.interval.day().month(.abbreviated).locale(locale))
        case .month: return interval.start.formatted(.dateTime.month(.wide).year().locale(locale))
        case .year: return interval.start.formatted(.dateTime.year().locale(locale))
        }
    }

    /// Compared with the same part of the previous period, so an unfinished week is not a loss.
    private func change(_ total: Double, _ records: [FocusRecord], _ interval: DateInterval, _ now: Date) -> String? {
        guard let earlier = calendar.date(byAdding: period.unit, value: -1, to: interval.start), let whole = calendar.dateInterval(of: period.unit, for: earlier) else { return nil }
        let end = interval.contains(now) ? min(whole.end, whole.start.addingTimeInterval(now.timeIntervalSince(interval.start))) : whole.end
        let before = records.filter { $0.end <= end }
        let seconds = statistics.seconds(before, in: whole)
        guard seconds >= 60 || total >= 60 else { return nil }
        let difference = total - seconds
        if abs(difference) < 60 { return loc("Same as the previous period") }
        return difference > 0 ? loc("\(FocusText.duration(difference)) more than the previous period") : loc("\(FocusText.duration(-difference)) less than the previous period")
    }

    private func days(_ interval: DateInterval, _ now: Date) -> Int {
        let first = store.records.first.map { calendar.startOfDay(for: $0.start) } ?? now
        let start = max(interval.start, first), end = min(interval.end, now)
        return end > start ? (calendar.dateComponents([.day], from: calendar.startOfDay(for: start), to: end).day ?? 0) + 1 : 1
    }
    private func move(_ by: Int) { if let date = calendar.date(byAdding: period.unit, value: by, to: anchor) { withAnimation(.snappy) { anchor = date } } }

    // MARK: Sections

    private func fact(_ title: LocalizedStringKey, _ value: String) -> some View {
        VStack(spacing: 3) {
            Text(verbatim: value).font(.headline.monospacedDigit()).foregroundStyle(Color.ink).lineLimit(1).minimumScaleFactor(0.7)
            Text(title).font(.caption).foregroundStyle(Color.muted)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func labels(_ records: [FocusRecord], _ interval: DateInterval, _ total: Double) -> some View {
        let rows = statistics.byLabel(records, in: interval)
        if !rows.isEmpty {
            Section("Labels") {
                ForEach(rows, id: \.labelID) { row in
                    let label = store.label(row.labelID)
                    VStack(spacing: 7) {
                        HStack {
                            Circle().fill(FocusPalette.color(label)).frame(width: 11, height: 11)
                            Text(verbatim: FocusText.name(label)).foregroundStyle(Color.ink)
                            Spacer()
                            Text(verbatim: FocusText.duration(row.seconds)).foregroundStyle(Color.muted).monospacedDigit()
                        }
                        ProgressView(value: total > 0 ? min(1, row.seconds / total) : 0).tint(FocusPalette.color(label)).accessibilityHidden(true)
                    }
                    .padding(.vertical, 2)
                }
            }
        }
    }

    @ViewBuilder private func history(_ interval: DateInterval) -> some View {
        let items = store.records.filter { $0.start >= interval.start && $0.start < interval.end }
        let days = Dictionary(grouping: items) { calendar.startOfDay(for: $0.start) }.sorted { $0.key > $1.key }
        ForEach(days, id: \.key) { day, items in
            Section {
                ForEach(items.sorted { $0.start > $1.start }) { record in
                    Button { editing = record } label: { FocusRecordRow(record: record) }
                        .swipeActions { Button("Delete", systemImage: "trash", role: .destructive) { withAnimation { store.remove(record) } } }
                }
            } header: { Text(verbatim: day.formatted(.dateTime.weekday(.wide).day().month(.wide).locale(AppLanguage.current))) }
        }
    }

    private func export() {
        let url = FileManager.default.temporaryDirectory.appending(path: "\(loc("Focus time")).csv")
        do { try Data(store.csv().utf8).write(to: url); shared = SharedFile(url: url) } catch { Toasts.shared.show(error) }
    }
}

private struct FocusRecordRow: View {
    var record: FocusRecord
    var body: some View {
        let label = FocusStore.shared.label(record.labelID)
        HStack(spacing: 12) {
            Capsule().fill(FocusPalette.color(label)).frame(width: 4, height: 34)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: record.note.isEmpty ? FocusText.name(label) : record.note).foregroundStyle(Color.ink).lineLimit(1)
                Text(verbatim: (record.start..<max(record.end, record.start.addingTimeInterval(1))).formatted(.interval.hour().minute().locale(AppLanguage.current))).font(.caption).foregroundStyle(Color.muted)
            }
            Spacer()
            if record.isComplete { Image(systemName: "checkmark.circle.fill").foregroundStyle(Tone.success.ink).imageScale(.small).accessibilityLabel("Complete round") }
            Text(verbatim: FocusText.duration(record.seconds)).foregroundStyle(Color.inkSoft).monospacedDigit()
        }
        .contentShape(.rect)
    }
}

/// Adds time afterwards, or corrects a record.
struct FocusRecordEditor: View {
    @State var record: FocusRecord
    @State private var minutes = 0
    @State private var confirmsDelete = false
    @Environment(\.dismiss) private var dismiss
    private let store = FocusStore.shared
    private var isNew: Bool { !store.records.contains { $0.id == record.id } }
    /// Whole minutes between start and end; pauses can make the focus time shorter, never longer.
    private var room: Int { max(1, Int((record.end.timeIntervalSince(record.start) / 60).rounded())) }

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    Section {
                        Picker("Label", selection: $record.labelID) {
                            ForEach(store.labels) { Text(verbatim: FocusText.name($0)).tag($0.id) }
                            if !store.labels.contains(where: { $0.id == record.labelID }) { Text(verbatim: FocusText.name(store.label(record.labelID))).tag(record.labelID) }
                        }
                        TextField("Note", text: $record.note, axis: .vertical).lineLimit(1...4)
                    }
                    Section {
                        DatePicker("Start", selection: $record.start, in: ...Date.now)
                        DatePicker("End", selection: $record.end, in: record.start...max(record.start, .now))
                        Stepper(value: $minutes, in: 1...room) { LabeledContent("Focus time") { Text(verbatim: FocusText.duration(Double(minutes) * 60)).monospacedDigit() } }
                    } footer: { Text("Lower the focus time if you took a break in between.") }
                    if !isNew { Section { Button("Delete", role: .destructive) { confirmsDelete = true } } }
                }
                .listRowBackground(Color.surface)
            }
            .appBackground()
            .navigationTitle(isNew ? "Add time" : "Edit time")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Save", action: save).disabled(record.end <= record.start) }
            }
            .onAppear { minutes = min(room, max(1, Int((record.seconds / 60).rounded()))) }
            .onChange(of: record.start) { old, new in
                // Moving the start keeps the length.
                record.end = min(.now, max(new.addingTimeInterval(60), record.end.addingTimeInterval(new.timeIntervalSince(old))))
                minutes = min(minutes, room)
            }
            .onChange(of: record.end) { old, new in
                let before = max(1, Int((old.timeIntervalSince(record.start) / 60).rounded()))
                minutes = minutes == before ? room : min(minutes, room)
            }
            .alert("Delete this focus time?", isPresented: $confirmsDelete) {
                Button("Delete", role: .destructive) { store.remove(record); dismiss() }
                Button("Cancel", role: .cancel) {}
            }
        }
    }

    private func save() {
        if minutes != Int((record.seconds / 60).rounded()) || isNew { record.seconds = Double(minutes) * 60 }
        record.seconds = min(record.seconds, record.end.timeIntervalSince(record.start))
        record.note = record.note.trimmed
        store.put(record)
        dismiss()
    }
}
