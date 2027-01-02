import Charts
import SwiftUI

struct AdminMetricsView: View {
    var model: AdminModel
    var body: some View {
        AdminActivityScreen(title: "Metrics", model: model) { overview in
            let metrics = overview.metrics
            let jobs = metrics.job_count.int
            group("Users and sales", [
                ("Users", AdminFormat.integer(metrics.total_users)), ("New users", AdminFormat.integer(metrics.new_users)),
                ("Revenue", AdminFormat.euros(cents: metrics.total_revenue_cents)), ("Purchases", AdminFormat.integer(metrics.purchase_count)),
            ])
            group("Processing", [
                ("Jobs", AdminFormat.integer(metrics.job_count)), ("Succeeded", AdminFormat.integer(metrics.success_jobs)), ("Failed", AdminFormat.integer(metrics.failed_jobs)),
                ("Success rate", jobs > 0 ? AdminFormat.percent(metrics.success_jobs.double / Double(jobs) * 100) : "–"),
                ("Refunded", AdminFormat.integer(metrics.refunded_jobs)), ("Average duration", AdminFormat.seconds(metrics.avg_duration_seconds)),
                ("Processed since the start", AdminFormat.integer(metrics.total_processed)),
            ])
            group("Traffic", [("Analytics events", AdminFormat.integer(metrics.analytics_event_count)), ("Requests over a rate limit", AdminFormat.integer(metrics.rate_limit_429_total))])
        }
    }

    private func group(_ title: LocalizedStringKey, _ rows: [(LocalizedStringKey, String)]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle(title)
            AdminRows(count: rows.count) { index in
                HStack { Text(rows[index].0).foregroundStyle(Color.inkSoft); Spacer(); Text(verbatim: rows[index].1).font(.app(.body).weight(.semibold).monospacedDigit()).foregroundStyle(Color.ink) }
            }
        }
    }
}

struct AdminTrendsView: View {
    enum Outcome: String, CaseIterable { case total, complete, error }
    var model: AdminModel
    @State private var outcome = Outcome.total
    /// Charts use the position of a period as text, because labels can repeat within 24 hours.
    @State private var successKey: String?
    @State private var revenueKey: String?
    private var selectedSuccess: Int? { successKey.flatMap { Int($0) } }
    private var selectedRevenue: Int? { revenueKey.flatMap { Int($0) } }

    var body: some View {
        AdminActivityScreen(title: "Trends", model: model) { overview in
            let labels = overview.trends.labels.strings
            let success = overview.trends.success_rate.array.map(\.double)
            let revenue = overview.trends.revenue_cents.array.map(\.int)
            panel("Success rate", reading(labels, selectedSuccess) { AdminFormat.percent(success.indices.contains($0) ? success[$0] : 0) }) {
                successChart(success, labels)
                Text("Periods without jobs show 0%.").font(.app(.caption)).foregroundStyle(Color.muted)
            }
            panel("Revenue", selectedRevenue == nil ? Format.money(cents: revenue.reduce(0, +), currency: "EUR") : reading(labels, selectedRevenue) { Format.money(cents: revenue.indices.contains($0) ? revenue[$0] : 0, currency: "EUR") }) {
                revenueChart(revenue, labels)
            }
            modes(overview.mode_breakdown)
        }
    }

    private func successChart(_ values: [Double], _ labels: [String]) -> some View {
        Chart {
            ForEach(values.indices, id: \.self) { index in
                LineMark(x: .value("Period", "\(index)"), y: .value("Success rate", values[index])).foregroundStyle(Color.brand).lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
                    .accessibilityLabel(labels.indices.contains(index) ? labels[index] : "")
                if values.count <= 10 || index == selectedSuccess { PointMark(x: .value("Period", "\(index)"), y: .value("Success rate", values[index])).foregroundStyle(Color.brand).symbolSize(44) }
            }
            if let selectedSuccess { RuleMark(x: .value("Period", "\(selectedSuccess)")).foregroundStyle(Color.muted.opacity(0.5)).lineStyle(StrokeStyle(lineWidth: 1)) }
        }
        .chartXSelection(value: $successKey)
        .chartYScale(domain: 0...100)
        .chartYAxis { AxisMarks(values: [0, 50, 100]) { value in AxisGridLine().foregroundStyle(Color.line); AxisValueLabel { Text(verbatim: "\(value.as(Int.self) ?? 0)%") } } }
        .modifier(AdminPeriodAxis(labels: labels))
    }

