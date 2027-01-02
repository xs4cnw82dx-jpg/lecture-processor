import SwiftUI
import UserNotifications

/// One extraction or transcription. It lives outside the screen, so the user can leave
/// while it works, and the job and the last result survive closing the app.
@Observable
final class ToolRun {
    enum Phase: Equatable { case idle, uploading(Double), working(String), done, failed(String) }

    /// Is on disk. A new property has to be optional, or a result of before an update cannot be read.
    struct Saved: Codable {
        var jobID = "", source = "", output = "", draft = ""
        /// The app stopped during the upload, so what became of it has to be found out.
        var isUploading: Bool?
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
    private let uploadName: String
    private var jobID = ""
    private var isUploading = false
    private var task: Task<Void, Never>?
    private static var runs: [String: ToolRun] = [:]

    /// The run of this tool for the signed-in account.
    static func named(_ key: String) -> ToolRun {
        let uid = AuthStore.shared.account?.uid ?? "none"
        if let run = runs["\(uid)/\(key)"] { return run }
        let run = ToolRun(url: file(uid, key), uploadName: "tool-\(uid)-\(key)")
        runs["\(uid)/\(key)"] = run
        return run
    }
    private static func file(_ uid: String, _ key: String) -> URL { ToolsStorage.folder(uid).appending(path: "\(key).json") }

    /// Goes on with a run that was busy when the app stopped, also when nobody opens its page. The website keeps a result for half an hour.
    static func wake() {
        guard let uid = AuthStore.shared.account?.uid else { return }
        for key in ["transcriber"] + ReaderSource.allCases.map({ "reader-\($0.rawValue)" }) where runs["\(uid)/\(key)"] == nil {
            if let saved = ToolsStorage.read(Saved.self, from: file(uid, key)), !saved.jobID.isEmpty || saved.isUploading == true { _ = named(key) }
        }
    }

    private init(url: URL, uploadName: String) {
        (self.url, self.uploadName) = (url, uploadName)
        // Only an iPhone stops the app in the background. A Mac goes on until somebody quits it.
        for (name, isInFront) in [(Platform.isMac ? Platform.willQuit : Platform.didEnterBackground, false), (Platform.didBecomeActive, true)] {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in MainActor.assumeIsolated { self?.remind(isInFront: isInFront) } }
        }
        guard let saved = ToolsStorage.read(Saved.self, from: url) else { return }
        (jobID, source, output, draft) = (saved.jobID, saved.source, saved.output, saved.draft)
        if !output.isEmpty { phase = .done } else if !jobID.isEmpty { follow() } else if saved.isUploading == true { findUpload() }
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
        isUploading = true
        save()
        task = Task {
            // The system only takes over when the upload has begun.
            let time = BackgroundTime("Tool upload")
            defer { time.end() }
            var wasSent = false
            do {
                let answer = try await UploadSession.$name.withValue(uploadName) {
                    try await APIClient.shared.upload(path, fields: fields, files: files) { value in
                        if value >= 0.999 { wasSent = true }
                        if case .uploading = self.phase { self.phase = .uploading(value) }
                    }
                }
                isUploading = false
                if let id = answer.job_id.stringOrNil { began(id) } else { finish(answer) }
            } catch {
                let error = APIError.from(error)
                // The website cannot tell whether it has this one, so only the user can decide to send it again.
                fail(UploadFate.isUncertain(error, wasSent: wasSent) ? Self.unseen : error)
            }
        }
    }

    private func began(_ id: String) {
        (jobID, isUploading) = (id, false)
        save()
        follow()
        Task { await AppSession.shared.refresh() }
    }

    private static var unseen: APIError { APIError(message: loc("The app did not see this upload end. It may have been made and charged, and the website cannot tell. Start it again only if you need it.")) }

