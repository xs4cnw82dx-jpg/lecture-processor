import SwiftUI

/// Find the six pairs of terms and definitions as fast as possible.
struct MatchView: View {
    var model: StudySessionModel
    @State private var wrong: Set<String> = []
    @State private var hits = 0
    @State private var misses = 0
    @Environment(\.horizontalSizeClass) private var width
    @Environment(\.verticalSizeClass) private var height

    private var columns: Int { height == .compact ? 4 : width == .regular ? 3 : 2 }

    var body: some View {
        VStack(spacing: 0) {
            StudyProgressHeader(position: model.match.matchedPairs, total: model.match.cells.count / 2, label: nil)
                .overlay(alignment: .topTrailing) {
                    TimelineView(.periodic(from: .now, by: 0.1)) { _ in
                        Text(verbatim: String(format: "%.1f s", model.matchTime)).font(.app(.footnote).weight(.semibold).monospacedDigit()).foregroundStyle(Color.ink)
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 8)
                    .accessibilityHidden(true)
                }
            GeometryReader { area in
                let rows = CGFloat((model.match.cells.count + columns - 1) / columns)
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: columns), spacing: 10) {
                    ForEach(model.match.cells) { cell in
                        tile(cell).frame(height: max(56, (area.size.height - 10 * (rows - 1)) / rows))
                    }
                }
            }
            .padding(16)
            .frame(maxWidth: 900)
        }
        .sensoryFeedback(.success, trigger: hits)
        .sensoryFeedback(.error, trigger: misses)
    }

    private func tile(_ cell: MatchBoard.Cell) -> some View {
        let isSelected = model.match.selected == cell.id, isWrong = wrong.contains(cell.id)
        let card = model.card(cell.cardID)
        let text = (cell.isFront ? card?.front : card?.back) ?? ""
        return Button { tap(cell.id) } label: {
            Text(Markdown.card(text))
                .font(.app(.subheadline).weight(cell.isFront ? .semibold : .regular))
                .minimumScaleFactor(0.6)
                .multilineTextAlignment(.center)
                .foregroundStyle(isWrong ? Tone.danger.ink : isSelected ? Color.brand : .ink)
                .padding(10)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(isWrong ? Tone.danger.soft : isSelected ? Color.brandSoft : .surface, in: .rect(cornerRadius: 14))
                .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(isWrong ? Tone.danger.ink : isSelected ? Color.brand : .line, lineWidth: isSelected || isWrong ? 2 : 1))
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .opacity(cell.isMatched ? 0 : 1)
        .disabled(cell.isMatched)
        .animation(.snappy, value: cell.isMatched)
        .animation(.snappy(duration: 0.15), value: isSelected)
        .accessibilityHidden(cell.isMatched)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    private func tap(_ id: String) {
        switch model.tapMatch(id) {
        case .matched: hits += 1
        case .wrong(let first, let second):
            misses += 1
            withAnimation(.snappy(duration: 0.15)) { wrong = [first, second] }
            Task {
                try? await Task.sleep(for: .milliseconds(500))
                withAnimation(.snappy) { wrong = [] }
            }
        default: break
        }
    }
}
