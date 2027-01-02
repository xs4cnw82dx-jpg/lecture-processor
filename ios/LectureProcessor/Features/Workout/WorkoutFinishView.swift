import SwiftUI

/// The last check: save the workout, or discard it. Short workouts and workouts without sets are discarded.
struct WorkoutFinishView: View {
    /// Closes the logging screen too.
    var onDiscard: () -> Void
    @Environment(\.dismiss) private var dismiss
    /// Set when the workout was left open after the last set.
    private let lastSet: (date: Date, seconds: Int)?
    @State private var minutes: Int
    @State private var changedDuration: Bool
    @State private var confirmsDiscard = false
    private var store: WorkoutStore { .shared }

    init(onDiscard: @escaping () -> Void) {
        self.onDiscard = onDiscard
        let log = WorkoutStore.shared.active
        lastSet = log.flatMap { WorkoutFlow.untilLastSet($0) }
        _minutes = State(initialValue: (lastSet?.seconds ?? log?.elapsed() ?? 0) / 60)
        _changedDuration = State(initialValue: lastSet != nil)
    }

    var body: some View {
        NavigationStack {
            Screen {
                if let log = store.active {
                    let done = WorkoutMath.completedSets(log.session, warmups: true), all = WorkoutMath.plannedSets(log.session, warmups: true)
                    let choice = WorkoutFlow.finish(sets: done, minutes: minutes)
                    VStack(alignment: .leading, spacing: 4) {
                        // Without the warm-ups, as on the other screens. A workout with only warm-ups is still something to save.
                        Text("\(WorkoutMath.completedSets(log.session)) of \(WorkoutMath.plannedSets(log.session)) sets done").font(.app(.title2).bold()).foregroundStyle(Color.ink)
                        switch choice {
                        case .save: if done < all { Text("Only sets with a check mark are saved as done.") }
                        case .tooShort: Text("Shorter than \(WorkoutLimits.minutes) minutes, so it is not saved. Raise the duration to save it.")
                        case .noSets, .noSetsAndShort: Text("There is nothing to save: no set has a check mark.")
                        }
                    }
                    .font(.app(.subheadline)).foregroundStyle(choice == .save ? Color.muted : Tone.warning.ink)
                    VStack(spacing: 0) {
                        if let lastSet {
                            end("Until your last set", at: lastSet.date, seconds: lastSet.seconds)
                            Divider()
                            end("Until now", at: .now, seconds: log.elapsed())
                            Divider()
                        }
                        Stepper(value: Binding(get: { minutes }, set: { minutes = $0; changedDuration = true }), in: 0...2880, step: 1) {
                            HStack { Text("Duration").foregroundStyle(Color.ink); Spacer(); Text(verbatim: minutes == 0 ? "< 1 min" : WorkoutFormat.hours(minutes * 60)).foregroundStyle(Color.muted).monospacedDigit() }
                        }
                        .frame(minHeight: 52)
                        if choice == .tooShort {
                            Divider()
                            Button { minutes = WorkoutLimits.minutes; changedDuration = true } label: { Text("Set to \(WorkoutLimits.minutes) minutes").font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.brand).frame(maxWidth: .infinity, minHeight: 48, alignment: .leading).contentShape(.rect) }.buttonStyle(WorkoutPressStyle())
                        }
                        Divider()
                        TextField("Notes about this workout", text: Binding(get: { store.active?.session.notes ?? "" }, set: { text in store.edit { $0.notes = String(text.prefix(WorkoutLimits.notes)) } }), axis: .vertical)
                            .lineLimit(2...6).padding(.vertical, 14)
                    }
                    .padding(.horizontal, 16)
                    .card(padding: 0)
                    VStack(spacing: 10) {
                        let save = Button(choice == .save ? "Save workout" : "Save anyway", systemImage: "checkmark") {
                            store.finish(elapsed: changedDuration ? minutes * 60 : log.elapsed())
                            dismiss()
                        }
                        let discard = Button("Discard workout", systemImage: "trash") { if done > 0 { confirmsDiscard = true } else { onDiscard() } }
                        if choice == .save {
                            save.buttonStyle(WorkoutMainButtonStyle())
                            discard.buttonStyle(WorkoutMainButtonStyle(isQuiet: true, tone: .danger))
                        } else {
                            discard.buttonStyle(WorkoutMainButtonStyle(tone: .danger))
                            if choice == .noSets { save.buttonStyle(WorkoutMainButtonStyle(isQuiet: true)) }
                        }
                    }
                }
            }
            .navigationTitle("Finish workout")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { CloseButton("Keep training") { dismiss() } } }
            .alert("Discard this workout?", isPresented: $confirmsDiscard) {
                Button("Discard workout", role: .destructive, action: onDiscard)
                Button("Cancel", role: .cancel) {}
            } message: { Text("The sets you logged are removed.") }
        }
        .presentationDetents([lastSet == nil ? .medium : .fraction(0.75), .large])
    }

    /// One of the two moments at which the workout can have ended.
    private func end(_ title: LocalizedStringKey, at date: Date, seconds: Int) -> some View {
        let isChosen = minutes == seconds / 60
        return Button { minutes = seconds / 60; changedDuration = true } label: {
            HStack(spacing: 12) {
                Image(systemName: isChosen ? "checkmark.circle.fill" : "circle").font(.app(.title3)).foregroundStyle(isChosen ? Color.brand : .muted)
                VStack(alignment: .leading, spacing: 1) {
                    Text(title).foregroundStyle(Color.ink)
                    Text(verbatim: PlannerText.time(date)).font(.app(.footnote)).foregroundStyle(Color.muted)
                }
                Spacer(minLength: 0)
                // Whole minutes, like the duration below.
                Text(verbatim: WorkoutFormat.hours(seconds / 60 * 60)).foregroundStyle(Color.ink)
            }
            .monospacedDigit().frame(minHeight: 56).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isChosen ? .isSelected : [])
    }
}

