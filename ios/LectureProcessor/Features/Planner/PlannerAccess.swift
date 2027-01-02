import SwiftUI

/// Asks for Reminders and Calendar with the reason, before iOS shows its own question.
struct PlannerAccessCard: View {
    /// One line above a timeline, where there is no room for the explanation.
    var isCompact = false
    private var store: PlannerStore { .shared }
    @Environment(\.openURL) private var openURL
    var body: some View {
        if store.needsAccess {
            card("Connect Reminders and Calendar", "Your tasks are kept in Reminders and your appointments in Calendar. They are then also on your Mac and in Siri.") {
                AsyncButton("Connect") { await store.requestAccess() }
            }
        } else if store.taskAccess == .denied || store.eventAccess == .denied {
            card(store.taskAccess == .denied ? store.eventAccess == .denied ? "No access to Reminders and Calendar" : "No access to Reminders" : "No access to Calendar", "Turn this on in Settings under Privacy & Security to see and add your tasks and appointments here.") {
                Button("Open Settings") { if let url = Platform.settings { openURL(url) } }
            }
        }
    }
    @ViewBuilder private func card<Actions: View>(_ title: LocalizedStringKey, _ text: LocalizedStringKey, @ViewBuilder actions: () -> Actions) -> some View {
        if isCompact { Banner(title, tone: .neutral, icon: "calendar.badge.exclamationmark") { actions().buttonStyle(.plain).foregroundStyle(Color.brand) } } else {
            VStack(alignment: .leading, spacing: 12) {
                Image(systemName: "calendar.badge.checkmark").font(.app(.title)).foregroundStyle(Color.brand)
                Text(title).font(.app(.title3).bold()).foregroundStyle(Color.ink)
                Text(text).font(.app(.subheadline)).foregroundStyle(Color.muted)
                actions().buttonStyle(.primary)
            }
            .card()
        }
    }
}

/// Which calendars are shown and where new items go.
struct PlannerSettingsView: View {
    @State private var store = PlannerStore.shared
    @AppStorage("plannerTaskAlert") private var taskAlert = PlannerAlert.atTime.rawValue
    @AppStorage("plannerEventAlert") private var eventAlert = PlannerAlert.quarter.rawValue
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            Form { Group {
                Section("New items") {
                    Picker("Tasks go to", selection: Binding(get: { store.defaultList?.id ?? "" }, set: { store.chosenList = $0 })) { ForEach(store.lists.filter(\.isWritable)) { Text(verbatim: $0.name).tag($0.id) } }
                    Picker("Appointments go to", selection: Binding(get: { store.defaultCalendar?.id ?? "" }, set: { store.chosenCalendar = $0 })) { ForEach(store.calendars.filter(\.isWritable)) { Text(verbatim: $0.name).tag($0.id) } }
                    Picker("Alert for tasks", selection: $taskAlert) { ForEach(PlannerAlert.allCases) { Text(verbatim: $0.name).tag($0.rawValue) } }
                    Picker("Alert for appointments", selection: $eventAlert) { ForEach(PlannerAlert.allCases) { Text(verbatim: $0.name).tag($0.rawValue) } }
                }
                Section("Show these calendars") {
                    ForEach(store.calendars) { calendar in
                        Toggle(isOn: Binding(get: { !store.hiddenCalendars.contains(calendar.id) }, set: { if $0 { store.hiddenCalendars.remove(calendar.id) } else { store.hiddenCalendars.insert(calendar.id) } })) {
                            HStack(spacing: 10) {
                                Circle().fill(calendar.color).frame(width: 12, height: 12)
                                VStack(alignment: .leading, spacing: 1) { Text(verbatim: calendar.name); if !calendar.account.isEmpty { Text(verbatim: calendar.account).font(.app(.caption)).foregroundStyle(Color.muted) } }
                            }
                        }
                    }
                }
            }.listRowBackground(Color.row) }
            .appBackground()
            .navigationTitle("Tasks and calendar")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { ConfirmButton { dismiss() } } }
        }
    }
}
