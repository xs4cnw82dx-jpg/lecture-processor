import SwiftUI

/// Batch jobs of all users.
struct AdminBatchesView: View {
    @State private var mode = ""
    @State private var status = ""
    @State private var batches: [JSONValue]?
    @State private var error: APIError?
    private struct Filter: Hashable { var mode: String; var status: String }

    var body: some View {
        LoadState(value: batches, error: error, retry: load) { batches in
            List {
                Group {
                    Section {
                        Picker("Type", selection: $mode) {
                            ForEach(["", "lecture-notes", "slides-only", "interview", "audio-transcription", "text-combine"], id: \.self) { Text(verbatim: $0.isEmpty ? loc("All types") : AdminFormat.mode($0)).tag($0) }
                        }
                        Picker("Status", selection: $status) {
                            ForEach(["", "queued", "processing", "complete", "partial", "error"], id: \.self) { Text(verbatim: $0.isEmpty ? loc("All statuses") : AdminFormat.status($0)).tag($0) }
                        }
                        if let error { Text(verbatim: error.message).foregroundStyle(Tone.danger.ink) }
                    }
                    Section {
                        if batches.isEmpty { Text("No batch jobs match these filters.").foregroundStyle(Color.muted) }
                        ForEach(batches, id: \.batch_id) { batch in NavigationLink { AdminBatchView(batch: batch) } label: { row(batch) } }
                    }
                }
                .listRowBackground(Color.row)
            }
            .appBackground()
            .reloads { await load() }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.canvas)
        .navigationTitle("Batch jobs")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: Filter(mode: mode, status: status)) { await load() }
    }

    private func row(_ batch: JSONValue) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack { Text(verbatim: batch.batch_title.stringOrNil ?? batch.batch_id.string).font(.app(.body).weight(.medium)).foregroundStyle(Color.ink).lineLimit(2); Spacer(); AdminStatusBadge(status: batch.status.string) }
            Text(verbatim: "\(batch.email.stringOrNil ?? "–") · \(AdminFormat.mode(batch.mode.string))").font(.app(.footnote)).foregroundStyle(Color.inkSoft).lineLimit(1)
            Text("\(batch.completed_rows.int) of \(batch.total_rows.int) done, \(batch.failed_rows.int) failed · \(Format.dateTime(batch.created_at.double))").font(.app(.footnote).monospacedDigit()).foregroundStyle(Color.muted)
        }
        .accessibilityElement(children: .combine)
    }

    private func load() async {
        do {
            batches = try await APIClient.shared.json("GET", "/api/admin/batch-jobs", query: ["limit": "300", "mode": mode.isEmpty ? nil : mode, "status": status.isEmpty ? nil : status]).batches.array
            error = nil
        } catch { if !APIError.isCancellation(error) { self.error = .from(error) } }
    }
}

