import SwiftUI

/// Explains the two ways to use Claude or ChatGPT.
struct AssistantSetupCard: View {
    var model: AssistantModel
    var open: () -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Image(systemName: "sparkles").font(.title).foregroundStyle(Color.brand)
            Text("Two ways to use Claude or ChatGPT").font(.title3.bold()).foregroundStyle(Color.ink)
            Text("**In this app**, with your own API key. The assistant looks things up itself and shows you each change before it happens. You pay the provider per use, often a few cents for a job.").font(.subheadline).foregroundStyle(Color.muted)
            Button("Add an API key", action: open).buttonStyle(.primary)
            Text("**With the subscription you have.** Tap a job below: the app copies it with your planning, you paste it in the Claude or ChatGPT app, and paste the answer back here.").font(.subheadline).foregroundStyle(Color.muted)
        }
        .card()
    }
}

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

struct AssistantSettingsView: View {
    @Bindable var model: AssistantModel
    @State private var key = ""
    @State private var hasKey = false
    @State private var asksRemove = false
    @Environment(\.dismiss) private var dismiss

    private var spent: Double { UserDefaults.standard.double(forKey: AssistantModel.monthKey) }

    var body: some View {
        NavigationStack {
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
                if model.provider == .chatGPT {
                    Section("ChatGPT Dots") { Text("A Dot can connect to Apple Reminders. Your tasks are kept there, so it sees and changes the same list. Connect it in the ChatGPT app.").font(.subheadline).foregroundStyle(Color.muted) }
                }
                Section("Privacy") {
                    Text("The assistant sends your question and what it looks up for it, such as tasks, appointments, notes or workouts, straight from this iPhone to \(model.provider.company). Nothing goes there until you ask something. \(model.provider == .claude ? loc("Anthropic keeps requests to Opus 5.6 for 30 days.") : loc("The app asks OpenAI not to store the conversation."))").font(.subheadline).foregroundStyle(Color.muted)
                }
            }.listRowBackground(Color.surface) }
            .appBackground()
            .navigationTitle("Assistant")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", systemImage: "checkmark") { dismiss() }.labelStyle(.iconOnly).tint(.brandFill) } }
            .onChange(of: model.provider, initial: true) { hasKey = model.hasKey; key = "" }
            .alert("Remove this API key?", isPresented: $asksRemove) {
                Button("Remove key", role: .destructive) { model.provider.save(key: nil); hasKey = false; model.reset() }
                Button("Cancel", role: .cancel) {}
            } message: { Text("It is only removed from this iPhone. You can revoke it at \(model.provider.company).") }
        }
    }
}
