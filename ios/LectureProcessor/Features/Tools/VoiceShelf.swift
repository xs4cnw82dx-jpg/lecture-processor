import AVFoundation
import SwiftUI

/// A folder for voice notes. Folders are on this device: the website keeps voice notes in one list.
nonisolated struct VoiceFolder: Codable, Hashable, Identifiable, Sendable {
    var id = UUID().uuidString
    var name: String
    var parentID: String?
}

/// A spoken note that came with a file: audio and text on this device, without a transcript on the server.
nonisolated struct ListenNote: Codable, Hashable, Identifiable, Sendable {
    var id: String
    var title: String
    var about = ""
    /// File name in the audio folder.
    var file: String
    var seconds: Double
    var order = 0
    var createdAt = Date.now.timeIntervalSince1970
    /// The study pack about the same subject.
    var packID: String?
    /// Where listening stopped.
    var position = 0.0
    var isDone = false
    /// Where it goes on. One that was stopped in its first or last words starts from the beginning.
    var start: Double { position > 3 && (seconds == 0 || position < seconds - 12) ? position : 0 }

    func matches(_ query: String) -> Bool { [title, about].haveWords(of: query) }
}

/// What is said, by paragraph, with the moment each sentence begins.
nonisolated struct ListenText: Codable, Hashable, Sendable {
    nonisolated struct Sentence: Codable, Hashable, Sendable { var start: Double; var text: String }
    var paragraphs: [[Sentence]] = []
    var plain: String { paragraphs.map { $0.map(\.text).joined(separator: " ") }.joined(separator: "\n\n") }
    /// The first sentence in which all words are said, or else the first one about them in a paragraph that has them all.
    func find(_ search: String) -> Sentence? {
        if let sentence = paragraphs.lazy.joined().first(where: { $0.text.hasWords(of: search) }) { return sentence }
        let words = search.searchWords
        return paragraphs.first { $0.map(\.text).haveWords(of: search) }?.first { sentence in words.contains { sentence.text.localizedStandardContains($0) } }
    }
    /// The paragraph and sentence at a moment.
    func place(at time: Double) -> (paragraph: Int, sentence: Int)? {
        for (index, sentences) in paragraphs.enumerated().reversed() where (sentences.first?.start ?? .infinity) <= time {
            return sentences.lastIndex { $0.start <= time }.map { (index, $0) }
        }
        return nil
    }
}

/// Folders for all voice notes, and the spoken notes on this device.
@Observable
final class VoiceShelf {
    static let shared = VoiceShelf()

    private nonisolated struct Saved: Codable {
        var folders: [VoiceFolder] = []
        /// The folder of a voice note or a spoken note, by id. Without one it is in the main list.
        var places: [String: String] = [:]
        var notes: [ListenNote] = []
        /// Packs of notes that are still to come, by note. Packs and recordings can arrive in any order.
        var links: [String: String]?
    }
    private var saved = Saved()
    @ObservationIgnored private var uid = ""
    @ObservationIgnored private var root: URL
    @ObservationIgnored private var savedAt = Date.distantPast
    /// Goes on with the next note of the folder when one ends.
    var goesOn: Bool = UserDefaults.standard.object(forKey: "listenGoesOn") as? Bool ?? true { didSet { UserDefaults.standard.set(goesOn, forKey: "listenGoesOn") } }

    static let playerPrefix = "listen-"

    init(root: URL = URL.applicationSupportDirectory.appending(path: "Listening")) { self.root = root }

    var folders: [VoiceFolder] { saved.folders }
    var notes: [ListenNote] { saved.notes }

    // MARK: Reading

    func activate() { load(AuthStore.shared.isSignedIn ? AuthStore.shared.account?.uid ?? "" : "") }
    func load(_ account: String) {
        guard account != uid else { return }
        uid = account
        texts = [:]
        saved = uid.isEmpty ? Saved() : ToolsStorage.read(Saved.self, from: file) ?? Saved()
    }
    private var home: URL {
        let url = root.appending(path: uid.fileNameSafe)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }
    private var file: URL { home.appending(path: "shelf.json") }
    private func folder(named name: String) -> URL {
        var url = home.appending(path: name)
        if !FileManager.default.fileExists(atPath: url.path) {
            try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
            // Hours of audio would fill the backup, and can be put back with the same file.
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try? url.setResourceValues(values)
        }
        return url
    }
    func audio(_ note: ListenNote) -> URL { folder(named: "audio").appending(path: note.file) }
    /// The audio is not in the backup, so on another phone only the list came along.
    func hasAudio(_ note: ListenNote) -> Bool { FileManager.default.fileExists(atPath: audio(note).path) }
    static var missingAudio: APIError { APIError(message: loc("The audio of this note is not on this phone. Put the file with spoken notes on it again.")) }
    func text(_ note: ListenNote) -> ListenText { ToolsStorage.read(ListenText.self, from: folder(named: "text").appending(path: note.id.fileNameSafe + ".json")) ?? ListenText() }

