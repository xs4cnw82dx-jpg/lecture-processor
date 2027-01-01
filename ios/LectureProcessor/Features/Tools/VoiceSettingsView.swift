import SwiftUI

/// Language and instruction for new transcripts, and the audio kept on this device.
struct VoiceSettingsView: View {
    @State private var store = VoiceNoteStore.shared
    @State private var confirmDelete = false
    @AppStorage(SpokenMomentStore.switchKey) private var findsMoments = true
    @Environment(AppSession.self) private var session
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        @Bindable var store = store
        NavigationStack {
            Form { Group {
                Section {
                    Picker("Language", selection: $store.settings.language) {
                        Text("Same as my account (\(accountLanguage))").tag("")
                        ForEach(OutputLanguage.options, id: \.key) { option in
                            if option.key == "other" { Text("Other").tag(option.key) } else { Text(verbatim: option.name).tag(option.key) }
                        }
                    }
                    if store.settings.language == "other" { TextField("For example: Italian", text: $store.settings.custom).autocorrectionDisabled() }
                } header: { Text("Transcript") } footer: { Text("Used for every new recording.") }
                Section {
                    TextField("Keep technical words in English", text: $store.settings.instruction, axis: .vertical).lineLimit(3...8)
                        .onChange(of: store.settings.instruction) { _, value in
                            if value.count > VoiceSettings.instructionLimit { store.settings.instruction = String(value.prefix(VoiceSettings.instructionLimit)) }
                        }
                } header: { Text("Instruction (optional)") } footer: { Text("Tell the AI how to write your transcripts.") }
                Section {
                    Toggle("Find dates and times", isOn: $findsMoments)
                } header: { Text("Reminders and Calendar") } footer: { Text("When you mention a date or time, the app asks whether to add it to Reminders or Calendar.") }
                Section {
                    LabeledContent("Recordings", value: "\(store.finishedRecordings.count)")
                    LabeledContent("Space used", value: Format.bytes(store.storedBytes))
                } header: { Text("Audio on this device") } footer: {
                    Text("Recordings stay here after transcription, because copies on the server are temporary. You also find them in the Files app.")
                }
                if !store.finishedRecordings.isEmpty { Section { DeleteButton("Delete transcribed audio") { confirmDelete = true } } }
                Section { CreditCostView(actions: ["voice_note"], close: { dismiss() }) } header: { Text("Cost per transcript") } footer: { Text("Recording and saving on this device are free.") }
            }.listRowBackground(Color.row) }
            .appBackground()
            .navigationTitle("Voice note settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { ConfirmButton { dismiss() } } }
            .alert("Delete the audio of transcribed notes?", isPresented: $confirmDelete) {
                Button("Delete audio", role: .destructive) { store.deleteFinishedRecordings() }
                Button("Cancel", role: .cancel) {}
            } message: { Text("Transcripts stay. Audio that is no longer on the server is gone for good.") }
        }
        .onAppear { store.activate() }
    }

    private var accountLanguage: String {
        if session.outputLanguage == "other" { return session.outputLanguageCustom }
        return OutputLanguage.options.first { $0.key == session.outputLanguage }?.name ?? "English"
    }
}
