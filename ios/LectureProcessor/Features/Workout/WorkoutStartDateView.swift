import SwiftUI

/// Moves the start of the gym plan. A plan that already began starts again at week 1.
struct WorkoutStartDateView: View {
    var cycle: WorkoutCycle
    @State private var start: Date
    @State private var isBusy = false
    @State private var error: APIError?
    @Environment(\.dismiss) private var dismiss
    private var store: WorkoutStore { .shared }

    init(cycle: WorkoutCycle) {
        self.cycle = cycle
        let next = Calendar.current.date(byAdding: .day, value: 7, to: WorkoutMath.monday(.now)) ?? .now
        _start = State(initialValue: cycle.phase() == .upcoming ? Format.day(cycle.startMonday) ?? next : next)
    }

    var body: some View {
        let monday = Format.dayKey(WorkoutMath.monday(start)), hasBegun = cycle.phase() != .upcoming
        NavigationStack {
            Form {
                Section {
                    WorkoutStartWeekRows(start: $start, weeks: cycle.weekCount)
                } footer: { if hasBegun { Text("A gym plan starts on a Monday. It begins again at week 1, and workouts that are done stay in your history.") } else { Text("A gym plan starts on a Monday. All workouts move along, on the same weekdays.") } }
                .listRowBackground(Color.surface)
            }
            .appBackground()
            .navigationTitle("Change start date")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { if isBusy { ProgressView() } else { Button("Save") { save(monday) }.disabled(monday == cycle.startMonday) } }
            }
            .errorAlert($error)
            .interactiveDismissDisabled(isBusy)
        }
        .presentationDetents([.medium, .large])
    }

    private func save(_ monday: String) {
        isBusy = true
        Task {
            defer { isBusy = false }
            do { try await store.restart(cycle, monday: monday); dismiss(); Toasts.shared.show(loc("Start date changed")) } catch { self.error = .from(error) }
        }
    }
}
