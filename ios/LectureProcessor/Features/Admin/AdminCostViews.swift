import SwiftUI

// MARK: Cost analysis

struct AdminCostFilters: Equatable {
    var period = "monthly"
    var mode = ""
    var status = ""
    var email = ""
    var uid = ""
    var usdToEur = 0.93
    static let periods: [(String, LocalizedStringKey)] = [("daily", "Today"), ("weekly", "This week"), ("monthly", "This month"), ("quarterly", "This quarter")]
    static let modes = ["", "lecture-notes", "slides-only", "interview", "audio-transcription", "tools"]
    static let statuses = ["", "complete", "error", "partial"]

    var count: Int { [mode, status, email.trimmed, uid.trimmed].count { !$0.isEmpty } }
    var json: JSONValue {
        ["period": .string(period), "mode": .string(mode), "status": .string(status), "email": .string(email.trimmed), "uid": .string(uid.trimmed), "usd_to_eur": .number(usdToEur), "selection": "all"]
    }
}

/// Real token costs of finished jobs.
struct AdminCostAnalysisView: View {
    @State private var filters = AdminCostFilters()
    @State private var analysis: JSONValue?
    @State private var error: APIError?
    @State private var loading = false
    @State private var selected: Set<String> = []
    @State private var selecting = false
    @State private var showsFilters = false

    private var jobs: [JSONValue] { analysis?.jobs.array ?? [] }
    /// Without a selection, everything counts.
    private var counted: [JSONValue] { selected.isEmpty ? jobs : jobs.filter { selected.contains($0.job_id.string) } }

