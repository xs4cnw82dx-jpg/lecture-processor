import SwiftUI

/// One folder in the list of voice notes.
struct VoiceFolderRow: View {
    var folder: VoiceFolder
    var summary: (count: Int, seconds: Double, left: Int)
    private var detail: String {
        var parts = [summary.count == 1 ? loc("1 note") : loc("\(summary.count) notes")]
        if summary.seconds > 0 { parts.append(VoiceText.length(summary.seconds)) }
        if summary.seconds > 0, summary.left > 0 { parts.append(loc("\(summary.left) to go")) }
        return parts.joined(separator: " · ")
    }
    var body: some View {
        HStack(spacing: 14) {
            IconTile(icon: summary.seconds > 0 && summary.left == 0 ? "checkmark" : "folder.fill", tone: summary.seconds > 0 && summary.left == 0 ? .success : .brand, size: 38)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: folder.name).font(.app(.headline)).foregroundStyle(Color.ink).lineLimit(2)
                Text(verbatim: detail).font(.app(.footnote)).foregroundStyle(Color.muted)
            }
        }
        .padding(.vertical, 4)
    }
}

/// A spoken note with how far it was heard.
struct ListenNoteRow: View {
    var note: ListenNote
    /// Where the words of a search are said.
    var sentence: ListenText.Sentence?
    var search = ""
    private var isPlaying: Bool { VoiceShelf.shared.isPlaying(note) }
    private var detail: String { note.isDone || note.position < 3 ? VoiceText.length(note.seconds) : loc("\(VoiceText.length(note.seconds - note.position)) left") }
    var body: some View {
        HStack(spacing: 14) {
            // Its own button, so listening and pausing need no other page.
            Button { VoiceShelf.shared.toggle(note) } label: {
                ZStack {
                    Circle().stroke(Color.line, lineWidth: 3)
                    if note.position >= 3 || note.isDone { Circle().trim(from: 0, to: note.isDone ? 1 : min(1, note.position / max(1, note.seconds))).stroke(note.isDone ? Tone.success.ink : Color.brand, style: .init(lineWidth: 3, lineCap: .round)).rotationEffect(.degrees(-90)) }
                    Image(systemName: isPlaying ? "pause.fill" : note.isDone ? "checkmark" : "play.fill").font(.app(.footnote).weight(.semibold)).foregroundStyle(note.isDone && !isPlaying ? Tone.success.ink : Color.brand)
                }
                .frame(width: 38, height: 38)
                .contentShape(.circle.inset(by: -8))
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(isPlaying ? "Pause \(note.title)" : "Play \(note.title)")
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: note.title).font(.app(.headline)).foregroundStyle(Color.ink).lineLimit(2)
                if !note.about.isEmpty { Text(verbatim: note.about).font(.app(.subheadline)).foregroundStyle(Color.muted).lineLimit(2) }
                if let sentence {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(verbatim: Format.duration(sentence.start)).fontWeight(.semibold).monospacedDigit().foregroundStyle(Color.brand)
                        Text(sentence.text.marking(search)).foregroundStyle(Color.muted)
                    }
                    .font(.app(.subheadline)).padding(.top, 2)
                } else { Text(verbatim: detail).font(.app(.caption).monospacedDigit()).foregroundStyle(Color.muted) }
            }
            .accessibilityElement(children: .combine)
            .accessibilityValue(note.isDone ? Text("Heard") : Text(""))
        }
        .padding(.vertical, 4)
    }
}

nonisolated enum VoiceText {
    /// "10 min", "2 h 5 min"
    static func length(_ seconds: Double) -> String {
        let minutes = max(1, Int((seconds / 60).rounded()))
        return minutes < 60 ? loc("\(minutes) min") : minutes % 60 == 0 ? loc("\(minutes / 60) h") : loc("\(minutes / 60) h \(minutes % 60) min")
    }
}

/// Where a note or a folder goes.
struct VoiceFolderPicker: View {
    var title: LocalizedStringKey = "Move to folder"
    var current: String?
    /// Folders that cannot be chosen, such as the one that moves.
    var excluded: Set<String> = []
    var onPick: (String?) -> Void
    @State private var asksName = false
    @State private var name = ""
    @Environment(\.dismiss) private var dismiss
    private var shelf: VoiceShelf { .shared }

    var body: some View {
        NavigationStack {
            List {
                Group {
                    Section { row(loc("No folder"), "tray", 0, nil) }
                    Section {
                        ForEach(shelf.outline.filter { !excluded.contains($0.folder.id) }, id: \.folder.id) { item in row(item.folder.name, "folder", item.depth, item.folder.id) }
                        Button("New folder", systemImage: "folder.badge.plus") { name = ""; asksName = true }.foregroundStyle(Color.brand)
                    }
                }
                .listRowBackground(Color.row)
            }
            .appBackground()
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { dismiss() } } }
            .alert("New folder", isPresented: $asksName) {
                TextField("Name", text: $name)
                Button("Make and choose") { if !name.trimmed.isEmpty { pick(shelf.addFolder(name, in: nil).id) } }
                Button("Cancel", role: .cancel) {}
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func row(_ title: String, _ icon: String, _ depth: Int, _ id: String?) -> some View {
        Button { pick(id) } label: {
            HStack {
                Label { Text(verbatim: title).foregroundStyle(Color.ink) } icon: { Image(systemName: icon).foregroundStyle(Color.brand) }
                Spacer()
                if id == current { Image(systemName: "checkmark").foregroundStyle(Color.brand).accessibilityLabel("Chosen") }
            }
            .padding(.leading, CGFloat(depth) * 20)
            .contentShape(.rect)
        }
    }
    private func pick(_ id: String?) { onPick(id); dismiss() }
}
