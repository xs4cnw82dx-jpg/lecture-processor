import Foundation
import Observation
import UserNotifications

/// A processing job on the server, as returned by /status and /api/runtime-jobs/active.
struct RuntimeJob: Identifiable, Equatable {
    var id: String
    var mode: String
    var status: String
    var step: Int
    var stepDescription: String
    var title: String
    var startedAt: Double
    var packID: String
    var error: String
    /// The complete answer of /status, for results that only exist there.
    var payload: JSONValue = .null

    var isActive: Bool { ["queued", "starting", "processing"].contains(status) }
    var isComplete: Bool { status == "complete" }

    init(id: String, mode: String, title: String) {
        self.id = id
        self.mode = mode
        self.title = title
        status = "queued"
        step = 0
        stepDescription = ""
        startedAt = Date.now.timeIntervalSince1970
        packID = ""
        error = ""
    }

    mutating func update(_ value: JSONValue) {
        payload = value
        status = value.status.stringOrNil?.lowercased() ?? status
        step = value.step.intOrNil ?? step
        stepDescription = value.step_description.stringOrNil.map(AppLanguage.server) ?? stepDescription
        title = value.study_pack_title.stringOrNil ?? title
        packID = value.study_pack_id.stringOrNil ?? packID
        mode = value.mode.stringOrNil ?? mode
        startedAt = value.started_at.doubleOrNil ?? startedAt
        error = AppLanguage.server(value.error.string)
    }
}

/// Follows running jobs across screens and notifies when one ends.
@Observable
final class JobCenter {
    static let shared = JobCenter()

    private(set) var jobs: [RuntimeJob] = []
    /// Increases when a job finishes, so lists can reload with `.onChange`.
    private(set) var finishedCount = 0
    private var polls: [String: Task<Void, Never>] = [:]

    var active: [RuntimeJob] { jobs.filter(\.isActive).sorted { $0.startedAt > $1.startedAt } }
    func job(_ id: String) -> RuntimeJob? { jobs.first { $0.id == id } }

    /// Starts following a job that the app just created.
    func track(id: String, mode: String, title: String) {
        guard !id.isEmpty else { return }
        if job(id) == nil { jobs.append(RuntimeJob(id: id, mode: mode, title: title)) }
        poll(id)
        askForNotifications()
    }

    private func askForNotifications() {
        #if DEBUG
        // Nobody can answer the system prompt in an automated screenshot run, and it stays on top of every app.
        if UserDefaults.standard.bool(forKey: "LPAutoSignIn") { return }
        #endif
        Task { await Platform.askForNotifications() }
    }

    /// Picks up jobs that were started earlier or on the website.
    func resume() async {
        ToolRun.wake()
        guard let answer = try? await APIClient.shared.json("GET", "/api/runtime-jobs/active") else { return }
        for value in answer.jobs.array {
            let id = value.job_id.string
            // What is added to another voice note is not a note of its own, so nobody waits for this one.
            guard !id.isEmpty, !VoiceNoteStore.shared.recordings.contains(where: { $0.jobID == id && $0.target != nil }) else { continue }
            if let index = jobs.firstIndex(where: { $0.id == id }) { jobs[index].update(value) } else {
                var job = RuntimeJob(id: id, mode: value.mode.string, title: value.study_pack_title.string)
                job.update(value)
                jobs.append(job)
            }
            poll(id)
        }
    }

    /// Shows a job that ended while the app was closed, as the server knows it.
    func take(_ id: String, _ value: JSONValue) {
        guard job(id) == nil else { return }
        var job = RuntimeJob(id: id, mode: value.mode.string, title: value.study_pack_title.string)
        job.update(value)
        jobs.append(job)
        if job.isActive { poll(id) }
    }

    func dismiss(_ id: String) {
        polls.removeValue(forKey: id)?.cancel()
        jobs.removeAll { $0.id == id }
    }

    func reset() {
        polls.values.forEach { $0.cancel() }
        polls = [:]
        jobs = []
    }

    private func poll(_ id: String) {
        guard polls[id] == nil else { return }
        polls[id] = Task { [weak self] in
            var failures = 0, missing = 0
            while !Task.isCancelled {
                do {
                    let answer = try await APIClient.shared.json("GET", "/status/\(id.pathEscaped)")
                    (failures, missing) = (0, 0)
                    guard let self, !Task.isCancelled, var job = self.job(id) else { return }
                    job.update(answer)
                    if job.isComplete, job.packID.isEmpty { job.packID = await PackFinder.find(for: job)?.id ?? "" }
                    guard !Task.isCancelled, let index = self.jobs.firstIndex(where: { $0.id == id }) else { return }
                    self.jobs[index] = job
                    if !job.isActive {
                        self.finish(job)
                        return
                    }
                } catch {
                    let error = APIError.from(error)
                    // Stopped from outside, or the account changed. Without a task here it can be followed again.
                    if error.code == "cancelled" { if !Task.isCancelled { self?.polls[id] = nil }; return }
                    failures += 1
                    missing = error.status == 404 ? missing + 1 : 0
                    // A 404 is often temporary while the server restarts, so it needs several tries. But half an hour after a job ended
                    // the server forgets it as well, so what it made may already be in the library.
                    if error.status == 404, missing >= 3 {
                        guard let self, let job = self.job(id) else { return }
                        do {
                            if let pack = try await PackFinder.search(for: job) {
                                guard !Task.isCancelled, let index = self.jobs.firstIndex(where: { $0.id == id }) else { return }
                                (self.jobs[index].status, self.jobs[index].packID, self.jobs[index].error) = ("complete", pack.id, "")
                                // What the server said last was about a job that still ran.
                                self.jobs[index].payload = .null
                                self.finish(self.jobs[index])
                                return
                            }
                        } catch { missing -= 1 }
                    }
                    if error.status == 403 || missing >= 8 {
                        guard let self, let index = self.jobs.firstIndex(where: { $0.id == id }) else { return }
                        self.jobs[index].status = "error"
                        self.jobs[index].error = error.status == 404 ? loc("The website does not know this job any more. Look in your library before you try again, because it can be finished.") : error.message
                        self.finish(self.jobs[index])
                        return
                    }
                }
                // Behind another app nobody watches the steps. The notification at the end still comes soon.
                try? await Task.sleep(for: .seconds(max(Platform.isMac && !Platform.isActive ? 8 : 0, min(20, 2.5 + Double(failures) * 3))))
            }
        }
    }

    /// What the notification opens. Without a pack that is the job itself, with the reason and a way to try again.
    static func link(of job: RuntimeJob) -> [String: String] {
        if job.packID.isEmpty { return ["job": job.id] }
        return job.mode == "voice-note" ? ["voice": job.packID, "pack": job.packID] : ["pack": job.packID]
    }

    private func finish(_ job: RuntimeJob) {
        polls[job.id] = nil
        finishedCount += 1
        let content = UNMutableNotificationContent()
        content.title = job.isComplete ? loc("Processing complete") : loc("Processing failed")
        content.body = job.isComplete ? loc("“\(job.title)” is ready.") : (job.error.isEmpty ? loc("“\(job.title)” did not finish.") : job.error)
        content.sound = .default
        content.userInfo = Self.link(of: job)
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: job.id, content: content, trigger: nil))
        Task { await AppSession.shared.refresh() }
    }
}
