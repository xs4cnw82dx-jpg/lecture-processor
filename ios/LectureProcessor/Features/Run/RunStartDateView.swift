import SwiftUI

/// Moves the start of the running plan.
struct RunStartDateView: View {
    /// Opens the setup, for a start the plan has no runs for.
    var onMakeAgain: () -> Void
    @State private var start = Calendar.current.startOfDay(for: .now)
    @Environment(\.dismiss) private var dismiss
    private var store: RunStore { .shared }

    var body: some View {
        let coming = store.coming, today = Calendar.current.startOfDay(for: .now), first = coming.first?.day ?? today, race = store.planRace
        let change = RunStore.moved(coming, to: start, race: race?.date), isTied = race != nil || coming.contains { $0.kind == .race }, last = race?.date ?? (isTied ? coming.last?.day : nil)
        NavigationStack {
            Form {
                Group {
                    Section {
                        DatePicker("Start date", selection: $start, in: today...max(last ?? .distantFuture, today), displayedComponents: .date)
                        LabeledContent("First run") { Text(verbatim: change.items.first.map { "\(PlannerText.day($0.day)) · \($0.title)" } ?? loc("None")).multilineTextAlignment(.trailing) }
                        LabeledContent("Last run") { Text(verbatim: change.items.last.map { "\(PlannerText.day($0.day)) · \($0.title)" } ?? loc("None")).multilineTextAlignment(.trailing) }
                    } footer: {
                        if !isTied { Text("Every run moves along, on the same weekdays.") } else if !change.leftOut.isEmpty { Text("\(race?.name ?? loc("The race")) stays on its day. \(change.leftOut.count) runs before the new start leave the plan.") } else { Text("\(race?.name ?? loc("The race")) stays on its day.") }
                    }
                    if isTied, start < first {
                        Section { Button("Make the plan again", systemImage: "arrow.clockwise") { dismiss(); onMakeAgain() } } footer: { Text("This plan has no runs before \(PlannerText.day(first)). For an earlier start the app makes a new plan.") }
                    }
                }
                .listRowBackground(Color.surface)
            }
            .appBackground()
            .navigationTitle("Change start date")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { ConfirmButton("Save") { store.start(on: start); dismiss(); Toasts.shared.show(loc("Start date changed")) }.disabled(change.items.isEmpty || change.leftOut.isEmpty && change.items == coming) }
            }
        }
        .presentationDetents([.medium, .large])
        .onAppear { start = first }
    }
}
