import SwiftUI

/// A strength plan that came with `RunImport`: exercises, routines and the days of the week. It replaces the plan that runs, so it waits for a yes.
@Observable
final class WorkoutPlanImport {
    static let shared = WorkoutPlanImport()
    private(set) var file: JSONValue?
    private var url: URL { URL.applicationSupportDirectory.appending(path: "Runs/strength-waiting.json") }

    private init() { file = (try? Data(contentsOf: url)).flatMap { try? JSONDecoder().decode(JSONValue.self, from: $0) } }

    var plan: WorkoutPlan? { file.map { WorkoutPlan($0.plan) } }
    /// The week the plan is made for.
    var monday: String { file?.start_monday.string ?? "" }
    var routines: [String] { file?.routines.array.map(\.name.string) ?? [] }

    /// Refuses a file whose days or exercises do not exist in it.
    static func isUsable(_ value: JSONValue) -> Bool {
        let exercises = Set(value.exercises.array.map(\.id.string)), routines = Set(value.routines.array.map(\.id.string)), days = value.plan.days.array
        return !days.isEmpty && Format.day(value.start_monday.string) != nil && days.allSatisfy { routines.contains($0.routine_id.string) && (1...7).contains($0.weekday.int) }
            && value.routines.array.allSatisfy { routine in !routine.name.string.isEmpty && !routine.exercises.array.isEmpty && routine.exercises.array.allSatisfy { exercises.contains($0.exercise_id.string) } }
    }
    func keep(_ value: JSONValue) {
        file = value
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? JSONEncoder().encode(value).write(to: url, options: .atomic)
    }
    func discard() { file = nil; try? FileManager.default.removeItem(at: url) }

    /// The exercises and routines keep the ids of the file, so trying again after a lost connection makes no doubles.
    func use(from monday: String) async throws {
        guard let file, let plan else { return }
        let store = WorkoutStore.shared
        guard store.can("custom_plan") else { throw APIError(message: loc("This needs a connection with the website. Try again in a moment.")) }
        for exercise in file.exercises.array { try await store.add(exercise: exercise) }
        for routine in file.routines.array { try await store.add(routine: routine) }
        try await store.start(plan, monday: monday)
        // The plan has its own reps for each exercise.
        store.rules.followsRoutine = true
        await store.skip(Set(file.skip_dates.strings))
        discard()
        await TrainingReminders.shared.turnOn()
    }
}

/// Shows the plan that waits, above everything else on the Training tab.
struct WorkoutPlanImportCard: View {
    @State private var asks = false
    @State private var error: APIError?
    @State private var isBusy = false
    /// Nil keeps the week the plan is made for.
    @State private var chosen: Date?
    private var waiting: WorkoutPlanImport { .shared }
    private var start: Date { chosen ?? Format.day(waiting.monday) ?? WorkoutMath.monday(.now) }

    var body: some View {
        if let plan = waiting.plan {
            VStack(alignment: .leading, spacing: 14) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Your new gym plan").font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.brand)
                    Text(verbatim: plan.name).font(.app(.title3).bold()).foregroundStyle(Color.ink)
                    Text("\(plan.days.count) workouts a week for \(plan.weeks) weeks, from \(WorkoutFormat.planDate(Format.dayKey(start)))").font(.app(.subheadline)).foregroundStyle(Color.muted)
                    Text(verbatim: waiting.routines.joined(separator: " · ")).font(.app(.footnote)).foregroundStyle(Color.muted)
                }
                DatePicker("Start date", selection: Binding(get: { start }, set: { chosen = WorkoutMath.monday($0) }), in: WorkoutMath.monday(.now)..., displayedComponents: .date).font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.ink)
                Button { asks = true } label: { if isBusy { ProgressView().tint(.white) } else { Text("Use this plan") } }.buttonStyle(.primary).disabled(isBusy)
                Button("Not now") { withAnimation { waiting.discard() } }.font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.muted).buttonStyle(AreaButtonStyle(width: 44, height: 40, isWide: true))
            }
            .card()
            .alert("Start this gym plan?", isPresented: $asks) {
                Button("Start") { use() }
                Button("Cancel", role: .cancel) {}
            } message: { Text("It takes the place of your current plan right away. Workouts you did stay in your history.") }
            .errorAlert($error)
        }
    }
    private func use() {
        isBusy = true
        Task {
            do { try await waiting.use(from: Format.dayKey(start)); Toasts.shared.show(loc("Your gym plan is ready")) } catch { self.error = .from(error) }
            isBusy = false
        }
    }
}
