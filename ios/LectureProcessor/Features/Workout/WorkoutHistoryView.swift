import Charts
import SwiftUI

/// Completed workouts, newest first.
struct WorkoutHistoryView: View {
    @State private var loaded: [WorkoutSession]?
    @State private var search = ""
    private var store: WorkoutStore { .shared }

    private var sessions: [WorkoutSession] {
        let known = store.history
        let ids = Set(known.map(\.id))
        let all = known + (loaded ?? []).filter { !ids.contains($0.id) }
        return search.isEmpty ? all : all.filter { ([$0.title] + $0.exercises.map(\.name)).joined(separator: " ").localizedStandardContains(search) }
    }
    private var months: [(key: String, sessions: [WorkoutSession])] {
        Dictionary(grouping: sessions) { String($0.date.prefix(7)) }.sorted { $0.key > $1.key }.map { ($0.key, $0.value.sorted { ($0.date, $0.finishedAt) > ($1.date, $1.finishedAt) }) }
    }

    var body: some View {
        List {
            Group {
                ForEach(months, id: \.key) { month in
                    Section(WorkoutFormat.date(month.key + "-01", .dateTime.month(.wide).year())) {
                        ForEach(month.sessions) { session in
                            NavigationLink { WorkoutSessionView(session: session) } label: { WorkoutSessionRow(session: session, isUnsent: store.unsentWorkouts.contains { $0.id == session.id }) }
                        }
                    }
                }
            }
            .listRowBackground(Color.surface)
        }
        .appBackground()
        .searchable(text: $search, prompt: "Search workouts and exercises")
        .overlay {
            if sessions.isEmpty {
                if search.isEmpty { EmptyState("No workouts yet", message: "Completed workouts stay here, also after you start a new plan.", icon: "clock") } else { ContentUnavailableView.search(text: search) }
            }
        }
        .navigationTitle("History")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
    }

    private func load() async { if let sessions = try? await store.loadHistory() { loaded = sessions } }
}

struct WorkoutSessionRow: View {
    var session: WorkoutSession
    var isUnsent = false
    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack {
                Text(session.title).font(.body.weight(.medium)).foregroundStyle(Color.ink)
                if isUnsent { Image(systemName: "icloud.slash").font(.footnote).foregroundStyle(Tone.warning.ink).accessibilityLabel("Not sent yet") }
            }
            Text([WorkoutFormat.date(session.date), WorkoutFormat.hours(session.elapsedSeconds), WorkoutFormat.kg(WorkoutMath.volume(session), digits: 0)].joined(separator: " · "))
                .font(.footnote.monospacedDigit()).foregroundStyle(Color.muted)
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }
}

/// The results of one completed workout.
struct WorkoutSessionView: View {
    var session: WorkoutSession
    private var store: WorkoutStore { .shared }

    var body: some View {
        Screen {
            VStack(alignment: .leading, spacing: 4) {
                Text(session.title).font(.title2.bold()).foregroundStyle(Color.ink)
                Text([WorkoutFormat.date(session.date, .dateTime.weekday(.wide).day().month(.wide).year()), session.week > 0 ? loc("Week \(session.week)") : ""].filter { !$0.isEmpty }.joined(separator: " · "))
                    .font(.subheadline).foregroundStyle(Color.muted)
            }
            WorkoutSessionTiles(session: session)
            if !session.notes.isEmpty { Text(session.notes).foregroundStyle(Color.inkSoft).card() }
            if !session.records.isEmpty { WorkoutRecordList(records: session.records) }
            ForEach(session.exercises) { exercise($0) }
        }
        .navigationTitle(WorkoutFormat.date(session.date))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if !store.unsentWorkouts.contains(where: { $0.id == session.id }) {
                ToolbarItem(placement: .topBarTrailing) { WorkoutShareButton(kind: "workout", sourceID: session.id) { Label("Share workout", systemImage: "square.and.arrow.up") } }
            }
        }
    }

    private func exercise(_ entry: WorkoutEntry) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            NavigationLink { WorkoutExerciseHistoryView(exerciseID: entry.exerciseID) } label: {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(entry.name).font(.headline).foregroundStyle(Color.ink)
                        Text([entry.muscle, entry.target].filter { !$0.isEmpty }.joined(separator: " · ")).font(.footnote).foregroundStyle(Color.muted)
                    }
                    Spacer()
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Color.muted)
                }
                .multilineTextAlignment(.leading)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            WorkoutSetTable(sets: entry.sets.filter(\.completed), tracking: entry.tracking)
            if !entry.notes.isEmpty { Label(entry.notes, systemImage: "note.text").font(.footnote).foregroundStyle(Color.inkSoft) }
            if entry.sets.contains(where: \.completed) {
                let advice = WorkoutMath.advice(entry, phase: session.phase)
                Label(advice.text, systemImage: advice.icon).font(.footnote).foregroundStyle(Color.muted)
            }
        }
        .card()
    }
}

