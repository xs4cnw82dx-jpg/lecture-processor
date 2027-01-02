import SwiftUI

/// Type the answer to a flashcard.
struct WriteView: View {
    @Bindable var model: StudySessionModel
    @FocusState private var isTyping: Bool

    var body: some View {
        if let card = model.card(model.write.current) {
            VStack(spacing: 0) {
                StudyProgressHeader(position: model.write.index + 1, total: model.write.order.count, label: Text(CardStatus(model.state(card), today: model.store.today).name))
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        VStack(spacing: 14) {
                            Text(Markdown.card(model.write.swapped.contains(card.id) ? card.back : card.front))
                                .font(.app(.title3).weight(.semibold)).foregroundStyle(Color.ink).multilineTextAlignment(.center).lineSpacing(3)
                            if model.write.swapped.contains(card.id) || model.write.verdict != nil { StudyPictures(card: card) }
                        }
                        .frame(maxWidth: .infinity, minHeight: 90)
                        .card(padding: 22)
                        field
                        if let verdict = model.write.verdict { result(verdict).transition(.opacity) }
                    }
                    .padding(16)
                    .frame(maxWidth: Metrics.readableWidth)
                    .frame(maxWidth: .infinity)
                }
                .scrollDismissesKeyboard(.interactively)
                StudyBottomBar { buttons }
            }
            .onAppear { isTyping = model.write.verdict == nil }
            .onChange(of: model.write.index) { isTyping = true }
            .onChange(of: model.write.draft) { _, text in
                // Return checks the answer. A field that grows would add a line instead.
                guard text.contains(where: \.isNewline) else { return }
                model.write.draft = text.replacing(/\n/, with: "")
                check()
            }
            .sensoryFeedback(trigger: model.write.verdict) { _, verdict in verdict.map { $0 == .correct ? .success : .error } }
        }
    }

    private var field: some View {
        TextField("Type your answer", text: $model.write.draft, axis: .vertical)
            .lineLimit(1...6)
            .returnSends { if !model.write.draft.trimmed.isEmpty { check() } }
            .focused($isTyping)
            .submitLabel(.done)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .disabled(model.write.verdict != nil)
            .padding(14)
            .frame(minHeight: 54)
            .background(Color.surface, in: .rect(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(border, lineWidth: 1.5))
    }
    private var border: Color {
        switch model.write.verdict {
        case .correct: Tone.success.ink
        case .wrong, .revealed: Tone.danger.ink
        case nil: isTyping ? .brand : .line
        }
    }

    private func result(_ verdict: WriteDeck.Verdict) -> some View {
        let tone: Tone = verdict == .correct ? .success : .danger
        return VStack(alignment: .leading, spacing: 6) {
            Label(verdict == .correct ? "Correct" : verdict == .wrong ? "Not the same as the card" : "Answer",
                  systemImage: verdict == .correct ? "checkmark.circle.fill" : verdict == .wrong ? "xmark.circle.fill" : "eye.fill")
                .font(.app(.headline)).foregroundStyle(tone.ink)
            if verdict != .correct || StudyQueue.normalized(model.write.draft, StudySettings()) != StudyQueue.normalized(model.writeAnswer, StudySettings()) {
                Text(Markdown.card(model.writeAnswer)).foregroundStyle(Color.ink)
            }
            if verdict == .wrong, model.planned == nil {
                // With ⌘, because somebody types here.
                Button { withAnimation { model.acceptWriting() } } label: { HStack(spacing: 8) { Text("Count as correct"); KeyHint("⌘↩") } }.command(.return).font(.app(.subheadline).weight(.semibold)).buttonStyle(.roomy).frame(minHeight: 36).disabled(!model.store.canUndo)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(tone.soft, in: .rect(cornerRadius: Metrics.smallRadius))
    }

    @ViewBuilder private var buttons: some View {
        if model.write.verdict == nil {
            HStack(spacing: 10) {
                Button { withAnimation { model.revealWriting() } } label: { HStack(spacing: 8) { Text("Show answer"); KeyHint("⌘↩") } }.buttonStyle(.secondary).command(.return)
                Button("Check", action: check).buttonStyle(.primary).disabled(model.write.draft.trimmed.isEmpty)
            }
        } else {
            Button(model.write.index + 1 < model.write.order.count ? "Next card" : "Show result") { withAnimation(.snappy) { model.nextWriting() } }.buttonStyle(.primary).key(.return, loc("Return"))
        }
    }
    private func check() { withAnimation { model.checkWriting() } }
}