private struct AdminBatchView: View {
    var batch: JSONValue
    private var stage: String {
        var parts: [String] = []
        for value in [batch.current_stage.string, batch.current_stage_state.string, batch.provider_state.string] where !value.isEmpty && !parts.contains(where: { $0.lowercased() == value.lowercased() }) { parts.append(value) }
        return parts.map { $0.replacingOccurrences(of: "_", with: " ") }.joined(separator: " · ")
    }
    var body: some View {
        List {
            Group {
                Section {
                    LabeledContent("Status") { AdminStatusBadge(status: batch.status.string) }
                    AdminFieldRow(title: "Title", value: batch.batch_title.string)
                    AdminFieldRow(title: "User", value: batch.email.string)
                    AdminFieldRow(title: "Type", value: AdminFormat.mode(batch.mode.string))
                    AdminFieldRow(title: "Step", value: stage)
                    AdminFieldRow(title: "Batch ID", value: batch.batch_id.string)
                }
                Section("Rows") {
                    AdminFieldRow(title: "Done", value: "\(batch.completed_rows.int)")
                    AdminFieldRow(title: "Failed", value: "\(batch.failed_rows.int)")
                    AdminFieldRow(title: "Total", value: "\(batch.total_rows.int)")
                }
                Section("Credits") {
                    AdminFieldRow(title: "Charged", value: AdminFormat.integer(batch.credits_charged))
                    AdminFieldRow(title: "Refunded", value: AdminFormat.integer(batch.credits_refunded))
                    AdminFieldRow(title: "Refund pending", value: AdminFormat.integer(batch.credits_refund_pending))
                }
                Section("Times") {
                    AdminFieldRow(title: "Created", value: Format.dateTime(batch.created_at.double))
                    AdminFieldRow(title: "Updated", value: Format.dateTime(batch.updated_at.double))
                    AdminFieldRow(title: "Last sign of life", value: Format.dateTime(batch.last_heartbeat_at.double))
                    AdminFieldRow(title: "Finished", value: Format.dateTime(batch.finished_at.double))
                    AdminFieldRow(title: "Email", value: AdminFormat.status(batch.completion_email_status.string))
                }
            }
            .listRowBackground(Color.row)
        }
        .appBackground()
        .navigationTitle("Batch")
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// Deployment, runtime checks, AI routing and maintenance.
struct AdminHealthView: View {
    var model: AdminModel
    @State private var confirmsCleanup = false
    @State private var cleaning = false
    @State private var cleanupResult: String?
    @State private var error: APIError?

    var body: some View {
        LoadState(value: model.overview, error: model.error, retry: { await model.load() }) { overview in
            List {
                Group {
                    routing
                    let warnings = overview.data_warnings.strings
                    if !warnings.isEmpty {
                        Section("Incomplete data") { ForEach(warnings, id: \.self) { Label($0.replacingOccurrences(of: "_", with: " ").replacingOccurrences(of: ":", with: ": "), systemImage: "exclamationmark.triangle").foregroundStyle(Tone.warning.ink) } }
                    }
                    Section("Services") {
                        let checks = overview.runtime_checks
                        check("Firebase", checks.firebase_ready)
                        check("Gemini", checks.gemini_ready)
                        check("Stripe webhook", checks.stripe_webhook_configured)
                        check("Stripe keys match", checks.stripe_keys_match)
                        AdminFieldRow(title: "Stripe secret key", value: checks.stripe_secret_mode.string)
                        AdminFieldRow(title: "Stripe publishable key", value: checks.stripe_publishable_mode.string)
                        check("PPTX conversion", checks.pptx_conversion_available)
                        check("Video import", checks.video_import_available)
                        check("FFmpeg", checks.ffmpeg_available)
                        check("yt-dlp", checks.yt_dlp_available)
                    }
                    Section("Deployment") {
                        let deployment = overview.deployment
                        AdminFieldRow(title: "Runs on", value: deployment.runtime.string)
                        AdminFieldRow(title: "Service", value: deployment.service_name.string)
                        AdminFieldRow(title: "Host in this request", value: deployment.request_host.string)
                        AdminFieldRow(title: "Public host", value: deployment.configured_public_hostname.string)
                        AdminFieldRow(title: "Render host", value: deployment.render_external_hostname.string)
                        AdminFieldRow(title: "Host routing", value: Self.host(deployment.host_status.string))
                        AdminFieldRow(title: "Git branch", value: deployment.git_branch.string)
                        AdminFieldRow(title: "Git commit", value: deployment.git_commit_short.string)
                        AdminFieldRow(title: "Running for", value: Duration.seconds(deployment.app_uptime_seconds.int).formatted(.units(width: .abbreviated, maximumUnitCount: 2).locale(AppLanguage.current)))
                    }
                    Section {
                        Button { confirmsCleanup = true } label: { Text("Clean up audio marks").opacity(cleaning ? 0 : 1).overlay { if cleaning { ProgressView() } } }.disabled(cleaning)
                            .alert("Clean up audio marks?", isPresented: $confirmsCleanup) { Button("Clean up") { cleanUp() }; Button("Cancel", role: .cancel) {} }
                                message: { Text("Checks up to 250 study packs. Notes, cards and saved audio details stay unchanged.") }
                        if let cleanupResult { Text(verbatim: cleanupResult).font(.app(.subheadline)).foregroundStyle(Color.inkSoft) }
                    } header: { Text("Maintenance") } footer: { Text("Removes the play button from study packs whose audio file no longer exists.") }
                }
                .listRowBackground(Color.row)
            }
            .appBackground()
            .reloads { await model.load() }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.canvas)
        .navigationTitle("Service health")
        .task { if model.overview == nil { await model.load() } }
        .navigationBarTitleDisplayMode(.inline)
        .errorAlert($error)
    }

    private var routing: some View {
        Section("AI routing") {
            if model.routingIsValid { Label("Every step has a valid model", systemImage: "checkmark.circle.fill").foregroundStyle(Tone.success.ink) } else {
                Label("Review the routing configuration", systemImage: "exclamationmark.triangle.fill").foregroundStyle(Tone.danger.ink)
                let warnings = model.routingWarnings.isEmpty ? [JSONValue.null] : model.routingWarnings
                ForEach(warnings.indices, id: \.self) { index in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: Self.stage(warnings[index].stage.string)).fontWeight(.medium).foregroundStyle(Color.ink)
                        Text(verbatim: Self.reason(warnings[index].reason.string)).font(.app(.subheadline)).foregroundStyle(Color.muted)
                    }
                }
            }
        }
    }

