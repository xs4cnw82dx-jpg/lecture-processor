import SwiftUI

/// A row with a decimal number that is typed on the keyboard.
struct WorkoutNumberRow: View {
    var title: LocalizedStringKey
    @Binding var value: Double
    var range: ClosedRange<Double>
    /// With it there is a minus and a plus next to the number.
    var onStep: ((_ up: Bool) -> Void)?
    @State private var text = ""
    @FocusState private var focused: Bool
    var body: some View {
        LabeledContent(title) {
            HStack(spacing: 12) {
                TextField(title, text: $text, prompt: Text(verbatim: WorkoutFormat.number(value)))
                    .keyboardType(.decimalPad).multilineTextAlignment(.trailing).focused($focused).frame(maxWidth: 100)
                if let onStep { Stepper(title) { focused = false; onStep(true) } onDecrement: { focused = false; onStep(false) }.labelsHidden() }
            }
        }
        .onAppear { text = WorkoutFormat.number(value) }
        .onChange(of: value) { if !focused { text = WorkoutFormat.number(value) } }
        .onChange(of: text) { _, text in if focused, let number = WorkoutFormat.parse(text) { value = min(max(number, range.lowerBound), range.upperBound) } }
        .onChange(of: focused) { _, focused in if !focused { text = WorkoutFormat.number(value) } }
        .toolbar { if focused { ToolbarItemGroup(placement: .keyboard) { Spacer(); Button("Done") { focused = false } } } }
    }
}

/// Tests that find the right start weight.
struct WorkoutStartTestsView: View {
    @State private var tests = Self.tests(WorkoutStore.shared.data)
    @State private var original = Self.tests(WorkoutStore.shared.data)
    @State private var confirmsClose = false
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
            Group {
                Section { Text("Do one hard set per exercise and enter the weight and reps. The advice tells you which weight to start with.").font(.app(.subheadline)).foregroundStyle(Color.muted) }
                ForEach($tests) { $test in
                    Section {
                        WorkoutNumberRow(title: "Test weight (kg)", value: $test.kg, range: 0...500)
                        LabeledContent("Reps") {
                            TextField("Reps", value: $test.reps, format: .number, prompt: Text("Not tested")).keyboardType(.numberPad).multilineTextAlignment(.trailing)
                        }
                        if let advice = Self.advice(test, loads: store.data?.loads(for: test.loadType) ?? []) {
                            LabeledContent { Text(verbatim: WorkoutFormat.kg(advice.kg)).fontWeight(.semibold).foregroundStyle(Color.ink) } label: { Text(advice.text).foregroundStyle(Color.muted) }.font(.app(.subheadline))
                        }
                    } header: { Text(verbatim: "\(test.name) · \(test.repMin)–\(test.repMax)").textCase(nil) }
                }
            }
            .listRowBackground(Color.row)
            Section { AsyncButton("Save start tests") { try await store.saveStartTests(tests); Toasts.shared.show(loc("Start tests saved")); dismiss() }.buttonStyle(.primary).listRowInsets(EdgeInsets()).listRowBackground(Color.clear) }
        }
        .appBackground()
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle("Start tests")
        .navigationBarTitleDisplayMode(.inline)
        // Filled in between sets, so this page is left more than once before everything is in.
        .navigationBarBackButtonHidden(tests != original)
        .toolbar { if tests != original { ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { confirmsClose = true } } } }
        .asksToDiscard($confirmsClose, isChanged: tests != original) { dismiss() }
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
