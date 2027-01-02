import SwiftUI

/// One of a few choices below each other, each with an icon and a line that explains it. One of them is on.
struct StudyChoiceRow: View {
    var icon: String
    var tone: Tone = .brand
    var title: Text
    var detail: Text
    var isSelected: Bool
    var isAvailable = true
    var select: () -> Void
    var body: some View {
        Button(action: select) {
            HStack(spacing: 12) {
                IconTile(icon: icon, tone: tone)
                VStack(alignment: .leading, spacing: 2) {
                    title.font(.app(.headline)).foregroundStyle(Color.ink)
                    detail.font(.app(.footnote)).foregroundStyle(Color.muted)
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                Image(systemName: isSelected ? "checkmark.circle.fill" : "circle").font(.app(.title3)).foregroundStyle(isSelected ? Color.brand : .line)
            }
            .padding(12)
            .background(isSelected ? Color.brandSoft : .surface, in: .rect(cornerRadius: Metrics.radius))
            .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(isSelected ? Color.brand : .line, lineWidth: isSelected ? 1.5 : 1))
            .contentShape(.rect)
            .opacity(isAvailable ? 1 : 0.45)
        }
        .buttonStyle(.plain)
        .disabled(!isAvailable)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}
