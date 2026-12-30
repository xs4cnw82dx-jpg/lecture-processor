import Foundation
import Observation

/// Runs and races. The website has no place for them, so they stay on the device: one file per account.
@Observable
final class RunStore {
    static let shared = RunStore()

    private nonisolated struct Saved: Codable {
        var runs: [RunLog] = []
        var races: [RunRace] = []
        var maxHeartRate: Int?
    }

    private var saved = Saved()
    @ObservationIgnored private var uid = ""
    @ObservationIgnored private var folder: URL
    @ObservationIgnored private let files = DispatchQueue(label: "run-files", qos: .utility)

    init(folder: URL = URL.applicationSupportDirectory.appending(path: "Runs")) { self.folder = folder }

    /// Newest first.
    var runs: [RunLog] { saved.runs }
    /// Races that still have to be run, the nearest first.
    var races: [RunRace] { saved.races.filter { $0.daysLeft() >= 0 }.sorted { $0.date < $1.date } }
    /// Only what the user set or approved. The highest value of a run says little: an easy run never gets near the maximum.
    var maxHeartRate: Int? {
        get { saved.maxHeartRate }
        set { saved.maxHeartRate = newValue; save() }
    }
    func run(_ id: String) -> RunLog? { saved.runs.first { $0.id == id } }
    func race(_ id: String) -> RunRace? { saved.races.first { $0.id == id } }

    func activate() { load(AuthStore.shared.isSignedIn ? AuthStore.shared.account?.uid ?? "" : "") }
    func load(_ account: String) {
        guard account != uid else { return }
        uid = account
        saved = Saved()
        guard !uid.isEmpty, let data = try? Data(contentsOf: file) else { return }
        if let value = try? JSONDecoder().decode(Saved.self, from: data) { saved = value } else {
            // Keep a file that cannot be read instead of writing over it.
            try? FileManager.default.moveItem(at: file, to: file.deletingPathExtension().appendingPathExtension("unreadable-\(Int(Date.now.timeIntervalSince1970)).json"))
        }
    }

    /// Adds a run, or replaces the one it already knows.
    @discardableResult
    func save(_ run: RunLog) -> RunLog {
        let known = saved.runs.first { $0.id == run.id } == nil ? saved.runs.first { run.isSame(as: $0) } : nil
        let value = known.map { run.filled(from: $0) } ?? run
        saved.runs.removeAll { $0.id == value.id }
        saved.runs.insert(value, at: saved.runs.firstIndex { $0.date < value.date } ?? saved.runs.count)
        save()
        return value
    }
    func delete(_ run: RunLog) { saved.runs.removeAll { $0.id == run.id }; save() }
    func save(_ race: RunRace) { saved.races.removeAll { $0.id == race.id }; saved.races.append(race); save() }
    func delete(_ race: RunRace) { saved.races.removeAll { $0.id == race.id }; save() }

    private var file: URL {
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appending(path: "\(uid.fileNameSafe).json")
    }
    private func save() {
        guard !uid.isEmpty else { return }
        let copy = saved, target = file
        files.async { try? JSONEncoder().encode(copy).write(to: target, options: .atomic) }
    }
    /// Waits until everything is on disk.
    func flush() { files.sync {} }
}
