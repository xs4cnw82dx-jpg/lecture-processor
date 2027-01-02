import SwiftUI

/// Pictures of a flashcard. A tap opens the picture full screen.
struct CardPictures: View {
    var packID: String
    var ids: [String]
    var size: CGFloat = 84
    @State private var opened: OpenedPicture?

    private struct OpenedPicture: Identifiable { let id: String; let image: PlatformImage }

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(ids, id: \.self) { id in
                    Button {
                        Task { if let image = try? await RemoteImageStore.shared.image(LibraryAPI.picture(pack: packID, id: id)) { opened = OpenedPicture(id: id, image: image) } }
                    } label: {
                        RemoteImage(path: LibraryAPI.picture(pack: packID, id: id), contentMode: .fill)
                            .frame(width: size, height: size).background(Color.surfaceSoft).clipShape(.rect(cornerRadius: 10))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Open picture")
                }
            }
        }
        .fullScreenCover(item: $opened) { ImageViewer(image: $0.image) }
    }
}

/// A flashcard in the overview. With answers hidden, a tap shows this one.
struct CardRow: View {
    var number: Int
    var card: LibraryCard
    var packID: String
    var level = ""
    var hidesAnswer: Bool
    @State private var revealed = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(verbatim: "\(number)").font(.app(.footnote).weight(.semibold).monospacedDigit()).foregroundStyle(Color.muted).frame(minWidth: 20, alignment: .leading)
                Text(Markdown.card(card.front)).font(.app(.body).weight(.semibold)).foregroundStyle(Color.ink).frame(maxWidth: .infinity, alignment: .leading)
                if level == "mastered" { Image(systemName: "checkmark.seal.fill").foregroundStyle(Tone.success.ink).accessibilityLabel("Mastered") }
            }
            if hidesAnswer, !revealed {
                Text("Show answer").font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.brand).padding(.leading, 30)
            } else {
                Text(Markdown.card(card.back)).font(.app(.body)).foregroundStyle(Color.inkSoft).padding(.leading, 30)
                if !card.imageIDs.isEmpty { CardPictures(packID: packID, ids: card.imageIDs).padding(.leading, 30) }
            }
        }
        .card(padding: 14)
        .contentShape(.rect)
        .onTapGesture { if hidesAnswer { withAnimation(.snappy) { revealed.toggle() } } }
        .onChange(of: hidesAnswer) { revealed = false }
        .accessibilityElement(children: .contain)
    }
}

struct QuestionRow: View {
    var number: Int
    var question: LibraryQuestion
    var hidesAnswer: Bool
    @State private var revealed = false
    private var showsAnswer: Bool { !hidesAnswer || revealed }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(verbatim: "\(number)").font(.app(.footnote).weight(.semibold).monospacedDigit()).foregroundStyle(Color.muted).frame(minWidth: 20, alignment: .leading)
                Text(Markdown.card(question.question)).font(.app(.body).weight(.semibold)).foregroundStyle(Color.ink)
            }
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(question.options.enumerated()), id: \.offset) { index, option in
                    let correct = showsAnswer && option == question.answer
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(verbatim: ["A", "B", "C", "D"].indices.contains(index) ? ["A", "B", "C", "D"][index] : "").font(.app(.subheadline).weight(.semibold)).foregroundStyle(correct ? Tone.success.ink : .muted).frame(width: 16, alignment: .leading)
                        Text(Markdown.card(option)).font(.app(.subheadline).weight(correct ? .semibold : .regular)).foregroundStyle(correct ? Tone.success.ink : .inkSoft)
                        if correct { Spacer(minLength: 0); Image(systemName: "checkmark").font(.app(.footnote).bold()).foregroundStyle(Tone.success.ink).accessibilityLabel("Correct answer") }
                    }
                    .padding(.vertical, correct ? 6 : 0)
                    .padding(.horizontal, correct ? 8 : 0)
                    .background(correct ? Tone.success.soft : .clear, in: .rect(cornerRadius: 8))
                    .padding(.horizontal, correct ? -8 : 0)
                }
                if showsAnswer, !question.explanation.isEmpty { Text(Markdown.card(question.explanation)).font(.app(.footnote)).foregroundStyle(Color.muted).padding(.top, 2) }
                if !showsAnswer { Text("Show answer").font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.brand) }
            }
            .padding(.leading, 30)
        }
        .card(padding: 14)
        .contentShape(.rect)
        .onTapGesture { if hidesAnswer { withAnimation(.snappy) { revealed.toggle() } } }
        .onChange(of: hidesAnswer) { revealed = false }
    }
}

