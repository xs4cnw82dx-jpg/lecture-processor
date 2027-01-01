import SwiftUI

/// The reporting period of the overview and everything under Activity.
enum AdminPeriod: String, CaseIterable, Identifiable {
    case day = "24h", week = "7d", month = "30d"
    var id: String { rawValue }
    var title: LocalizedStringKey {
        switch self {
        case .day: "24 hours"
        case .week: "7 days"
        case .month: "30 days"
        }
    }
}

/// The overview answer feeds the metrics, the activity screens and service health.
@Observable
final class AdminModel {
    var period = AdminPeriod.week
    private(set) var overview: JSONValue?
    private(set) var error: APIError?
    private(set) var isLoading = false

    func load() async {
        let period = period
        isLoading = true
        do {
            let answer = try await APIClient.shared.json("GET", "/api/admin/overview", query: ["window": period.rawValue], timeout: 90)
            guard period == self.period else { return }
            overview = answer
            error = nil
        } catch {
            guard period == self.period else { return }
            // Also when the page was left: the next one shows the same numbers.
            isLoading = false
            guard !APIError.isCancellation(error) else { return }
            self.error = .from(error)
        }
        isLoading = false
    }

    var metrics: JSONValue { overview?.metrics ?? .null }
    var routingWarnings: [JSONValue] { overview?.runtime_checks.ai_routing_warnings.array ?? [] }
    var routingIsValid: Bool {
        guard let checks = overview?.runtime_checks else { return true }
        return routingWarnings.isEmpty && (checks.ai_routing_valid.isNull || checks.ai_routing_valid.bool)
    }
}

/// Management of the service. The server checks every request; the app only decides what it shows.
struct AdminView: View {
    @Environment(AppSession.self) private var session
    @State private var model = AdminModel()

