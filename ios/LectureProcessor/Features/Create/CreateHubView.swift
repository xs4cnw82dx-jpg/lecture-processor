import SwiftUI

/// The start of the Create tab: what is running, one item at a time, and batches.
struct CreateHubView: View {
    @State private var center = CreateCenter.current()
    @State private var status = BatchListModel.hub
    @AppStorage("createBatchInstant") private var instant = false
    @Environment(AppSession.self) private var session
    @Environment(JobCenter.self) private var jobs
    @Environment(Router.self) private var router

    var body: some View {
        Screen(spacing: 24, maxWidth: Platform.isMac ? Metrics.wideWidth : Metrics.readableWidth) {
            CreateRunningSection(center: center, batches: status)
            Columns(side: 480, spacing: 24, room: 940) { single; several }
        }
        #if DEBUG
        .modifier(CreateDemoScroll())
        #endif
        .navigationTitle("New study material")
        .navigationBarTitleDisplayMode(.inline)
        .reloads { await reload() }
        .task { await status.load(); await center.settle(jobs: jobs, batches: status.items ?? []) }
        .onChange(of: jobs.finishedCount) { Task { await center.settle(jobs: jobs, batches: status.items ?? []) } }
        .modifier(CreatePolling(seconds: 20, active: status.hasActive) { await status.load() })
    }

    private var single: some View {
            VStack(alignment: .leading, spacing: 12) {
                SectionTitle("One at a time")
                VStack(spacing: 0) {
                    ForEach(CreateMode.allCases) { mode in
                        entry(.create(mode), icon: mode.icon, tone: mode.tone, title: mode.title, detail: mode.tagline,
                              price: price(mode.creditAction), draft: draftName(center.form(mode)))
                        Divider().padding(.leading, 68)
                    }
                    entry(.editPack(nil), icon: "square.and.pencil", tone: .neutral, title: loc("Your own study pack"), detail: loc("Write notes, flashcards and questions yourself"), price: loc("No credits"))
                }
                .card(padding: 0)
            }
    }

    private var several: some View {
            VStack(alignment: .leading, spacing: 12) {
                SectionTitle("Several at once") { NavigationLink("Batch status", value: Route.batchList) }
                Picker("Processing speed", selection: $instant) {
                    Text("Overnight").tag(false)
                    Text("Instant").tag(true)
                }
                .pickerStyle(.segmented).labelsHidden()
                Text(instant ? "Starts now, at the normal price. Up to 20 items." : "Half the price. Results can take up to 24 hours. Up to 100 items.")
                    .font(.app(.footnote)).foregroundStyle(Color.muted)
                VStack(spacing: 0) {
                    ForEach(BatchMode.allCases) { mode in
                        if mode != BatchMode.allCases.first { Divider().padding(.leading, 68) }
                        entry(.batch(mode, instant: instant), icon: mode.icon, tone: mode.tone, title: mode.title, detail: mode.summary,
                              price: price(mode.creditAction, overnight: !instant, each: true), draft: draftName(center.batch(mode)))
                    }
                }
                .card(padding: 0)
            }
    }

    private func reload() async {
        await session.refresh()
        await jobs.resume()
        await status.load()
    }

    private func price(_ action: String, overnight: Bool = false, each: Bool = false) -> String? {
        guard let cost = session.cost(of: [action], overnight: overnight) else { return nil }
        if cost == 0 { return loc("Included") }
        return each ? loc("\(cost) credits each") : loc("\(cost) credits")
    }
    private func draftName(_ form: CreateModel) -> String? { form.isEmpty || form.upload != nil ? nil : (form.cleanTitle.isEmpty ? loc("Draft") : loc("Draft: \(form.cleanTitle)")) }
    private func draftName(_ batch: BatchModel) -> String? { batch.isEmpty || batch.upload != nil ? nil : (batch.cleanTitle.isEmpty ? loc("Draft") : loc("Draft: \(batch.cleanTitle)")) }

    private func entry(_ route: Route, icon: String, tone: Tone, title: String, detail: String, price: String?, draft: String? = nil) -> some View {
        NavigationLink(value: route) {
            HStack(alignment: .top, spacing: 14) {
                IconTile(icon: icon, tone: tone)
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: title).font(.app(.headline))
                    Text(verbatim: detail).font(.app(.subheadline)).foregroundStyle(Color.muted)
                    // Below the text, because next to a long title there is no room for it on a phone.
                    if let price { Text(verbatim: price).font(.app(.footnote).weight(.medium)).foregroundStyle(Color.muted) }
                    if let draft { Badge(verbatim: draft, tone: .brand, icon: "pencil").padding(.top, 3) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                RowChevron().padding(.top, 12)
            }
            .multilineTextAlignment(.leading)
            .foregroundStyle(Color.ink)
            .padding(14)
            .contentShape(.rect)
            .lightsUp()
        }
        .buttonStyle(.plain)
    }
}

/// Uploads, jobs and batches in progress, and results that the user has not opened yet.
struct CreateRunningSection: View {
    var center: CreateCenter
    var batches: BatchListModel
    @Environment(JobCenter.self) private var jobs

    private var finished: [RuntimeJob] { jobs.jobs.filter { !$0.isActive }.sorted { $0.startedAt > $1.startedAt } }

