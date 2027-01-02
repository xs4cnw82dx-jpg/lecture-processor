import SwiftUI

/// Reminders on this device, calendar subscriptions and Google Calendar.
struct PlanCalendarView: View {
    private var store = PlanStore.shared
    @State private var remindsHere = StudyReminders.minutes != nil
    @State private var reminder = StudyReminders.minutes ?? 30
    @State private var feedReminder = 30
    @State private var isDenied = false
    /// Turned off in the settings of the system after they were turned on here.
    @State private var isBlocked = false
    /// The address of a new link. The server cannot show it again.
    @State private var newLink: URL?
    @State private var changing: PlanFeed?
    @State private var disconnecting: PlanFeed?
    @State private var error: APIError?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL

    var body: some View {
        NavigationStack {
            Form { Group {
                reminders
                subscriptions
                if let newLink { linkSection(newLink) }
                if store.feeds.contains(where: { !$0.isRevoked }) { feeds }
                PlanGoogleSection(hasGoogleFeed: store.feeds.contains { !$0.isRevoked && $0.provider == "google" }, error: $error)
            }.listRowBackground(Color.row) }
            .appBackground()
            .navigationTitle("Calendars")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { ConfirmButton { dismiss() } } }
            .errorAlert($error)
            .task { isBlocked = await StudyReminders.isBlocked() }
            .onReturn { isBlocked = await StudyReminders.isBlocked() }
            .alert("Notifications are off", isPresented: $isDenied) {
                Button("Open Settings") { if let url = Platform.settings { openURL(url) } }
                Button("Cancel", role: .cancel) {}
            } message: { Text("Allow notifications for this app in Settings to get reminders.") }
        }
        // This sheet stays open when a link was copied.
        .overlay { ToastOverlay() }
    }

    private var reminders: some View {
        Section {
            Toggle("Remind me before a session", isOn: Binding(get: { remindsHere }, set: setReminders))
            if remindsHere {
                Picker("When", selection: $reminder) { ForEach(StudyReminders.choices, id: \.self) { Text(verbatim: StudyText.reminder($0)).tag($0) } }
                    .onChange(of: reminder) { Task { _ = await StudyReminders.turnOn(minutes: reminder) } }
                if isBlocked {
                    Label("Allow notifications for this app in Settings to get reminders.", systemImage: "bell.slash").font(.app(.footnote)).foregroundStyle(Tone.warning.ink)
                    Button("Open Settings") { if let url = Platform.settings { openURL(url) } }
                }
            }
        } header: { Text("Reminders on this device") } footer: { Text("Works for the sessions that were in your plan when you last opened the app.") }
    }
    private func setReminders(_ isOn: Bool) {
        remindsHere = isOn
        guard isOn else { return StudyReminders.turnOff() }
        Task {
            if await !StudyReminders.turnOn(minutes: reminder) {
                remindsHere = false
                isDenied = true
            }
        }
    }

    private var subscriptions: some View {
        Section {
            Picker("Calendar reminder", selection: $feedReminder) {
                ForEach([10, 30, 60, 1440], id: \.self) { Text(verbatim: StudyText.reminder($0)).tag($0) }
                Text("None").tag(0)
            }
            AsyncButton {
                let result = try await store.createFeed(name: "Apple Calendar", provider: "apple", reminder: feedReminder)
                newLink = result.url
                if let url = webcal(result.url) { openURL(url) }
            } label: { Label("Add to Apple Calendar", systemImage: "calendar.badge.plus") }
            AsyncButton {
                newLink = try await store.createFeed(name: loc("My calendar"), provider: "other", reminder: feedReminder).url
            } label: { Label("Create a link for another calendar", systemImage: "link") }
        } header: { Text("Subscribe in a calendar app") } footer: {
            Text("Your sessions and deadlines appear in the calendar and follow changes in your plan. Changes in the calendar do not come back. You can have five links.")
        }
    }
    private func webcal(_ url: URL) -> URL? {
        var parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
        parts?.scheme = "webcal"
        return parts?.url
    }

    private func linkSection(_ url: URL) -> some View {
        Section {
            Text(verbatim: url.absoluteString).font(.app(.footnote).monospaced()).lineLimit(3).textSelection(.enabled)
            Button("Copy link", systemImage: "doc.on.doc") {
                Platform.copy(url)
                Toasts.shared.show(loc("Link copied"))
            }
            ShareLink(item: url) { Label("Share link", systemImage: "square.and.arrow.up") }
            if let url = webcal(url) { Button("Open in Apple Calendar", systemImage: "calendar") { openURL(url) } }
        } header: { Text("New private link") } footer: {
            Text("Copy it now, it is not shown again. In your calendar app choose “Subscribe” or “Add calendar from URL”. Anyone with this link can read your study schedule.")
        }
    }

    private var feeds: some View {
        Section("Your calendar links") {
            ForEach(store.feeds.filter { !$0.isRevoked }) { feed in
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: feed.name)
                        Text(verbatim: feed.lastAccessed > 0 ? loc("Last read \(Format.relative(feed.lastAccessed))") : loc("Not read by a calendar yet")).font(.app(.footnote)).foregroundStyle(Color.muted)
                    }
                    Spacer()
                    Menu {
                        Button("Replace link", systemImage: "arrow.triangle.2.circlepath") { changing = feed }
                        Button("Disconnect", systemImage: "xmark.circle", role: .destructive) { disconnecting = feed }
                    } label: { Label("Options", systemImage: "ellipsis").labelStyle(.iconOnly).frame(width: 44, height: 44).contentShape(.rect) }
                }
            }
        }
        .alert("Replace this link?", isPresented: Binding(get: { changing != nil }, set: { if !$0 { changing = nil } }), presenting: changing) { feed in
            Button("Replace link") { run { newLink = try await store.replaceLink(of: feed).url } }
            Button("Cancel", role: .cancel) {}
        } message: { _ in Text("The old link stops working. Subscribe again with the new link in your calendar app.") }
        .alert("Disconnect this calendar?", isPresented: Binding(get: { disconnecting != nil }, set: { if !$0 { disconnecting = nil } }), presenting: disconnecting) { feed in
            Button("Disconnect", role: .destructive) { run { try await store.disconnect(feed); newLink = nil } }
            Button("Cancel", role: .cancel) {}
        } message: { _ in Text("Its link stops working. Remove the subscribed calendar in your calendar app too, so old events disappear.") }
    }
    private func run(_ action: @escaping () async throws -> Void) {
        Task { do { try await action() } catch { self.error = .from(error) } }
    }
}

