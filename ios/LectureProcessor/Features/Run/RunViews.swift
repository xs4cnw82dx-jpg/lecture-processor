import Charts
import PhotosUI
import SwiftUI

/// Running on the Training tab: the race, this week and the way to everything else.
struct RunHomeCard: View {
    private var store: RunStore { .shared }
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle("Running")
            NavigationLink(value: Route.runs) {
                HStack(spacing: 14) {
                    Image(systemName: "figure.run").font(.app(.title3)).foregroundStyle(Color.brand).frame(width: 28)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(title).font(.app(.body).weight(.medium)).foregroundStyle(Color.ink)
                        Text(detail).font(.app(.footnote)).foregroundStyle(Color.muted).lineLimit(2)
                    }
                    Spacer(minLength: 0)
                    RowChevron()
                }
                .multilineTextAlignment(.leading)
                .padding(.horizontal, 16).padding(.vertical, 12).frame(minHeight: 64).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .card(padding: 0)
        }
    }
    private var title: String {
        if store.runs.isEmpty { return loc("Add your first run") }
        return loc("\(RunFormat.km(RunCoach.weeks(store.runs, count: 1).first?.km ?? 0, digits: 1)) this week")
    }
    private var detail: String {
        if let next = store.next() { return loc("Next: \(PlannerText.day(next.day)), \(next.title)") }
        if let race = store.races.first { return race.countdown() }
        guard let run = store.runs.first else { return loc("From a screenshot of Huawei Health or Strava") }
        return loc("Last: \(RunFormat.km(run.km)) at \(RunFormat.pace(run.pace))/km, \(RunFormat.day(run.date))")
    }
}

/// Runs are in a file on each device. Without a word about that, a Mac would seem to miss the last ones.
struct RunCopyNotice: View {
    var body: some View {
        if Platform.isMac { Banner("Runs and the running plan are kept on each device. What you log or change on your iPhone does not appear here by itself.", tone: .neutral, icon: "iphone") }
    }
}

struct RunsView: View {
    @State private var showsAdd = false
    @State private var exported: SharedFile?
    @State private var race: RunRaceDraft?
    @State private var asksHeartRate = false
    @State private var heartRate = ""
    @State private var measure = RunMeasure.pace
    @State private var showsAll = false
    @Environment(Router.self) private var router
    private var store: RunStore { .shared }

