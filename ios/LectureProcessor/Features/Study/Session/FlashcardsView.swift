import SwiftUI

/// Flashcards: tap to flip, swipe or use the buttons to rate.
struct FlashcardsView: View {
    var model: StudySessionModel
    @Environment(\.verticalSizeClass) private var height

    var body: some View {
        if let card = model.shownCard {
            let isWide = height == .compact
            let layout = isWide ? AnyLayout(HStackLayout(spacing: 0)) : AnyLayout(VStackLayout(spacing: 0))
            VStack(spacing: 0) {
                StudyProgressHeader(position: model.flashcards.index + 1, total: model.flashcards.order.count, label: Text(CardStatus(model.state(card), today: model.store.today).name))
                layout {
                    RatedCard(model: model, card: card, isSwapped: model.flashcards.swapped.contains(card.id))
                        .id("\(card.id)-\(model.flashcards.index)")
                    StudyBottomBar {
                        RatingButtons(model: model, card: card)
                        HStack {
                            Button("Previous card", systemImage: "chevron.left") { model.move(by: -1) }.disabled(model.flashcards.index == 0).key(.leftArrow, "←")
                            Spacer()
                            Button("Undo last rating", systemImage: "arrow.uturn.backward") { withAnimation(.snappy) { model.undo() } }.disabled(!model.canUndo).key("z", "Z")
                            Spacer()
                            Button("Skip card", systemImage: "chevron.right") { model.move(by: 1) }.key(.rightArrow, "→")
                        }
                        .labelStyle(.iconOnly)
                        .buttonStyle(StudyIconButtonStyle())
                    }
                    .frame(maxWidth: isWide ? 320 : nil)
                }
            }
        }
    }
}

/// A round button of 44 points.
struct StudyIconButtonStyle: ButtonStyle {
    /// The blue one, with a word.
    var isMain = false
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.app(.body).weight(.semibold))
            .foregroundStyle(isMain ? .white : Color.inkSoft)
            .padding(.horizontal, isMain ? 16 : 0)
            .frame(minWidth: 48, minHeight: 44).fixedSize()
            .background(isMain ? Color.brandFill : .surfaceSoft, in: .capsule)
            .opacity(isEnabled ? (configuration.isPressed ? 0.6 : 1) : 0.35)
            .contentShape(.rect)
    }
}

/// "Show answer", or the four ratings with the time until the next review.
struct RatingButtons: View {
    var model: StudySessionModel
    var card: SessionCard
    var body: some View {
        if model.isFlipped {
            HStack(spacing: 8) {
                ForEach(Array(ReviewAction.allCases.enumerated()), id: \.element) { index, action in
                    Button { model.rate(action) } label: {
                        VStack(spacing: 2) {
                            Text(action.name).font(.app(.subheadline).weight(.semibold)).lineLimit(1).minimumScaleFactor(0.7)
                            Text(verbatim: interval(action)).font(.app(.caption)).opacity(0.8)
                        }
                        .foregroundStyle(action.tone.ink)
                        .frame(maxWidth: .infinity, minHeight: Platform.isMac ? 46 : 56)
                        .background(action.tone.soft, in: .rect(cornerRadius: Metrics.buttonRadius))
                        .overlay(alignment: .leading) { KeyHint("\(index + 1)").padding(.leading, 10) }
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .key(KeyEquivalent(Character("\(index + 1)")), "\(index + 1)")
                    .accessibilityHint(Text("Next review: \(interval(action))"))
                }
            }
            .background { TurnBackKey(model: model) }
        } else {
            Button { withAnimation(.smooth(duration: 0.4)) { model.flip() } } label: { HStack(spacing: 10) { Text("Show answer"); KeyHint(loc("Space"), isOnFill: true) } }
                .buttonStyle(.primary)
                .key(.space, loc("Space"))
                .frame(minHeight: Platform.isMac ? 46 : 56)
        }
    }
    private func interval(_ action: ReviewAction) -> String {
        action == .retry ? loc("today") : StudyText.days(action.interval(after: model.state(card)?.intervalDays ?? 0))
    }
}

/// Space turns the card to the answer with the button for it, and back with this one, which nobody sees. Only for a keyboard.
struct TurnBackKey: View {
    var model: StudySessionModel
    var body: some View {
        if Platform.isMac { Button { withAnimation(.smooth(duration: 0.4)) { model.flip() } } label: { Color.clear }.buttonStyle(.plain).key(.space, loc("Space")).opacity(0).allowsHitTesting(false).accessibilityHidden(true) }
    }
}

/// The card that follows the finger. Far enough to the right is "good", to the left is "retry".
struct RatedCard: View {
    var model: StudySessionModel
    var card: SessionCard
    var isSwapped: Bool
    @State private var offset: CGFloat = 0
    @State private var hasLeft = false
    @State private var appeared = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private let threshold: CGFloat = 100