    var body: some View {
        let forms = CreateMode.allCases.map(center.form).filter { $0.upload != nil }
        let uploads = BatchMode.allCases.map(center.batch).filter { $0.upload != nil }
        let running = batches.items?.filter { !$0.isDone && !$0.archived } ?? []
        if !forms.isEmpty || !uploads.isEmpty || !jobs.jobs.isEmpty || !running.isEmpty {
            VStack(alignment: .leading, spacing: 12) {
                SectionTitle(forms.isEmpty && uploads.isEmpty && jobs.active.isEmpty && running.isEmpty ? "Finished" : "In progress")
                ForEach(forms, id: \.mode) { form in upload(form.upload, mode: form.mode.rawValue, name: form.mode.title, route: .create(form.mode)) }
                ForEach(uploads, id: \.mode) { batch in upload(batch.upload, mode: batch.mode.rawValue, name: loc("Batch · \(batch.mode.title)"), route: .batch(batch.mode, instant: batch.instant)) }
                ForEach(jobs.active) { job in
                    let total = CreateJobInfo.steps(mode: job.mode, total: job.payload.total_steps.int).count
                    card(.job(job.id), mode: job.mode, title: job.title, name: CreateJobInfo.modeName(job.mode)) {
                        Text(verbatim: job.stepDescription.isEmpty ? loc("Starting…") : job.stepDescription).font(.app(.footnote)).foregroundStyle(Color.inkSoft)
                        CreateStepBar(step: job.step, total: total)
                    }
                }
                ForEach(running) { batch in
                    card(.batchDetail(batch.id, instant: batch.instant), mode: batch.mode, title: batch.title, name: batch.kind) {
                        Text(verbatim: batch.progressText).font(.app(.footnote)).foregroundStyle(Color.inkSoft)
                        BatchProgressBar(batch: batch)
                    }
                }
                ForEach(finished) { job in
                    card(.job(job.id), mode: job.mode, title: job.title, name: CreateJobInfo.modeName(job.mode)) {
                        HStack {
                            Badge(job.isComplete ? "Ready" : "Failed", tone: job.isComplete ? .success : .danger, icon: job.isComplete ? "checkmark" : "exclamationmark.triangle.fill")
                            Spacer()
                            Button("Hide") { center.hideSent(job.id); withAnimation { jobs.dismiss(job.id) } }.font(.app(.footnote).weight(.semibold)).foregroundStyle(Color.brand).buttonStyle(AreaButtonStyle(width: 44, height: Metrics.chipArea))
                        }
                    }
                }
            }
        }
    }

    private func upload(_ upload: CreateUpload?, mode: String, name: String, route: Route) -> some View {
        card(route, mode: mode, title: upload?.title ?? "", name: name) {
            Text(verbatim: upload?.status ?? "").font(.app(.footnote)).monospacedDigit().foregroundStyle(Color.inkSoft)
            ProgressView(value: upload?.progress ?? 0)
        }
    }

    private func card<Detail: View>(_ route: Route, mode: String, title: String, name: String, @ViewBuilder detail: () -> Detail) -> some View {
        NavigationLink(value: route) {
            HStack(alignment: .top, spacing: 14) {
                IconTile(icon: CreateJobInfo.icon(mode), tone: CreateJobInfo.tone(mode))
                VStack(alignment: .leading, spacing: 8) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: title.isEmpty ? name : title).font(.app(.headline)).foregroundStyle(Color.ink).lineLimit(2)
                        if !title.isEmpty { Text(verbatim: name).font(.app(.caption)).foregroundStyle(Color.muted) }
                    }
                    detail()
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .multilineTextAlignment(.leading)
            .card(padding: 14)
        }
        .buttonStyle(.plain)
    }
}

/// One segment per step, filled up to the current one.
struct CreateStepBar: View {
    var step: Int
    var total: Int
    var body: some View {
        HStack(spacing: 4) {
            ForEach(0..<max(1, total), id: \.self) { index in
                Capsule().fill(index < step - 1 ? Color.brand : index == step - 1 ? Color.brand.opacity(0.5) : .line).frame(height: 5)
            }
        }
        .accessibilityElement()
        .accessibilityLabel("Step \(max(1, step)) of \(max(1, total))")
    }
}

extension CreateCenter {
    /// Deletes the kept form of work that succeeded. Failed work keeps it, for another try. Work that ended while the app was closed gets its card here.
    func settle(jobs: JobCenter, batches: [BatchSummary]) async {
        // Looks as long as the system is still sending for an earlier run of the app.
        for form in forms.values where form.interruptedSince != nil && form.upload == nil { Task { await form.resolveInterruption() } }
        for batch in batches where batch.status == "complete" { deleteSent(batch.id) }
        for id in storage.keys(prefix: Self.sentKey("")) where !id.hasPrefix("submission-") {
            if let status = jobs.job(id)?.status {
                if status == "complete" { deleteSent(id) }
                continue
            }
            do {
                let answer = try await APIClient.shared.json("GET", "/status/\(id.pathEscaped)", timeout: 20), status = answer.status.string
                // Its files are still here, and only its card leads to them.
                if status == "complete" || status == "error" && sentForm(id)?.isHidden != true { jobs.take(id, answer) }
                if status == "complete" { deleteSent(id) }
            } catch {
                // After half an hour the server forgets a job. Only the library tells then whether it succeeded. A batch has a status of its own.
                // Shortly after the start a 404 can also come from a server that restarts.
                guard APIError.from(error).status == 404, let form = sentForm(id), form.isHidden != true, let kind = form.kind, let sentAt = form.sentAt, sentAt.timeIntervalSinceNow < -2700 else { continue }
                do {
                    if try await PackFinder.search(title: form.sentTitle, mode: kind.rawValue, after: sentAt.timeIntervalSince1970 - 600, notes: nil) != nil { deleteSent(id); continue }
                } catch { continue }
                jobs.take(id, ["status": "error", "mode": .string(kind.rawValue), "study_pack_title": .string(form.sentTitle),
                               "error": .string(loc("The website does not know this job any more. Look in your library before you try again, because it can be finished."))])
            }
        }
    }
}
