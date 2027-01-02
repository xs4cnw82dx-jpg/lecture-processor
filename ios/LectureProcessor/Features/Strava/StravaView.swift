import SwiftUI

/// Connects the app to Strava, and says what goes there and who can see it.
struct StravaView: View {
    private var store: StravaStore { .shared }
    @State private var clientID = ""
    @State private var secret = ""
    @State private var asksDisconnect = false
    @State private var wasClosed = false

    var body: some View {
        Form {
            Group {
                if let account = store.account, !store.needsConnection { connected(account) } else { connecting }
            }
            .listRowBackground(Color.row)
        }
        .appBackground()
        .navigationTitle("Strava")
        .navigationBarTitleDisplayMode(.inline)
        .animation(.snappy, value: store.isConnected)
        .onAppear { clientID = store.account?.clientID ?? clientID }
        .alert("Disconnect Strava?", isPresented: $asksDisconnect) {
            Button("Disconnect", role: .destructive) { Task { await store.disconnect() } }
            Button("Cancel", role: .cancel) {}
        } message: { Text("New workouts no longer go to Strava. What is there already stays there.") }
    }

    // MARK: Connecting

    @ViewBuilder private var connecting: some View {
        if store.needsConnection {
            Section { Label("Strava no longer accepts the connection. Connect again. Workouts that are waiting go out after that.", systemImage: "exclamationmark.triangle.fill").foregroundStyle(Tone.warning.ink) }
        }
        Section {
            VStack(alignment: .leading, spacing: 6) {
                Text("Strava wants its own app for everyone who sends something. You make it once, on a page of Strava. It needs a Strava subscription.")
                Text("Fill in this as the callback domain:").foregroundStyle(Color.muted)
            }
            .font(.app(.subheadline))
            Button { Platform.copy(StravaStore.callbackDomain); Toasts.shared.show(loc("Copied")) } label: {
                HStack { Text(verbatim: StravaStore.callbackDomain).font(.app(.body).monospaced()).foregroundStyle(Color.ink); Spacer(); Image(systemName: "doc.on.doc").foregroundStyle(Color.brand) }.contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Copy \(StravaStore.callbackDomain)")
            Button("Open the page at Strava", systemImage: "safari") { Task { await Platform.open(StravaStore.apiPage) } }
        } header: { Text("1. Make an app at Strava") }
        Section {
            LabeledContent("Client ID") { TextField("Required", text: $clientID).keyboardType(.numberPad).autocorrectionDisabled().multilineTextAlignment(.trailing) }
            LabeledContent("Client Secret") { SecureField(text: $secret, prompt: Text("Required")) { Text("Client Secret") }.labelsHidden().textInputAutocapitalization(.never).autocorrectionDisabled().multilineTextAlignment(.trailing) }
        } header: { Text("2. Copy two codes from that page") } footer: { Text("They stay in the keychain of this iPhone.") }
        Section {
            AsyncButton { try await connect() } label: { Text("Connect to Strava").frame(maxWidth: .infinity) }
                .buttonStyle(.primary).disabled(clientID.trimmed.isEmpty || secret.trimmed.isEmpty)
                .listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
        } footer: {
            // After signing in, Strava can forget what it was asked and stay on its own pages.
            if wasClosed { Text("Not connected yet. If you just signed in at Strava, connect once more: then it goes straight to the question whether this app may add workouts.").foregroundStyle(Tone.warning.ink) }
        }
    }

    private func connect() async throws {
        wasClosed = false
        do { try await store.connect(clientID: clientID, secret: secret) } catch {
            wasClosed = APIError.isCancellation(error)
            throw error
        }
        secret = ""
        Toasts.shared.show(loc("Strava is connected"))
    }

    // MARK: Connected

    @ViewBuilder private func connected(_ account: StravaStore.Account) -> some View {
        let settings = Binding(get: { store.settings }, set: { store.settings = $0 })
        Section {
            LabeledContent("Connected as") { Text(verbatim: account.name.isEmpty ? account.clientID : account.name) }
            Toggle(isOn: settings.isAutomatic) { label("Send new workouts automatically", "As soon as you save one") }
        } footer: { Text("Strava gets every set with its exercise, reps and weight, and makes the workout log and the muscle map from it. Notes and body weight stay in this app.") }
        if !store.open.isEmpty {
            Section("Not there yet") { ForEach(store.open, id: \.id) { item in if let session = item.post.session { StravaPostRow(session: session, showsTitle: true) } } }
        }
        Section {
            Picker("Who can see them", selection: settings.visibility) { ForEach(StravaSettings.Visibility.allCases) { Text(verbatim: $0.name).tag($0) } }
            Toggle(isOn: settings.describes) { label("Sets and muscles in the description", "Every exercise with its sets, then the primary and secondary muscles") }
            Toggle(isOn: settings.addsPairs) { label("Add up two dumbbells", "Two of 20 kg count as 40 kg, as in the volume of this app") }
        } header: { Text("At Strava") } footer: { Text("Send an older workout from its own page, under History. Strava does not let other apps delete anything, so that has to be done there.") }
        Section { DeleteButton("Disconnect Strava") { asksDisconnect = true } }
    }

    private func label(_ title: LocalizedStringKey, _ detail: LocalizedStringKey) -> some View {
        VStack(alignment: .leading, spacing: 2) { Text(title); Text(detail).font(.app(.footnote)).foregroundStyle(Color.muted) }
    }
}

/// Where one workout is on its way to Strava, with what can be done about it.
struct StravaPostRow: View {
    var session: WorkoutSession
    var showsTitle = false
    @State private var connects = false
    private var store: StravaStore { .shared }

