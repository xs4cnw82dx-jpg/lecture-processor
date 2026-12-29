import SwiftUI

/// Sets up a 10-week cycle or replaces the current one.
struct WorkoutPlanView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var start: Date
    @State private var days: [String: Int]
    @State private var bodyweight: Double
    @State private var handle: Double
    @State private var optionalDay: Bool
    @State private var originalPlan = false
    @State private var tests: [WorkoutStartTest]
    @State private var confirms = false
    @State private var error: APIError?
    @State private var saving = false
    private var store: WorkoutStore { .shared }

    init() {
        let data = WorkoutStore.shared.data
        let profile = data?.profile
        var calendar = Calendar(identifier: .iso8601)
        calendar.timeZone = .current
        let thisMonday = calendar.dateInterval(of: .weekOfYear, for: .now)?.start ?? .now
        _start = State(initialValue: thisMonday)
        _days = State(initialValue: ["A": 1, "B": 3, "C": 5, "D": 6].merging(profile?.trainingDays ?? [:]) { $1 })
        _bodyweight = State(initialValue: profile?.bodyweightKg ?? 70)
        _handle = State(initialValue: profile?.handleKg ?? 0)
        _optionalDay = State(initialValue: profile?.optionalDay ?? true)
        _tests = State(initialValue: WorkoutStartTestsView.tests(data))
    }

    /// The server moves any date to the Monday of its week.
    private var monday: Date { Self.monday(start) }
    private static func monday(_ date: Date) -> Date {
        var calendar = Calendar(identifier: .iso8601)
        calendar.timeZone = .current
        return calendar.dateInterval(of: .weekOfYear, for: date)?.start ?? date
    }
    private var replaces: Bool { store.data?.activeCycle != nil }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    DatePicker("Start week", selection: $start, displayedComponents: .date)
                    LabeledContent("Runs from") {
                        let end = Calendar.current.date(byAdding: .day, value: 69, to: monday) ?? monday
                        Text("\(WorkoutFormat.date(Format.dayKey(monday))) to \(WorkoutFormat.date(Format.dayKey(end)))")
                    }
                } footer: { Text("A plan starts on a Monday and lasts 10 weeks.") }
                Section("Training days") {
                    ForEach(["A", "B", "C", "D"], id: \.self) { day in
                        if day != "D" || optionalDay {
                            Picker(selection: Binding(get: { days[day] ?? 1 }, set: { days[day] = $0 })) {
                                ForEach(1...7, id: \.self) { Text(verbatim: Self.weekday($0)).tag($0) }
                            } label: { Text("Day \(day)") }
                        }
                    }
                    Toggle(isOn: $optionalDay) { VStack(alignment: .leading, spacing: 2) { Text("Optional fourth workout"); Text("Does not count for adherence").font(.footnote).foregroundStyle(Color.muted) } }
                }
                Section("Profile") {
                    WorkoutNumberRow(title: "Body weight (kg)", value: $bodyweight, range: 20...400)
                    WorkoutNumberRow(title: "Dumbbell handle (kg)", value: $handle, range: 0...10)
                }
                Section {
                    Toggle(isOn: $originalPlan) { VStack(alignment: .leading, spacing: 2) { Text("Use the original plan"); Text("Ignores your changes to routines").font(.footnote).foregroundStyle(Color.muted) } }
                    NavigationLink { WorkoutStartTestsView(tests: $tests, standalone: false) } label: {
                        LabeledContent("Start tests") { Text(tests.contains { $0.reps != nil } ? "\(tests.count { $0.reps != nil }) of \(tests.count)" : "Optional") }
                    }
                }
                Section {
                    Button { if replaces { confirms = true } else { save() } } label: {
                        Text(replaces ? "Archive plan and start a new one" : "Start 10-week plan").opacity(saving ? 0 : 1).overlay { if saving { ProgressView().tint(.white) } }
                    }
                    .buttonStyle(.primary).disabled(saving).listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
                } footer: { if replaces { Text("Completed workouts and statistics are kept.") } }
            }
            .appBackground()
            .navigationTitle(replaces ? "Manage plan" : "Set up your program")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .alert("Start a new 10-week plan?", isPresented: $confirms) {
                Button("Archive and start new plan", role: .destructive) { save() }
                Button("Cancel", role: .cancel) {}
            } message: { Text("The planned workouts of the current plan are archived. Completed workouts are kept.") }
            .errorAlert($error)
        }
        .interactiveDismissDisabled(saving)
    }

    private func save() {
        saving = true
        Task {
            defer { saving = false }
            do {
                try await store.saveProfile(["bodyweight_kg": .number(bodyweight), "handle_weight_kg": .number(handle), "optional_day_enabled": .bool(optionalDay), "setup_completed": true,
                                             "training_days": .object(days.mapValues { JSONValue($0) })])
                try await store.saveStartTests(tests)
                try await store.startCycle(monday: Format.dayKey(monday), originalPlan: originalPlan)
                Toasts.shared.show(loc("10-week calendar ready"))
                dismiss()
            } catch { self.error = .from(error) }
        }
    }

    /// 1 is Monday, as in the plan.
    static func weekday(_ number: Int) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = AppLanguage.current
        return calendar.standaloneWeekdaySymbols[number % 7].capitalized(with: AppLanguage.current)
    }
}

