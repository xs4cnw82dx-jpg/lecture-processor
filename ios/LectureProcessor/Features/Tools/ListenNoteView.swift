import SwiftUI

/// Listening to a spoken note. The text follows the voice, and tapping a paragraph goes there.
struct ListenNoteView: View {
    var noteID: String
    @State private var text = ListenText()
    @State private var follows = true
    @State private var isMoving = false
    @State private var asksDelete = false
    @Environment(Router.self) private var router
    private var shelf: VoiceShelf { .shared }
    private var player: AudioPlayer { .shared }
    private var playerID: String { VoiceShelf.playerPrefix + noteID }

    var body: some View {
        Group {
            if let note = shelf.note(noteID) { content(note) } else { EmptyState("This note is gone", message: "It was deleted from this device.", icon: "waveform.slash") }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.canvas)
        .navigationTitle(shelf.place(of: noteID).flatMap { shelf.folder($0)?.name } ?? loc("Voice note"))
        .navigationBarTitleDisplayMode(.inline)
        .task(id: noteID) { shelf.activate(); shelf.follow(); if let note = shelf.note(noteID) { text = shelf.text(note) } }
        .sheet(isPresented: $isMoving) { VoiceFolderPicker(current: shelf.place(of: noteID)) { shelf.move([noteID], to: $0) } }
        .alert("Delete this spoken note?", isPresented: $asksDelete) {
            Button("Delete", role: .destructive) { if let note = shelf.note(noteID) { shelf.delete(note); router.pop() } }
            Button("Cancel", role: .cancel) {}
        } message: { Text("The audio and the text are deleted from this device.") }
    }

    private func content(_ note: ListenNote) -> some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(verbatim: note.title).font(.app(.title).bold()).foregroundStyle(Color.ink)
                        if !note.about.isEmpty { Text(verbatim: note.about).font(.app(.subheadline)).foregroundStyle(Color.muted) }
                    }
                    if let packID = note.packID {
                        VStack(spacing: 10) {
                            NavigationLink(value: Route.pack(packID)) { Label("Flashcards and questions", systemImage: "rectangle.on.rectangle.angled") }.buttonStyle(.secondary)
                            ForEach(PDFShelf.shared.files(of: packID).prefix(1)) { file in NavigationLink(value: Route.pdf(file.id)) { Label("Summary with pictures", systemImage: "doc.richtext") }.buttonStyle(.secondary) }
                        }
                    }
                    ListenTextView(text: text, playerID: playerID, saved: note.position) { start in go(note, to: start) }
                }
                .frame(maxWidth: Metrics.readableWidth, alignment: .leading)
                .frame(maxWidth: .infinity)
                .padding(.horizontal, 20)
                .padding(.vertical, 16)
            }
            .onScrollPhaseChange { _, phase in if phase == .interacting { follows = false } }
            .modifier(FollowsVoice(text: text, playerID: playerID, follows: follows, proxy: proxy))
            .safeAreaInset(edge: .bottom) { controls(note) }
        }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu("More", systemImage: "ellipsis") {
                    Toggle("Go on with the next note", isOn: Binding(get: { shelf.goesOn }, set: { shelf.goesOn = $0 }))
                    Button("Move to folder", systemImage: "folder") { isMoving = true }
                    if !note.isDone { Button("Mark as heard", systemImage: "checkmark.circle") { shelf.setDone(note.id, true) } }
                    if shelf.isStarted(note) { Button("Reset player", systemImage: "arrow.counterclockwise") { shelf.reset([note.id]); follows = true } }
                    if shelf.hasAudio(note) { ShareLink(item: shelf.audio(note)) { Label("Share audio", systemImage: "square.and.arrow.up") } }
                    ShareLink(item: note.title + "\n\n" + text.plain) { Label("Share text", systemImage: "doc.plaintext") }
                    Button("Delete", systemImage: "trash", role: .destructive) { asksDelete = true }
                }.tint(.ink)
            }
        }
    }

    private func controls(_ note: ListenNote) -> some View {
        VStack(spacing: 4) {
            if !follows, player.sourceID == playerID, player.isPlaying {
                Button("Follow the voice", systemImage: "text.line.first.and.arrowtriangle.forward") { follows = true }.font(.app(.footnote).weight(.semibold)).foregroundStyle(Color.brand).buttonStyle(AreaButtonStyle(width: 44, height: Metrics.chipArea))
            }
            AudioPlayerBar(id: playerID, title: note.title, length: note.seconds, start: { note.start }) {
                guard shelf.hasAudio(note) else { throw VoiceShelf.missingAudio }
                shelf.follow()
                return shelf.audio(note)
            }
        }
        .padding(.horizontal, 20)
        .padding(.top, 10)
        .padding(.bottom, 8)
        .background(.bar)
    }

    private func go(_ note: ListenNote, to start: Double) {
        if player.sourceID != playerID { shelf.play(note) } else if !player.isPlaying { player.play() }
        player.seek(to: start)
        follows = true
    }
}

/// Scrolls to the paragraph that is spoken. Apart, so that only this looks at the clock.
private struct FollowsVoice: ViewModifier {
    var text: ListenText
    var playerID: String
    var follows: Bool
    var proxy: ScrollViewProxy
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    func body(content: Content) -> some View {
        let player = AudioPlayer.shared, paragraph = player.sourceID == playerID ? text.place(at: player.currentTime)?.paragraph : nil
        content
            .onChange(of: paragraph) { _, next in if follows, player.isPlaying, let next { scroll(next) } }
            .onChange(of: follows) { _, isOn in if isOn, let paragraph { scroll(paragraph) } }
    }
    private func scroll(_ paragraph: Int) { withAnimation(reduceMotion ? nil : .smooth) { proxy.scrollTo(paragraph, anchor: UnitPoint(x: 0.5, y: 0.25)) } }
}

private struct ListenTextView: View {
    var text: ListenText
    var playerID: String
    /// Where listening stopped, for when it is not loaded.
    var saved: Double
    var onTap: (Double) -> Void

    var body: some View {
        let player = AudioPlayer.shared, time = player.sourceID == playerID ? player.currentTime : saved, place = time > 0.2 ? text.place(at: time) : nil
        VStack(alignment: .leading, spacing: 18) {
            ForEach(Array(text.paragraphs.enumerated()), id: \.offset) { index, sentences in
                ListenParagraph(sentences: sentences, current: place?.paragraph == index ? place?.sentence : nil).equatable()
                    .contentShape(.rect)
                    .onTapGesture { onTap(sentences.first?.start ?? 0) }
                    .accessibilityAddTraits(.isButton)
                    .accessibilityHint("Plays from here")
                    .id(index)
            }
        }
    }
}

private struct ListenParagraph: View, Equatable {
    var sentences: [ListenText.Sentence]
    var current: Int?
    var body: some View {
        var text = AttributedString()
        for (index, sentence) in sentences.enumerated() {
            var part = AttributedString(sentence.text)
            part.foregroundColor = current == nil ? Color.inkSoft : index == current ? Color.brand : Color.ink
            text += part
            if index < sentences.count - 1 { text += AttributedString(" ") }
        }
        return Text(text).font(.app(.body)).lineSpacing(5).frame(maxWidth: .infinity, alignment: .leading)
    }
}