    var body: some View {
        Group {
            if session.isAdmin { AdminHome(model: model) } else if session.loaded {
                EmptyState("Administrators only", message: "This account is not set up as an administrator on the server. Sign in with an administrator account to manage users, jobs and costs.", icon: "lock.shield")
            } else {
                LoadState(value: Optional<Bool>.none, error: session.loadError, retry: { await session.refresh() }) { _ in EmptyView() }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.canvas)
        .navigationTitle("Admin")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct AdminHome: View {
    @Bindable var model: AdminModel
    #if DEBUG
    @State private var previewed: String?
    #endif

    var body: some View {
        List {
            Group {
                if let error = model.error {
                    Section {
                        Banner(verbatim: error.message, tone: .danger, icon: "exclamationmark.circle.fill") { AsyncButton("Try again") { await model.load() } }
                            .listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
                    }
                }
                Section {
                    AdminPeriodPicker(model: model).listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
                    summary.listRowInsets(EdgeInsets(top: 12, leading: 0, bottom: 4, trailing: 0)).listRowBackground(Color.clear)
                }
                .listRowSeparator(.hidden)
                Section("Activity") {
                    link("All metrics", "square.grid.2x2") { AdminMetricsView(model: model) }
                    link("Trends", "chart.xyaxis.line") { AdminTrendsView(model: model) }
                    link("Conversion funnel", "line.3.horizontal.decrease") { AdminFunnelView(model: model) }
                    link("Recent jobs", "waveform", count: model.overview?.recent_jobs.array.count) { AdminJobsView(model: model) }
                    link("Batch jobs", "square.stack.3d.up") { AdminBatchesView() }
                    link("Purchases", "creditcard", count: model.overview?.recent_purchases.array.count) { AdminPurchasesView(model: model) }
                    link("Rate limits", "gauge.with.dots.needle.67percent", count: model.overview?.metrics.rate_limit_429_total.int) { AdminRateLimitsView(model: model) }
                    link("Exports", "square.and.arrow.up") { AdminExportsView(model: model) }
                }
                Section("Users") {
                    link("Credits and unlimited access", "person.badge.key") { AdminUserSearchView() }
                    link("Grant history", "clock.arrow.circlepath") { AdminGrantsView() }
                }
                Section("Costs") {
                    link("Cost analysis", "chart.bar.doc.horizontal") { AdminCostAnalysisView() }
                    link("Cost calculator", "plusminus.circle") { AdminCalculatorView() }
                    link("Model prices", "eurosign.circle") { AdminPricingView() }
                    link("Prompts", "text.quote") { AdminPromptsView() }
                }
                Section("System") {
                    NavigationLink { AdminHealthView(model: model) } label: {
                        HStack {
                            Label("Service health", systemImage: "heart.text.square")
                            Spacer()
                            if model.overview != nil { model.routingIsValid ? Badge("AI routing OK", tone: .success) : Badge("Check AI routing", tone: .danger, icon: "exclamationmark.triangle.fill") }
                        }
                    }
                }
            }
            .listRowBackground(Color.row)
        }
        .appBackground()
        .reloads { await model.load() }
        .task(id: model.period) { if model.overview?.window.key.string != model.period.rawValue { await model.load() } }
        #if DEBUG
        .navigationDestination(item: $previewed) { AdminPreview.screen($0, model) }
        .task {
            guard previewed == nil, let target = AdminPreview.target else { return }
            if let period = AdminPreview.parts.last.flatMap(AdminPeriod.init) { model.period = period }
            while model.overview == nil, model.error == nil { try? await Task.sleep(for: .milliseconds(100)) }
            previewed = target
        }
        #endif
    }

    private var summary: some View {
        let metrics = model.metrics
        let jobs = metrics.job_count.int
        return LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
            StatTile(title: "Users, \(metrics.new_users.int) new", value: AdminFormat.integer(metrics.total_users), icon: "person.2")
            StatTile(title: "Revenue", value: AdminFormat.euros(cents: metrics.total_revenue_cents), icon: "eurosign")
            StatTile(title: "Jobs", value: AdminFormat.integer(metrics.job_count), icon: "waveform")
            StatTile(title: "Jobs that succeeded", value: jobs > 0 ? "\(Int((metrics.success_jobs.double / Double(jobs) * 100).rounded()))%" : "–", icon: "checkmark.circle")
        }
        .redacted(reason: model.overview == nil ? .placeholder : [])
        .opacity(model.isLoading && model.overview != nil ? 0.6 : 1)
    }

    private func link<Destination: View>(_ title: LocalizedStringKey, _ icon: String, count: Int? = nil, @ViewBuilder destination: @escaping () -> Destination) -> some View {
        NavigationLink(destination: destination) {
            HStack {
                Label(title, systemImage: icon)
                Spacer()
                if let count { Text(verbatim: "\(count)").foregroundStyle(Color.muted).monospacedDigit() }
            }
        }
    }
}

struct AdminPeriodPicker: View {
    @Bindable var model: AdminModel
    var body: some View {
        Picker("Period", selection: $model.period) { ForEach(AdminPeriod.allCases) { Text($0.title).tag($0) } }.pickerStyle(.segmented).labelsHidden()
    }
}

/// A screen that shows a part of the overview for the chosen period.
struct AdminActivityScreen<Content: View>: View {
    var title: LocalizedStringKey
    @Bindable var model: AdminModel
    @ViewBuilder var content: (JSONValue) -> Content

    var body: some View {
        LoadState(value: model.overview, error: model.error, retry: { await model.load() }) { overview in
            Screen {
                AdminPeriodPicker(model: model)
                if let error = model.error { Banner(verbatim: error.message, tone: .danger, icon: "exclamationmark.circle.fill") }
                VStack(alignment: .leading, spacing: Metrics.spacing) { content(overview) }.opacity(model.isLoading ? 0.6 : 1)
            }
            .reloads { await model.load() }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.canvas)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .task(id: model.period) { if model.overview?.window.key.string != model.period.rawValue { await model.load() } }
    }
}

enum AdminFormat {
    static func integer(_ value: JSONValue) -> String { integer(value.int) }
    static func integer(_ value: Int) -> String { value.formatted(.number.locale(AppLanguage.current)) }
    static func euros(cents: JSONValue) -> String { Format.money(cents: cents.int, currency: "EUR") }
    /// API costs are often fractions of a cent.
    static func usd(_ value: Double) -> String { money(value, "USD") }
    static func eur(_ value: Double) -> String { money(value, "EUR") }
    private static func money(_ value: Double, _ currency: String) -> String {
        value.formatted(.currency(code: currency).presentation(.narrow).precision(.fractionLength(4)).locale(AppLanguage.current))
    }
    static func percent(_ value: Double) -> String { "\(value.formatted(.number.precision(.fractionLength(1)).locale(AppLanguage.current)))%" }
    static func tokens(_ value: JSONValue) -> String {
        value.int > 0 ? value.int.formatted(.number.notation(.compactName).precision(.fractionLength(0...1)).locale(AppLanguage.current)) : "–"
    }
    static func seconds(_ value: JSONValue) -> String { "\(value.double.formatted(.number.precision(.fractionLength(0...1)).locale(AppLanguage.current))) s" }

    static func mode(_ value: String) -> String {
        switch value {
        case "lecture-notes": loc("Lecture notes")
        case "slides-only": loc("Slides only")
        case "interview": loc("Interview")
        case "audio-transcription": loc("Audio transcription")
        case "text-combine": loc("Text combine")
        case "voice-note": loc("Voice note")
        case "tools": loc("Tools")
        case "": "–"
        default: value.replacingOccurrences(of: "-", with: " ")
        }
    }
    static func status(_ value: String) -> String {
        switch value {
        case "complete": loc("Complete")
        case "error": loc("Failed")
        case "partial": loc("Partial")
        case "processing": loc("Processing")
        case "queued": loc("Queued")
        case "active": loc("Active")
        case "": "–"
        default: value.replacingOccurrences(of: "_", with: " ")
        }
    }
    static func tone(_ status: String) -> Tone {
        switch status {
        case "complete", "active": .success
        case "error": .danger
        case "partial": .warning
        case "processing": .brand
        default: .neutral
        }
    }
    static func limit(_ name: String) -> String {
        switch name {
        case "upload": loc("Upload")
        case "checkout": loc("Checkout")
        case "analytics": loc("Analytics")
        case "tools": loc("Tools")
        case "physio_transcription": loc("Physio transcription")
        case "voice_notes": loc("Voice notes")
        case "audio_import": loc("Audio import")
        case "lecture_download": loc("Lecture download")
        case "tools_transcribe": loc("Transcriber")
        case "verify_email": loc("Email verification")
        default: name.replacingOccurrences(of: "_", with: " ")
        }
    }
}

struct AdminStatusBadge: View {
    var status: String
    var body: some View { Badge(verbatim: AdminFormat.status(status), tone: AdminFormat.tone(status)) }
}

/// A label with a value that can be selected and copied.
struct AdminFieldRow: View {
    var title: LocalizedStringKey
    var value: String
    var body: some View {
        LabeledContent(title) { Text(verbatim: value.isEmpty ? "–" : value).textSelection(.enabled).multilineTextAlignment(.trailing) }
    }
}

/// Rows in one panel with lines between them.
struct AdminRows<Row: View>: View {
    var count: Int
    @ViewBuilder var row: (Int) -> Row
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(0..<count, id: \.self) { index in
                row(index).padding(.vertical, 12).accessibilityElement(children: .combine)
                if index < count - 1 { Divider() }
            }
        }
        .padding(.horizontal, 14)
        .card(padding: 0)
    }
}

