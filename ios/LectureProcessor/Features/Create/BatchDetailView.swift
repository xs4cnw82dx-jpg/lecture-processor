import SwiftUI

/// One batch: progress, credits and the result of every row.
struct BatchDetailView: View {
    var batchID: String
    var instant: Bool
    @State private var batch: BatchSummary?
    @State private var error: APIError?
    @State private var rowsLimit = 100
    @State private var folderID: String?
    @State private var center = CreateCenter.current()
    @State private var exporter = CreateExporter()
    @State private var confirmReplace: Set<String>?
    @Environment(Router.self) private var router

    private var names: [String: String] { center.rowNames(batchID) }

    var body: some View {
        LoadState(value: batch, error: error, retry: load) { batch in
            Screen(spacing: 20) {
                if let error { Banner(verbatim: error.message, tone: .warning, icon: "wifi.exclamationmark") }
                overview(batch)
                credits(batch)
                results(batch)
                details(batch)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.canvas)
        #if DEBUG
        .modifier(CreateDemoScroll())
        #endif
        .navigationTitle(batch?.title ?? loc("Batch"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { toolbar }
        .reloads { await load() }
        .task {
            await load()
            #if DEBUG
            if let batch, batch.isDone, CreateDemo.retries { restore(keptRows(batch)) }
            #endif
        }
        .modifier(CreatePolling(seconds: 20, active: batch?.needsPolling ?? true) { await load() })
        .modifier(CreateExports(exporter: exporter))
        .alert("Replace the draft of this batch type?", isPresented: Binding(get: { confirmReplace != nil }, set: { if !$0 { confirmReplace = nil } }), presenting: confirmReplace) { rows in
            Button("Replace draft", role: .destructive) { restore(rows) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in Text("There are other files in the batch form. They are removed from the form.") }
        .sensoryFeedback(.success, trigger: batch?.status) { old, new in old == "processing" && new == "complete" }
    }

    private func load() async {
        do {
            let answer = try await APIClient.shared.json("GET", "/api/batch/jobs/\(batchID.pathEscaped)", query: ["rows_limit": "\(rowsLimit)"])
            batch = BatchSummary(payload: answer)
            error = nil
            if batch?.status == "complete" { center.deleteSent(batchID) }
        } catch {
            if !APIError.isCancellation(error) { self.error = .from(error) }
            return
        }
        // Only the list names the library folder of a batch.
        if folderID == nil, (batch?.completed ?? 0) > 0,
           let list = try? await APIClient.shared.json("GET", "/api/batch/jobs", query: ["limit": "200"]).batches.array {
            folderID = list.first { $0.batch_id.string == batchID }?.folder_id.stringOrNil
        }
    }

    // MARK: Overview

    private func overview(_ batch: BatchSummary) -> some View {
        let text = outcome(batch), needsAttention = ["partial", "error"].contains(batch.status)
        return VStack(alignment: .leading, spacing: 14) {
            FlowLayout {
                BatchStatusBadge(status: batch.status)
                Badge(verbatim: batch.kind)
                if batch.archived { Badge("Archived", icon: "archivebox") }
            }
            VStack(alignment: .leading, spacing: 4) {
                Text(text.title).font(.app(.title2).bold()).foregroundStyle(Color.ink)
                Text(text.message).font(.app(.subheadline)).foregroundStyle(Color.muted)
            }
            VStack(alignment: .leading, spacing: 8) {
                BatchProgressBar(batch: batch)
                HStack {
                    Text(verbatim: batch.progressText).foregroundStyle(Color.ink)
                    Spacer()
                    if !batch.isDone { Text(verbatim: batch.payload.stage_label.stringOrNil.map(AppLanguage.server) ?? loc("Waiting to start")).foregroundStyle(Color.muted) }
                }
                .font(.app(.footnote).weight(.medium))
            }
            if needsAttention, let message = problem(batch) { Banner(verbatim: message, tone: batch.status == "error" ? .danger : .warning, icon: "exclamationmark.triangle.fill") }
            if batch.canDownload {
                Button("Download everything (ZIP)", systemImage: "square.and.arrow.down") { exporter.run { try await APIClient.shared.download(batch.apiPath + "/download.zip") } }
                    .buttonStyle(.primary).disabled(exporter.isBusy)
            }
            if let folderID { Button("Open in library", systemImage: "folder.fill") { router.show(.study, .folder(folderID)) }.buttonStyle(.secondary) }
            if needsAttention { retry(batch) }
            if batch.canDownload, BatchMode(rawValue: batch.mode)?.needsAudio == true {
                Text("The ZIP has the results, not the original audio.").font(.app(.footnote)).foregroundStyle(Color.muted)
            }
        }
        .card()
    }

    private func outcome(_ batch: BatchSummary) -> (title: LocalizedStringKey, message: LocalizedStringKey) {
        switch batch.status {
        case "error": ("This batch could not finish", "No results were made.")
        case "partial": ("Some results are ready", "Download the completed items and try the failed items again.")
        case "complete": ("Your results are ready", "Download everything together or open the results below.")
        case "processing": ("Your batch is in progress", "Processing continues when you leave this screen.")
        default: ("Your batch is in the queue", "Processing starts automatically.")
        }
    }

    private func problem(_ batch: BatchSummary) -> String? {
        (batch.payload.error_message.stringOrNil ?? batch.payload.status_message.stringOrNil).map { AppLanguage.server(BatchSummary.readable($0)) }
    }

    // MARK: Trying again

    private func failedRows(_ batch: BatchSummary) -> Set<String> {
        Set(batch.payload.rows.array.filter { $0.status.string == "error" }.map(\.row_id.string))
    }

    /// The failed rows of which this phone still has the files.
    private func keptRows(_ batch: BatchSummary) -> Set<String> {
        let sent = Set(center.sentBatch(batchID)?.rows.map(\.id) ?? [])
        // A batch that was refused before it was prepared has no rows on the server.
        return batch.status == "error" && batch.payload.rows.array.isEmpty ? sent : sent.intersection(failedRows(batch))
    }

    @ViewBuilder private func retry(_ batch: BatchSummary) -> some View {
        if let mode = BatchMode(rawValue: batch.mode) {
            let kept = keptRows(batch)
            if !kept.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    Button(kept.count == 1 ? "Try the failed item again" : "Try \(kept.count) failed items again") {
                        let single = kept.count == 1 ? mode.single.map(center.form) : nil
                        // The form is emptied when that upload ends.
                        if (single.map { $0.upload } ?? center.batch(mode).upload) != nil { exporter.error = APIError(message: loc("Another upload of this kind is still busy. Try again when it is done.")) }
                        else if single?.isEmpty ?? center.batch(mode).isEmpty { restore(kept) } else { confirmReplace = kept }
                    }
                    .buttonStyle(.secondary)
                    Text("The files were kept on this phone.").font(.app(.footnote)).foregroundStyle(Color.muted)
                    if kept.count == 1, mode.single == nil { Text("A batch needs at least two items, so add another one.").font(.app(.footnote)).foregroundStyle(Color.muted) }
                }
            } else {
                Button("Start a new batch") { router.open(.batch(mode, instant: batch.instant)) }.buttonStyle(.secondary)
                Text("Choose the files of the failed items again to process them.").font(.app(.footnote)).foregroundStyle(Color.muted)
            }
        }
    }

    /// A batch needs two rows. One failed row goes to the form for a single item.
    private func restore(_ ids: Set<String>) {
        guard let batch, let mode = BatchMode(rawValue: batch.mode), let sent = center.sentBatch(batchID) else { return }
        if ids.count == 1, let single = mode.single, let row = sent.rows.first(where: { ids.contains($0.id) }) {
            let form = center.form(single)
            form.reset()
            var draft = CreateDraft(title: names[row.id] ?? "", slides: row.slides, audio: row.audio, address: row.address, tools: row.tools ?? sent.tools,
                                    extras: row.extras, language: sent.language)
            if case .link(let link)? = row.audio { draft.audio = nil; draft.address = link.source }
            form.apply(draft)
            form.saveNow()
            router.open(.create(single))
        } else {
            center.batch(mode).restore(sent, rows: ids)
            router.open(.batch(mode, instant: sent.instant))
        }
    }

    // MARK: Credits

    @ViewBuilder private func credits(_ batch: BatchSummary) -> some View {
        let charged = max(0, batch.payload.credits_charged.int), refunded = max(0, batch.payload.credits_refunded.int), pending = max(0, batch.payload.credits_refund_pending.int)
        if charged > 0 || refunded > 0 || pending > 0 {
            VStack(alignment: .leading, spacing: 8) {
                LabeledContent("Charged") { Text("\(charged) credits") }
                if refunded > 0 { LabeledContent("Refunded") { Text("\(refunded) credits").foregroundStyle(Tone.success.ink) } }
                if pending > 0 {
                    LabeledContent("Refund on its way") { Text("\(pending) credits").foregroundStyle(Tone.warning.ink) }
                } else if refunded > 0 {
                    Text("The refunded credits are back in your balance.").font(.app(.footnote)).foregroundStyle(Color.muted)
                }
            }
            .font(.app(.subheadline))
            .foregroundStyle(Color.ink)
            .card(padding: 14)
        }
    }

    // MARK: Rows

    private func results(_ batch: BatchSummary) -> some View {
        // Read once: the names come from a file.
        let rows = batch.payload.rows.array, names = names
        return VStack(alignment: .leading, spacing: 12) {
            SectionTitle("Results") { if batch.completed > 0 { Text("\(batch.completed) ready").foregroundStyle(Color.muted) } }
            if rows.isEmpty { Text("The items appear here when the batch has been prepared.").font(.app(.subheadline)).foregroundStyle(Color.muted) }
            VStack(spacing: 0) {
                ForEach(rows, id: \.row_id.string) { row in
                    if row.row_id != rows.first?.row_id { Divider().padding(.leading, 16) }
                    BatchResultRow(batch: batch, row: row, name: names[row.row_id.string], exporter: exporter)
                }
            }
            .card(padding: 0)
            if batch.payload.rows_limited.bool {
                HStack {
                    Text("Showing \(rows.count) of \(batch.total) items").font(.app(.footnote)).foregroundStyle(Color.muted)
                    Spacer()
                    if rowsLimit < 500 { AsyncButton("Show more") { rowsLimit = 500; await load() }.font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.brand).buttonStyle(AreaButtonStyle(width: 44, height: 44)) }
                }
            }
        }
    }

    // MARK: Details

    private func details(_ batch: BatchSummary) -> some View {
        let payload = batch.payload
        return VStack(alignment: .leading, spacing: 0) {
            DisclosureGroup("More about this batch") {
                VStack(alignment: .leading, spacing: 10) {
                    LabeledContent("Submitted") { Text(verbatim: Format.dateTime(payload.created_at.double)) }
                    LabeledContent("Last update") { Text(verbatim: Format.dateTime(payload.updated_at.double)) }
                    LabeledContent("Completion email") { Text(verbatim: payload.email_status_label.stringOrNil.map { AppLanguage.server($0.capitalized) } ?? loc("Not available")) }
                    LabeledContent("ZIP contents") { Text(payload.export_options.include_combined_docx.bool ? "Separate files and one combined Word document" : "Separate files") }
                }
                .padding(.vertical, 12)
            }
            .padding(.vertical, 6)
            Divider()
            DisclosureGroup("Technical details") {
                VStack(alignment: .leading, spacing: 10) {
                    LabeledContent("Batch ID") { Text(verbatim: batchID).font(.app(.caption).monospaced()) }
                    LabeledContent("Provider") { Text(verbatim: payload.provider_label.stringOrNil ?? loc("Not available")) }
                    LabeledContent("Tokens") { Text("\(payload.token_input_total.int) in · \(payload.token_output_total.int) out") }
                    ForEach([payload.error_summary.string, payload.completion_email_error.string].filter { !$0.isEmpty }, id: \.self) { Text(verbatim: $0).font(.app(.caption).monospaced()) }
                }
                .textSelection(.enabled)
                .padding(.vertical, 12)
            }
            .padding(.vertical, 6)
        }
        .foldsOnClick()
        .font(.app(.subheadline))
        .multilineTextAlignment(.trailing)
        .foregroundStyle(Color.ink)
        .tint(.brand)
        .card(padding: 14)
    }

    private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .primaryAction) {
            if exporter.isBusy { ProgressView() } else if let batch, batch.isDone {
                Menu("Batch options", systemImage: "ellipsis") {
                    Button(batch.archived ? "Restore batch" : "Archive batch", systemImage: batch.archived ? "tray.and.arrow.up" : "archivebox") {
                        Task {
                            do {
                                let answer = try await BatchSummary.setArchived(batchID, !batch.archived)
                                self.batch?.payload["archived"] = answer.archived
                                Toasts.shared.show(answer.archived.bool ? loc("Batch archived") : loc("Batch restored"))
                            } catch { Toasts.shared.show(error) }
                        }
                    }
                }.tint(.ink)
            }
        }
    }
}

