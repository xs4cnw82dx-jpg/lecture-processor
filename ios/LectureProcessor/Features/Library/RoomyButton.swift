import SwiftUI

/// A button of only text that also reacts around the letters, up to 44 points high. The layout stays the same.
struct RoomyButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(.tint)
            .opacity(isEnabled ? (configuration.isPressed ? 0.5 : 1) : 0.4)
            .padding(.vertical, 12).padding(.horizontal, 10)
            .contentShape(.rect)
            .padding(.vertical, -12).padding(.horizontal, -10)
    }
}

extension ButtonStyle where Self == RoomyButtonStyle {
    static var roomy: RoomyButtonStyle { .init() }
}