/// Spoken text with times. A tap plays the recording from there.
struct SegmentRow: View {
    var segment: LibraryPackDetail.Segment
    var canPlay: Bool
    var play: () -> Void
    var body: some View {
        // Without the recording there is nothing to tap. A button that is off would make the text grey.
        if canPlay { Button(action: play) { row.contentShape(.rect) }.buttonStyle(.plain) } else { row.textSelection(.enabled).accessibilityElement(children: .combine) }
    }
    private var row: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(verbatim: Format.duration(segment.start)).font(.app(.footnote).weight(.semibold).monospacedDigit()).foregroundStyle(canPlay ? Color.brand : .muted)
            Text(verbatim: segment.text).foregroundStyle(Color.ink).multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// The ways to study a pack, with progress on top.
struct StudyPanel: View {
    var pack: LibraryPackDetail
    var stats: LibraryCardStats?
    /// Only a pack of the study plan asks for its due cards.
    var isPlanned = false
    /// Opens the editor for a mode that needs more material. Nil for packs that cannot be edited.
    var add: ((StudyRequest.Mode) -> Void)?
    @State private var missing: StudyRequest.Mode?
    @Environment(Router.self) private var router
    @Environment(\.dynamicTypeSize) private var typeSize

    static func isAvailable(_ mode: StudyRequest.Mode, _ pack: LibraryPackDetail) -> Bool {
        switch mode {
        case .flashcards, .write: !pack.cards.isEmpty
        case .test: !pack.questions.isEmpty
        case .learn: !pack.cards.isEmpty || !pack.questions.isEmpty
        // The website needs six cards for a match game.
        case .match: pack.cards.count >= 6
        }
    }
    static func label(_ mode: StudyRequest.Mode) -> LocalizedStringKey {
        switch mode {
        case .learn: "Learn"
        case .flashcards: "Flashcards"
        case .test: "Practice test"
        case .write: "Write"
        case .match: "Match"
        }
    }
    static func icon(_ mode: StudyRequest.Mode) -> String {
        switch mode {
        case .learn: "graduationcap.fill"
        case .flashcards: "rectangle.on.rectangle.angled.fill"
        case .test: "checklist"
        case .write: "pencil.line"
        case .match: "square.grid.2x2.fill"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if let stats, stats.total > 0 { progress(stats) }
            if let stats, showsDue {
                Button { open(.flashcards, due: true) } label: { Label(stats.due == 1 ? "Review 1 due card" : "Review \(stats.due) due cards", systemImage: "clock.arrow.circlepath") }.buttonStyle(.primary)
            } else {
                Button { open(.learn) } label: { Label("Learn", systemImage: Self.icon(.learn)) }.buttonStyle(.primary)
            }
            let modes = [StudyRequest.Mode.learn, .flashcards, .test, .write, .match].filter { $0 != .learn || showsDue }
            if typeSize.isAccessibilitySize {
                VStack(spacing: 8) { ForEach(modes, id: \.self) { mode in tile(mode) } }
            } else {
                HStack(alignment: .top, spacing: 8) { ForEach(modes, id: \.self) { mode in tile(mode) } }
            }
        }
        .card()
        .alert(missing == .match ? "Not enough cards" : "No practice questions", isPresented: Binding(get: { missing != nil }, set: { if !$0 { missing = nil } }), presenting: missing) { mode in
            if let add { Button(mode == .match ? "Add flashcards" : "Add questions") { add(mode) } }
            Button(add == nil ? "OK" : "Cancel", role: .cancel) {}
        } message: { mode in Text(mode == .match ? "Match needs at least 6 cards." : "Add one, or import a CSV file.") }
    }