/// One row with its status, its downloads and, after a failure, the reason.
private struct BatchResultRow: View {
    var batch: BatchSummary
    var row: JSONValue
    var name: String?
    var exporter: CreateExporter
    @State private var showsReason = false

    private var mode: BatchMode? { BatchMode(rawValue: batch.mode) }
    private var status: String { row.status.string }
    private var label: String { "\(mode?.itemName ?? loc("Item")) \(row.ordinal.int)" }
    private var pack: String? { row.study_pack_id.stringOrNil }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 6) {
                if let pack, status == "complete" {
                    NavigationLink(value: Route.pack(pack)) {
                        HStack(spacing: 6) { names; Image(systemName: "chevron.right").font(.app(.caption).weight(.semibold)).foregroundStyle(Color.muted).accessibilityHidden(true) }
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("Opens the study pack")
                } else { names }
                switch status {
                case "complete": BatchStatusBadge(status: status)
                case "error":
                    BatchStatusBadge(status: status)
                    Text(verbatim: reason).font(.app(.footnote)).foregroundStyle(Color.inkSoft)
                    if row.credits_refunded_total.int > 0 { Text("\(row.credits_refunded_total.int) credits refunded").font(.app(.footnote)).foregroundStyle(Tone.success.ink) }
                    Button(showsReason ? "Hide technical details" : "Technical details") { withAnimation(.snappy) { showsReason.toggle() } }.font(.app(.footnote).weight(.semibold)).foregroundStyle(Color.brand).buttonStyle(AreaButtonStyle(width: 44, height: Metrics.chipArea))
                    if showsReason {
                        Text(verbatim: [row.error.stringOrNil ?? loc("No more information is available."), stage].compactMap { $0 }.joined(separator: "\n"))
                            .font(.app(.caption).monospaced()).foregroundStyle(Color.muted).textSelection(.enabled)
                    }
                default:
                    HStack(spacing: 8) {
                        if status == "processing" { ProgressView().controlSize(.small) }
                        Text(verbatim: row.current_stage_label.stringOrNil.map(AppLanguage.server) ?? loc("Waiting to start")).font(.app(.footnote)).foregroundStyle(Color.muted)
                    }
                }
                if status == "complete", row.interview_features_refunded_count.int > 0 {
                    Text("\(row.interview_features_refunded_count.int) extras could not be made and were refunded.").font(.app(.footnote)).foregroundStyle(Tone.warning.ink)
                }
            }
            Spacer(minLength: 0)
            if status == "complete" { downloads }
        }
        .padding(14)
    }

    private var names: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(verbatim: name ?? label).font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink).lineLimit(2).multilineTextAlignment(.leading)
            if name != nil { Text(verbatim: label).font(.app(.caption)).foregroundStyle(Color.muted) }
        }
    }

    private var reason: String {
        let text = AppLanguage.server(BatchSummary.readable(row.error.string))
        return text.isEmpty ? loc("This item did not finish.") : text
    }
    private var stage: String? {
        (row.failed_stage.stringOrNil ?? row.current_stage_label.stringOrNil).map { loc("Stage: \(AppLanguage.server($0).replacingOccurrences(of: "_", with: " "))") }
    }

    private var downloads: some View {
        Menu("Download \(name ?? label)", systemImage: "square.and.arrow.down") {
            Section("Word document") {
                word("Result", "result")
                // The server answers with the result when a row has no text of the requested type.
                if mode == .lectureNotes { word("Slide text", "slides") }
                if mode == .lectureNotes || mode == .interview { word("Transcript", "transcript") }
            }
            if mode?.hasStudyTools == true {
                Section("Spreadsheet (CSV)") {
                    Button("Flashcards") { download("download-flashcards-csv", "flashcards", "csv") }
                    Button("Practice test") { download("download-flashcards-csv", "test", "csv") }
                }
            }
        }
        .labelStyle(.iconOnly).font(.app(.title3)).foregroundStyle(Color.brand).menuStyle(.button).buttonStyle(AreaButtonStyle(width: 44, height: 44))
    }

    private func word(_ title: LocalizedStringKey, _ type: String) -> some View { Button(title) { download("download-docx", type, "docx") } }

    private func download(_ route: String, _ type: String, _ suffix: String) {
        let path = "\(batch.apiPath)/rows/\(row.row_id.string.pathEscaped)/\(route)"
        exporter.run { try await APIClient.shared.download(path, query: ["type": type], fileName: "\(name ?? label) \(type).\(suffix)") }
    }
}
