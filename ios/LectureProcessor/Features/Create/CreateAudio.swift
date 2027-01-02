import Foundation
import Observation

/// Audio that the server fetched from a lecture link. The server keeps it for about half an hour.
nonisolated struct CreateLinkAudio: Codable, Hashable, Sendable {
    var token: String
    var name: String
    var size: Int64
    var expiresAt: Date
    var source: String
    var isExpired: Bool { expiresAt.timeIntervalSinceNow < 30 }
}

nonisolated enum CreateAudio: Codable, Hashable, Sendable {
    case file(CreateFile)
    case link(CreateLinkAudio)

    var name: String { switch self { case .file(let file): file.name; case .link(let link): link.name } }
    var size: Int64 { switch self { case .file(let file): file.size; case .link(let link): link.size } }
    var file: CreateFile? { if case .file(let file) = self { file } else { nil } }
    var link: CreateLinkAudio? { if case .link(let link) = self { link } else { nil } }
}

/// The import, progress, preview and release routes for lecture links.
enum CreateLinkImport {
    static func run(_ address: String, status: @escaping (String) -> Void) async throws -> CreateLinkAudio {
        let source = address.trimmed
        guard !source.isEmpty else { throw APIError(message: loc("Paste the index.m3u8 address of the recording.")) }
        status(loc("Importing audio from the link…"))
        var answer = try await APIClient.shared.json("POST", "/api/import-audio-url", body: ["url": .string(source)])
        let job = answer.job_id.string
        let deadline = Date.now.addingTimeInterval(16 * 60)
        var attempt = 0.0, failures = 0
        while answer.audio_import_token.stringOrNil == nil {
            guard !job.isEmpty else { throw APIError(message: loc("The audio import did not start. Please try again.")) }
            guard Date.now < deadline else { throw APIError(message: loc("The audio import is taking longer than expected. Please try again.")) }
            attempt += 1
            try await Task.sleep(for: .seconds(min(5, 1 + attempt / 2)))
            do {
                answer = try await APIClient.shared.json("GET", "/api/import-audio-url/\(job.pathEscaped)")
                failures = 0
            } catch {
                // The import continues on the server when the phone has no connection for a moment.
                let error = APIError.from(error)
                failures += 1
                if error.status != 0 || error.code == "cancelled" || failures > 8 { throw error }
                continue
            }
            if answer.status.string == "error" { throw APIError(message: answer.error.stringOrNil.map(AppLanguage.server) ?? loc("The audio import failed.")) }
            if let text = answer.step_description.stringOrNil { status(AppLanguage.server(text)) }
        }
        let seconds = answer.expires_in_seconds.double
        return CreateLinkAudio(token: answer.audio_import_token.string, name: answer.file_name.stringOrNil ?? loc("Imported audio"),
                               size: Int64(answer.size_bytes.double), expiresAt: .now.addingTimeInterval(seconds > 0 ? seconds : 30 * 60), source: source)
    }

    static func release(_ audio: CreateLinkAudio) {
        Task { _ = try? await APIClient.shared.json("POST", "/api/import-audio-url/release", body: ["audio_import_token": .string(audio.token)]) }
    }

    static func download(_ audio: CreateLinkAudio) async throws -> URL {
        try await APIClient.shared.download("/api/import-audio-url/download", method: "POST",
                                            body: ["audio_import_token": .string(audio.token), "file_name": .string(audio.name)], fileName: audio.name)
    }
}

/// The recording of a form or a batch row: one file, or audio from a link.
@Observable
final class CreateAudioSlot {
    let id: String
    @ObservationIgnored let storage: CreateStorage
    @ObservationIgnored var onChange: () -> Void = {}
    private(set) var audio: CreateAudio?
    /// The address in the import field. It stays after a failure, so the user can correct it.
    var address = "" { didSet { if address != oldValue { onChange() } } }
    /// What is happening while a file is copied or a link is imported.
    private(set) var activity: String?
    var problem: String?
    @ObservationIgnored private var task: Task<Void, Never>?

    init(id: String, storage: CreateStorage, audio: CreateAudio? = nil, address: String = "") {
        self.id = id
        self.storage = storage
        self.audio = audio
        self.address = address
    }

    var isBusy: Bool { activity != nil }
    var isReady: Bool { audio != nil && !isBusy }

    func url(_ file: CreateFile) -> URL { storage.url(file, recordings: AudioRecorder.folder) }

    func choose(_ url: URL) {
        let heavy = AudioImport.convertible.contains(url.pathExtension.lowercased())
        start(heavy ? loc("Reading the sound…") : loc("Adding the file…")) { [storage] in .file(try await storage.add(url, as: .audio)) }
    }

    func useRecording(_ url: URL) {
        start(loc("Adding the recording…")) { .file(await CreateStorage.recording(url)) }
    }

    /// Sets a file that is already in the app.
    func use(_ file: CreateFile) { replace(with: .file(file)) }

    func importLink() {
        let address = address
        start(loc("Importing audio from the link…")) { [weak self] in
            .link(try await CreateLinkImport.run(address) { text in self?.activity = text })
        }
    }

    /// Waits for work in progress and imports a link again when its audio has expired.
    func prepare() async throws {
        await task?.value
        if let link = audio?.link, link.isExpired { address = link.source; audio = nil }
        if audio == nil, !address.trimmed.isEmpty {
            importLink()
            await task?.value
            if audio == nil { throw APIError(message: problem ?? loc("The audio could not be imported from the link.")) }
        }
    }

    /// Ends work in progress and keeps what was there before.
    func stop() {
        task?.cancel()
        task = nil
        activity = nil
    }

    func remove() {
        stop()
        problem = nil
        address = ""
        replace(with: nil)
    }

    /// The server no longer has the imported audio. Keeps the address for a new import.
    func forgetImport() {
        guard let link = audio?.link else { return }
        address = link.source
        audio = nil
        problem = loc("The imported audio has expired. Import it again.")
        onChange()
    }

    /// Sets audio from a saved draft or another row, without releasing anything.
    func adopt(_ audio: CreateAudio?) { self.audio = audio }

    /// Empties the slot without releasing the audio, because a job uses it now.
    func handOver() {
        audio = nil
        address = ""
        problem = nil
    }

    private func start(_ text: String, _ work: @escaping () async throws -> CreateAudio) {
        task?.cancel()
        problem = nil
        activity = text
        task = Task { [weak self] in
            do {
                let result = try await work()
                guard let self, !Task.isCancelled else {
                    if let link = result.link { CreateLinkImport.release(link) }
                    return
                }
                self.replace(with: result)
            } catch {
                guard let self, !Task.isCancelled, !APIError.isCancellation(error) else { return }
                self.problem = APIError.from(error).message
            }
            self?.activity = nil
        }
    }

    private func replace(with next: CreateAudio?) {
        if let old = audio?.link, old.token != next?.link?.token { CreateLinkImport.release(old) }
        if case .file = next { address = "" }
        audio = next
        onChange()
    }
}
