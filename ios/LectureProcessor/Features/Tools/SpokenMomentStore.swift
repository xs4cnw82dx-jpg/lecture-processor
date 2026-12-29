import Foundation
import Observation
import UIKit

/// The moments found in voice notes and what the user did with them. Stays on this device.
@Observable
final class SpokenMomentStore {
    nonisolated struct Entry: Codable, Identifiable, Hashable, Sendable {
        nonisolated enum Status: String, Codable, Sendable { case open, hidden, reminders, calendar }
        var moment: SpokenMoment
        var status = Status.open
        var id: String { moment.id }
    }
    /// What the prompt shows.
    struct Prompt: Identifiable {
        var noteID: String
        var noteTitle: String
        var moments: [SpokenMoment]
        var id: String { noteID }
    }

    static let shared = SpokenMomentStore()
    static let switchKey = "findsMoments"

    private(set) var entries: [String: [Entry]] = [:]
    var prompt: Prompt?
    @ObservationIgnored private var uid = ""
    @ObservationIgnored private var waiting: [Prompt] = []
    @ObservationIgnored private var presenting: Task<Void, Never>?

    static var isOn: Bool { UserDefaults.standard.object(forKey: switchKey) as? Bool ?? true }

    private var file: URL {
        let folder = URL.applicationSupportDirectory.appending(path: "Moments")
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appending(path: "\(uid.fileNameSafe).json")
    }

    func activate() {
        let account = AuthStore.shared.isSignedIn ? AuthStore.shared.account?.uid ?? "" : ""
        guard account != uid else { return }
        uid = account
        presenting?.cancel()
        presenting = nil
        (waiting, prompt) = ([], nil)
        entries = uid.isEmpty ? [:] : (try? JSONDecoder().decode([String: [Entry]].self, from: Data(contentsOf: file))) ?? [:]
    }
    private func save() { if !uid.isEmpty { try? JSONEncoder().encode(entries).write(to: file, options: .atomic) } }

    /// Moments of a note that are still ahead, for the card on the note.
    func current(_ noteID: String) -> [Entry] {
        (entries[noteID] ?? []).filter { $0.status != .hidden && ($0.moment.start > .now || ($0.moment.hasTime == false && Calendar.current.isDateInToday($0.moment.start))) }
    }

    /// Looks through a new transcript. `spokenAt` decides what "tomorrow" means.
    func read(_ transcript: String, spokenAt: Date, noteID: String, title: String, asks: Bool) {
        activate()
        guard Self.isOn, !uid.isEmpty, !noteID.isEmpty else { return }
        let known = Set((entries[noteID] ?? []).map(\.id))
        let found = SpokenDateReader(reference: spokenAt).moments(in: transcript).filter { $0.start > .now || !$0.hasTime && $0.start >= Calendar.current.startOfDay(for: .now) }
            .map { moment in var copy = moment; if copy.title.isEmpty { copy.title = title }; return copy }.filter { !known.contains($0.id) }
        guard !found.isEmpty || entries[noteID] == nil else { return }
        entries[noteID, default: []] += found.map { Entry(moment: $0) }
        save()
        if asks, !found.isEmpty { waiting.append(Prompt(noteID: noteID, noteTitle: title, moments: found)); present() }
    }

    func ask(about noteID: String, title: String) {
        let open = current(noteID).filter { $0.status == .open }.map(\.moment)
        if !open.isEmpty { prompt = Prompt(noteID: noteID, noteTitle: title, moments: open) }
    }

    func set(_ status: Entry.Status, _ momentID: String, in noteID: String) {
        guard let index = entries[noteID]?.firstIndex(where: { $0.id == momentID }) else { return }
        entries[noteID]?[index].status = status
        save()
    }
    func forget(_ noteID: String) { entries[noteID] = nil; save() }

    /// Waits until no other sheet or dialog is open and the app is in front.
    private func present() {
        guard presenting == nil else { return }
        presenting = Task { [weak self] in
            while !Task.isCancelled, let self, !self.waiting.isEmpty {
                if self.prompt == nil, UIApplication.shared.applicationState == .active, !Self.isCovered { self.prompt = self.waiting.removeFirst() }
                try? await Task.sleep(for: .seconds(0.8))
            }
            self?.presenting = nil
        }
    }
    private static var isCovered: Bool {
        let window = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
        return window?.rootViewController?.presentedViewController != nil
    }
}
