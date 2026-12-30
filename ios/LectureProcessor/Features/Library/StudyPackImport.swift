import SwiftUI

/// Study packs that came with a file over the cable. They become packs on the account after a yes, in folders.
@Observable
final class StudyPackImport {
    static let shared = StudyPackImport()

    /// How far it is, while packs are made.
    private(set) var progress: (done: Int, total: Int)?
    private(set) var waiting: JSONValue?
    @ObservationIgnored private var uid = ""
    /// What was made already, by the id in the file. Going on after a lost connection makes no doubles.
    @ObservationIgnored private var made: [String: String] = [:]
    @ObservationIgnored private let root: URL

    init(root: URL = URL.applicationSupportDirectory.appending(path: "Listening")) { self.root = root }

    private var incoming: URL { root.appending(path: "packs-incoming.json") }
    private var file: URL { root.appending(path: "packs-\(uid.fileNameSafe).json") }
    private var ledger: URL { root.appending(path: "packs-\(uid.fileNameSafe)-made.json") }

    var packs: [JSONValue] { waiting?.packs.array ?? [] }
    var isStarted: Bool { !made.isEmpty }
    var counts: (cards: Int, questions: Int) { packs.reduce((0, 0)) { ($0.0 + $1.flashcards.array.count, $0.1 + $1.test_questions.array.count) } }

    func activate() {
        let account = AuthStore.shared.isSignedIn ? AuthStore.shared.account?.uid ?? "" : ""
        load(account)
    }
    func load(_ account: String) {
        if account != uid { (uid, waiting, made) = (account, nil, [:]) }
        guard !uid.isEmpty, progress == nil else { return }
        if FileManager.default.fileExists(atPath: incoming.path) {
            // A new file takes the place of the one that waited.
            for old in [file, ledger] { try? FileManager.default.removeItem(at: old) }
            try? FileManager.default.moveItem(at: incoming, to: file)
            (waiting, made) = (nil, [:])
        }
        guard waiting == nil, let data = try? Data(contentsOf: file) else { return }
        waiting = (try? JSONDecoder().decode(JSONValue.self, from: data)).flatMap { Self.isUsable($0) ? $0 : nil }
        made = ToolsStorage.read([String: String].self, from: ledger) ?? [:]
    }
    /// Every pack needs an id, a title, something to study, and a folder that is in the file.
    static func isUsable(_ value: JSONValue) -> Bool {
        let folders = Set(value.folders.array.map(\.id.string)), packs = value.packs.array
        return !packs.isEmpty && Set(packs.map(\.id.string)).count == packs.count && packs.allSatisfy { pack in
            !pack.id.string.isEmpty && !pack.title.string.isEmpty && !(pack.flashcards.array.isEmpty && pack.test_questions.array.isEmpty)
                && pack.flashcards.array.count <= LibraryLimits.items && pack.test_questions.array.count <= LibraryLimits.items && pack.folder_id.stringOrNil.map(folders.contains) != false
        }
    }
    func discard() {
        for old in [file, ledger] { try? FileManager.default.removeItem(at: old) }
        (waiting, made) = (nil, [:])
    }

    func add() async throws {
        guard let value = waiting, progress == nil else { return }
        let folders = value.folders.array, packs = value.packs.array, account = uid
        progress = (made.count, folders.count + packs.count)
        defer { progress = nil }
        func remember(_ key: String, _ id: String) throws {
            guard account == uid else { throw CancellationError() }
            made[key] = id
            try? ToolsStorage.write(made, to: ledger)
            progress = (made.count, folders.count + packs.count)
        }
        // Folders are in the file from the top down.
        for folder in folders where made["folder-" + folder.id.string] == nil {
            var body: JSONValue = ["name": folder.name]
            if let parent = folder.parent_id.stringOrNil { guard let id = made["folder-" + parent] else { continue }; body["parent_folder_id"] = .string(id) }
            let id = try await APIClient.shared.json("POST", "/api/study-folders", body: body).folder_id.string
            guard !id.isEmpty else { throw APIError(message: loc("The website did not make a folder. Try again in a moment.")) }
            try remember("folder-" + folder.id.string, id)
        }
        for pack in packs where made["pack-" + pack.id.string] == nil {
            var body: JSONValue = ["title": pack.title, "flashcards": pack.flashcards, "test_questions": pack.test_questions]
            for key in ["course", "subject", "semester", "block"] { if let text = pack[key].stringOrNil { body[key] = .string(text) } }
            if let folder = pack.folder_id.stringOrNil, let id = made["folder-" + folder] { body["folder_id"] = .string(id) }
            let id = try await APIClient.shared.json("POST", "/api/study-packs", body: body, timeout: 60).study_pack_id.string
            guard !id.isEmpty else { throw APIError(message: loc("The website did not make a pack. Try again in a moment.")) }
            try remember("pack-" + pack.id.string, id)
        }
        // The spoken note about the same subject opens its pack.
        for pack in packs { if let note = pack.note_id.stringOrNil, let id = made["pack-" + pack.id.string] { VoiceShelf.shared.link(note, packID: id) } }
        discard()
        await LibraryStore.shared.reload()
    }
}

/// On the Study tab, until the packs are added.
struct StudyPackImportCard: View {
    @State private var error: APIError?
    @State private var asksDiscard = false
    private var waiting: StudyPackImport { .shared }

    var body: some View {
        if !waiting.packs.isEmpty {
            let counts = waiting.counts
            VStack(alignment: .leading, spacing: 14) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("New study packs").font(.subheadline.weight(.semibold)).foregroundStyle(Color.brand)
                    Text(verbatim: waiting.waiting?.title.stringOrNil ?? loc("Study packs")).font(.title3.bold()).foregroundStyle(Color.ink)
                    Text(waiting.packs.count == 1 ? "1 pack with \(counts.cards) flashcards and \(counts.questions) questions" : "\(waiting.packs.count) packs with \(counts.cards) flashcards and \(counts.questions) questions").font(.subheadline).foregroundStyle(Color.muted)
                }
                if let progress = waiting.progress {
                    ProgressView(value: Double(progress.done), total: Double(max(1, progress.total))) { Text("\(progress.done) of \(progress.total)").font(.footnote.monospacedDigit()).foregroundStyle(Color.muted) }.tint(.brand)
                    Text("Keep the app open until this is done.").font(.footnote).foregroundStyle(Color.muted)
                } else {
                    Button(waiting.isStarted ? "Go on adding" : "Add to my library") { add() }.buttonStyle(.primary)
                    Button("Not now") { asksDiscard = true }.font(.subheadline.weight(.medium)).foregroundStyle(Color.muted).buttonStyle(AreaButtonStyle(width: 44, height: 40, isWide: true))
                }
            }
            .card()
            .alert("Remove this offer?", isPresented: $asksDiscard) {
                Button("Remove", role: .destructive) { withAnimation { waiting.discard() } }
                Button("Keep", role: .cancel) {}
            } message: { Text("Packs that were already added stay in your library.") }
            .errorAlert($error)
        }
    }
    private func add() {
        ScreenAwake.set("packs", true)
        Task {
            defer { ScreenAwake.set("packs", false) }
            let count = waiting.packs.count
            do { try await waiting.add(); Toasts.shared.show(count == 1 ? loc("1 study pack added") : loc("\(count) study packs added")) } catch { if !APIError.isCancellation(error) { self.error = .from(error) } }
        }
    }
}
