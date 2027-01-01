import SwiftUI
import UserNotifications

/// One extraction or transcription. It lives outside the screen, so the user can leave
/// while it works, and the job and the last result survive closing the app.
@Observable
final class ToolRun {
    enum Phase: Equatable { case idle, uploading(Double), working(String), done, failed(String) }

    private struct Saved: Codable {
        var jobID = "", source = "", output = "", draft = ""
        var startedAt = 0.0
    }

    private(set) var phase = Phase.idle
    /// The result as Markdown.
    private(set) var output = ""
    /// What was read, for the header of the result.
    private(set) var source = ""
    /// Set when the server refused for lack of credits.
    private(set) var needsCredits = false
    /// Name of a recording that waits to be used, in the recordings folder.
    private(set) var draft = ""
    /// The screen that shows this run; without it the result is announced.
    var isVisible = false

    private let url: URL
    private var jobID = ""
    private var startedAt = 0.0
    private var task: Task<Void, Never>?
    private static var runs: [String: ToolRun] = [:]

    /// The run of this tool for the signed-in account.
    static func named(_ key: String) -> ToolRun {
        let uid = AuthStore.shared.account?.uid ?? "none"
        if let run = runs["\(uid)/\(key)"] { return run }
        let run = ToolRun(url: ToolsStorage.folder(uid).appending(path: "\(key).json"))
        runs["\(uid)/\(key)"] = run
        return run
    }

    private init(url: URL) {
        self.url = url
        guard let saved = ToolsStorage.read(Saved.self, from: url) else { return }
        (jobID, source, output, draft, startedAt) = (saved.jobID, saved.source, saved.output, saved.draft, saved.startedAt)
        if !output.isEmpty { phase = .done } else if !jobID.isEmpty { follow() }
    }

    var isBusy: Bool {
        switch phase {
        case .uploading, .working: true
        default: false
        }
    }

    /// Uploads and follows the job. The website's older answer with the result itself also works.
    func start(source: String, path: String, fields: [(String, String)], files: [UploadFile]) {
        guard !isBusy else { return }
        self.source = source
        output = ""
        jobID = ""
        needsCredits = false
        phase = .uploading(0)
        task = Task {
            do {
                let answer = try await APIClient.shared.upload(path, fields: fields, files: files) { value in
                    if case .uploading = self.phase { self.phase = .uploading(value) }
                }
                if let id = answer.job_id.stringOrNil {
                    jobID = id
                    startedAt = Date.now.timeIntervalSince1970
                    save()
                    follow()
                } else { finish(answer) }
            } catch { fail(APIError.from(error)) }
        }
    }

    /// Stops waiting. A job that already started on the server ends there.
    func cancelUpload() {
        guard case .uploading = phase else { return }
        task?.cancel()
        phase = .idle
    }

    func clear() {
        task?.cancel()
        (jobID, output, source, needsCredits, phase) = ("", "", "", false, .idle)
        save()
    }

    func setDraft(_ name: String) { draft = name; save() }

    private func follow() {
        let id = jobID
        phase = .working(loc("Queued…"))
        task = Task {
            var failures = 0
            while !Task.isCancelled {
                do {
                    let answer = try await APIClient.shared.json("GET", "/status/\(id.pathEscaped)")
                    failures = 0
                    guard !Task.isCancelled, jobID == id else { return }
                    switch answer.status.string.lowercased() {
                    case "complete": return finish(answer)
                    case "error": return fail(APIError(message: answer.error.stringOrNil ?? answer.step_description.stringOrNil ?? loc("Processing failed. Please try again.")))
                    default: phase = .working(answer.step_description.stringOrNil ?? loc("Working…"))
                    }
                } catch {
                    let error = APIError.from(error)
                    if error.code == "cancelled" { return }
                    failures += 1
                    phase = .working(error.isOffline ? loc("Waiting for a connection…") : loc("Reconnecting…"))
                    // The server forgets finished jobs after about half an hour.
                    if error.status == 403 || (error.status == 404 && failures >= 6) {
                        return fail(APIError(message: loc("This job is no longer available on the server. Please run it again.")))
                    }
                }
                try? await Task.sleep(for: .seconds(min(15, 1.5 + Double(failures) * 2)))
            }
        }
    }

    private func finish(_ answer: JSONValue) {
        output = [answer.output_text, answer.content_markdown, answer.result, answer.transcript].compactMap(\.stringOrNil).first?.trimmed ?? ""
        jobID = ""
        phase = output.isEmpty ? .failed(loc("The result was empty. Please try again.")) : .done
        save()
        announce(loc("“\(source)” is ready."))
        Task { await AppSession.shared.refresh() }
    }