    /// The app stopped during the upload, and the system may have gone on with it.
    private func findUpload() {
        isUploading = true
        phase = .working(loc("Looking for the last upload…"))
        task = Task {
            while !Task.isCancelled {
                let isSending = await UploadSession.shared.isStillSending(named: uploadName)
                // What came in while the app was closed is handed over a moment after the question.
                if !isSending, UploadSession.answer(to: uploadName) == nil { try? await Task.sleep(for: .seconds(3)) }
                guard !Task.isCancelled, isUploading else { return }
                switch UploadFate.of(isSending: isSending, answer: UploadSession.answer(to: uploadName), job: nil, made: nil, asked: true, ended: nil) {
                case .job(let id): return began(id)
                case .sending: phase = .working(loc("The upload is still going on…"))
                case .refused(let answer): return fail(answer.error)
                case .cutOff: return fail(APIError(message: loc("The last upload was cut off. Start it again.")))
                case .made, .gone, .unknown, .tooSoon: return fail(Self.unseen)
                }
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    // MARK: Reminder

    /// When to say that a result has to be fetched, in seconds after leaving the app. iOS stops the app then, and the website keeps a result for half an hour.
    nonisolated static func reminders(for phase: Phase, isInFront: Bool) -> [TimeInterval] {
        guard !isInFront else { return [] }
        return switch phase {
        case .uploading: [300, 1200, 2400]
        case .working: [300, 1200]
        default: []
        }
    }

    private func remind(isInFront: Bool) {
        let center = UNUserNotificationCenter.current(), name = url.lastPathComponent, moments = Self.reminders(for: phase, isInFront: isInFront)
        let all = (0..<3).map { "\(name)-collect-\($0)" }
        center.removePendingNotificationRequests(withIdentifiers: all)
        center.removeDeliveredNotifications(withIdentifiers: all)
        guard !moments.isEmpty else { return }
        let content = UNMutableNotificationContent()
        content.title = loc("Open the app for your result")
        content.body = loc("The website keeps “\(source)” for half an hour after it is done.")
        content.sound = .default
        content.userInfo = userInfo
        // Without permission the system drops these. It does not ask for it, and there is no time to look: a Mac app is about to quit.
        for (index, moment) in moments.enumerated() { center.add(UNNotificationRequest(identifier: all[index], content: content, trigger: UNTimeIntervalNotificationTrigger(timeInterval: moment, repeats: false))) }
    }
    private var userInfo: [String: String] { ["tab": AppTab.more.rawValue, "tool": url.deletingPathExtension().lastPathComponent] }

    /// Stops waiting. A job that already started on the server ends there.
    func cancelUpload() {
        guard case .uploading = phase else { return }
        task?.cancel()
        (phase, isUploading) = (.idle, false)
        save()
    }

    func clear() {
        task?.cancel()
        (jobID, output, source, needsCredits, phase, isUploading) = ("", "", "", false, .idle, false)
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
                    case "error": return fail(APIError(message: (answer.error.stringOrNil ?? answer.step_description.stringOrNil).map(AppLanguage.server) ?? loc("Processing failed. Please try again.")))
                    default: phase = .working(answer.step_description.stringOrNil.map(AppLanguage.server) ?? loc("Working…"))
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
        (jobID, isUploading) = ("", false)
        phase = output.isEmpty ? .failed(loc("The result was empty. Please try again.")) : .done
        save()
        remind(isInFront: true)
        announce(loc("“\(source)” is ready."))
        Task { await AppSession.shared.refresh() }
    }

    private func fail(_ error: APIError) {
        guard error.code != "cancelled" else { return }
        (jobID, isUploading) = ("", false)
        needsCredits = error.needsCredits
        phase = .failed(error.message)
        save()
        remind(isInFront: true)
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
        content.userInfo = userInfo
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: url.lastPathComponent, content: content, trigger: nil))
    }

    private func save() {
        try? ToolsStorage.write(Saved(jobID: jobID, source: source, output: output, draft: draft, isUploading: isUploading), to: url)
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
                // After the last byte the website can already be making it.
                if value < 0.999 { Button("Cancel upload") { run.cancelUpload() }.font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.brand).buttonStyle(AreaButtonStyle(width: 44, height: 44)) }
            case .working(let step):
                HStack(spacing: 12) {
                    ProgressView()
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: step).font(.app(.headline))
                        Text("You can leave this screen. Open the app within half an hour after it is done, because the website does not keep the result longer.").font(.app(.footnote)).foregroundStyle(Color.muted)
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
