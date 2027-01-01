import SwiftUI

/// Starts the built-in plan of ten weeks, or replaces the running plan with it.
struct WorkoutBuiltInPlanView: View {
    var onDone: () -> Void
    @State private var start = WorkoutMath.monday(.now)
    @State private var days: [String: Int]
    @State private var bodyweight: Double
    @State private var optionalDay: Bool
    @State private var originalPlan = false
    @State private var confirms = false
    @State private var error: APIError?
    @State private var saving = false
    private var store: WorkoutStore { .shared }

    init(onDone: @escaping () -> Void) {
        self.onDone = onDone
        let profile = WorkoutStore.shared.data?.profile
        _days = State(initialValue: ["A": 1, "B": 3, "C": 5, "D": 6].merging(profile?.trainingDays ?? [:]) { $1 })
        _bodyweight = State(initialValue: profile?.bodyweightKg ?? 70)
        _optionalDay = State(initialValue: profile?.optionalDay ?? true)
    }

    /// The server moves any date to the Monday of its week.
    private var monday: Date { WorkoutMath.monday(start) }

    var body: some View {
        Form {
            Group {
                Section { WorkoutStartWeekRows(start: $start, weeks: 10) }
                Section("Training days") {
                    ForEach(optionalDay ? ["A", "B", "C", "D"] : ["A", "B", "C"], id: \.self) { day in
                        Picker(selection: Binding(get: { days[day] ?? 1 }, set: { days[day] = $0 })) {
                            ForEach(1...7, id: \.self) { Text(verbatim: WorkoutMath.weekday($0)).tag($0) }
                        } label: { Text("Day \(day)") }
                    }
                    Toggle(isOn: $optionalDay) { VStack(alignment: .leading, spacing: 2) { Text("Optional fourth workout"); Text("Arms, shoulders and weak points").font(.app(.footnote)).foregroundStyle(Color.muted) } }
                }
                Section {
                    if store.cycle == nil, store.data?.weights.isEmpty ?? true { WorkoutNumberRow(title: "Body weight (kg)", value: $bodyweight, range: 20...400) }
                    Toggle(isOn: $originalPlan) { VStack(alignment: .leading, spacing: 2) { Text("Use the original routines"); Text("Ignores your changes to the built-in routines").font(.app(.footnote)).foregroundStyle(Color.muted) } }
                }
            }
            .listRowBackground(Color.row)
        }
        .appBackground()
        .safeAreaInset(edge: .bottom) {
            Button { if store.cycle != nil { confirms = true } else { save() } } label: { Text("Start plan").opacity(saving ? 0 : 1).overlay { if saving { ProgressView().tint(.white) } } }
                .buttonStyle(WorkoutMainButtonStyle()).disabled(saving).workoutBottomBar()
        }
        .navigationTitle("Full body, 10 weeks")
        .navigationBarTitleDisplayMode(.inline)
        .workoutReplacePlanAlert($confirms) { save() }
        .errorAlert($error)
        .interactiveDismissDisabled(saving)
    }

    private func save() {
        saving = true
        Task {
            defer { saving = false }
            do {
                try await store.saveProfile(["bodyweight_kg": .number(bodyweight), "optional_day_enabled": .bool(optionalDay), "setup_completed": true,
                                             "training_days": .object(days.mapValues { JSONValue($0) })])
                try await store.startCycle(monday: Format.dayKey(monday), originalPlan: originalPlan)
                Toasts.shared.show(loc("The plan is ready"))
                onDone()
            } catch { self.error = .from(error) }
        }
    }
}

/// The week a plan starts in, with the dates that follow from it.
struct WorkoutStartWeekRows: View {
    @Binding var start: Date
    var weeks: Int
    var body: some View {
        let monday = WorkoutMath.monday(start)
        // The picker shows the Monday itself, so it never says another day than the plan does.
        DatePicker("Start date", selection: Binding(get: { WorkoutMath.monday(start) }, set: { start = $0 }), in: WorkoutMath.monday(.now)..., displayedComponents: .date)
        LabeledContent("Runs from") { Text("\(WorkoutFormat.date(Format.dayKey(monday))) to \(WorkoutFormat.date(Format.dayKey(WorkoutMath.end(of: monday, weeks: weeks))))") }
    }
}

extension View {
    func workoutReplacePlanAlert(_ asks: Binding<Bool>, _ action: @escaping () -> Void) -> some View {
        alert("Replace the running plan?", isPresented: asks) {
            Button("Replace plan", role: .destructive, action: action)
            Button("Cancel", role: .cancel) {}
        } message: { Text("The workouts that are still planned disappear. Workouts that are done stay.") }
    }
}
