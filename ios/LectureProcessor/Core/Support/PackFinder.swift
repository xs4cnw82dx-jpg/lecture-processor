import Foundation

/// Finds the study pack that a finished job made, because the status route does not name it.
enum PackFinder {
    struct Pack { var id: String; var title: String }

    /// `after` is a server time. `notes` is the result of the job, to tell packs with the same title apart.
    static func find(title: String, mode: String, after: Double, notes: String?) async -> Pack? { try? await search(title: title, mode: mode, after: after, notes: notes) }
    /// The same, but it tells when it could not look.
    static func search(title: String, mode: String, after: Double, notes: String?) async throws -> Pack? {
        let packs = try await APIClient.shared.json("GET", "/api/study-packs", query: ["limit": "30"]).study_packs.array
        let matches = packs.filter { (title.isEmpty || $0.title.string == title) && $0.mode.string == mode && $0.created_at.double >= after }
            .map { Pack(id: $0.study_pack_id.string, title: $0.title.string) }
        guard matches.count > 1 || title.isEmpty, let notes else { return matches.first }
        for match in matches {
            if let text = try? await APIClient.shared.json("GET", "/api/study-packs/\(match.id.pathEscaped)").notes_markdown.stringOrNil, notes.hasPrefix(text) { return match }
        }
        return title.isEmpty ? nil : matches.first
    }

    /// A voice note gets its title from its content, but it keeps the id of the job with its audio.
    static func voiceNote(jobID: String, after: Double) async throws -> Pack? {
        let packs = try await APIClient.shared.json("GET", "/api/study-packs", query: ["limit": "30"]).study_packs.array
        for pack in packs.filter({ $0.mode.string == "voice-note" && $0.created_at.double >= after }).prefix(5) {
            let id = pack.study_pack_id.string
            guard let detail = try? await APIClient.shared.json("GET", "/api/study-packs/\(id.pathEscaped)") else { continue }
            if detail.audio_sessions.array.contains(where: { $0.session_id.string == jobID }) { return Pack(id: id, title: pack.title.string) }
        }
        return nil
    }

    static func find(for job: RuntimeJob) async -> Pack? { try? await search(for: job) }
    static func search(for job: RuntimeJob) async throws -> Pack? {
        // The clocks of the phone and the server can differ by some minutes.
        let after = job.startedAt - 600
        switch job.mode {
        case "lecture-notes", "slides-only", "interview": return try await search(title: job.title, mode: job.mode, after: after, notes: job.payload.result.stringOrNil)
        case "voice-note": return try await voiceNote(jobID: job.id, after: after)
        default: return nil
        }
    }
}