    private func fail(_ error: APIError) {
        guard error.code != "cancelled" else { return }
        jobID = ""
        needsCredits = error.needsCredits
        phase = .failed(error.message)
        save()
        Task { await AppSession.shared.refresh() }
    }

    /// The page of a tool, from the name of its run.
    static func route(_ name: String) -> Route? {
        if name.hasSuffix("transcriber") { return .transcriber }
        return ReaderSource.allCases.first { name.hasSuffix("reader-\($0.rawValue)") }.map(Route.reader)
    }

    private func announce(_ text: String) {
        guard !isVisible || !Platform.isActive, phase == .done else { return }
        let content = UNMutableNotificationContent()
        content.title = loc("Processing complete")
        content.body = text
        content.sound = .default
        content.userInfo = ["tab": AppTab.more.rawValue, "tool": url.deletingPathExtension().lastPathComponent]
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: url.lastPathComponent, content: content, trigger: nil))
    }

    private func save() {
        try? ToolsStorage.write(Saved(jobID: jobID, source: source, output: output, draft: draft, startedAt: startedAt), to: url)
    }
}

/// Progress of a running tool, in place of the run button.
struct ToolRunProgress: View {
    var run: ToolRun
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            switch run.phase {
            case .uploading(let value):
                HStack {
                    Text("Uploading…").font(.app(.headline))
                    Spacer()
                    Text(value, format: .percent.precision(.fractionLength(0))).font(.app(.subheadline).monospacedDigit()).foregroundStyle(Color.muted)
                }
                ProgressView(value: value)
                Button("Cancel upload") { run.cancelUpload() }.font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.brand).buttonStyle(AreaButtonStyle(width: 44, height: 44))
            case .working(let step):
                HStack(spacing: 12) {
                    ProgressView()
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: step).font(.app(.headline))
                        Text("You can leave this screen. The result stays here.").font(.app(.footnote)).foregroundStyle(Color.muted)
                    }
                }
            default: EmptyView()
            }
        }
        .foregroundStyle(Color.ink)
        .card()
        .accessibilityElement(children: .contain)
    }
}

/// The failure of a run, with a way to buy credits when that was the reason.
struct ToolRunError: View {
    var run: ToolRun
    @Environment(Router.self) private var router
    var body: some View {
        if case .failed(let message) = run.phase {
            Banner(verbatim: message, tone: .danger, icon: "exclamationmark.triangle.fill") {
                if run.needsCredits { Button("Get credits") { router.open(.credits) } }
            }
        }
    }
}

/// A finished result: read it, copy it, share it or export it to Word.
struct ToolRunResult: View {
    var run: ToolRun
    var title: LocalizedStringKey
    /// Title and file name of the Word document, as on the website.
    var exportTitle: String
    var exportName: String
    @State private var copied = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 2) {
                SectionTitle(title)
                if !run.source.isEmpty { Text(verbatim: run.source).font(.app(.footnote)).foregroundStyle(Color.muted).lineLimit(2) }
            }
            HStack(spacing: 10) {
                Button { Platform.copy(run.output); copied += 1; Toasts.shared.show(loc("Copied")) } label: { action("Copy", "doc.on.doc") }
                ShareLink(item: run.output) { action("Share", "square.and.arrow.up") }
                ExportButton(export: export) { action("Word", "doc.richtext") }.accessibilityLabel("Export to Word")
            }
            .buttonStyle(.plain)
            MarkdownView(run.output).padding(.top, 4)
        }
        .card()
        .sensoryFeedback(.success, trigger: copied)
    }

    private func action(_ title: LocalizedStringKey, _ icon: String) -> some View {
        VStack(spacing: 5) {
            Image(systemName: icon).font(.app(.body).weight(.semibold))
            Text(title).font(.app(.caption).weight(.semibold)).lineLimit(1)
        }
        .foregroundStyle(Color.brand)
        .frame(maxWidth: .infinity, minHeight: 56)
        .background(Color.brandSoft, in: .rect(cornerRadius: Metrics.smallRadius))
        .contentShape(.rect)
    }

    private func export() async throws -> URL {
        try await APIClient.shared.download("/api/tools/export", method: "POST", body: [
            "format": "docx", "content_markdown": .string(run.output), "title": .string(exportTitle),
        ], fileName: "\(exportName).docx")
    }
}