    var body: some View {
        LoadState(value: analysis, error: error, retry: load) { _ in
            List {
                Group {
                    Section {
                        Picker("Period", selection: $filters.period) { ForEach(AdminCostFilters.periods, id: \.0) { Text($0.1).tag($0.0) } }
                        if let error { Text(verbatim: error.message).foregroundStyle(Tone.danger.ink) }
                    }
                    totals
                    Section {
                        ForEach(jobs.indices, id: \.self) { row(jobs[$0]) }
                        if jobs.isEmpty { Text("No jobs match these filters.").foregroundStyle(Color.muted) }
                    } header: {
                        HStack {
                            Text("Jobs")
                            Spacer()
                            if !jobs.isEmpty { Button(selecting ? "Done" : "Select") { selecting.toggle(); if !selecting { selected = [] } }.font(.app(.subheadline)).textCase(nil) }
                        }
                    } footer: { if selecting { Text("Totals and the export use the selected jobs. Without a selection they use all jobs.") } }
                }
                .listRowBackground(Color.row)
            }
            .appBackground()
            .opacity(loading ? 0.6 : 1)
            .reloads { await load() }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.canvas)
        .navigationTitle("Cost analysis")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button("Filters", systemImage: filters.count > 0 ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease") { showsFilters = true }.tint(.ink)
                ExportButton("Export to Excel") {
                    var body = filters.json
                    body["job_ids"] = JSONValue(Array(selected))
                    return try await APIClient.shared.download("/api/admin/cost-analysis/export", method: "POST", body: body, fileName: "admin-cost-analysis-\(filters.period).xlsx")
                }
                .disabled(jobs.isEmpty)
            }
        }
        .sheet(isPresented: $showsFilters) { AdminCostFilterView(filters: $filters) }
        .task(id: filters) { await load() }
    }

    private var totals: some View {
        Section {
            LabeledContent("Cost") {
                VStack(alignment: .trailing, spacing: 2) {
                    Text(verbatim: AdminFormat.eur(counted.reduce(0) { $0 + $1.cost_eur.double })).font(.app(.title3).bold().monospacedDigit()).foregroundStyle(Color.ink)
                    Text(verbatim: AdminFormat.usd(counted.reduce(0) { $0 + $1.cost_usd.double })).font(.app(.footnote).monospacedDigit())
                }
            }
            LabeledContent("Jobs") { Text(verbatim: selected.isEmpty ? "\(jobs.count)" : loc("\(counted.count) of \(jobs.count)")).monospacedDigit() }
            AdminFieldRow(title: "Input tokens", value: AdminFormat.integer(counted.reduce(0) { $0 + $1.token_input_total.int }))
            AdminFieldRow(title: "Output tokens", value: AdminFormat.integer(counted.reduce(0) { $0 + $1.token_output_total.int }))
            AdminFieldRow(title: "Total tokens", value: AdminFormat.integer(counted.reduce(0) { $0 + $1.token_total.int }))
            if let source = Self.source(counted) { LabeledContent("Based on") { Text(source) } }
        } footer: { if let version = analysis?.pricing_version.stringOrNil { Text("Prices of \(version)") } }
    }

    /// Whether the provider reported the costs or they were calculated from prices.
    static func source(_ jobs: [JSONValue]) -> String? {
        let known = ["provider_reported", "tariff_estimate", "mixed"]
        guard jobs.contains(where: { known.contains($0.cost_source.string) }) else { return nil }
        let sources = Set(jobs.map { known.contains($0.cost_source.string) ? $0.cost_source.string : "tariff_estimate" })
        if sources.count > 1 || sources.contains("mixed") { return loc("Reported and estimated costs") }
        return sources.first == "provider_reported" ? loc("Costs reported by the provider") : loc("Estimate from prices")
    }

    @ViewBuilder private func row(_ job: JSONValue) -> some View {
        let id = job.job_id.string
        if selecting {
            Button { if selected.contains(id) { selected.remove(id) } else { selected.insert(id) } } label: {
                HStack { Image(systemName: selected.contains(id) ? "checkmark.circle.fill" : "circle").font(.app(.title3)).foregroundStyle(selected.contains(id) ? Color.brand : Color.muted); summary(job) }.contentShape(.rect)
            }
            .buttonStyle(.plain).accessibilityAddTraits(selected.contains(id) ? .isSelected : [])
        } else {
            NavigationLink { AdminJobCostView(job: job, stages: analysis?.stages.array.filter { $0.job_id == job.job_id } ?? []) } label: { summary(job) }
        }
    }

    private func summary(_ job: JSONValue) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) { Text(verbatim: AdminFormat.mode(job.mode.string)).font(.app(.body).weight(.medium)).foregroundStyle(Color.ink); if job.status.string != "complete" { AdminStatusBadge(status: job.status.string) } }
                Text(verbatim: job.email.stringOrNil ?? job.uid.string).font(.app(.footnote)).foregroundStyle(Color.inkSoft).lineLimit(1)
                Text(verbatim: "\(Format.dateTime(job.finished_at.double)) · \(loc("\(AdminFormat.tokens(job.token_total)) tokens"))").font(.app(.footnote).monospacedDigit()).foregroundStyle(Color.muted)
            }
            Spacer()
            Text(verbatim: AdminFormat.eur(job.cost_eur.double)).font(.app(.subheadline).weight(.semibold).monospacedDigit()).foregroundStyle(Color.ink)
        }
        .accessibilityElement(children: .combine)
    }

    private func load() async {
        loading = true
        do {
            let answer = try await APIClient.shared.json("POST", "/api/admin/cost-analysis", body: filters.json, timeout: 90)
            analysis = answer
            selected.formIntersection(answer.jobs.array.map(\.job_id.string))
            error = nil
        } catch {
            if APIError.isCancellation(error) { return }
            self.error = .from(error)
        }
        loading = false
    }
}

private struct AdminCostFilterView: View {
    @Binding var filters: AdminCostFilters
    @State private var draft: AdminCostFilters
    @Environment(\.dismiss) private var dismiss

    init(filters: Binding<AdminCostFilters>) {
        _filters = filters
        _draft = State(initialValue: filters.wrappedValue)
    }

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    Section {
                        Picker("Type", selection: $draft.mode) { ForEach(AdminCostFilters.modes, id: \.self) { Text(verbatim: $0.isEmpty ? loc("All types") : AdminFormat.mode($0)).tag($0) } }
                        Picker("Status", selection: $draft.status) { ForEach(AdminCostFilters.statuses, id: \.self) { Text(verbatim: $0.isEmpty ? loc("All statuses") : AdminFormat.status($0)).tag($0) } }
                    }
                    Section("User") {
                        TextField("Email address", text: $draft.email).keyboardType(.emailAddress)
                        TextField("User ID", text: $draft.uid)
                    }
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    Section { AdminNumberField(title: "Euros per dollar", value: $draft.usdToEur) }
                    Button("Reset filters") { draft = AdminCostFilters(period: draft.period) }
                }
                .listRowBackground(Color.row)
            }
            .appBackground()
            .navigationTitle("Filters")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { ConfirmButton("Apply") { if draft.usdToEur <= 0 { draft.usdToEur = 0.93 }; filters = draft; dismiss() } }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