#if DEBUG
/// `admin/<name>` opens a screen directly on the preview server, for screenshots.
enum AdminPreview {
    static var target: String? { parts.first }
    static var parts: [String] {
        guard AppConfig.usesPreviewServer, let route = UserDefaults.standard.string(forKey: "LPRoute"), route.hasPrefix("admin/") else { return [] }
        return route.split(separator: "/").dropFirst().map(String.init)
    }
    @ViewBuilder static func screen(_ name: String, _ model: AdminModel) -> some View {
        switch name {
        case "metrics": AdminMetricsView(model: model)
        case "trends": AdminTrendsView(model: model)
        case "funnel": AdminFunnelView(model: model)
        case "jobs": AdminJobsView(model: model)
        case "job": AdminJobView(job: model.overview?.recent_jobs[0] ?? .null)
        case "batches": AdminBatchesView()
        case "purchases": AdminPurchasesView(model: model)
        case "limits": AdminRateLimitsView(model: model)
        case "exports": AdminExportsView(model: model)
        case "users": AdminUserSearchView()
        case "user": AdminUserView(email: parts.count > 1 ? parts[1] : "student@example.edu")
        case "grants": AdminGrantsView()
        case "analysis": AdminCostAnalysisView()
        case "calculator": AdminCalculatorView()
        case "pricing": AdminPricingView()
        case "prompts": AdminPromptsView()
        case "health": AdminHealthView(model: model)
        default: EmptyView()
        }
    }
}
#endif