    var body: some View {
        let post = store.post(session)
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                if showsTitle { Text(verbatim: session.title).foregroundStyle(Color.ink) } else { Text(verbatim: "Strava").font(.app(.body).weight(.medium)).foregroundStyle(Color.ink) }
                HStack(spacing: 6) {
                    if post?.state == .processing ? post?.isLate() == false : store.isSending && post?.state == .waiting { ProgressView().controlSize(.small) }
                    status(post)
                }
                .font(.app(.subheadline)).foregroundStyle(post?.state == .failed || store.needsConnection ? Tone.warning.ink : Color.muted)
            }
            Spacer(minLength: 4)
            action(post)
        }
        .frame(minHeight: 44)
        .sheet(isPresented: $connects) { NavigationStack { StravaView().toolbar { ToolbarItem(placement: .cancellationAction) { CloseButton { connects = false } } } } }
    }

    private func status(_ post: StravaStore.Post?) -> Text {
        switch post?.state {
        case nil: store.needsConnection ? Text("Strava asks you to connect again") : Text("Not sent from this device")
        case .waiting: store.needsConnection ? Text("Strava asks you to connect again") : store.isSending ? Text("Sending…") : Text("Waiting for a connection")
        case .processing: post?.isLate() == true ? Text("Strava did not finish this one") : Text("Strava is reading it")
        case .done: Text("Sent")
        case .other: Text("Strava already has a workout at this time")
        case .failed: Text(verbatim: post?.message ?? loc("Strava did not accept this workout."))
        }
    }

    @ViewBuilder private func action(_ post: StravaStore.Post?) -> some View {
        if store.needsConnection, post?.state != .done { button("Connect") { connects = true } } else {
            switch post?.state {
            case nil: button("Send") { store.send(session) }
            case .waiting: if !store.isSending { button("Try again") { store.run() } }
            case .processing: if post?.isLate() == true { button("Send again") { store.send(session) } }
            // Strava asks for these words.
            case .done: if let id = post?.activityID { button("View on Strava") { Task { await Platform.open(StravaStore.page(of: id)) } } }
            case .other:
                Menu {
                    if let id = post?.activityID { Button("View on Strava", systemImage: "arrow.up.right") { Task { await Platform.open(StravaStore.page(of: id)) } } }
                    Button("Send this one too", systemImage: "paperplane") { store.send(session, isWanted: true) }
                } label: { Text("Choose").fontWeight(.semibold).foregroundStyle(Color.brand).workoutHitArea() }
            case .failed: button("Try again") { store.send(session) }
            }
        }
    }
    private func button(_ title: LocalizedStringKey, _ action: @escaping () -> Void) -> some View {
        Button(action: action) { Text(title).font(.app(.subheadline).bold()).foregroundStyle(Color.brand).multilineTextAlignment(.trailing).workoutHitArea() }.buttonStyle(.borderless)
    }
}

/// The same row in a panel on the page of a workout. Nothing is shown until Strava is connected.
struct StravaPanel: View {
    var session: WorkoutSession
    /// The workout was saved a moment ago, and goes out when the website has it.
    var isNew = false
    private var store: StravaStore { .shared }
    var body: some View {
        if store.isConnected, session.hasLoggedSets, !(isNew && store.post(session) == nil) { StravaPostRow(session: session).card() }
    }
}