    private func check(_ title: LocalizedStringKey, _ value: JSONValue) -> some View {
        LabeledContent(title) {
            if value.isNull { Text(verbatim: "–") } else {
                HStack(spacing: 6) { Image(systemName: value.bool ? "checkmark.circle.fill" : "xmark.circle.fill"); Text(value.bool ? "Ready" : "Not ready") }.foregroundStyle(value.bool ? Tone.success.ink : Tone.danger.ink)
            }
        }
    }

    private func cleanUp() {
        cleaning = true
        Task {
            defer { cleaning = false }
            do {
                let answer = try await APIClient.shared.json("POST", "/api/admin/maintenance/study-audio/cleanup-stale", body: ["limit": 250], timeout: 120)
                cleanupResult = answer.failed.int > 0
                    ? loc("\(answer.checked.int) checked, \(answer.updated.int) cleaned up, \(answer.failed.int) failed")
                    : loc("\(answer.checked.int) checked, \(answer.updated.int) cleaned up")
            } catch { self.error = .from(error) }
        }
    }

    static func host(_ status: String) -> String {
        switch status {
        case "custom-domain": loc("Custom domain")
        case "configured-public-host": loc("Configured host")
        case "render-default": loc("Render default")
        case "mismatch": loc("Does not match")
        case "unknown": loc("Unknown")
        default: status
        }
    }
    static func stage(_ key: String) -> String {
        switch key {
        case "slides_extraction": loc("Slide extraction")
        case "notes_merge": loc("Merging notes")
        case "text_combine": loc("Text combine")
        case "study_tools": loc("Study tools")
        case "regenerate_study_tools": loc("Regenerating study tools")
        case "interview_summary": loc("Interview summary")
        case "interview_sections": loc("Interview sections")
        case "interview_coding": loc("Interview coding")
        case "tools_extraction": loc("Text extraction in tools")
        case "audio_transcription": loc("Audio transcription")
        case "audio_transcription_timestamped": loc("Audio transcription with timestamps")
        case "interview_transcription": loc("Interview transcription")
        case "voice_note_transcription": loc("Voice note transcription")
        case "tools_transcription": loc("Transcription in tools")
        default: loc("Routing configuration")
        }
    }
    static func reason(_ key: String) -> String {
        switch key {
        case "file_missing": loc("The routing file is missing.")
        case "file_unreadable": loc("The routing file could not be read.")
        case "invalid_json": loc("The routing file is not valid JSON.")
        case "unknown_stage": loc("An unknown step was ignored.")
        case "missing_stage": loc("The configuration of this step is missing.")
        case "invalid_entry": loc("The configuration of this step is invalid.")
        case "unsupported_provider": loc("The provider is not supported.")
        case "audio_lock": loc("Audio must use Gemini.")
        case "invalid_model": loc("The model name is invalid.")
        case "unsupported_options": loc("The options of this route are not supported.")
        default: loc("The routing configuration is invalid.")
        }
    }
}
