import SwiftUI

/// A routine or completed workout that somebody shared with a public link.
struct SharedWorkoutView: View {
    var token: String
    @State private var share: JSONValue?
    @State private var error: APIError?

    var body: some View {
        Group {
            if error?.status == 404 {
                EmptyState("This link is not available", message: "It may have been revoked, or the link may be incorrect.", icon: "link")
            } else {
                LoadState(value: share, error: error, retry: load) { share in
                    Screen {
                        header(share)
                        ForEach(Array(share.exercises.array.enumerated()), id: \.offset) { _, item in
                            if share.kind.string == "routine" { routineExercise(item) } else { workoutExercise(item) }
                        }
                        Text("Notes, body weight, start weights and progression advice are never part of a shared link.").font(.app(.footnote)).foregroundStyle(Color.muted)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.canvas)
        .navigationTitle(share?.kind.string == "routine" ? "Shared routine" : "Shared workout")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: token) { await load() }
    }

    private func load() async {
        do {
            share = try await APIClient.shared.json("GET", "/api/workout-shares/\(token.pathEscaped)").share
            error = nil
        } catch { self.error = .from(error) }
    }

    @ViewBuilder private func header(_ share: JSONValue) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(share.name.stringOrNil ?? loc("Workout")).font(.app(.title2).bold()).foregroundStyle(Color.ink)
            let focus = share.focus.string
            let detail = share.kind.string == "routine" ? (share.name.string.localizedStandardContains(focus) ? "" : focus) : WorkoutFormat.date(share["date"].string, .dateTime.weekday(.wide).day().month(.wide).year())
            if !detail.isEmpty { Text(detail).foregroundStyle(Color.muted) }
        }
        if share.kind.string != "routine" {
            WorkoutFacts(facts: [("Duration", WorkoutFormat.hours(share.duration_seconds.int)), ("Volume", WorkoutFormat.kg(share.volume_kg.double, digits: 0)), ("Sets", "\(share.completed_sets.int)")])
        }
    }

    private func routineExercise(_ item: JSONValue) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(item.name.string).font(.app(.headline)).foregroundStyle(Color.ink)
            Text([item.muscle_group.string, "\(item.sets.int) × \(item.rep_min.int)–\(item.rep_max.int)", loc("rest \(WorkoutFormat.rest(item.rest_seconds.int))")].filter { !$0.isEmpty }.joined(separator: " · "))
                .font(.app(.subheadline)).foregroundStyle(Color.muted)
            if let technique = item.technique.stringOrNil { Text(technique).font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.inkSoft) }
            if let cues = item.cues.stringOrNil { Text(cues).font(.app(.subheadline)).foregroundStyle(Color.inkSoft) }
        }
        .card()
    }

    private func workoutExercise(_ item: JSONValue) -> some View {
        let sets = item.sets.array.enumerated().map { index, value in
            var set = WorkoutSet(value, index: index)
            set.id = "\(index)"
            return set
        }
        // The shared copy has no tracking type; a set with only a duration shows its duration.
        let tracking: WorkoutTracking = sets.contains { $0.seconds > 0 && $0.reps == 0 } ? .duration : .weightReps
        return VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(item.name.string).font(.app(.headline)).foregroundStyle(Color.ink)
                if let muscle = item.muscle_group.stringOrNil { Text(muscle).font(.app(.footnote)).foregroundStyle(Color.muted) }
            }
            WorkoutSetTable(sets: sets, tracking: tracking)
        }
        .card()
    }
}
