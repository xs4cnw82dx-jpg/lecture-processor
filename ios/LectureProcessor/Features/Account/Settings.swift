import SwiftUI

struct SettingsView: View {
    @Environment(AppSession.self) private var session
    @Environment(AuthStore.self) private var auth
    @State private var customLanguage = ""
    /// Another language was chosen, and is only saved with its name.
    @State private var namesLanguage = false
    private var hasOwnLanguage: Bool { namesLanguage || session.outputLanguage == "other" }
    @FocusState private var isNaming: Bool
    @State private var showDelete = false
    @State private var confirmSignOut = false

    var body: some View {
        Form { Group {
            Section("Appearance") {
                Picker("Theme", selection: Binding(get: { session.theme }, set: { value in run { try await session.setTheme(value) } })) {
                    Text("Automatic").tag("system")
                    Text("Light").tag("light")
                    Text("Dark").tag("dark")
                }
            }
            Section {
                Picker("App language", selection: Binding(get: { session.language }, set: { value in run { try await session.setLanguage(value) } })) {
                    ForEach(AppLanguage.allCases) { Text(verbatim: $0.name).tag($0) }
                }
                if Platform.isMac, AppLanguage.atStart != session.language { Text("Menus and window titles follow after you open the app again.").font(.app(.footnote)).foregroundStyle(Color.muted) }
                Picker("Study material language", selection: Binding(get: { hasOwnLanguage ? "other" : session.outputLanguage }, set: setOutputLanguage)) {
                    ForEach(OutputLanguage.options, id: \.key) { Text($0.key == "other" ? loc("Other") : $0.name).tag($0.key) }
                }
                if hasOwnLanguage {
                    HStack {
                        TextField("Language name", text: $customLanguage).focused($isNaming).onSubmit(saveCustomLanguage).onAppear { isNaming = namesLanguage }
                        if customLanguage.trimmed != session.outputLanguageCustom { Button("Save", action: saveCustomLanguage).disabled(customLanguage.trimmed.isEmpty) }
                    }
                }
            } header: { Text("Language") } footer: {
                Text("New study material is written in this language unless you choose another one. Existing material keeps its language.")
            }
            Section("Account") {
                LabeledContent("Email") { Text(verbatim: session.email) }
                NavigationLink("Credits", value: Route.credits)
                NavigationLink("Purchase history", value: Route.purchaseHistory)
                NavigationLink("Export data", value: Route.exportData)
                Button("Sign out", role: .destructive) { confirmSignOut = true }
            }
            Section("About") {
                NavigationLink("Privacy policy", value: Route.page(.privacy))
                NavigationLink("Terms", value: Route.page(.terms))
                LabeledContent("Version") { Text(verbatim: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "") }
            }
            Section { DeleteButton("Delete account") { showDelete = true } }
        }.listRowBackground(Color.row) }
        .appBackground()
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { customLanguage = session.outputLanguageCustom }
        .sheet(isPresented: $showDelete) { DeleteAccountView() }
        .alert("Sign out of this device?", isPresented: $confirmSignOut) {
            Button("Sign out", role: .destructive) { auth.signOut() }
            Button("Cancel", role: .cancel) {}
        }
    }

    private func run(_ action: @escaping () async throws -> Void) {
        Task { do { try await action() } catch { Toasts.shared.show(error) } }
    }

    private func setOutputLanguage(_ key: String) {
        // The server needs a name together with "other".
        if key == "other" { namesLanguage = true; return }
        (namesLanguage, customLanguage) = (false, "")
        run { try await session.save(["output_language": .string(key)]) }
    }

    private func saveCustomLanguage() {
        let name = customLanguage.trimmed
        guard !name.isEmpty else { return }
        run { try await session.save(["output_language": "other", "output_language_custom": .string(name)]) }
    }
}

/// Exporting and deleting need a sign-in of at most ten minutes ago.
private struct ReauthenticationFields: View {
    @Binding var password: String
    var body: some View {
        Section {
            if GoogleSignIn.isAvailable {
                AsyncButton("Confirm with Google") { try await AuthStore.shared.reauthenticateWithGoogle(); Toasts.shared.show(loc("Confirmed. You can continue.")) }
            }
            SecureField("Password", text: $password).textContentType(.password)
        } header: { Text("Confirm it is you") } footer: { Text("For your safety, enter your password again.") }
    }
}