/// What each step of a job cost.
private struct AdminJobCostView: View {
    var job: JSONValue
    var stages: [JSONValue]
    var body: some View {
        List {
            Group {
                Section {
                    AdminFieldRow(title: "Cost", value: "\(AdminFormat.eur(job.cost_eur.double)) · \(AdminFormat.usd(job.cost_usd.double))")
                    if let source = AdminCostAnalysisView.source([job]) { AdminFieldRow(title: "Based on", value: source) }
                    AdminFieldRow(title: "User", value: job.email.stringOrNil ?? job.uid.string)
                    AdminFieldRow(title: "Finished", value: Format.dateTime(job.finished_at.double))
                    AdminFieldRow(title: "Billing", value: job.is_batch.bool ? loc("Batch") : job.billing_mode.string)
                    AdminFieldRow(title: "Job ID", value: job.job_id.string)
                } footer: { if job.missing_stage_usage.bool { Text("The token use of at least one step is unknown, so the real cost can be higher.") } }
                ForEach(stages.indices, id: \.self) { index in
                    let stage = stages[index]
                    Section(stage.stage.string.replacingOccurrences(of: "_", with: " ").capitalized) {
                        AdminFieldRow(title: "Model", value: stage.model.string)
                        AdminFieldRow(title: "Input", value: loc("\(AdminFormat.integer(stage.input_tokens)) tokens · \(AdminFormat.usd(stage.cost_input_usd.double))"))
                        AdminFieldRow(title: "Output", value: loc("\(AdminFormat.integer(stage.output_tokens)) tokens · \(AdminFormat.usd(stage.cost_output_usd.double))"))
                        AdminFieldRow(title: "Cost", value: AdminFormat.usd(stage.cost_usd.double))
                        if !stage.matched_pricing.bool { Label("No price known for this model", systemImage: "exclamationmark.triangle").foregroundStyle(Tone.warning.ink) }
                    }
                }
            }
            .listRowBackground(Color.row)
        }
        .appBackground()
        .navigationTitle(AdminFormat.mode(job.mode.string))
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// A decimal number with a comma or a point.
struct AdminNumberField: View {
    var title: LocalizedStringKey
    @Binding var value: Double
    /// What is typed. The keyboard follows the region of the phone and the numbers here follow the language of the app, so "0,95" must not become 95.
    @State private var text = ""
    @FocusState private var isTyping: Bool
    private var shown: String { value.formatted(.number.grouping(.never).precision(.fractionLength(0...4)).locale(AppLanguage.current)) }
    var body: some View {
        LabeledContent(title) {
            TextField(title, text: $text).keyboardType(.decimalPad).multilineTextAlignment(.trailing).monospacedDigit().focused($isTyping)
                .onChange(of: text) { if isTyping, let number = WorkoutFormat.parse(text) { value = number } }
                .onChange(of: value, initial: true) { if !isTyping { text = shown } }
                .onChange(of: isTyping) { if !isTyping { text = shown } }
        }
    }
}

// MARK: Calculator

/// Estimates what a bundle costs to process, with the formulas of the website's calculator.
struct AdminCalculatorView: View {
    struct Stage: Identifiable {
        let id = UUID()
        var name: String
        var model: String
        var audio: Bool
        var input: Int
        var output: Int
    }
    struct Cost {
        var model: String
        var input: Double
        var output: Double
        var total: Double { input + output }
    }

    @State private var pricing: JSONValue?
    @State private var error: APIError?
    @State private var scenario = ""
    @State private var stages: [Stage] = []
    @State private var bundlePrice = 2.49
    @State private var usdPerEuro = 1.08

    var body: some View {
        LoadState(value: pricing, error: error, retry: load) { pricing in
            let costs = stages.map { Self.cost($0, models: pricing.models) }
            let total = costs.reduce(0) { $0 + $1.total }
            Form {
                Group {
                    Section {
                        Picker("Scenario", selection: $scenario) {
                            ForEach(pricing.scenarios.object.keys.sorted(), id: \.self) { key in Text(verbatim: pricing.scenarios[key].label.stringOrNil ?? key).tag(key) }
                        }
                        AdminNumberField(title: "Bundle price (€)", value: $bundlePrice)
                        AdminNumberField(title: "Dollars per euro", value: $usdPerEuro)
                    }
                    result(total)
                    ForEach($stages) { $stage in
                        let cost = Self.cost(stage, models: pricing.models)
                        Section {
                            AdminFieldRow(title: "Model", value: cost.model)
                            tokens("Input tokens", $stage.input)
                            tokens("Output tokens", $stage.output)
                            AdminFieldRow(title: "Cost", value: "\(AdminFormat.usd(cost.input)) + \(AdminFormat.usd(cost.output))")
                            LabeledContent("Share of total") { Text(verbatim: AdminFormat.percent(total > 0 ? cost.total / total * 100 : 0)).monospacedDigit() }
                        } header: { HStack { Text(verbatim: stage.name).textCase(nil); Spacer(); if stage.audio { Label("Audio", systemImage: "waveform").textCase(nil) } } }
                    }
                    Section {} footer: { Text("Prices version \(pricing.version.string), valid on \(pricing.pricing_as_of.stringOrNil ?? pricing.version.string).") }
                }
                .listRowBackground(Color.row)
            }
            .appBackground()
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: scenario, initial: true) { apply(pricing) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.canvas)
        .navigationTitle("Cost calculator")
        .navigationBarTitleDisplayMode(.inline)
        .task { if pricing == nil { await load() } }
    }

    private func result(_ total: Double) -> some View {
        let rate = max(usdPerEuro, 0.1)
        let revenue = max(bundlePrice, 0) * rate
        let margin = revenue - total
        return Section("Result") {
            LabeledContent("Margin") {
                VStack(alignment: .trailing, spacing: 2) {
                    Text(verbatim: AdminFormat.percent(revenue > 0 ? margin / revenue * 100 : 0)).font(.app(.title3).bold().monospacedDigit()).foregroundStyle(margin >= 0 ? Tone.success.ink : Tone.danger.ink)
                    Text(verbatim: AdminFormat.usd(margin)).font(.app(.footnote).monospacedDigit())
                }
            }
            AdminFieldRow(title: "Processing cost", value: AdminFormat.usd(total))
            AdminFieldRow(title: "Revenue", value: AdminFormat.usd(revenue))
            AdminFieldRow(title: "Break-even price", value: AdminFormat.eur(total / rate))
        }
    }

    private func tokens(_ title: LocalizedStringKey, _ value: Binding<Int>) -> some View {
        LabeledContent(title) { TextField(title, value: value, format: .number.locale(AppLanguage.current)).keyboardType(.numberPad).multilineTextAlignment(.trailing).monospacedDigit() }
    }

    /// Long prompts use a more expensive version of some models.
    static func cost(_ stage: Stage, models: JSONValue) -> Cost {
        let base = models[stage.model]
        let long = base.long_context_model.string
        let model = !long.isEmpty && stage.input > base.max_input_tokens.int ? long : stage.model
        let price = models[model].isNull ? base : models[model]
        let inputRate = stage.audio ? price.input_audio_per_M.doubleOrNil ?? price.input_text_per_M.double : price.input_text_per_M.double
        return Cost(model: model, input: Double(max(stage.input, 0)) / 1_000_000 * inputRate, output: Double(max(stage.output, 0)) / 1_000_000 * price.output_per_M.double)
    }

    private func apply(_ pricing: JSONValue) {
        stages = pricing.scenarios[scenario].stages.array.map { Stage(name: $0.stage.string, model: $0.model.string, audio: $0.audio.bool, input: $0.input_tokens.int, output: $0.output_tokens.int) }
    }

    private func load() async {
        do {
            let answer = try await APIClient.shared.json("GET", "/api/admin/model-pricing")
            if scenario.isEmpty { scenario = answer.scenarios.object.keys.sorted().first ?? "" }
            pricing = answer
            error = nil
        } catch { if !APIError.isCancellation(error) { self.error = .from(error) } }
    }
}

// MARK: Prices and prompts

struct AdminPricingView: View {
    @State private var pricing: JSONValue?
    @State private var error: APIError?
    @State private var search = ""

    var body: some View {
        LoadState(value: pricing, error: error, retry: load) { pricing in
            let models = pricing.models.object.sorted { $0.key < $1.key }.filter { search.isEmpty || "\($0.key) \($0.value.label.string)".localizedStandardContains(search) }
            List {
                Group {
                    Section {
                        AdminFieldRow(title: "Version", value: pricing.version.string)
                        AdminFieldRow(title: "Valid on", value: pricing.pricing_as_of.string)
                    } footer: { Text("Dollars per million tokens. Output prices include thinking tokens.") }
                    Section("Models") {
                        ForEach(models, id: \.key) { id, model in
                            VStack(alignment: .leading, spacing: 8) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(verbatim: model.label.stringOrNil ?? id).font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink)
                                    Text(verbatim: id).font(.app(.caption)).foregroundStyle(Color.muted).textSelection(.enabled)
                                }
                                HStack(alignment: .top) {
                                    price("Text input", model.input_text_per_M)
                                    price("Audio input", model.input_audio_per_M)
                                    price("Output", model.output_per_M)
                                }
                            }
                            .padding(.vertical, 4)
                        }
                    }
                    if !pricing.notes.strings.isEmpty, search.isEmpty { Section("Notes") { ForEach(pricing.notes.strings, id: \.self) { Text(verbatim: $0).font(.app(.footnote)).foregroundStyle(Color.inkSoft) } } }
                }
                .listRowBackground(Color.row)
            }
            .appBackground()
            .searchable(text: $search, prompt: "Search models")
            .overlay { if models.isEmpty { ContentUnavailableView.search(text: search) } }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.canvas)
        .navigationTitle("Model prices")
        .navigationBarTitleDisplayMode(.inline)
        .task { if pricing == nil { await load() } }
    }

    private func price(_ title: LocalizedStringKey, _ value: JSONValue) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: value.doubleOrNil.map { $0.formatted(.currency(code: "USD").presentation(.narrow).precision(.fractionLength(2...4)).locale(AppLanguage.current)) } ?? "–").font(.app(.subheadline).weight(.medium).monospacedDigit()).foregroundStyle(Color.ink)
            Text(title).font(.app(.caption)).foregroundStyle(Color.muted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private func load() async {
        do { pricing = try await APIClient.shared.json("GET", "/api/admin/model-pricing"); error = nil } catch { if !APIError.isCancellation(error) { self.error = .from(error) } }
    }
}