    var body: some View {
        let runs = store.runs
        Screen(spacing: 24, maxWidth: Platform.isMac ? Metrics.wideWidth : Metrics.readableWidth) {
            if let waiting = AssistantDesk.shared.current { AssistantWaitingCard(waiting: waiting) { router.openAssistant(from: .training) } }
            if Platform.isMac {
                Columns {
                    history(runs).column()
                    Group { ahead; if store.races.isEmpty { raceLink }; RunCopyNotice() }.column()
                }
            } else {
                ahead
                history(runs)
                if store.races.isEmpty { raceLink }
            }
        }
        .navigationTitle("Running")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { Button("Add run", systemImage: "plus") { showsAdd = true }.tint(.ink) }
            ToolbarItem(placement: .topBarTrailing) {
                Menu("More", systemImage: "ellipsis") {
                    Button("Ask for advice", systemImage: "sparkles") { ask() }
                    Button("Add race", systemImage: "flag.checkered") { race = RunRaceDraft() }
                    if !runs.isEmpty { Button("Export runs as CSV", systemImage: "square.and.arrow.up", action: export) }
                    Button { heartRate = store.maxHeartRate.map(String.init) ?? ""; asksHeartRate = true } label: { Label("Maximum heart rate", systemImage: "heart"); if let rate = store.maxHeartRate { Text(verbatim: "\(rate)") } }
                }.tint(.ink)
            }
        }
        .sheet(isPresented: $showsAdd) { RunAddSheet() }
        .sheet(item: $exported) { ShareSheet(items: [$0.url]).presentationDetents([.medium, .large]) }
        .sheet(item: $race) { RunRaceEditor(draft: $0) }
        .alert("Maximum heart rate", isPresented: $asksHeartRate) {
            TextField("For example 195", text: $heartRate).keyboardType(.numberPad)
            Button("Save") { store.maxHeartRate = Int(heartRate).flatMap { (140...230).contains($0) ? $0 : nil } }
            Button("Cancel", role: .cancel) {}
        } message: { Text("Strava shows it under Heart Rate Zones. The app uses it to see how easy your runs are.") }
    }

    @ViewBuilder private var ahead: some View {
        // The race of the plan is the big one. One on the way stands above it when it comes first.
        ForEach(store.races.prefix(2)) { raceCard($0) }
        RunNextCard()
    }
    @ViewBuilder private func history(_ runs: [RunLog]) -> some View {
        if runs.isEmpty {
            EmptyState("No runs yet", message: "Choose screenshots of a run, and Claude or ChatGPT reads the distance, pace and heart rate.", icon: "figure.run") { Button("Add run", systemImage: "plus") { showsAdd = true }.buttonStyle(.primaryCompact) }
        } else {
            week(runs)
            if runs.count > 1 { trend(runs) }
            list(runs)
        }
    }
    private var raceLink: some View {
        Button { race = RunRaceDraft() } label: {
            HStack(spacing: 12) {
                Image(systemName: "flag.checkered").font(.app(.title3)).foregroundStyle(Color.brand).frame(width: 28)
                VStack(alignment: .leading, spacing: 2) { Text("Train for a race").font(.app(.body).weight(.medium)).foregroundStyle(Color.ink); Text("With a date and a goal time, your plan works towards that day").font(.app(.footnote)).foregroundStyle(Color.muted) }
                Spacer(minLength: 0)
                RowChevron()
            }
            .multilineTextAlignment(.leading).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .card()
    }

    private func export() {
        do { exported = SharedFile(url: try store.spreadsheet().file(named: loc("Runs"))) } catch { Toasts.shared.show(error) }
    }

    private func ask() {
        if let job = AssistantJob.all(training: true).first(where: { $0.id == "training" }) { AssistantDesk.shared.start(job, router: router) }
    }

    // MARK: Race

    private func raceCard(_ item: RunRace) -> some View {
        Button { race = RunRaceDraft(item) } label: {
            VStack(alignment: .leading, spacing: 12) {
                HStack(alignment: .firstTextBaseline) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(item.name).font(.app(.title3).bold()).foregroundStyle(Color.ink)
                        Text(verbatim: [RunFormat.day(item.date), RunFormat.km(item.km)].joined(separator: " · ")).font(.app(.subheadline)).foregroundStyle(Color.muted)
                    }
                    Spacer()
                    let days = item.daysLeft()
                    if days == 0 { Text("Today").font(.app(.title3).bold()).foregroundStyle(Color.brand) } else {
                        VStack(alignment: .trailing, spacing: 0) { Text(verbatim: "\(days)").font(.app(.title).bold()).foregroundStyle(Color.brand); Text(days == 1 ? "day" : "days").font(.app(.caption)).foregroundStyle(Color.muted) }
                    }
                }
                if let goal = item.goalSeconds { fact("Goal", "\(Format.duration(Double(goal))) · \(RunFormat.pace(Double(goal) / item.km))/km") }
                if let guess = RunCoach.prediction(item.km, from: store.runs) {
                    fact("From your runs", loc("\(Format.duration(Double(guess.seconds))) or faster"))
                    Text("Calculated from \(RunFormat.km(guess.run.km)) on \(RunFormat.day(guess.run.date)). An easy run gives a careful estimate.").font(.app(.footnote)).foregroundStyle(Color.muted)
                }
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .card()
    }
    private func fact(_ title: LocalizedStringKey, _ value: String) -> some View {
        HStack { Text(title).foregroundStyle(Color.muted); Spacer(); Text(verbatim: value).fontWeight(.semibold).foregroundStyle(Color.ink).monospacedDigit() }.font(.app(.subheadline))
    }

    // MARK: Weeks

    private func week(_ runs: [RunLog]) -> some View {
        let weeks = RunCoach.weeks(runs), current = weeks.last?.km ?? 0
        return VStack(alignment: .leading, spacing: 10) {
            SectionTitle("Distance per week")
            VStack(alignment: .leading, spacing: 14) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: RunFormat.km(current, digits: 1)).font(.app(.title2).bold()).foregroundStyle(Color.ink)
                    Text("This week").font(.app(.subheadline)).foregroundStyle(Color.muted)
                }
                Chart(weeks) { week in
                    BarMark(x: .value("Week", week.monday, unit: .weekOfYear), y: .value("Distance", week.km), width: .ratio(0.6)).foregroundStyle(week.id == weeks.last?.id ? Color.brand : Color.brand.opacity(0.4)).cornerRadius(4)
                        .accessibilityValue(RunFormat.km(week.km, digits: 1))
                }
                .chartYScale(domain: 0...max(10, (weeks.map(\.km).max() ?? 0) * 1.1))
                .chartYAxis { AxisMarks(values: .automatic(desiredCount: 3)) { AxisGridLine().foregroundStyle(Color.line); AxisValueLabel().foregroundStyle(Color.muted) } }
                .chartXAxis { AxisMarks(values: .stride(by: .weekOfYear, count: 3)) { AxisValueLabel(format: .dateTime.day().month(.abbreviated).locale(AppLanguage.current)).foregroundStyle(Color.muted) } }
                .frame(height: 150)
                if let load = RunCoach.load(runs) {
                    let isMuch = load.recent > load.usual * 1.3
                    note(isMuch ? "exclamationmark.triangle" : "checkmark", isMuch ? Tone.warning.ink : Tone.success.ink, isMuch ? loc("Last 7 days \(RunFormat.km(load.recent, digits: 0)), usually \(RunFormat.km(load.usual, digits: 0)). That is a quick increase; plan easy days.") : loc("Last 7 days \(RunFormat.km(load.recent, digits: 0)), usually \(RunFormat.km(load.usual, digits: 0))."))
                }
                if let easy = RunCoach.easyShare(runs, maxHeartRate: store.maxHeartRate) {
                    note("gauge.with.needle", easy >= 0.75 ? Tone.success.ink : Tone.warning.ink, loc("\(Int((easy * 100).rounded()))% of your time in 4 weeks was easy, below \(Int((Double(store.maxHeartRate ?? 0) * 0.8).rounded())) beats."))
                }
            }
            .card()
        }
    }
    private func note(_ icon: String, _ color: Color, _ text: String) -> some View {
        Label { Text(verbatim: text).foregroundStyle(Color.inkSoft) } icon: { Image(systemName: icon).foregroundStyle(color) }.font(.app(.subheadline))
    }

    // MARK: Trend

    private func trend(_ runs: [RunLog]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle("Progress")
            VStack(alignment: .leading, spacing: 14) {
                Picker("Graph", selection: $measure) { ForEach(RunMeasure.allCases) { Text($0.name).tag($0) } }.pickerStyle(.segmented).labelsHidden()
                RunTrendChart(runs: Array(runs.prefix(30).reversed()), measure: measure).id(measure)
                Text(measure.note).font(.app(.footnote)).foregroundStyle(Color.muted)
            }
            .card()
        }
    }

    // MARK: List

    private func list(_ runs: [RunLog]) -> some View {
        let shown = showsAll ? runs : Array(runs.prefix(8))
        return VStack(alignment: .leading, spacing: 10) {
            SectionTitle("Runs")
            VStack(spacing: 0) {
                ForEach(shown) { run in
                    NavigationLink(value: Route.training(.run(run.id))) {
                        HStack(spacing: 12) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: "\(RunFormat.km(run.km)) · \(run.kind.name)").font(.app(.body).weight(.medium)).foregroundStyle(Color.ink)
                                Text(verbatim: RunFormat.day(run.date) + (run.isMeasured ? "" : " · " + loc("As planned").lowercasedFirst)).font(.app(.footnote)).foregroundStyle(Color.muted)
                            }
                            Spacer(minLength: 0)
                            VStack(alignment: .trailing, spacing: 2) {
                                Text(verbatim: "\(RunFormat.pace(run.pace))/km").font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink)
                                if let rate = run.heartRate { Label { Text(verbatim: "\(rate)") } icon: { Image(systemName: "heart.fill") }.labelStyle(WorkoutRestLabelStyle()).font(.app(.footnote)).foregroundStyle(Color.muted).accessibilityLabel("Average heart rate \(rate)") }
                            }
                            .monospacedDigit()
                            RowChevron()
                        }
                        .padding(.horizontal, 16).padding(.vertical, Platform.isMac ? 8 : 11).contentShape(.rect).lightsUp()
                    }
                    .buttonStyle(.plain)
                    if run.id != shown.last?.id || runs.count > 8 { Divider().padding(.leading, 16) }
                }
                if runs.count > 8 { Button(showsAll ? "Show less" : "Show all \(runs.count)") { showsAll.toggle() }.font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.brand).buttonStyle(AreaButtonStyle(width: 44, height: 48, isWide: true)) }
            }
            .card(padding: 0)
        }
    }
}