struct ExportDataView: View {
    private static let options: [(key: String, name: LocalizedStringKey)] = [
        ("flashcards_csv", "Flashcards (CSV)"), ("practice_tests_csv", "Practice tests (CSV)"), ("lecture_notes_docx", "Lecture notes (Word)"),
        ("lecture_notes_pdf_marked", "Lecture notes (PDF with marked answers)"), ("lecture_notes_pdf_unmarked", "Lecture notes (PDF without marked answers)"),
        ("account_json", "All account data (JSON)"),
    ]
    /// PDF is off, because it takes long to make. The JSON is on, because it is the only one that has the notes of every pack.
    @State private var selected: Set<String> = ["flashcards_csv", "practice_tests_csv", "lecture_notes_docx", "account_json"]
    @State private var password = ""
    @State private var needsPassword = false
    @State private var status: String?
    @State private var error: APIError?
    @State private var file: SharedFile?

    var body: some View {
        Form { Group {
            Section {
                ForEach(Self.options, id: \.key) { option in
                    Toggle(option.name, isOn: Binding(get: { selected.contains(option.key) }, set: { if $0 { selected.insert(option.key) } else { selected.remove(option.key) } }))
                }
            } footer: { Text("You receive one ZIP file. Word files come with the 40 newest packs and PDF files with the 20 newest; the JSON has the notes of all packs. Recordings are not included; download those from the study pack or voice note.") }
            if needsPassword { ReauthenticationFields(password: $password) }
            Section {
                Button { Task { await export() } } label: {
                    if let status { HStack { ProgressView(); Text(status) } } else { Text("Create export") }
                }
                .disabled(status != nil || selected.isEmpty)
                .buttonStyle(.primary).listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
            }
        }.listRowBackground(Color.row) }
        .appBackground()
        .navigationTitle("Export data")
        .navigationBarTitleDisplayMode(.inline)
        .errorAlert($error)
        .sheet(item: $file) { ShareSheet(items: [$0.url]) }
    }

    private func export() async {
        status = loc("Preparing…")
        defer { status = nil }
        do {
            if needsPassword, !password.isEmpty { try await AuthStore.shared.reauthenticate(password: password) }
            let include = JSONValue.object(Dictionary(uniqueKeysWithValues: Self.options.map { ($0.key, .bool(selected.contains($0.key))) }))
            let job = try await APIClient.shared.json("POST", "/api/account/export-bundle", body: ["scope": "account", "include": include])
            while true {
                try await Task.sleep(for: .seconds(2))
                let answer = try await APIClient.shared.json("GET", job.status_url.string)
                if answer.status.string == "completed" { break }
                if answer.status.string == "error" { throw APIError(message: AppLanguage.server(answer.error.string)) }
                status = answer.message.stringOrNil.map(AppLanguage.server) ?? status
            }
            file = SharedFile(url: try await APIClient.shared.download(job.download_url.string))
            needsPassword = false
            password = ""
        } catch {
            let error = APIError.from(error)
            if error.needsRecentSignIn { needsPassword = true } else if error.code != "cancelled" { self.error = error }
        }
    }
}

struct DeleteAccountView: View {
    @Environment(AuthStore.self) private var auth
    @Environment(\.dismiss) private var dismiss
    @State private var phrase = ""
    @State private var email = ""
    @State private var password = ""
    @State private var needsPassword = false

    private var ready: Bool { phrase.trimmed.uppercased() == "DELETE MY ACCOUNT" && email.trimmed.lowercased() == (auth.account?.email.lowercased() ?? "") }

    var body: some View {
        NavigationStack {
            Form { Group {
                Section {
                    Banner("This permanently deletes your account, study packs, recordings, plans and books on the website. It cannot be undone. Recordings, runs and PDFs that are only on this phone go when you delete the app.", tone: .danger, icon: "exclamationmark.triangle.fill")
                }
                .listRowInsets(.init()).listRowBackground(Color.clear)
                Section("Type DELETE MY ACCOUNT") { TextField(text: $phrase) { Text(verbatim: "DELETE MY ACCOUNT") }.textInputAutocapitalization(.characters).autocorrectionDisabled() }
                Section("Your email address") { TextField("Email address", text: $email).keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled() }
                if needsPassword { ReauthenticationFields(password: $password) }
                Section { AsyncButton("Delete permanently", role: .destructive, action: delete).buttonStyle(.primary(.danger)).disabled(!ready).listRowInsets(EdgeInsets()).listRowBackground(Color.clear) }
            }.listRowBackground(Color.row) }
            .appBackground()
            .navigationTitle("Delete account")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { dismiss() } } }
        }
        // This sheet lies over the one that shows messages.
        .overlay { ToastOverlay() }
    }

    private func delete() async throws {
        if needsPassword, !password.isEmpty { try await auth.reauthenticate(password: password) }
        do {
            try await APIClient.shared.send("POST", "/api/account/delete", body: ["confirm_text": .string(phrase.trimmed), "confirm_email": .string(email.trimmed)], timeout: 180)
            dismiss()
            auth.signOut()
        } catch let error as APIError where error.needsRecentSignIn {
            needsPassword = true
        }
    }
}