struct AdminPromptsView: View {
    @State private var prompts: [JSONValue]?
    @State private var error: APIError?
    @State private var search = ""

    var body: some View {
        LoadState(value: prompts, error: error, retry: load) { prompts in
            let shown = prompts.filter { search.isEmpty || "\($0.name.string) \($0.template.string)".localizedStandardContains(search) }
            List {
                Group {
                    ForEach(shown, id: \.self) { prompt in
                        NavigationLink { AdminPromptView(prompt: prompt) } label: {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(verbatim: prompt.name.string).foregroundStyle(Color.ink)
                                Text(verbatim: prompt.template.string).font(.app(.footnote)).foregroundStyle(Color.muted).lineLimit(2)
                            }
                        }
                    }
                }
                .listRowBackground(Color.row)
            }
            .appBackground()
            .searchable(text: $search, prompt: "Search prompts")
            .overlay { if shown.isEmpty { ContentUnavailableView.search(text: search) } }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.canvas)
        .navigationTitle("Prompts")
        .navigationBarTitleDisplayMode(.inline)
        .task { if prompts == nil { await load() } }
    }

    private func load() async {
        do { prompts = try await APIClient.shared.json("GET", "/api/admin/prompts").prompts.array; error = nil } catch { if !APIError.isCancellation(error) { self.error = .from(error) } }
    }
}

private struct AdminPromptView: View {
    var prompt: JSONValue
    var body: some View {
        Screen {
            Text(verbatim: prompt.name.string).font(.app(.title2).bold()).foregroundStyle(Color.ink)
            if let version = prompt.version.stringOrNil { Text("Version \(version)").font(.app(.subheadline)).foregroundStyle(Color.muted) }
            Text(verbatim: prompt.template.string).font(.app(.callout).monospaced()).foregroundStyle(Color.inkSoft).textSelection(.enabled).card()
        }
        .navigationTitle("Prompt")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .topBarTrailing) { ShareLink(item: prompt.template.string).tint(.ink) } }
    }
}