enum RunMeasure: String, CaseIterable, Identifiable {
    case pace, heartRate, efficiency
    var id: String { rawValue }
    var name: LocalizedStringKey { switch self { case .pace: "Pace"; case .heartRate: "Heart rate"; case .efficiency: "Endurance" } }
    var note: LocalizedStringKey {
        switch self {
        case .pace: "Average pace of each run. Higher is faster."
        case .heartRate: "Average heart rate of each run."
        case .efficiency: "Metres for each heartbeat. When this goes up, you run faster at the same heart rate."
        }
    }
    func value(_ run: RunLog) -> Double? {
        switch self {
        case .pace: run.isMeasured ? run.pace : nil
        case .heartRate: run.heartRate.map(Double.init)
        case .efficiency: RunCoach.efficiency(run)
        }
    }
    func text(_ value: Double) -> String {
        switch self {
        case .pace: RunFormat.pace(value) + "/km"
        case .heartRate: "\(Int(value.rounded()))"
        case .efficiency: "\(value.formatted(.number.precision(.fractionLength(2)).locale(AppLanguage.current))) m"
        }
    }
}

/// One measure of the last runs, oldest first.
struct RunTrendChart: View {
    var runs: [RunLog]
    var measure: RunMeasure
    @State private var selected: Date?

