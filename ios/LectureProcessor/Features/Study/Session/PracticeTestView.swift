import SwiftUI

struct PracticeTestView: View {
    var model: StudySessionModel
    var body: some View {
        if let question = model.question(model.test.current) {
            let chosen = model.test.answers[question.id]
            VStack(spacing: 0) {
                StudyProgressHeader(position: model.test.index + 1, total: model.test.order.count, label: Text("Score: \(model.rightSoFar)"))
                QuestionPanel(question: question, chosen: chosen) { model.answer($0) }
                    .id(question.id)
                StudyBottomBar {
                    HStack(spacing: 10) {
                        if model.test.index > 0 {
                            // The style fills the width it gets, so the width is set around the whole button.
                            Button { model.previousQuestion() } label: { Label("Previous question", systemImage: "chevron.left").labelStyle(.iconOnly) }.buttonStyle(.secondary(.neutral)).key(.leftArrow, "←").frame(width: 56)
                        }
                        Button(model.test.index + 1 < model.test.order.count ? "Next question" : "Show result") { withAnimation(.snappy) { model.nextQuestion() } }
                            .buttonStyle(.primary)
                            .disabled(chosen == nil)
                            .key(.return, loc("Return"))
                    }
                }
            }
        }
    }
}

/// A question with its options. After a choice it shows the right answer and why.
struct QuestionPanel: View {
    var question: SessionQuestion
    /// In the words of the account, as is what `choose` gets.
    var chosen: String?
    var choose: (String) -> Void
    var body: some View {
        ChoicePanel(prompt: question.text, options: question.options, answer: question.answer, explanation: question.explanation, chosen: chosen.map(question.onScreen)) { choose(question.onAccount($0)) }
    }
}

struct ChoicePanel: View {
    var prompt: String
    var options: [String]
    var answer: String
    var explanation = ""
    var chosen: String?
    var choose: (String) -> Void

    var body: some View {
        ScrollViewReader { scroll in
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Text(Markdown.card(prompt)).font(prompt.count > 160 ? .app(.headline) : .app(.title3).weight(.semibold)).foregroundStyle(Color.ink).lineSpacing(3)
                        .accessibilityAddTraits(.isHeader)
                    VStack(spacing: 10) {
                        ForEach(Array(options.enumerated()), id: \.offset) { index, option in row(option, index) }
                    }
                    if chosen != nil { result.id("result").transition(.opacity.combined(with: .move(edge: .bottom))) }
                }
                .padding(16)
                .frame(maxWidth: Metrics.readableWidth, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
            .onChange(of: chosen) { _, value in if value != nil { withAnimation { scroll.scrollTo("result", anchor: .bottom) } } }
        }
        .sensoryFeedback(trigger: chosen) { _, value in value.map { $0 == answer ? .success : .error } }
    }

    private func row(_ option: String, _ index: Int) -> some View {
        let isAnswer = chosen != nil && option == answer, isWrong = chosen == option && option != answer
        let tone: Tone? = isAnswer ? .success : isWrong ? .danger : nil
        return Button { if chosen == nil { withAnimation(.snappy) { choose(option) } } } label: {
            HStack(spacing: 12) {
                Group {
                    if let tone { Image(systemName: isAnswer ? "checkmark" : "xmark").foregroundStyle(tone.ink) } else { Text(verbatim: Platform.isMac ? "\(index + 1)" : ["A", "B", "C", "D", "E", "F"][min(index, 5)]).foregroundStyle(Color.muted) }
                }
                .font(.app(.subheadline).weight(.bold))
                .frame(width: 32, height: 32)
                .background(tone == nil ? Color.surfaceSoft : Color.clear, in: .circle)
                Text(Markdown.card(option)).font(.app(.body)).foregroundStyle(tone?.ink ?? Color.ink).multilineTextAlignment(.leading)
                Spacer(minLength: 0)
            }
            .padding(12)
            .frame(minHeight: 56)
            .background(tone?.soft ?? Color.surface, in: .rect(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(tone?.ink.opacity(0.5) ?? Color.line))
            .contentShape(.rect)
        }
        // On a Mac the number is also the key. Not `.disabled`: that fades the right answer just when it should stand out.
        .buttonStyle(.plain)
        .key(KeyEquivalent(Character("\(min(index + 1, 9))")), "\(index + 1)")
        .allowsHitTesting(chosen == nil)
        .accessibilityValue(isAnswer ? Text("Correct answer") : isWrong ? Text("Your answer, wrong") : Text(verbatim: ""))
    }

    private var result: some View {
        let isCorrect = chosen == answer
        return VStack(alignment: .leading, spacing: 6) {
            Label(isCorrect ? "Correct" : "Not correct", systemImage: isCorrect ? "checkmark.circle.fill" : "xmark.circle.fill").font(.app(.headline)).foregroundStyle((isCorrect ? Tone.success : .danger).ink)
            if !explanation.isEmpty { Text(Markdown.card(explanation)).font(.app(.subheadline)).foregroundStyle(Color.ink) }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background((isCorrect ? Tone.success : .danger).soft, in: .rect(cornerRadius: Metrics.smallRadius))
        .accessibilityElement(children: .combine)
    }
}
