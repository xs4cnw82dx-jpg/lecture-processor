import Foundation
import Observation
import SwiftUI

/// A batch as in the status list. The detail adds rows and diagnostics in `payload`.
struct BatchSummary: Identifiable, Equatable {
    var payload: JSONValue

    var id: String { payload.batch_id.string }
    var mode: String { payload.mode.string }
    var status: String { payload.status.string }
    var title: String { payload.batch_title.stringOrNil ?? loc("Batch") }
    var instant: Bool { payload.processing_strategy.string == "instant" }
    var archived: Bool { payload.archived.bool }
    var total: Int { max(0, payload.total_rows.int) }
    var completed: Int { max(0, payload.completed_rows.int) }
    var failed: Int { max(0, payload.failed_rows.int) }
    var canDownload: Bool { payload.can_download_zip.bool }
    var isDone: Bool { ["complete", "partial", "error"].contains(status) }
    /// Refunds and the email are sometimes settled after the batch itself.
    var needsPolling: Bool {
        !isDone || payload.credits_refund_pending.int > 0 || ["pending", "sending", "queued"].contains(payload.completion_email_status.string)
    }
    var apiPath: String { (instant ? "/api/instant-batch/jobs/" : "/api/batch/jobs/") + id.pathEscaped }
    var kind: String { [BatchMode(rawValue: mode)?.title ?? loc("Batch"), instant ? loc("Instant") : loc("Overnight")].joined(separator: " · ") }
    var progressText: String {
        let done = loc("\(completed) of \(total) completed")
        return failed > 0 ? "\(done) · \(loc("\(failed) failed"))" : done
    }

    static func badge(_ status: String) -> (text: LocalizedStringKey, tone: Tone, icon: String) {
        switch status {
        case "processing": ("Processing", .brand, "arrow.triangle.2.circlepath")
        case "complete": ("Completed", .success, "checkmark")
        case "partial": ("Completed with issues", .warning, "exclamationmark.triangle.fill")
        case "error": ("Failed", .danger, "exclamationmark.triangle.fill")
        default: ("Queued", .neutral, "clock")
        }
    }

    /// Hides technical text from the provider. The original is under "Technical details".
    nonisolated static func readable(_ message: String) -> String {
        func has(_ pattern: String) -> Bool { message.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil }
        if has("503|unavailable") { return loc("The AI service was temporarily unavailable while this batch was running.") }
        if has("timeout|timed out") { return loc("Processing took too long and was stopped.") }
        if has("traceback|exception|\\{.*[\"':']|\\bat \\w+\\.") { return loc("Processing could not be completed. The technical details have more information.") }
        return message
    }

    static func setArchived(_ id: String, _ archived: Bool) async throws -> JSONValue {
        try await APIClient.shared.json("PATCH", "/api/batch/jobs/\(id.pathEscaped)/visibility", body: ["archived": .bool(archived)])
    }
}

@Observable
final class BatchListModel {
    /// Of the page with new study material, which shows the last answer while it asks for a new one.
    private(set) static var hub = BatchListModel()
    static func forget() { hub = BatchListModel() }

    private(set) var items: [BatchSummary]?
    private(set) var error: APIError?
    @ObservationIgnored private var revision = 0

    var hasActive: Bool { items?.contains { !$0.isDone } ?? false }

    func load() async {
        let started = revision
        do {
            let answer = try await APIClient.shared.json("GET", "/api/batch/jobs", query: ["limit": "200"])
            // An answer from before a change to the visibility would bring back the old state.
            guard started == revision else { return }
            items = answer.batches.array.map(BatchSummary.init)
            error = nil
        } catch { if !APIError.isCancellation(error) { self.error = .from(error) } }
    }

    func setArchived(_ id: String, _ archived: Bool) async throws {
        let answer = try await BatchSummary.setArchived(id, archived)
        revision += 1
        guard let index = items?.firstIndex(where: { $0.id == id }) else { return }
        items?[index].payload["archived"] = answer.archived
    }
}

struct BatchProgressBar: View {
    var batch: BatchSummary
    var body: some View {
        GeometryReader { geometry in
            let total = CGFloat(max(1, batch.total)), done = CGFloat(min(batch.completed, batch.total)), failed = min(total - done, CGFloat(batch.failed))
            HStack(spacing: 0) {
                Rectangle().fill(Color.brand).frame(width: geometry.size.width * done / total)
                Rectangle().fill(Tone.danger.ink).frame(width: geometry.size.width * failed / total)
                Rectangle().fill(Color.line)
            }
        }
        .frame(height: 6)
        .clipShape(.capsule)
        .accessibilityElement()
        .accessibilityLabel(Text(verbatim: batch.progressText))
    }
}

struct BatchStatusBadge: View {
    var status: String
    var body: some View {
        let badge = BatchSummary.badge(status)
        Badge(badge.text, tone: badge.tone, icon: badge.icon)
    }
}