/// What the workout brought, right after saving: the figures, the records and what changes next time.
struct WorkoutSummaryView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var shares = false
    private var store: WorkoutStore { .shared }

    var body: some View {
        if let session = store.finished {
            Screen(spacing: 20) {
                VStack(spacing: 6) {
                    Image(systemName: "checkmark.circle.fill").font(.system(size: 56)).foregroundStyle(Tone.success.ink).symbolEffect(.bounce, value: reduceMotion ? false : store.finishedIsSent)
                    Text("Workout saved").font(.app(.title).bold()).foregroundStyle(Color.ink)
                    Text(session.title).foregroundStyle(Color.muted).multilineTextAlignment(.center)
                }
                .frame(maxWidth: .infinity)
                .padding(.top, 12)
                WorkoutSyncBanner()
                WorkoutSessionTiles(session: session)
                StravaPanel(session: session, isNew: !store.finishedIsSent)
                if store.settings.recordAlerts, !session.records.isEmpty { WorkoutRecordList(records: session.records) }
                nextTime(session)
                WorkoutMuscleSection(load: MuscleLoad([session]), session: session)
            }
            .safeAreaInset(edge: .bottom) {
                Button("Done") { dismiss() }.buttonStyle(WorkoutMainButtonStyle()).workoutBottomBar()
            }
            .toolbar {
                if store.finishedIsSent { ToolbarItem(placement: .topBarTrailing) { Button("Share workout", systemImage: "square.and.arrow.up") { shares = true }.tint(.ink) } }
            }
            .workoutShare($shares, kind: "workout", sourceID: session.id)
            .sensoryFeedback(.success, trigger: session.records.count) { $1 > $0 }
        }
    }

    /// The next step for every exercise that was done; what changes comes first.
    @ViewBuilder private func nextTime(_ session: WorkoutSession) -> some View {
        let tips = session.exercises.compactMap { entry in store.tip(for: entry.exerciseID).flatMap { tip in entry.sets.contains(where: \.completed) ? (entry: entry, tip: tip) : nil } }
        let sorted = tips.filter { $0.tip.step != .addReps || $0.tip.isStuck } + tips.filter { $0.tip.step == .addReps && !$0.tip.isStuck }
        if !sorted.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle("Next time")
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(sorted, id: \.entry.id) { entry, tip in
                        WorkoutTipLine(name: entry.name, tip: tip).padding(.vertical, 12)
                        if entry.id != sorted.last?.entry.id { Divider().padding(.leading, 34) }
                    }
                }
                .padding(.horizontal, 16)
                .card(padding: 0)
            }
        }
    }
}

