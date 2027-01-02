import Foundation
import Observation

/// The forms, drafts and uploads of one account. They live longer than the screens that show them.
@Observable
final class CreateCenter {
    @ObservationIgnored private static var shared: CreateCenter?

    static func current() -> CreateCenter {
        let uid = AuthStore.shared.account?.uid ?? ""
        if let shared, shared.uid == uid { return shared }
        let center = CreateCenter(uid: uid)
        shared = center
        return center
    }

    let uid: String
    @ObservationIgnored let storage: CreateStorage
    /// After "too many requests": when the server accepts a new upload.
    private(set) var blockedUntil: Date?
    private(set) var forms: [CreateMode: CreateModel] = [:]
    private(set) var batches: [BatchMode: BatchModel] = [:]

    private init(uid: String) {
        self.uid = uid
        storage = CreateStorage(account: uid)
        storage.cleanUp()
        for mode in CreateMode.allCases { forms[mode] = CreateModel(mode: mode, center: self) }
        for mode in BatchMode.allCases { batches[mode] = BatchModel(mode: mode, center: self) }
    }

    func form(_ mode: CreateMode) -> CreateModel { forms[mode]! }
    func batch(_ mode: BatchMode) -> BatchModel { batches[mode]! }

    /// Recordings that a form or batch refers to.
    var recordingsInUse: Set<String> {
        let files = forms.values.compactMap(\.audio.audio?.file) + batches.values.flatMap { $0.rows.compactMap(\.audio.audio?.file) }
        return Set(files.filter(\.isRecording).map(\.path))
    }

    func forgetRecording(_ path: String) {
        let slots = forms.values.map(\.audio) + batches.values.flatMap { $0.rows.map(\.audio) }
        for slot in slots where slot.audio?.file?.isRecording == true && slot.audio?.file?.path == path { slot.remove() }
    }

    // MARK: Uploading

    func upload(_ path: String, fields: [(String, String)], files: [UploadFile], progress: @escaping (Double) -> Void) async throws -> JSONValue {
        try await APIClient.shared.upload(path, fields: fields, files: files, progress: progress)
    }

    func uploadFile(_ field: String, _ file: CreateFile) -> UploadFile {
        let url = storage.url(file, recordings: AudioRecorder.folder)
        // The server drops all characters outside ASCII from a name and then needs a stem to keep the extension.
        let stem = (file.name as NSString).deletingPathExtension
        let hasPlainName = stem.unicodeScalars.contains { $0.isASCII && $0.properties.isAlphabetic || ("0"..."9").contains($0) }
        return UploadFile(field: field, url: url, fileName: hasPlainName ? file.name : "\(field).\(url.pathExtension.lowercased())")
    }

    func languageFields(_ language: CreateLanguage?, always custom: Bool = false) -> [(String, String)] {
        let session = AppSession.shared
        let value = language ?? CreateLanguage(key: session.outputLanguage, custom: session.outputLanguageCustom)
        var fields = [("output_language", value.key)]
        if value.key == "other" || custom { fields.append(("output_language_custom", value.key == "other" ? String(value.custom.trimmed.prefix(40)) : "")) }
        return fields
    }

    /// For a batch, which can be sent again without harm: the connection failed or a proxy gave up.
    static func isUncertain(_ error: Error) -> Bool { UploadFate.isUncertain(.from(error), wasSent: true) }

    func noteFailure(_ error: APIError) {
        if error.status == 429, let seconds = error.retryAfter, seconds > 0 { blockedUntil = .now.addingTimeInterval(seconds) }
        if error.needsCredits { Task { await AppSession.shared.refresh() } }
    }

    // MARK: Preferences

    private var toolsKey: String { "createStudyTools-\(uid)" }
    var rememberedTools: CreateStudyTools { CreateStudyTools(features: UserDefaults.standard.string(forKey: toolsKey) ?? "both") }
    func rememberTools(_ features: String) { UserDefaults.standard.set(features, forKey: toolsKey) }

    // MARK: Submitted work

    static func sentKey(_ id: String) -> String { "sent-\(id)" }

    func sentForm(_ job: String) -> CreateDraft? { storage.read(Self.sentKey(job)) }
    func sentBatch(_ batch: String) -> BatchDraft? { storage.read(Self.sentKey(batch)) }
    func deleteSent(_ id: String) { storage.delete(Self.sentKey(id)) }
    /// The card of a failed job does not come back at the next start. Its files stay as long as the others.
    func hideSent(_ id: String) {
        guard var draft = sentForm(id) else { return }
        draft.isHidden = true
        storage.write(draft, key: Self.sentKey(id))
    }

    /// Puts the files and settings of a failed job back in its form.
    func restore(job: String, mode: CreateMode) -> Bool {
        guard var draft = sentForm(job) else { return false }
        (draft.sentAt, draft.mode, draft.isHidden) = (nil, nil, nil)
        // The server used up the imported audio of the failed job.
        if case .link(let link) = draft.audio { draft.audio = nil; draft.address = link.source }
        let form = form(mode)
        form.reset()
        form.apply(draft)
        form.saveNow()
        deleteSent(job)
        return true
    }

    // MARK: Names of batch rows

    /// The server numbers the rows of a batch. The app remembers which file was which.
    private struct RowNames: Codable { var batch: String; var names: [String: String] }

    func rowNames(_ batch: String) -> [String: String] {
        (storage.read("row-names", as: [RowNames].self) ?? []).first { $0.batch == batch }?.names ?? [:]
    }
    func remember(rowNames names: [String: String], batch: String) {
        var all = (storage.read("row-names", as: [RowNames].self) ?? []).filter { $0.batch != batch }
        all.insert(RowNames(batch: batch, names: names), at: 0)
        storage.write(Array(all.prefix(60)), key: "row-names")
    }
}