struct WorkoutSetTable: View {
    var sets: [WorkoutSet]
    var tracking: WorkoutTracking
    var body: some View {
        if sets.isEmpty { Text("No sets done").font(.subheadline).foregroundStyle(Color.muted) }
        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(sets.enumerated()), id: \.element.id) { index, set in
                HStack(spacing: 10) {
                    Text(verbatim: "\(index + 1)").foregroundStyle(Color.muted).frame(minWidth: 18, alignment: .leading)
                    Text(WorkoutFormat.result(kg: set.kg, reps: set.reps, rpe: set.rpe, seconds: set.seconds, tracking: tracking, showRPE: true)).foregroundStyle(Color.ink)
                    Spacer(minLength: 0)
                    if set.kind != .normal { Text(set.kind.name).font(.footnote).foregroundStyle(Color.muted) }
                }
                .font(.subheadline.monospacedDigit())
            }
        }
    }
}

/// One exercise over time: trend, best results and past sets.
struct WorkoutExerciseHistoryView: View {
    var exerciseID: String
    private var store: WorkoutStore { .shared }

    private var sessions: [(session: WorkoutSession, entry: WorkoutEntry)] {
        store.history.compactMap { session in
            session.exercises.first { $0.exerciseID == exerciseID && $0.sets.contains(where: \.completed) }.map { (session, $0) }
        }
    }

    var body: some View {
        let exercise = store.data?.exercise(exerciseID)
        let points = store.data?.statistics.history[exerciseID] ?? []
        Screen {
            VStack(alignment: .leading, spacing: 4) {
                Text(exercise?.name ?? sessions.first?.entry.name ?? "").font(.title2.bold()).foregroundStyle(Color.ink)
                if let exercise { Text([exercise.muscle, exercise.equipment].filter { !$0.isEmpty }.joined(separator: " · ")).font(.subheadline).foregroundStyle(Color.muted) }
            }
            if let best = store.data?.statistics.records[exerciseID] {
                if exercise?.tracking == .duration { WorkoutFacts(facts: [("Longest set", Format.duration(Double(best.seconds)))]) } else {
                    WorkoutFacts(facts: [("Heaviest", WorkoutFormat.kg(best.heaviestKg)), ("Most reps", "\(best.mostReps)"), ("Est. 1RM", WorkoutFormat.kg(best.oneRepMax))])
                }
            }
            if exercise?.tracking != .duration, points.count > 1 {
                VStack(alignment: .leading, spacing: 10) {
                    SectionTitle("Estimated one-rep max")
                    WorkoutTrendChart(points: points.map { .init(date: $0.date, value: $0.oneRepMax > 0 ? $0.oneRepMax : $0.bestKg) }, label: loc("Estimated one-rep max")).card()
                }
            }
            if let exercise, !exercise.technique.isEmpty || !exercise.cues.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Technique").font(.headline).foregroundStyle(Color.ink)
                    if !exercise.technique.isEmpty { Text(exercise.technique).fontWeight(.medium) }
                    if !exercise.cues.isEmpty { Text(exercise.cues) }
                }
                .foregroundStyle(Color.inkSoft)
                .card()
            }
            if sessions.isEmpty { EmptyState("No results yet", message: "Sets you complete for this exercise appear here.", icon: "clock") } else { SectionTitle("Previous results") }
            ForEach(sessions, id: \.session.id) { session, entry in
                VStack(alignment: .leading, spacing: 8) {
                    HStack { Text(WorkoutFormat.date(session.date)).font(.headline).foregroundStyle(Color.ink); Spacer(); Text(verbatim: WorkoutFormat.kg(WorkoutMath.volume(entry, bodyweight: session.bodyweightKg), digits: 0)).font(.footnote).foregroundStyle(Color.muted) }
                    WorkoutSetTable(sets: entry.sets.filter(\.completed), tracking: entry.tracking)
                    if !entry.notes.isEmpty { Label(entry.notes, systemImage: "note.text").font(.footnote).foregroundStyle(Color.inkSoft) }
                }
                .card()
            }
        }
        .navigationTitle("Exercise")
        .navigationBarTitleDisplayMode(.inline)
    }
}
