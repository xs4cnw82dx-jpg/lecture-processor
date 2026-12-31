import SwiftUI

/// The website asks new accounts once in which language study material should be written.
struct WelcomeView: View {
    var onLater: () -> Void
    @Environment(AppSession.self) private var session
    @State private var choice = AppLanguage.saved == .dutch ? "dutch" : "english"
    @State private var custom = ""
    @FocusState private var typing: Bool

    var body: some View {
        NavigationStack {
            Screen {
                Text("Notes, flashcards and questions are written in this language. You can choose another one for any upload.").foregroundStyle(Color.muted)
                VStack(spacing: 0) {
                    ForEach(OutputLanguage.options, id: \.key) { option in
                        if option.key != OutputLanguage.options.first?.key { Divider() }
                        Button {
                            choice = option.key
                            typing = option.key == "other"
                        } label: {
                            HStack {
                                Text(verbatim: option.key == "other" ? loc("Other") : option.name).foregroundStyle(Color.ink)
                                Spacer()
                                if choice == option.key { Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(Color.brand) }
                            }
                            .frame(minHeight: 48)
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(choice == option.key ? .isSelected : [])
                    }
                    if choice == "other" {
                        Divider()
                        TextField("Language name", text: $custom).focused($typing).frame(minHeight: 48)
                    }
                }
                .padding(.horizontal, 16)
                .background(Color.surface, in: .rect(cornerRadius: Metrics.radius))
                AsyncButton("Save", action: save).buttonStyle(.primary).disabled(choice == "other" && custom.trimmed.isEmpty)
            }
            .navigationTitle("Study material language")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Later", action: onLater).tint(.ink) } }
        }
        .interactiveDismissDisabled()
    }

    private func save() async throws {
        try await session.save(["output_language": .string(choice), "output_language_custom": .string(choice == "other" ? custom.trimmed : ""), "onboarding_completed": true])
    }
}