    private var swipe: ReviewAction? { offset > threshold ? .good : offset < -threshold ? .retry : nil }

    var body: some View {
        FlipCard(card: card, isFlipped: model.isFlipped, isSwapped: isSwapped)
            .overlay(alignment: .top) { stamp }
            .offset(x: offset)
            .rotationEffect(.degrees(reduceMotion ? 0 : offset / 26), anchor: .bottom)
            .scaleEffect(appeared || reduceMotion ? 1 : 0.95)
            .opacity(appeared ? 1 : 0)
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
            .frame(maxWidth: Metrics.readableWidth, maxHeight: .infinity)
            .contentShape(.rect)
            .onTapGesture { withAnimation(reduceMotion ? nil : .smooth(duration: 0.4)) { model.flip() } }
            .simultaneousGesture(DragGesture(minimumDistance: 18).onChanged(drag).onEnded(drop))
            .sensoryFeedback(.selection, trigger: swipe) { $1 != nil }
            .sensoryFeedback(.impact(weight: .light), trigger: model.isFlipped)
            .onAppear { withAnimation(.snappy(duration: 0.22)) { appeared = true } }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(verbatim: Markdown.spoken(model.isFlipped == isSwapped ? card.front : card.back)))
            .accessibilityValue(model.isFlipped ? Text("Answer") : Text("Question"))
            .accessibilityHint(model.isFlipped ? Text("Shows the question") : Text("Shows the answer"))
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { model.flip() }
            .accessibilityActions { ForEach(ReviewAction.allCases, id: \.self) { action in Button(action.name) { model.rate(action) } } }
    }

    @ViewBuilder private var stamp: some View {
        if abs(offset) > 30 {
            let action: ReviewAction = offset > 0 ? .good : .retry
            Text(action.name)
                .font(.app(.headline))
                .foregroundStyle(action.tone.ink)
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                .background(action.tone.soft, in: .capsule)
                .overlay(Capsule().strokeBorder(action.tone.ink.opacity(0.4)))
                .opacity(swipe == nil ? 0.55 : 1)
                .scaleEffect(swipe == nil ? 0.92 : 1)
                .padding(.top, 20)
                .animation(.snappy, value: swipe)
        }
    }

    private func drag(_ value: DragGesture.Value) {
        guard !hasLeft, abs(value.translation.width) > abs(value.translation.height) || offset != 0 else { return }
        offset = value.translation.width
    }
    private func drop(_ value: DragGesture.Value) {
        guard !hasLeft, let action = swipe else {
            withAnimation(.spring(duration: 0.3)) { offset = 0 }
            return
        }
        hasLeft = true
        guard !reduceMotion else { return rate(action) }
        withAnimation(.easeIn(duration: 0.16)) { offset = action == .good ? 700 : -700 } completion: { rate(action) }
    }
    /// The next card is a new view. When the rating was not accepted, this card returns.
    private func rate(_ action: ReviewAction) {
        model.rate(action)
        offset = 0
        hasLeft = false
    }
}

/// Two sides that turn around the vertical axis.
struct FlipCard: View {
    var card: SessionCard
    var isFlipped: Bool
    var isSwapped = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var body: some View {
        ZStack {
            side(isSwapped ? card.back : card.front, isBack: false, showsPictures: isSwapped)
            side(isSwapped ? card.front : card.back, isBack: true, showsPictures: !isSwapped)
        }
    }
    private func side(_ text: String, isBack: Bool, showsPictures: Bool) -> some View {
        CardSide(text: text, card: showsPictures ? card : nil, isAnswer: isBack)
            .modifier(TurnedSide(angle: isFlipped ? 180 : 0, isBack: isBack, turns: !reduceMotion))
    }
}

