import SwiftUI

/// Completed workouts, newest first.
struct WorkoutHistoryView: View {
    @State private var loaded: [WorkoutSession]?
    @State private var search = ""
    @State private var deleting: WorkoutSession?
    private var store: WorkoutStore { .shared }

    private var sessions: [WorkoutSession] {
        let known = store.history
        let ids = Set(known.map(\.id))
        // `loaded` can still have one that was deleted a moment ago.
        let deleted = Set(store.deletions.map(\.session.id)), all = known + (loaded ?? []).filter { !ids.contains($0.id) && !deleted.contains($0.id) }
        return search.isEmpty ? all : all.filter { ([$0.title] + $0.exercises.map(\.name)).joined(separator: " ").localizedStandardContains(search) }
    }
    private var months: [(key: String, sessions: [WorkoutSession])] {
        Dictionary(grouping: sessions.map { (day: $0.dayDone, session: $0) }) { String($0.day.prefix(7)) }.sorted { $0.key > $1.key }.map { ($0.key, $0.value.sorted { ($0.day, $0.session.finishedAt) > ($1.day, $1.session.finishedAt) }.map(\.session)) }
    }

    var body: some View {
        List {
            Group {
                ForEach(months, id: \.key) { month in
                    Section(WorkoutFormat.date(month.key + "-01", .dateTime.month(.wide).year())) {
                        ForEach(month.sessions) { session in
                            NavigationLink { WorkoutSessionView(session: session) } label: { WorkoutSessionRow(session: session, isUnsent: store.unsentWorkouts.contains { $0.id == session.id }) }
                                .swipeActions { Button("Delete", systemImage: "trash") { deleting = session }.tint(.red) }
                                .contextMenu { Button("Delete", systemImage: "trash", role: .destructive) { deleting = session } }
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
        .workoutDeleteSession($deleting)
    }

    private func load() async { if let sessions = try? await store.loadHistory() { loaded = sessions } }
}

struct WorkoutSessionRow: View {
    var session: WorkoutSession
    var isUnsent = false
    var body: some View {
        HStack(spacing: 14) {
            WorkoutDateTile(day: session.dayDone)
            VStack(alignment: .leading, spacing: 2) {
                Text(session.title).font(.body.weight(.medium)).foregroundStyle(Color.ink)
                Text([loc("\(WorkoutMath.completedSets(session)) sets"), WorkoutFormat.kg(WorkoutMath.volume(session), digits: 0), WorkoutFormat.hours(session.elapsedSeconds)].joined(separator: " · "))
                    .font(.footnote.monospacedDigit()).foregroundStyle(Color.muted)
            }
            Spacer(minLength: 0)
            if isUnsent { Image(systemName: "icloud.slash").font(.footnote).foregroundStyle(Tone.warning.ink).accessibilityLabel("Not sent yet") }
            if !session.records.isEmpty { Image(systemName: "trophy.fill").font(.footnote).foregroundStyle(Tone.warning.ink).accessibilityLabel("New records") }
        }
        .accessibilityElement(children: .combine)
    }
}

/// The results of one completed workout.
struct WorkoutSessionView: View {
    var session: WorkoutSession
    @State private var shares = false
    @State private var deleting: WorkoutSession?
    @Environment(\.dismiss) private var dismiss
    private var store: WorkoutStore { .shared }

    var body: some View {
        Screen {
            VStack(alignment: .leading, spacing: 4) {
                Text(session.title).font(.title2.bold()).foregroundStyle(Color.ink)
                Text([WorkoutFormat.date(session.dayDone, .dateTime.weekday(.wide).day().month(.wide).year()), session.week > 0 ? loc("Week \(session.week)") : ""].filter { !$0.isEmpty }.joined(separator: " · "))
                    .font(.subheadline).foregroundStyle(Color.muted)
            }
            WorkoutSessionTiles(session: session)
            if !session.notes.isEmpty { Text(session.notes).foregroundStyle(Color.inkSoft).card() }
            if !session.records.isEmpty { WorkoutRecordList(records: session.records) }
            WorkoutMuscleSection(load: MuscleLoad([session]))
            ForEach(session.exercises) { exercise($0) }
        }
        .navigationTitle(WorkoutFormat.date(session.dayDone))
        .navigationBarTitleDisplayMode(.inline)
        .workoutShare($shares, kind: "workout", sourceID: session.id)
        .workoutDeleteSession($deleting) { dismiss() }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu("Options", systemImage: "ellipsis") {
                    if !store.unsentWorkouts.contains(where: { $0.id == session.id }) { Button("Share workout", systemImage: "square.and.arrow.up") { shares = true } }
                    Button("Delete workout", systemImage: "trash", role: .destructive) { deleting = session }
                }
            }
        }
    }

    private func exercise(_ entry: WorkoutEntry) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            NavigationLink { WorkoutExerciseHistoryView(exerciseID: entry.exerciseID) } label: {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(entry.name).font(.headline).foregroundStyle(Color.ink)
                        Text([entry.muscle, store.target(entry)].filter { !$0.isEmpty }.joined(separator: " · ")).font(.footnote).foregroundStyle(Color.muted)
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
        }
        .card()
    }
}

struct WorkoutSetTable: View {
    var sets: [WorkoutSet]
    var tracking: WorkoutTracking
    var body: some View {
        let rests = WorkoutCoach.rests(sets)
        if sets.isEmpty { Text("No sets done").font(.subheadline).foregroundStyle(Color.muted) }
        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(sets.enumerated()), id: \.element.id) { index, set in
                HStack(spacing: 10) {
                    Text(verbatim: "\(index + 1)").foregroundStyle(Color.muted).frame(minWidth: 18, alignment: .leading)
                    Text(WorkoutFormat.result(kg: set.kg, reps: set.reps, seconds: set.seconds, tracking: tracking)).foregroundStyle(Color.ink)
                    if let effort = WorkoutEffort.text(set), WorkoutEffort.counts(set, tracking) { Text(verbatim: effort).font(.footnote).foregroundStyle(Color.muted) }
                    Spacer(minLength: 0)
                    if set.kind != .normal { Text(set.kind.name).font(.footnote).foregroundStyle(Color.muted) }
                    if let rest = rests[index] { Label(WorkoutFormat.rest(rest), systemImage: "timer").labelStyle(WorkoutRestLabelStyle()).font(.footnote).foregroundStyle(Color.muted).accessibilityLabel("Rest before this set: \(WorkoutFormat.rest(rest))") }
                }
                .font(.subheadline.monospacedDigit())
            }
        }
    }
}

/// The timer sign close to the time.
struct WorkoutRestLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View { HStack(spacing: 3) { configuration.icon.imageScale(.small); configuration.title } }
}