    private func revenueChart(_ values: [Int], _ labels: [String]) -> some View {
        Chart(values.indices, id: \.self) { index in
            BarMark(x: .value("Period", "\(index)"), y: .value("Revenue", Double(values[index]) / 100), width: .fixed(values.count > 14 ? 6 : 14))
                .foregroundStyle(index == selectedRevenue || selectedRevenue == nil ? Color.brand : Color.brand.opacity(0.4)).cornerRadius(4)
                .accessibilityLabel(labels.indices.contains(index) ? labels[index] : "")
        }
        .chartXSelection(value: $revenueKey)
        .chartYScale(domain: 0...max(Double(values.max() ?? 0) / 100, 1))
        .chartYAxis {
            AxisMarks(values: .automatic(desiredCount: 3)) { value in
                AxisGridLine().foregroundStyle(Color.line)
                AxisValueLabel { Text(verbatim: (value.as(Double.self) ?? 0).formatted(.currency(code: "EUR").precision(.fractionLength((values.max() ?? 0) < 1000 ? 2 : 0)).locale(AppLanguage.current))) }
            }
        }
        .modifier(AdminPeriodAxis(labels: labels))
    }

    private func reading(_ labels: [String], _ index: Int?, value: (Int) -> String) -> String {
        guard !labels.isEmpty else { return "" }
        let index = min(max(index ?? labels.count - 1, 0), labels.count - 1)
        return "\(labels[index]): \(value(index))"
    }

    private func panel<Content: View>(_ title: LocalizedStringKey, _ reading: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
                Text(title).font(.app(.headline)).foregroundStyle(Color.ink)
                Spacer()
                Text(verbatim: reading).font(.app(.subheadline).monospacedDigit()).foregroundStyle(Color.muted)
            }
            content()
        }
        .card()
    }

    private func modes(_ breakdown: JSONValue) -> some View {
        let rows = ["lecture-notes", "slides-only", "interview", "audio-transcription", "other"].map { (name: $0, value: breakdown[$0][outcome.rawValue].int) }
        let most = max(rows.map(\.value).max() ?? 0, 1)
        return VStack(alignment: .leading, spacing: 14) {
            Text("Jobs by type").font(.app(.headline)).foregroundStyle(Color.ink)
            Picker("Show", selection: $outcome) { Text("Total").tag(Outcome.total); Text("Succeeded").tag(Outcome.complete); Text("Failed").tag(Outcome.error) }.pickerStyle(.segmented).labelsHidden()
            ForEach(rows, id: \.name) { row in
                AdminBar(title: row.name == "other" ? loc("Other") : AdminFormat.mode(row.name), value: "\(row.value)", share: Double(row.value) / Double(most))
            }
        }
        .card()
    }
}

/// Labels for a chart whose x value is the position of a period. A category axis always has a mark per value, so labels are skipped here.
struct AdminPeriodAxis: ViewModifier {
    var labels: [String]
    func body(content: Content) -> some View {
        let step = max(1, Int((Double(labels.count) / 7).rounded(.up)))
        content
            .chartXScale(domain: labels.indices.map { "\($0)" })
            .chartXAxis {
                AxisMarks { value in
                    AxisValueLabel { if let index = value.as(String.self).flatMap({ Int($0) }), labels.indices.contains(index), (labels.count - 1 - index) % step == 0 { Text(verbatim: labels[index]).fixedSize() } }
                }
            }
            .frame(height: 170)
    }
}

/// A horizontal bar with its name and value in text.
struct AdminBar: View {
    var title: String
    var value: String
    var detail: String = ""
    var share: Double
    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline) {
                Text(verbatim: title).foregroundStyle(Color.ink)
                Spacer()
                Text(verbatim: value).fontWeight(.semibold).foregroundStyle(Color.ink).monospacedDigit()
            }
            .font(.app(.subheadline))
            GeometryReader { proxy in
                Capsule().fill(Color.surfaceSoft).overlay(alignment: .leading) { Capsule().fill(Color.brand).frame(width: share > 0 ? max(proxy.size.width * min(share, 1), 6) : 0) }
            }
            .frame(height: 8)
            if !detail.isEmpty { Text(verbatim: detail).font(.app(.caption)).foregroundStyle(Color.muted) }
        }
        .accessibilityElement(children: .combine)
    }
}