/// Google Calendar, when the server supports it. Google signs in through the website, because the
/// website checks a cookie of the same browser when Google sends the user back.
private struct PlanGoogleSection: View {
    var hasGoogleFeed: Bool
    @Binding var error: APIError?
    @State private var state = JSONValue.null
    @State private var reminder = 30
    @State private var includesDeadlines = true
    @State private var confirmsDisconnect = false
    @State private var confirmsNewCalendar = false
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase

    private var status: String { state.status.stringOrNil ?? "disconnected" }
    private var isConnected: Bool { status != "disconnected" }
    private var isBusy: Bool { ["pending", "syncing", "retrying", "disconnecting"].contains(status) }
    private var needsNewCalendar: Bool { ["creation_uncertain", "calendar_missing"].contains(state.error_code.string) }

    var body: some View {
        // The task needs a view that exists before the first answer.
        Section {
            if state.available.bool || isConnected { content } else { EmptyView() }
        } header: {
            if state.available.bool || isConnected { Text("Google Calendar") } else { Color.clear.frame(height: 0) }
        } footer: {
            if state.available.bool || isConnected {
                if hasGoogleFeed, !isConnected { Text("You already have a Google subscription. Connecting as well can show every session twice.") } else {
                    Text("Sessions go to a separate Lecture Processor calendar. Your other calendars stay private.")
                }
            }
        }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await load(takesSettings: true)
            while isBusy, !Task.isCancelled {
                try? await Task.sleep(for: .seconds(5))
                if !Task.isCancelled { await load(takesSettings: false) }
            }
        }
    }

    @ViewBuilder private var content: some View {
        LabeledContent("Status", value: statusName)
        if let message = state.message.stringOrNil.map(AppLanguage.server) { Text(verbatim: message).font(.app(.footnote)).foregroundStyle(Color.muted) }
        if let email = state.email.stringOrNil { LabeledContent("Account", value: email) }
        if state.last_synced_at.double > 0 { LabeledContent("Last synced", value: Format.dateTime(state.last_synced_at.double)) }
        if !isConnected || status == "reconnect_required" {
            Button(isConnected ? "Reconnect Google account" : "Connect Google account", systemImage: "safari") { openURL(AppConfig.webURL("/plan?calendar=google")) }
            Text("This opens the website in your browser. Sign in there, connect Google and come back.").font(.app(.footnote)).foregroundStyle(Color.muted)
        }
        if isConnected {
            Picker("Reminder", selection: $reminder) {
                ForEach([10, 30, 60, 1440], id: \.self) { Text(verbatim: StudyText.reminder($0)).tag($0) }
                Text("None").tag(0)
            }
            Toggle("Include deadlines", isOn: $includesDeadlines)
            if reminder != state.reminder_offset_minutes.int || includesDeadlines != state.include_deadlines.bool {
                AsyncButton("Save settings") { try await act("PATCH", "", ["reminder_offset_minutes": JSONValue(reminder), "include_deadlines": .bool(includesDeadlines)]) }
            }
            if needsNewCalendar { Button("Create the study calendar again") { confirmsNewCalendar = true } } else {
                AsyncButton("Sync now") { try await act("POST", "/sync", [:]) }.disabled(status == "disconnecting")
            }
            Button("Disconnect", role: .destructive) { confirmsDisconnect = true }
                .disabled(status == "disconnecting")
                .alert("Disconnect Google Calendar?", isPresented: $confirmsDisconnect) {
                    Button("Disconnect and keep events") { run { try await act("POST", "/disconnect", ["remove_synced_events": false]) } }
                    Button("Disconnect and remove study events", role: .destructive) { run { try await act("POST", "/disconnect", ["remove_synced_events": true]) } }
                    Button("Cancel", role: .cancel) {}
                } message: { Text("Your study plan stays here. Events that you added yourself are never removed.") }
                .alert("Create a new calendar?", isPresented: $confirmsNewCalendar) {
                    Button("Create calendar") { run { try await act("POST", "/sync", ["confirm_recreate": true]) } }
                    Button("Cancel", role: .cancel) {}
                } message: { Text("Look in Google Calendar first. Remove an empty Lecture Processor calendar that was left behind.") }
        }
    }

    private var statusName: String {
        switch status {
        case "pending": loc("Waiting to sync")
        case "syncing": loc("Syncing")
        case "connected": loc("Connected")
        case "retrying": loc("Retrying")
        case "needs_attention": loc("Needs attention")
        case "reconnect_required": loc("Reconnect needed")
        case "disconnecting": loc("Disconnecting")
        default: loc("Not connected")
        }
    }
    private func load(takesSettings: Bool) async {
        guard let answer = try? await APIClient.shared.json("GET", "/api/study-plan/calendar/google") else { return }
        state = answer
        if takesSettings {
            reminder = answer.reminder_offset_minutes.intOrNil ?? 30
            includesDeadlines = answer.include_deadlines.isNull || answer.include_deadlines.bool
        }
    }
    private func act(_ method: String, _ path: String, _ body: JSONValue) async throws {
        state = try await APIClient.shared.json(method, "/api/study-plan/calendar/google" + path, body: body)
        await load(takesSettings: true)
    }
    private func run(_ action: @escaping () async throws -> Void) {
        Task { do { try await action() } catch { self.error = .from(error) } }
    }
}