    var body: some View {
        let points = runs.compactMap { run in measure.value(run).map { (run: run, value: $0) } }
        if let last = points.last {
            let shown = selected.flatMap { date in points.min { abs($0.run.date.timeIntervalSince(date)) < abs($1.run.date.timeIntervalSince(date)) } } ?? last
            // Pace is drawn upside down: fast on top.
            let sign = measure == .pace ? -1.0 : 1, values = points.map { $0.value * sign }, low = values.min() ?? 0, high = values.max() ?? 1, margin = max((high - low) * 0.25, abs(high) * 0.02)
            VStack(alignment: .leading, spacing: 12) {
                HStack(alignment: .firstTextBaseline) {
                    Text(verbatim: measure.text(shown.value)).font(.app(.title3).bold()).foregroundStyle(Color.ink)
                    Spacer()
                    Text(verbatim: "\(RunFormat.km(shown.run.km, digits: 1)), \(RunFormat.day(shown.run.date))").font(.app(.footnote)).foregroundStyle(Color.muted)
                }
                if points.count > 1 {
                    Chart {
                        ForEach(points, id: \.run.id) { LineMark(x: .value("Date", $0.run.date), y: .value("Value", $0.value * sign)).foregroundStyle(Color.brand).lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round)) }
                        ForEach(points, id: \.run.id) { point in
                            PointMark(x: .value("Date", point.run.date), y: .value("Value", point.value * sign)).foregroundStyle(Color.surface).symbolSize(points.count > 15 ? 70 : 130).accessibilityHidden(true)
                            PointMark(x: .value("Date", point.run.date), y: .value("Value", point.value * sign)).foregroundStyle(Color.brand).symbolSize(points.count > 15 ? 30 : 60)
                                .accessibilityLabel(RunFormat.day(point.run.date)).accessibilityValue(measure.text(point.value))
                        }
                        if selected != nil { RuleMark(x: .value("Date", shown.run.date)).foregroundStyle(Color.muted.opacity(0.6)).lineStyle(StrokeStyle(lineWidth: 1)) }
                    }
                    .chartXSelection(value: $selected)
                    .chartYScale(domain: (low - margin)...(high + margin))
                    .chartYAxis { AxisMarks(values: .automatic(desiredCount: 4)) { mark in AxisGridLine().foregroundStyle(Color.line); AxisValueLabel { if let value = mark.as(Double.self) { Text(verbatim: measure == .pace ? RunFormat.pace(-value) : value.formatted(.number.precision(.fractionLength(0...2)).locale(AppLanguage.current))).foregroundStyle(Color.muted) } } } }
                    .chartXAxis { AxisMarks(values: .automatic(desiredCount: 4)) { AxisValueLabel(format: .dateTime.day().month(.abbreviated).locale(AppLanguage.current)).foregroundStyle(Color.muted) } }
                    .frame(height: 170)
                    .sensoryFeedback(.selection, trigger: selected == nil ? nil : shown.run.id)
                }
            }
        } else { Text("No heart rate in these runs.").font(.app(.subheadline)).foregroundStyle(Color.muted) }
    }
}