    /// What is said in each note. Read once, at the first search.
    @ObservationIgnored private var texts: [String: ListenText] = [:]
    /// Where the words of a search are said, by note.
    func find(_ search: String) async -> [String: ListenText.Sentence] {
        let folder = folder(named: "text"), account = uid
        let (found, all) = await Self.find(search, in: saved.notes.map(\.id), folder: folder, known: texts)
        if account == uid { texts = all }
        return found
    }
    @concurrent private static func find(_ search: String, in ids: [String], folder: URL, known: [String: ListenText]) async -> (found: [String: ListenText.Sentence], texts: [String: ListenText]) {
        var found: [String: ListenText.Sentence] = [:], texts = known
        for id in ids {
            if Task.isCancelled { break }
            let text = texts[id] ?? ToolsStorage.read(ListenText.self, from: folder.appending(path: id.fileNameSafe + ".json")) ?? ListenText()
            texts[id] = text
            found[id] = text.find(search)
        }
        return (found, texts)
    }

    func note(_ id: String) -> ListenNote? { saved.notes.first { $0.id == id } }
    func folder(_ id: String) -> VoiceFolder? { saved.folders.first { $0.id == id } }
    /// Nil also when the folder is gone.
    func place(of noteID: String) -> String? { saved.places[noteID].flatMap { folder($0) == nil ? nil : $0 } }
    func folders(in parent: String?) -> [VoiceFolder] { saved.folders.filter { ($0.parentID.flatMap { folder($0) == nil ? nil : $0 }) == parent }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending } }
    func notes(in folderID: String?) -> [ListenNote] { saved.notes.filter { place(of: $0.id) == folderID }.sorted { ($0.order, $0.title) < ($1.order, $1.title) } }
    /// A folder with everything below it.
    func tree(_ id: String) -> Set<String> {
        var found: Set<String> = [id], next = [id]
        while let parent = next.popLast() { for child in saved.folders where child.parentID == parent && found.insert(child.id).inserted { next.append(child.id) } }
        return found
    }
    /// All folders in the order of the tree, with how deep they are.
    var outline: [(folder: VoiceFolder, depth: Int)] {
        func walk(_ parent: String?, _ depth: Int) -> [(folder: VoiceFolder, depth: Int)] { folders(in: parent).flatMap { [($0, depth)] + (depth < 8 ? walk($0.id, depth + 1) : []) } }
        return walk(nil, 0)
    }
    /// How many notes a folder holds, with the folders in it, and how long they take.
    func summary(_ id: String, voiceNotes: [VoiceNote]) -> (count: Int, seconds: Double, left: Int) {
        let tree = tree(id), spoken = saved.notes.filter { place(of: $0.id).map(tree.contains) == true }
        return (spoken.count + voiceNotes.count { place(of: $0.id).map(tree.contains) == true }, spoken.reduce(0) { $0 + $1.seconds }, spoken.count { !$0.isDone })
    }

    // MARK: Changing

    @discardableResult
    func addFolder(_ name: String, in parent: String?) -> VoiceFolder {
        let folder = VoiceFolder(name: String(name.trimmed.prefix(80)), parentID: parent)
        saved.folders.append(folder)
        save()
        return folder
    }
    func rename(_ id: String, _ name: String) {
        guard let index = saved.folders.firstIndex(where: { $0.id == id }), !name.trimmed.isEmpty else { return }
        saved.folders[index].name = String(name.trimmed.prefix(80))
        save()
    }
    func move(_ noteIDs: [String], to folderID: String?) {
        for id in noteIDs { saved.places[id] = folderID }
        save()
    }
    /// A folder cannot go into itself.
    func moveFolder(_ id: String, to parent: String?) {
        guard let index = saved.folders.firstIndex(where: { $0.id == id }), parent.map(tree(id).contains) != true else { return }
        saved.folders[index].parentID = parent
        save()
    }
    /// What is in the folder moves up one level, so nothing is lost.
    func deleteFolder(_ id: String) {
        guard let folder = folder(id) else { return }
        for index in saved.folders.indices where saved.folders[index].parentID == id { saved.folders[index].parentID = folder.parentID }
        for (note, place) in saved.places where place == id { saved.places[note] = folder.parentID }
        saved.folders.removeAll { $0.id == id }
        save()
    }
    func delete(_ note: ListenNote) {
        if AudioPlayer.shared.sourceID == Self.playerPrefix + note.id { AudioPlayer.shared.stop() }
        try? FileManager.default.removeItem(at: audio(note))
        try? FileManager.default.removeItem(at: folder(named: "text").appending(path: note.id.fileNameSafe + ".json"))
        texts[note.id] = nil
        saved.notes.removeAll { $0.id == note.id }
        saved.places[note.id] = nil
        save()
    }
    func setDone(_ id: String, _ isDone: Bool) { update(id) { $0.isDone = isDone; $0.position = 0 } }
    /// Something was heard of it, or it is in the player.
    func isStarted(_ note: ListenNote) -> Bool { note.isDone || note.position >= 1 || AudioPlayer.shared.sourceID == Self.playerPrefix + note.id }
    /// As if they were never played. The toast can take it back.
    func reset(_ ids: [String]) {
        let before = saved.notes.filter { ids.contains($0.id) }
        if let playing = AudioPlayer.shared.sourceID, ids.contains(where: { playing == Self.playerPrefix + $0 }) { AudioPlayer.shared.stop() }
        for index in saved.notes.indices where ids.contains(saved.notes[index].id) { (saved.notes[index].position, saved.notes[index].isDone) = (0, false) }
        save()
        Toasts.shared.show(ids.count == 1 ? loc("The player is reset") : loc("\(ids.count) notes are reset"), action: ("Undo", { [weak self] in
            for note in before { self?.update(note.id) { ($0.position, $0.isDone) = (note.position, note.isDone) } }
        }))
    }
    func hasStarted(in folderID: String) -> Bool { let ids = Set(ids(inside: folderID)); return saved.notes.contains { ids.contains($0.id) && isStarted($0) } }
    /// The notes of a folder and the folders in it.
    func ids(inside folderID: String) -> [String] { let tree = tree(folderID); return saved.notes.filter { place(of: $0.id).map(tree.contains) == true }.map(\.id) }
    func link(_ id: String, packID: String) {
        if note(id) == nil { saved.links = (saved.links ?? [:]).merging([id: packID]) { _, new in new }; save() } else { update(id) { $0.packID = packID } }
    }
    private func update(_ id: String, _ change: (inout ListenNote) -> Void) {
        guard let index = saved.notes.firstIndex(where: { $0.id == id }) else { return }
        change(&saved.notes[index])
        save()
    }
    private func save() {
        guard !uid.isEmpty else { return }
        savedAt = .now
        try? ToolsStorage.write(saved, to: file)
    }

    // MARK: Playing

    /// A sentence that was looked up. Until somebody keeps listening for a minute, the note goes on where it stopped before.
    @ObservationIgnored private var lookup: (id: String, start: Double)?

    /// Goes on where it stopped, or begins at a sentence.
    func play(_ note: ListenNote, from sentence: Double? = nil) {
        let player = AudioPlayer.shared
        guard hasAudio(note) else { return Toasts.shared.show(Self.missingAudio) }
        if player.sourceID != Self.playerPrefix + note.id {
            player.stop()
            player.load(audio(note), id: Self.playerPrefix + note.id, title: note.title)
            if sentence == nil, note.start > 0 { player.seek(to: note.start) }
            lookup = nil
        }
        if let sentence {
            player.seek(to: sentence)
            lookup = (note.id, sentence)
        }
        follow()
        player.play()
    }
    /// Keeps the place in the note, and goes on when it ends.
    func follow() {
        let player = AudioPlayer.shared
        player.onTick = { [weak self] id, time, duration in self?.remember(id, time, duration) }
        player.onEnd = { [weak self] id in self?.ended(id) }
        player.onStep = { [weak self] id, isForward in self?.step(from: id, isForward: isForward) ?? false }
    }
    /// Two or three presses on a headset: the note after or before this one in the folder. Each goes on where it stopped.
    /// Returns false for another recording, which has no neighbours.
    func step(from playerID: String, isForward: Bool) -> Bool {
        guard playerID.hasPrefix(Self.playerPrefix), let note = note(String(playerID.dropFirst(Self.playerPrefix.count))) else { return false }
        if let other = isForward ? next(after: note) : previous(before: note) { play(other) }
        return true
    }
    func remember(_ playerID: String, _ time: Double, _ duration: Double) {
        guard playerID.hasPrefix(Self.playerPrefix), let index = saved.notes.firstIndex(where: { $0.id == playerID.dropFirst(Self.playerPrefix.count) }), abs(saved.notes[index].position - time) >= 5 else { return }
        if let lookup, lookup.id == saved.notes[index].id {
            guard time > lookup.start + 60 || time < lookup.start - 5 else { return }
            self.lookup = nil
        }
        saved.notes[index].position = time
        // The last sentence does not have to be heard to the end.
        if duration > 60, time > duration - 12 { saved.notes[index].isDone = true }
        if Date.now.timeIntervalSince(savedAt) > 8 { save() }
    }
    func ended(_ playerID: String) {
        guard playerID.hasPrefix(Self.playerPrefix), let note = note(String(playerID.dropFirst(Self.playerPrefix.count))) else { return }
        // Only the last minute was looked up, so the rest is not heard.
        if lookup?.id == note.id { lookup = nil; return }
        update(note.id) { $0.isDone = true; $0.position = 0 }
        if goesOn, let next = next(after: note) { play(next) }
    }
    func next(after note: ListenNote) -> ListenNote? { neighbour(of: note, 1) }
    func previous(before note: ListenNote) -> ListenNote? { neighbour(of: note, -1) }
    private func neighbour(of note: ListenNote, _ step: Int) -> ListenNote? {
        let list = notes(in: place(of: note.id))
        return list.firstIndex { $0.id == note.id }.flatMap { list.indices.contains($0 + step) ? list[$0 + step] : nil }
    }
    /// Pauses this note when it plays, and plays it otherwise.
    func toggle(_ note: ListenNote) { if isPlaying(note) { AudioPlayer.shared.pause() } else { play(note) } }
    func isPlaying(_ note: ListenNote) -> Bool { AudioPlayer.shared.isPlaying && AudioPlayer.shared.sourceID == Self.playerPrefix + note.id }
    /// What the button of a folder plays: the note that is in the player, or else the first one that was not heard.
    func upNext(in folderID: String) -> ListenNote? {
        let loaded = AudioPlayer.shared.sourceID
        return notes(in: folderID).first { Self.playerPrefix + $0.id == loaded && (!$0.isDone || isPlaying($0)) } ?? first(in: folderID)
    }
    /// The first note of a folder that was not heard yet, or else the first one.
    func first(in folderID: String) -> ListenNote? { let list = notes(in: folderID); return list.first { !$0.isDone } ?? list.first }

    // MARK: From the Mac

    /// The folder where notes arrive over the cable: `manifest.json` and `audio/`.
    var incoming: URL { root.appending(path: "incoming") }

    /// Takes over notes with their audio. Files that did not arrive yet leave everything as it is, for the next time.
    @discardableResult
    func takeIncoming() async -> Int {
        guard !uid.isEmpty else { return 0 }
        let source = incoming, account = uid, manifest = source.appending(path: "manifest.json")
        guard FileManager.default.fileExists(atPath: manifest.path), let value = await Task.detached(operation: { (try? Data(contentsOf: manifest)).flatMap { JSONValue(json: $0) } }).value, account == uid else { return 0 }
        let rows = value.notes.array
        guard !rows.isEmpty, rows.allSatisfy({ !$0.id.string.isEmpty && FileManager.default.fileExists(atPath: source.appending(path: "audio").appending(path: $0.file.string).path) }) else { return 0 }
        for item in value.folders.array where folder(item.id.string) == nil && !item.name.string.isEmpty { saved.folders.append(VoiceFolder(id: item.id.string, name: item.name.string, parentID: item.parent_id.stringOrNil)) }
        let texts = folder(named: "text")
        for row in rows {
            var note = ListenNote(id: row.id.string, title: row.title.string, about: row.about.string, file: row.file.string.fileNameSafe, seconds: row.seconds.double, order: row.order.int)
            let target = audio(note)
            try? FileManager.default.removeItem(at: target)
            do { try FileManager.default.moveItem(at: source.appending(path: "audio").appending(path: row.file.string), to: target) } catch { continue }
            try? ToolsStorage.write(ListenText(paragraphs: row.paragraphs.array.map { $0.array.map { .init(start: $0.array.first?.double ?? 0, text: $0.array.last?.string ?? "") } }), to: texts.appending(path: note.id.fileNameSafe + ".json"))
            self.texts[note.id] = nil
            if let index = saved.notes.firstIndex(where: { $0.id == note.id }) {
                // A better version of a note that is here. What was heard and where it stands stay.
                (note.position, note.isDone, note.packID, note.createdAt) = (min(saved.notes[index].position, max(0, note.seconds - 15)), saved.notes[index].isDone, saved.notes[index].packID, saved.notes[index].createdAt)
                saved.notes[index] = note
            } else {
                note.packID = saved.links?.removeValue(forKey: note.id)
                saved.notes.append(note)
                saved.places[note.id] = row.folder_id.stringOrNil
            }
        }
        save()
        try? FileManager.default.removeItem(at: source)
        return rows.count
    }
    func takeAndTell() {
        activate()
        guard FileManager.default.fileExists(atPath: incoming.path) else { return }
        Task { let count = await takeIncoming(); if count > 0 { Toasts.shared.show(count == 1 ? loc("1 spoken note added") : loc("\(count) spoken notes added")) } }
    }
}