/// Two to four figures next to each other in one panel.
struct WorkoutFacts: View {
    var facts: [(title: LocalizedStringKey, value: String)]
    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { ForEach(facts.indices, id: \.self) { fact($0).frame(maxWidth: .infinity) } }
            VStack(spacing: 12) { ForEach(facts.indices, id: \.self) { fact($0) } }.frame(maxWidth: .infinity)
        }
        .card(padding: 14)
    }
    private func fact(_ index: Int) -> some View {
        VStack(spacing: 3) {
            Text(verbatim: facts[index].value).font(.app(.title3).bold().monospacedDigit()).foregroundStyle(Color.ink).lineLimit(1)
            Text(facts[index].title).font(.app(.caption)).foregroundStyle(Color.muted).lineLimit(1)
        }
        .accessibilityElement(children: .combine)
    }
}

struct WorkoutSessionTiles: View {
    var session: WorkoutSession
    var body: some View {
        WorkoutFacts(facts: [("Duration", WorkoutFormat.hours(session.elapsedSeconds)), ("Volume", WorkoutFormat.kg(WorkoutMath.volume(session), digits: 0)), ("Sets", "\(WorkoutMath.completedSets(session))")])
    }
}

/// Records of one workout, with one line for each exercise.
struct WorkoutRecordList: View {
    var records: [WorkoutRecord]
    @State private var showsAll = false

    private struct Line: Identifiable { var id: String; var name: String; var text: String }
    private static let order = ["heaviest_weight", "duration", "estimated_1rm", "most_reps", "set_volume", "session_volume"]
    /// The two most telling records of each exercise, in the order of the workout.
    private var lines: [Line] {
        var names: [String] = []
        for record in records where !names.contains(record.name) { names.append(record.name) }
        return names.map { name in
            let best = records.filter { $0.name == name }.sorted { (Self.order.firstIndex(of: $0.type) ?? 9) < (Self.order.firstIndex(of: $1.type) ?? 9) }.prefix(2)
            return Line(id: name, name: name, text: best.map { "\($0.title) \($0.type == "most_reps" ? "\(Int($0.value))" : $0.result)" }.joined(separator: "\n"))
        }
    }

    var body: some View {
        let lines = lines, shown = showsAll ? lines : Array(lines.prefix(4))
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle("New records")
            VStack(alignment: .leading, spacing: 0) {
                ForEach(shown) { line in
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Image(systemName: "trophy.fill").font(.app(.subheadline)).foregroundStyle(Tone.warning.ink).accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(line.name).font(.app(.body).weight(.medium)).foregroundStyle(Color.ink)
                            Text(line.text).font(.app(.footnote).monospacedDigit()).foregroundStyle(Color.muted)
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.vertical, 12)
                    .accessibilityElement(children: .combine)
                    if line.id != shown.last?.id || lines.count > 4 { Divider().padding(.leading, 30) }
                }
                if lines.count > 4 { WorkoutShowAllButton(showsAll: $showsAll, count: lines.count) }
            }
            .padding(.horizontal, 16)
            .card(padding: 0)
        }
    }
}

/// "Show all" at the end of a list. The whole row reacts.
struct WorkoutShowAllButton: View {
    @Binding var showsAll: Bool
    var count: Int
    var body: some View {
        Button { showsAll.toggle() } label: { Text(showsAll ? "Show less" : "Show all \(count)").font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.brand).frame(maxWidth: .infinity, minHeight: 48).contentShape(.rect) }.buttonStyle(WorkoutPressStyle())
    }
}

/// Asks first, then creates a public link and opens the share sheet.
private struct WorkoutShareModifier: ViewModifier {
    @Binding var asks: Bool
    var kind: String
    var sourceID: String
    @State private var link: SharedFile?
    @State private var error: APIError?
    func body(content: Content) -> some View {
        content
            .alert(kind == "routine" ? "Share this routine?" : "Share this workout?", isPresented: $asks) {
                Button("Create share link") {
                    Task { do { link = SharedFile(url: try await WorkoutStore.shared.share(kind: kind, sourceID: sourceID)) } catch { self.error = .from(error) } }
                }
                Button("Cancel", role: .cancel) {}
            } message: { Text("Anyone with the link can view this read-only copy until you revoke it. Your notes and body weight are not included.") }
            .sheet(item: $link) { ShareSheet(items: [$0.url]).presentationDetents([.medium, .large]) }
            .errorAlert($error)
    }
}

extension View {
    func workoutShare(_ asks: Binding<Bool>, kind: String, sourceID: String) -> some View { modifier(WorkoutShareModifier(asks: asks, kind: kind, sourceID: sourceID)) }
}