/// A row with a decimal number that is typed on the keyboard.
struct WorkoutNumberRow: View {
    var title: LocalizedStringKey
    @Binding var value: Double
    var range: ClosedRange<Double>
    @State private var text = ""
    @FocusState private var focused: Bool
    var body: some View {
        LabeledContent(title) {
            TextField(title, text: $text, prompt: Text(verbatim: WorkoutFormat.number(value)))
                .keyboardType(.decimalPad).multilineTextAlignment(.trailing).focused($focused).frame(maxWidth: 100)
        }
        .onAppear { text = WorkoutFormat.number(value) }
        .onChange(of: text) { _, text in if focused, let number = WorkoutFormat.parse(text) { value = min(max(number, range.lowerBound), range.upperBound) } }
        .onChange(of: focused) { _, focused in if !focused { text = WorkoutFormat.number(value) } }
        .toolbar { if focused { ToolbarItemGroup(placement: .keyboard) { Spacer(); Button("Done") { focused = false } } } }
    }
}

/// Tests that find the right start weight.
struct WorkoutStartTestsView: View {
    @Binding var tests: [WorkoutStartTest]
    /// Saves by itself. Inside the plan form, the plan saves them.
    var standalone: Bool
    @Environment(\.dismiss) private var dismiss
    private var store: WorkoutStore { .shared }

    static func tests(_ data: WorkoutData?) -> [WorkoutStartTest] {
        let saved = Dictionary((data?.profile.startTests ?? []).map { ($0.exerciseID, $0) }, uniquingKeysWith: { $1 })
        return (data?.startTestPlan ?? []).map { plan in
            guard let result = saved[plan.exerciseID] else { return plan }
            var test = plan
            test.kg = result.kg; test.reps = result.reps; test.advice = result.advice; test.suggestedKg = result.suggestedKg
            return test
        }
    }

    var body: some View {
        Form {
            Section { Text("Do one hard set per exercise and enter the weight and reps. The advice tells you which weight to start with.").font(.subheadline).foregroundStyle(Color.muted) }
            ForEach($tests) { $test in
                Section {
                    WorkoutNumberRow(title: "Test weight (kg)", value: $test.kg, range: 0...500)
                    LabeledContent("Reps") {
                        TextField("Reps", value: $test.reps, format: .number, prompt: Text("Not tested")).keyboardType(.numberPad).multilineTextAlignment(.trailing)
                    }
                    if let advice = Self.advice(test, loads: store.data?.loads(for: test.loadType) ?? []) {
                        LabeledContent { Text(verbatim: WorkoutFormat.kg(advice.kg)).fontWeight(.semibold).foregroundStyle(Color.ink) } label: { Text(advice.text).foregroundStyle(Color.muted) }.font(.subheadline)
                    }
                } header: { Text(verbatim: "\(test.name) · \(test.repMin)–\(test.repMax)").textCase(nil) }
            }
            if standalone {
                Section { AsyncButton("Save start tests") { try await store.saveStartTests(tests); Toasts.shared.show(loc("Start tests saved")); dismiss() }.buttonStyle(.primary).listRowInsets(EdgeInsets()).listRowBackground(Color.clear) }
            }
        }
        .appBackground()
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle("Start tests")
        .navigationBarTitleDisplayMode(.inline)
    }

    /// The server's rule (start_test_advice), shown while typing.
    static func advice(_ test: WorkoutStartTest, loads: [Double]) -> (text: String, kg: Double)? {
        guard let reps = test.reps else { return nil }
        if reps < test.repMin { return (loc("Start lighter"), WorkoutMath.previousLoad(test.kg, in: loads) ?? test.kg) }
        let next = WorkoutMath.nextLoad(test.kg, in: loads) ?? test.kg
        if reps > test.repMax + 5 { return (loc("Heaviest weight reached: use a harder variation, slower tempo or partials"), next) }
        if reps > test.repMax { return (loc("Take the next available weight"), next) }
        return (loc("Good start weight"), test.kg)
    }
}

/// Start tests from the settings, with their own save button.
struct WorkoutStartTestsScreen: View {
    @State private var tests = WorkoutStartTestsView.tests(WorkoutStore.shared.data)
    var body: some View { WorkoutStartTestsView(tests: $tests, standalone: true) }
}