struct AdminFunnelView: View {
    var model: AdminModel
    var body: some View {
        AdminActivityScreen(title: "Conversion funnel", model: model) { overview in
            let steps = overview.funnel.steps.array
            let most = max(steps.map { $0["count"].int }.max() ?? 0, 1)
            if steps.isEmpty { EmptyState("No conversion data", message: "No funnel events were recorded in this period.", icon: "line.3.horizontal.decrease") } else {
                Text("Unique users or sessions that reached each step.").font(.app(.subheadline)).foregroundStyle(Color.muted)
                VStack(spacing: 16) {
                    ForEach(steps.indices, id: \.self) { index in
                        AdminBar(title: steps[index].label.string, value: AdminFormat.integer(steps[index]["count"]),
                                 detail: index == 0 ? "" : loc("\(AdminFormat.percent(steps[index].conversion_from_prev.double)) of the step before"), share: steps[index]["count"].double / Double(most))
                    }
                }
                .card()
            }
        }
    }
}

struct AdminJobsView: View {
    var model: AdminModel
    var body: some View {
        AdminActivityScreen(title: "Recent jobs", model: model) { overview in
            let jobs = overview.recent_jobs.array
            if jobs.isEmpty { EmptyState("No jobs in this period", message: "Choose a longer period to see more.", icon: "waveform") }
            ForEach(jobs.indices, id: \.self) { index in
                let job = jobs[index]
                NavigationLink { AdminJobView(job: job) } label: {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack { Text(verbatim: AdminFormat.mode(job.mode.string)).font(.app(.headline)).foregroundStyle(Color.ink); Spacer(); AdminStatusBadge(status: job.status.string) }
                        Text(verbatim: job.email.stringOrNil ?? "–").font(.app(.subheadline)).foregroundStyle(Color.inkSoft).lineLimit(1)
                        Text(verbatim: [Format.dateTime(job.finished_at.double), AdminFormat.seconds(job.duration_seconds), loc("\(AdminFormat.tokens(job.token_total)) tokens")].joined(separator: " · ")).font(.app(.footnote).monospacedDigit()).foregroundStyle(Color.muted)
                    }
                    .multilineTextAlignment(.leading).card(padding: 14).contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
        }
    }
}

struct AdminJobView: View {
    var job: JSONValue
    var body: some View {
        List {
            Group {
                Section {
                    LabeledContent("Status") { AdminStatusBadge(status: job.status.string) }
                    AdminFieldRow(title: "Type", value: AdminFormat.mode(job.mode.string))
                    AdminFieldRow(title: "User", value: job.email.string)
                    AdminFieldRow(title: "Finished", value: Format.dateTime(job.finished_at.double))
                    AdminFieldRow(title: "Duration", value: AdminFormat.seconds(job.duration_seconds))
                    AdminFieldRow(title: "Job ID", value: job.job_id.string)
                    if let source = job.source_type.stringOrNil { AdminFieldRow(title: "Source", value: source) }
                    if let url = job.source_url.stringOrNil { AdminFieldRow(title: "Source address", value: url) }
                }
                Section("Tokens") {
                    AdminFieldRow(title: "Input", value: AdminFormat.integer(job.token_input_total))
                    AdminFieldRow(title: "Output", value: AdminFormat.integer(job.token_output_total))
                    AdminFieldRow(title: "Total", value: AdminFormat.integer(job.token_total))
                }
                Section("Credits") {
                    if job.credit_scheme.int == 2 {
                        AdminFieldRow(title: "Charged", value: AdminFormat.integer(job.charged_credits))
                        AdminFieldRow(title: "Refunded", value: AdminFormat.integer(job.refunded_credits))
                    } else { AdminFieldRow(title: "Refunded", value: job.credit_refunded.bool ? loc("Yes") : loc("No")) }
                }
                Section("Prompt") {
                    AdminFieldRow(title: "Template", value: job.prompt_template_key.stringOrNil ?? loc("Default prompt"))
                    if job.custom_prompt_length.int > 0 { AdminFieldRow(title: "Custom prompt", value: loc("\(job.custom_prompt_length.int) characters")) }
                }
            }
            .listRowBackground(Color.row)
        }
        .appBackground()
        .navigationTitle("Job")
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct AdminPurchasesView: View {
    var model: AdminModel
    var body: some View {
        AdminActivityScreen(title: "Purchases", model: model) { overview in
            let reviews = overview.refund_reviews.array
            if !reviews.isEmpty {
                SectionTitle("Refunds to review")
                AdminRows(count: reviews.count) { index in
                    VStack(alignment: .leading, spacing: 4) {
                        Badge(verbatim: AdminFormat.status(reviews[index].status.string), tone: .warning)
                        Text(verbatim: reviews[index].session_id.string).foregroundStyle(Color.ink).textSelection(.enabled)
                        Text(verbatim: reviews[index].refund_id.string).foregroundStyle(Color.muted).textSelection(.enabled)
                    }
                    .font(.app(.footnote).monospaced())
                }
            }
            let purchases = overview.recent_purchases.array
            if purchases.isEmpty { EmptyState("No purchases in this period", message: "Choose a longer period to see more.", icon: "creditcard") } else {
                AdminRows(count: purchases.count) { index in
                    let item = purchases[index]
                    HStack {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(verbatim: AppLanguage.server(item.bundle_name.string)).font(.app(.body).weight(.medium)).foregroundStyle(Color.ink)
                            Text(verbatim: [Format.dateTime(item.created_at.double), item.credit_scheme.int == 2 ? loc("\(item.credits.int) credits") : ""].filter { !$0.isEmpty }.joined(separator: " · ")).font(.app(.footnote)).foregroundStyle(Color.muted)
                        }
                        Spacer()
                        Text(verbatim: Format.money(cents: item.price_cents.int, currency: item.currency.stringOrNil ?? "eur")).font(.app(.body).weight(.semibold).monospacedDigit()).foregroundStyle(Color.ink)
                    }
                }
            }
        }
    }
}

struct AdminRateLimitsView: View {
    var model: AdminModel
    var body: some View {
        AdminActivityScreen(title: "Rate limits", model: model) { overview in
            let counts = overview.metrics.rate_limit_by_name.object.map { (name: $0.key, count: $0.value.int) }.filter { $0.count > 0 }.sorted { $0.count > $1.count }
            let recent = overview.recent_rate_limits.array
            if counts.isEmpty, recent.isEmpty { EmptyState("No requests over a limit", message: "Nobody was slowed down in this period.", icon: "gauge.with.dots.needle.67percent") }
            if let most = counts.first?.count {
                VStack(spacing: 14) { ForEach(counts, id: \.name) { item in AdminBar(title: AdminFormat.limit(item.name), value: "\(item.count)", share: Double(item.count) / Double(most)) } }.card()
            }
            if !recent.isEmpty {
                SectionTitle("Latest")
                AdminRows(count: recent.count) { index in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: AdminFormat.limit(recent[index].limit_name.string)).foregroundStyle(Color.ink)
                            Text(verbatim: Format.dateTime(recent[index].created_at.double)).font(.app(.footnote)).foregroundStyle(Color.muted)
                        }
                        Spacer()
                        Text("retry after \(recent[index].retry_after_seconds.int) s").font(.app(.footnote).monospacedDigit()).foregroundStyle(Color.muted)
                    }
                }
            }
        }
    }
}

