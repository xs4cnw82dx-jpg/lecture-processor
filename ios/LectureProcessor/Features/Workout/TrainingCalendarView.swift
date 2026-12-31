import SwiftUI

/// One switch that keeps all workouts and runs in Apple Calendar, with where and when they stand there.
struct TrainingCalendarView: View {
    @State private var training = TrainingCalendar.shared
    @State private var reminders = TrainingReminders.shared
    @State private var isBusy = false
    @State private var isRefused = false
    @State private var asksOff = false
    private var store: PlannerStore { .shared }

    var body: some View {
        Form {
            Group {
                Section {
                    Toggle(isOn: Binding(get: { training.isOn }, set: { isOn in if isOn { turnOn() } else { asksOff = true } })) {
                        HStack(spacing: 10) { Text("Workouts and runs in my calendar"); if isBusy { ProgressView() } }
                    }
                    .disabled(isBusy)
                } footer: {
                    if isRefused { Text("This app has no access to your calendar. Turn it on in the Settings app of your iPhone, under Privacy & Security.").foregroundStyle(Tone.danger.ink) } else {
                        Text("Everything you plan goes into Apple Calendar by itself, also new plans. Move something there and the plan moves along. What you delete there stays out of the calendar.")
                    }
                }
                if training.isOn {
                    let counts = training.counts
                    Section {
                        LabeledContent("Workouts") { Text(verbatim: "\(counts.gym)").monospacedDigit() }
                        LabeledContent("Runs") { Text(verbatim: "\(counts.runs)").monospacedDigit() }
                        if counts.leftOut > 0 { Button("Put back what I deleted (\(counts.leftOut))", systemImage: "arrow.uturn.backward") { training.putBack() } }
                    } header: { Text("Now in your calendar") }
                    Section("Calendar") {
                        picker("Workouts", training.calendar(for: .gym)) { training.choose(gym: $0) }
                        picker("Runs", training.calendar(for: .runs)) { training.choose(runs: $0) }
                    }
                    Section {
                        TrainingTimeRow(title: "Workouts on weekdays", minutes: $reminders.settings.gym)
                        TrainingTimeRow(title: "Workouts on weekends", minutes: $reminders.settings.gymWeekend)
                        TrainingTimeRow(title: "Runs on weekdays", minutes: $reminders.settings.run)
                        TrainingTimeRow(title: "Runs on weekends", minutes: $reminders.settings.runWeekend)
                    } header: { Text("Times") } footer: { Text("A new time changes everything that is still to come. For one day you can move it in the calendar itself.") }
                }
            }
            .listRowBackground(Color.surface)
        }
        .appBackground()
        .navigationTitle("Calendar")
        .navigationBarTitleDisplayMode(.inline)
        .animation(.snappy, value: training.isOn)
        .alert("Stop putting training in your calendar?", isPresented: $asksOff) {
            Button("Take it out of my calendar", role: .destructive) { Task { await training.turnOff(removing: true) } }
            Button("Leave what is there") { Task { await training.turnOff(removing: false) } }
            Button("Cancel", role: .cancel) {}
        } message: { Text("Workouts and runs that you already did stay in any case.") }
    }

    private func turnOn() {
        isBusy = true
        Task { isRefused = !(await training.turnOn()); isBusy = false }
    }
    private func picker(_ title: LocalizedStringKey, _ chosen: String, _ choose: @escaping (String) -> Void) -> some View {
        Picker(title, selection: Binding(get: { chosen }, set: choose)) { ForEach(store.calendars.filter(\.isWritable)) { Text(verbatim: $0.name).tag($0.id) } }
    }
}

/// A time of the day in minutes after midnight.
struct TrainingTimeRow: View {
    var title: LocalizedStringKey
    @Binding var minutes: Int
    var body: some View {
        DatePicker(title, selection: Binding(get: { Calendar.current.date(bySettingHour: minutes / 60, minute: minutes % 60, second: 0, of: .now) ?? .now }, set: { date in
            let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
            minutes = (parts.hour ?? 0) * 60 + (parts.minute ?? 0)
        }), displayedComponents: .hourAndMinute)
    }
}

extension View {
    /// The calendar settings as a sheet, for the menus of the plans.
    func trainingCalendarSheet(_ isShown: Binding<Bool>) -> some View {
        sheet(isPresented: isShown) { NavigationStack { TrainingCalendarView().toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { isShown.wrappedValue = false } } } } }
    }
}