private nonisolated struct TurnedSide: ViewModifier, Animatable {
    var angle: Double
    var isBack: Bool
    var turns: Bool
    var animatableData: Double {
        get { angle }
        set { angle = newValue }
    }
    @MainActor func body(content: Content) -> some View {
        content
            .opacity((angle > 90) == isBack ? 1 : 0)
            .rotation3DEffect(.degrees(turns ? (isBack ? angle - 180 : angle) : 0), axis: (x: 0, y: 1, z: 0), perspective: 0.35)
    }
}

private struct CardSide: View {
    var text: String
    /// Set on the side that shows the pictures.
    var card: SessionCard?
    var isAnswer: Bool

    var body: some View {
        GeometryReader { area in
            ScrollView {
                VStack(spacing: 18) {
                    Text(Markdown.card(text)).font(font).multilineTextAlignment(.center).foregroundStyle(Color.ink).lineSpacing(3)
                    if let card, !card.pictures.isEmpty { StudyPictures(card: card) }
                }
                .padding(24)
                .frame(maxWidth: .infinity, minHeight: area.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .background { RoundedRectangle(cornerRadius: 24).fill(Color.surface).shadow(color: .black.opacity(0.07), radius: 14, y: 6) }
        .overlay(RoundedRectangle(cornerRadius: 24).strokeBorder(isAnswer ? Color.brand.opacity(0.45) : Color.line.opacity(0.8)))
    }
    private var font: Font { text.count > 260 ? .app(.body) : text.count > 110 ? .app(.title3) : .app(.title2).weight(.semibold) }
}

/// Pictures of a flashcard, enlarged with a tap.
struct StudyPictures: View {
    var card: SessionCard
    @State private var opened: PlatformImage?
    var body: some View {
        ForEach(card.pictures, id: \.self) { picture in
            Button {
                Task { opened = try? await RemoteImageStore.shared.image(card.picturePath(picture)) }
            } label: {
                RemoteImage(path: card.picturePath(picture)).frame(maxHeight: 260).clipShape(.rect(cornerRadius: Metrics.smallRadius))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Enlarge picture")
        }
        .fullScreenCover(isPresented: Binding(get: { opened != nil }, set: { if !$0 { opened = nil } })) { if let opened { ImageViewer(image: opened) } }
    }
}

/// All cards of the session with answers to peek at. Tapping a card continues from there.
struct StudyCardListView: View {
    var model: StudySessionModel
    @State private var showsAll = false
    @State private var revealed: Set<Int> = []
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollViewReader { scroll in
                List {
                    ForEach(Array(model.flashcards.order.enumerated()), id: \.offset) { index, id in
                        if let card = model.card(id) { row(card, index) }
                    }
                }
                .listStyle(.plain)
                .appBackground()
                .onAppear { scroll.scrollTo(model.flashcards.index, anchor: .center) }
            }
            .navigationTitle("Card list")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { Toggle("Show all answers", isOn: $showsAll).toggleStyle(.button).labelStyle(.titleOnly) }
                ToolbarItem(placement: .confirmationAction) { ConfirmButton { dismiss() } }
            }
        }
    }

    private func row(_ card: SessionCard, _ index: Int) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Text(verbatim: "\(index + 1)").font(.app(.footnote).monospacedDigit()).foregroundStyle(Color.muted).frame(minWidth: 22, alignment: .trailing)
            VStack(alignment: .leading, spacing: 6) {
                Text(Markdown.card(card.front)).font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink)
                if showsAll || revealed.contains(index) {
                    Text(Markdown.card(card.back)).font(.app(.subheadline)).foregroundStyle(Color.inkSoft)
                    StudyPictures(card: card)
                } else {
                    Button("Show answer") { withAnimation(.snappy) { _ = revealed.insert(index) } }.font(.app(.subheadline).weight(.medium)).buttonStyle(.roomy).frame(minHeight: 32)
                }
            }
            Spacer(minLength: 0)
            Button { model.show(cardAt: index); dismiss() } label: { Label("Continue from this card", systemImage: "arrow.right.circle").labelStyle(.iconOnly).font(.app(.title3)).frame(width: 44, height: 44).contentShape(.rect) }
                .buttonStyle(.borderless)
        }
        .listRowBackground(index == model.flashcards.index ? Color.brandSoft : Color.row)
        .id(index)
    }
}
