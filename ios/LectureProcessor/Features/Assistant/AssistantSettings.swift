import SwiftUI

/// Brings an answer from the Claude or ChatGPT app back as a proposal.
struct AssistantPasteCard: View {
    var model: AssistantModel
    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Paste an answer").font(.body.weight(.medium)).foregroundStyle(Color.ink)
                Text("From the Claude or ChatGPT app. You see the changes first.").font(.footnote).foregroundStyle(Color.muted)
            }
            Spacer(minLength: 0)
            PasteButton(payloadType: String.self) { texts in if let text = texts.first { Task { @MainActor in await model.paste(text) } } }.labelStyle(.iconOnly).buttonBorderShape(.capsule).tint(.brandFill)
        }
        .card()
    }
}

/// Which app the jobs go to. An API key is possible, but not needed.
struct AssistantSettingsView: View {
    @Bindable var model: AssistantModel
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            Form { Group {
                Section("App for your jobs") { Picker("App", selection: $model.provider) { ForEach(AssistantProvider.allCases) { Text(verbatim: $0.name).tag($0) } }.pickerStyle(.segmented) }
                if model.provider == .chatGPT {
                    Section("ChatGPT Dots") { Text("A Dot can connect to Apple Reminders. Your tasks are kept there, so it sees and changes the same list. Connect it in the ChatGPT app.").font(.subheadline).foregroundStyle(Color.muted) }
                }
                Section("Privacy") { Text("A job is copied with what it needs, such as your planning, runs or workouts. It leaves this iPhone only when you paste it in the other app.").font(.subheadline).foregroundStyle(Color.muted) }
                Section { NavigationLink("API key") { AssistantKeyView(model: model) } }
            }.listRowBackground(Color.surface) }
            .appBackground()
            .navigationTitle("Assistant")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", systemImage: "checkmark") { dismiss() }.labelStyle(.iconOnly).tint(.brandFill) } }
        }
    }
}

/// Lets the assistant work inside the app, paid per use.
struct AssistantKeyView: View {
    @Bindable var model: AssistantModel
    @State private var key = ""
    @State private var hasKey = false
    @State private var asksRemove = false

    private var spent: Double { UserDefaults.standard.double(forKey: AssistantModel.monthKey) }

    var body: some View {
        Form { Group {
            Section { Picker("Provider", selection: $model.provider) { ForEach(AssistantProvider.allCases) { Text(verbatim: $0.name).tag($0) } }.pickerStyle(.segmented) }
            Section {
                if hasKey {
                    LabeledContent("API key") { Label("Saved on this iPhone", systemImage: "checkmark.circle.fill").foregroundStyle(Tone.success.ink) }
                    Button("Remove key", role: .destructive) { asksRemove = true }
                } else {
                    SecureField("Paste your API key", text: $key).textInputAutocapitalization(.never).autocorrectionDisabled()
                    AsyncButton("Check and save") {
                        let value = key.trimmed
                        try await model.provider.check(key: value)
                        model.provider.save(key: value)
                        key = ""
                        hasKey = true
                        model.reset()
                        Toasts.shared.show(loc("\(model.provider.name) is ready"))
                    }
                    .disabled(key.trimmed.count < 20)
                    Link("Get a key at \(model.provider.company)", destination: model.provider.keyPage)
                }
            } footer: { Text(model.provider == .claude ? "Use is billed to your Anthropic Console account. Some Claude subscriptions include API credit that you can claim there. The key stays in the keychain of this iPhone." : "Use is billed to your OpenAI API account, separately from a ChatGPT subscription. The key stays in the keychain of this iPhone.") }
            Section("Model") {
                ForEach(model.provider.models) { item in
                    Button { model.choose(item) } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) { Text(verbatim: item.name).foregroundStyle(Color.ink); Text(verbatim: "\(item.hint) · $\(item.input.formatted()) / $\(item.output.formatted())").font(.footnote).foregroundStyle(Color.muted) }
                            Spacer()
                            if model.model.id == item.id { Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(Color.brand) }
                        }
                    }
                }
            }
            Section {
                Toggle("Search the web", isOn: $model.searchesWeb)
                LabeledContent("Spent this month") { Text(spent, format: .currency(code: "USD").precision(.fractionLength(2)).locale(AppLanguage.current)) }
            } footer: { Text("Prices are per million tokens for reading and writing. A search costs about one cent extra and is not in the amount above. Changing the provider, model or search starts a new conversation.") }
            Section("Privacy") {
                Text("The assistant sends your question and what it looks up for it, such as tasks, appointments, notes or workouts, straight from this iPhone to \(model.provider.company). Nothing goes there until you ask something. \(model.provider == .claude ? loc("Anthropic keeps requests to Opus 5.6 for 30 days.") : loc("The app asks OpenAI not to store the conversation."))").font(.subheadline).foregroundStyle(Color.muted)
            }
        }.listRowBackground(Color.surface) }
        .appBackground()
        .navigationTitle("API key")
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: model.provider, initial: true) { hasKey = model.hasKey; key = "" }
        .alert("Remove this API key?", isPresented: $asksRemove) {
            Button("Remove key", role: .destructive) { model.provider.save(key: nil); hasKey = false; model.reset() }
            Button("Cancel", role: .cancel) {}
        } message: { Text("It is only removed from this iPhone. You can revoke it at \(model.provider.company).") }
    }
}