// MARK: One run

struct RunDetailView: View {
    var runID: String
    @State private var isEditing = false
    @Environment(\.dismiss) private var dismiss
    @Environment(Router.self) private var router
    private var store: RunStore { .shared }

    var body: some View {
        if let run = store.run(runID) {
            Screen(spacing: 24) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: RunFormat.km(run.km)).font(.app(.largeTitle).bold()).foregroundStyle(Color.ink)
                    Text(verbatim: "\(run.kind.name) · \(run.date.formatted(.dateTime.weekday(.wide).day().month(.wide).hour().minute().locale(AppLanguage.current)))").font(.app(.subheadline)).foregroundStyle(Color.muted)
                }
                if !run.isMeasured { Banner("These are the numbers of your plan. Screenshots of this run replace them.", tone: .neutral, icon: "calendar.badge.checkmark") }
                WorkoutFacts(facts: [("Time", Format.duration(Double(run.seconds))), ("Pace", RunFormat.pace(run.pace)), ("Heart rate", run.heartRate.map(String.init) ?? "–")])
                let insights = RunCoach.insights(run, among: store.runs, maxHeartRate: store.maxHeartRate)
                if !insights.isEmpty {
                    VStack(alignment: .leading, spacing: 14) {
                        ForEach(insights) { item in Label { Text(verbatim: item.text).foregroundStyle(Color.ink) } icon: { Image(systemName: item.icon).foregroundStyle(item.isGood == true ? Tone.success.ink : item.isGood == false ? Tone.warning.ink : Color.brand) }.font(.app(.subheadline)) }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .card()
                }
                if !run.splits.isEmpty { VStack(alignment: .leading, spacing: 10) { SectionTitle("Splits"); RunSplitTable(splits: run.splits)
                    // Larger than this would leave no room for the bars.
                    .dynamicTypeSize(...DynamicTypeSize.accessibility1).card() } }
                details(run)
                if !run.notes.trimmed.isEmpty { VStack(alignment: .leading, spacing: 10) { SectionTitle("Notes"); Text(run.notes).foregroundStyle(Color.inkSoft).frame(maxWidth: .infinity, alignment: .leading).card() } }
                Button("Ask what this means", systemImage: "sparkles") { ask(run) }.buttonStyle(.secondary)
            }
            .navigationTitle("Run")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu("More", systemImage: "ellipsis") {
                        Button("Edit", systemImage: "pencil") { isEditing = true }
                        Button("Delete", systemImage: "trash", role: .destructive) { delete(run) }
                    }.tint(.ink)
                }
            }
            .sheet(isPresented: $isEditing) { RunEditor(run) }
        }
    }

    private func delete(_ run: RunLog) {
        dismiss()
        store.delete(run)
        Toasts.shared.show(loc("Run deleted"), action: ("Undo", { RunStore.shared.save(run) }))
    }
    private func ask(_ run: RunLog) {
        let prompt = loc("Look at my run of \(RunFormat.day(run.date)) (run_id \(run.id)). What stands out compared with my earlier runs, and what does it mean for my next runs and strength training? Keep it to at most six short sentences.")
        AssistantDesk.shared.start(.init(id: "run", title: loc("What does this run mean?"), detail: RunFormat.day(run.date), icon: "figure.run", tone: .success, prompt: prompt, isTraining: true, handoff: [.running, .training]), router: router)
    }

    @ViewBuilder private func details(_ run: RunLog) -> some View {
        let rows: [(LocalizedStringKey, String)] = [
            ("Highest heart rate", run.maxHeartRate.map(String.init)), ("Steps per minute", run.cadence.map(String.init)), ("Climb", run.ascent.map { "\($0) m" }),
            ("Calories", run.calories.map { "\($0) kcal" }), ("VO2max", run.vo2max.map(String.init)), ("Recovery time", run.recoveryHours.map { loc("\($0) hours") }),
        ].compactMap { row in row.1.map { (row.0, $0) } }
        if !rows.isEmpty {
            VStack(spacing: 0) {
                ForEach(rows.indices, id: \.self) { index in
                    HStack { Text(rows[index].0).foregroundStyle(Color.muted); Spacer(); Text(verbatim: rows[index].1).foregroundStyle(Color.ink).monospacedDigit() }.padding(.vertical, 12)
                    if index < rows.count - 1 { Divider() }
                }
            }
            .padding(.horizontal, 16)
            .card(padding: 0)
        }
    }
}