    private var showsDue: Bool { isPlanned && (stats?.due ?? 0) > 0 }

    private func tile(_ mode: StudyRequest.Mode) -> some View {
        let available = Self.isAvailable(mode, pack), isLine = typeSize.isAccessibilitySize
        // With very large text the tiles stand under each other, and then one line each is enough.
        let layout = isLine ? AnyLayout(HStackLayout(spacing: 12)) : AnyLayout(VStackLayout(spacing: 6))
        // A faded tile tells what is missing when it is tapped.
        return Button { if available { open(mode) } else { missing = mode } } label: {
            layout {
                Image(systemName: Self.icon(mode)).font(.system(size: 18, weight: .semibold)).frame(height: 22)
                Text(mode == .test ? "Test" : mode == .flashcards ? "Cards" : Self.label(mode)).font(.app(.caption).weight(.medium)).lineLimit(1).minimumScaleFactor(0.7).padding(.horizontal, 2)
            }
            .foregroundStyle(Color.brand)
            .frame(maxWidth: .infinity, minHeight: isLine ? 48 : 58)
            .background(Color.brandSoft, in: .rect(cornerRadius: 12))
            .opacity(available ? 1 : 0.4)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Self.label(mode))
        .accessibilityHint(available ? Text(verbatim: "") : mode == .match ? Text("Needs 6 or more cards") : Text("No practice questions"))
    }

    private func progress(_ stats: LibraryCardStats) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            let bars = [(stats.mastered, Tone.success.ink), (stats.familiar, Color.brand), (stats.fresh, Color.line)].filter { $0.0 > 0 }
            GeometryReader { geometry in
                HStack(spacing: 2) {
                    ForEach(bars, id: \.1) { count, color in
                        Capsule().fill(color).frame(width: max(4, (geometry.size.width - 2 * Double(bars.count - 1)) * Double(count) / Double(stats.total)))
                    }
                }
            }
            .frame(height: 6)
            Text("\(stats.mastered) mastered · \(stats.familiar) familiar · \(stats.fresh) new").font(.app(.footnote)).foregroundStyle(Color.muted)
        }
        .accessibilityElement(children: .combine)
    }

    private func open(_ mode: StudyRequest.Mode, due: Bool = false) { router.open(.study(StudyRequest(packIDs: [pack.id], mode: mode, dueOnly: due))) }
}

/// Codes and quotations of an interview, with the way into the coding workspace.
struct InterviewCodingCard: View {
    var packID: String
    @State private var state: JSONValue?
    var body: some View {
        NavigationLink(value: Route.interviewCoding(packID: packID)) {
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 12) {
                    IconTile(icon: "highlighter", tone: .violet)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Interview coding").font(.app(.headline)).foregroundStyle(Color.ink)
                        status.font(.app(.subheadline)).foregroundStyle(Color.muted)
                    }
                    Spacer(minLength: 0)
                    RowChevron()
                }
                if let codes = state?.codes.array.prefix(6), !codes.isEmpty {
                    FlowLayout(spacing: 6) { ForEach(Array(codes.enumerated()), id: \.offset) { _, code in Badge(verbatim: code.name.string, tone: .violet) } }
                }
            }
            .multilineTextAlignment(.leading)
            .card()
        }
        .buttonStyle(.plain)
        .task { state = try? await APIClient.shared.json("GET", "/api/interview-coding/packs/\(packID.pathEscaped)") }
    }
    private var status: Text {
        guard let state else { return Text("Mark passages in the transcript with codes") }
        switch state.latest_run.status.string {
        case "draft": return Text("AI draft ready to review")
        case "queued", "processing": return Text("AI coding is running")
        default: break
        }
        let codes = state.codes.array.count, quotes = state.quotations.array.count
        return codes == 0 ? Text("No codes yet") : Text(codes == 1 ? "1 code · \(quotes) quotations" : "\(codes) codes · \(quotes) quotations")
    }
}