struct AdminExportsView: View {
    var model: AdminModel
    var body: some View {
        List {
            Group {
                Section { AdminPeriodPicker(model: model).listRowInsets(EdgeInsets()).listRowBackground(Color.clear) }
                Section {
                    row("Jobs", "Every finished job with tokens and costs", "jobs")
                    row("Purchases", "Every credit purchase", "purchases")
                    row("Funnel", "Totals per step", "funnel")
                    row("Funnel over time", "Counts per step and day, or per hour for 24 hours", "funnel-daily")
                } footer: { Text("CSV files for the chosen period. Cost analysis has its own Excel export.") }
            }
            .listRowBackground(Color.row)
        }
        .appBackground()
        .navigationTitle("Exports")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func row(_ title: LocalizedStringKey, _ detail: LocalizedStringKey, _ type: String) -> some View {
        ExportButton(export: {
            try await APIClient.shared.download("/api/admin/export", query: ["type": type, "window": model.period.rawValue], fileName: "admin-\(type)-\(model.period.rawValue).csv")
        }) {
            HStack {
                VStack(alignment: .leading, spacing: 2) { Text(title).foregroundStyle(Color.ink); Text(detail).font(.app(.footnote)).foregroundStyle(Color.muted) }
                Spacer()
                Image(systemName: "square.and.arrow.up").foregroundStyle(Color.brand)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}