/// Pace of each kilometre as a bar, longer is faster, with the heart rate next to it.
struct RunSplitTable: View {
    var splits: [RunSplit]
    /// The columns grow with the text.
    @ScaledMetric(relativeTo: .subheadline) private var scale = 1.0
    var body: some View {
        let paces = splits.map(\.pace), fastest = paces.min() ?? 1, slowest = paces.max() ?? 1, hasRate = splits.contains { $0.heartRate != nil }
        VStack(spacing: 7) {
            HStack(spacing: 10) {
                Text("Km").frame(width: 34 * scale, alignment: .leading)
                Text("Pace").frame(width: 48 * scale, alignment: .leading)
                Spacer()
                if hasRate { Text("Heart rate") }
            }
            .font(.app(.caption).weight(.medium)).foregroundStyle(Color.muted).accessibilityHidden(true)
            ForEach(splits.indices, id: \.self) { index in
                let split = splits[index], isPart = split.km < 0.95
                // From 45% for the slowest to the full width for the fastest, so differences stay visible.
                let part = slowest > fastest ? 1 - 0.55 * (split.pace - fastest) / (slowest - fastest) : 1
                HStack(spacing: 10) {
                    Text(verbatim: isPart ? split.km.formatted(.number.precision(.fractionLength(1...2)).locale(AppLanguage.current)) : "\(index + 1)").foregroundStyle(Color.muted).frame(width: 34 * scale, alignment: .leading)
                    Text(verbatim: RunFormat.pace(split.pace)).fontWeight(.medium).foregroundStyle(Color.ink).frame(width: 48 * scale, alignment: .leading)
                    GeometryReader { proxy in RoundedRectangle(cornerRadius: 4).fill(split.pace == fastest ? Color.brand : Color.brand.opacity(0.5)).frame(width: proxy.size.width * part) }.frame(height: 14)
                    if hasRate { Text(verbatim: split.heartRate.map(String.init) ?? "–").foregroundStyle(Color.ink).frame(width: 38 * scale, alignment: .trailing) }
                }
                .font(.app(.subheadline).monospacedDigit())
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(isPart ? loc("Last \(RunFormat.km(split.km))") : loc("Kilometre \(index + 1)"))
                .accessibilityValue([RunFormat.pace(split.pace), split.heartRate.map { loc("heart rate \($0)") } ?? ""].filter { !$0.isEmpty }.joined(separator: ", "))
            }
        }
    }
}
