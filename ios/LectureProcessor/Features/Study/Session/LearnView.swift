import SwiftUI

/// The app's learn mode: choose the answer, recall it later, and repeat what went wrong.
struct LearnView: View {
    var model: StudySessionModel
    var body: some View {
        if let step = model.learn.current {
            VStack(spacing: 0) {
                StudyProgressHeader(position: model.learn.index + 1, total: model.learn.steps.count, label: Text(label(step)))
                Group {
                    if step.task == .question, let question = model.question(step.id) {
                        QuestionPanel(question: question, chosen: model.choice) { model.choose($0) }
                        next
                    } else if let card = model.card(step.id) {
                        if step.task == .choose {
                            ChoicePanel(prompt: card.front, options: model.choices, answer: card.back, chosen: model.choice) { model.choose($0) }
                            next
                        } else { recall(card) }
                    }
                }
                .id(model.learn.index)
            }
        }
    }

    private func label(_ step: LearnDeck.Step) -> LocalizedStringKey {
        step.isRepeat ? "Once more" : step.task == .choose ? "Choose the answer" : step.task == .recall ? "Recall the answer" : "Practice question"
    }
    private var next: some View {
        StudyBottomBar { Button("Continue") { withAnimation(.snappy) { model.continueLearning() } }.buttonStyle(.primary).disabled(model.choice == nil) }
    }

    @ViewBuilder private func recall(_ card: SessionCard) -> some View {
        FlipCard(card: card, isFlipped: model.isFlipped)
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
            .frame(maxWidth: Metrics.readableWidth, maxHeight: .infinity)
            .onTapGesture { withAnimation(.smooth(duration: 0.4)) { model.flip() } }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(verbatim: model.isFlipped ? card.back : card.front))
            .accessibilityAddTraits(.isButton)
        StudyBottomBar {
            if model.isFlipped {
                HStack(spacing: 10) {
                    Button("Not yet") { withAnimation(.snappy) { model.continueLearning(knewIt: false) } }.buttonStyle(.secondary(.danger))
                    Button("I knew it") { withAnimation(.snappy) { model.continueLearning(knewIt: true) } }.buttonStyle(.secondary(.success))
                }
            } else {
                Button("Show answer") { withAnimation(.smooth(duration: 0.4)) { model.flip() } }.buttonStyle(.primary)
            }
        }
    }
}
