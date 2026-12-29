import SwiftUI

/// The last check before a workout is closed.
struct WorkoutFinishView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var minutes = 0
    @State private var changedDuration = false
    private var store: WorkoutStore { .shared }

    var body: some View {
        NavigationStack {
            Screen {
                if let log = store.active {
                    let done = WorkoutMath.completedSets(log.session), all = WorkoutMath.plannedSets(log.session)
                    VStack(alignment: .leading, spacing: 4) {
                        Text("\(done) of \(all) sets done").font(.title3.bold()).foregroundStyle(Color.ink)
                        if done < all { Text("Sets without a check mark are not counted.").font(.subheadline).foregroundStyle(Color.muted) }
                    }
                    VStack(spacing: 0) {
                        Stepper(value: Binding(get: { minutes }, set: { minutes = $0; changedDuration = true }), in: 0...2880, step: 1) {
                            HStack { Text("Duration"); Spacer(); Text(verbatim: WorkoutFormat.hours(minutes * 60)).foregroundStyle(Color.muted).monospacedDigit() }
                        }
                        .frame(minHeight: 44)
                    }
                    .card(padding: 12)
                    TextField("Notes about this workout", text: Binding(get: { store.active?.session.notes ?? "" }, set: { text in store.edit { $0.notes = String(text.prefix(WorkoutLimits.notes)) } }), axis: .vertical)
                        .lineLimit(2...6).card(padding: 14)
                    Button("Finish workout", systemImage: "checkmark") {
                        store.finish(elapsed: changedDuration ? minutes * 60 : log.elapsed())
                        dismiss()
                    }
                    .buttonStyle(.primary)
                    Text("A finished workout can no longer be changed.").font(.footnote).foregroundStyle(Color.muted).frame(maxWidth: .infinity)
                }
            }
            .navigationTitle("Finish workout")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Keep training") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
        .onAppear { minutes = (store.active?.elapsed() ?? 0) / 60 }
    }
}

/// What the workout brought, right after finishing.
struct WorkoutSummaryView: View {
    @Environment(\.dismiss) private var dismiss
    private var store: WorkoutStore { .shared }

    var body: some View {
        if let session = store.finished {
            Screen {
                VStack(spacing: 8) {
                    Image(systemName: "checkmark.circle.fill").font(.system(size: 52)).foregroundStyle(Tone.success.ink).symbolEffect(.bounce, value: store.finishedIsSent)
                    Text("Workout complete").font(.title.bold()).foregroundStyle(Color.ink)
                    Text(session.title).foregroundStyle(Color.muted)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 8)
                WorkoutSyncBanner()
                WorkoutSessionTiles(session: session)
                if store.settings.recordAlerts, !session.records.isEmpty { WorkoutRecordList(records: session.records) }
                if session.hasLoggedSets { nextTime(session) }
            }
            .safeAreaInset(edge: .bottom) {
                HStack(spacing: 12) {
                    if store.finishedIsSent { WorkoutShareButton(kind: "workout", sourceID: session.id) { Label("Share", systemImage: "square.and.arrow.up") }.buttonStyle(.secondary) }
                    Button("Done") { dismiss() }.buttonStyle(.primary)
                }
                .frame(maxWidth: Metrics.readableWidth)
                .padding(16)
                .background(.bar)
            }
            .sensoryFeedback(.success, trigger: session.records.count)
        }
    }

    private func nextTime(_ session: WorkoutSession) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle("Next time")
            VStack(alignment: .leading, spacing: 0) {
                let entries = session.exercises.filter { $0.sets.contains(where: \.completed) }
                ForEach(entries) { entry in
                    WorkoutAdviceRow(entry: entry, phase: session.phase).padding(.vertical, 10)
                    if entry.id != entries.last?.id { Divider() }
                }
            }
            .padding(.horizontal, 14)
            .card(padding: 0)
        }
    }
}

struct WorkoutAdviceRow: View {
    var entry: WorkoutEntry
    var phase: String
    var body: some View {
        let advice = WorkoutMath.advice(entry, phase: phase)
        let loads = WorkoutStore.shared.data?.loads(for: entry.loadType) ?? []
        let kg = WorkoutMath.suggestedKg(entry, phase: phase, loads: loads)
        let isAtTop = advice == .moreWeight && kg != nil && kg == loads.last
            && entry.sets.contains { $0.completed && $0.kind != .warmup && $0.kg == kg }
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: advice.icon).foregroundStyle(advice == .moreWeight ? Tone.success.ink : advice == .lessWeight ? Tone.warning.ink : Color.brand)
            VStack(alignment: .leading, spacing: 2) {
                Text(entry.name).font(.subheadline.weight(.semibold)).foregroundStyle(Color.ink)
                Text(isAtTop ? loc("Heaviest weight reached: slow the tempo or add reps") : advice.text).font(.footnote).foregroundStyle(Color.muted)
            }
            Spacer(minLength: 4)
            if let kg {
                Text(verbatim: WorkoutFormat.kg(kg)).font(.subheadline.weight(.semibold).monospacedDigit()).foregroundStyle(Color.ink)
            }
        }
        .accessibilityElement(children: .combine)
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
            Text(verbatim: facts[index].value).font(.title3.bold().monospacedDigit()).foregroundStyle(Color.ink).lineLimit(1)
            Text(facts[index].title).font(.caption).foregroundStyle(Color.muted).lineLimit(1)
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

/// Records of one workout, together per exercise.
struct WorkoutRecordList: View {
    var records: [WorkoutRecord]
    @State private var showsAll = false
    private var groups: [(name: String, records: [WorkoutRecord])] {
        var result: [(name: String, records: [WorkoutRecord])] = []
        for record in records {
            if let index = result.firstIndex(where: { $0.name == record.name }) { result[index].records.append(record) } else { result.append((record.name, [record])) }
        }
        return result
    }
    var body: some View {
        let shown = showsAll ? groups : Array(groups.prefix(4))
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle("Personal records") { Badge(verbatim: "\(records.count)", tone: .warning, icon: "trophy.fill") }
            VStack(alignment: .leading, spacing: 0) {
                ForEach(shown, id: \.name) { group in
                    VStack(alignment: .leading, spacing: 6) {
                        Text(group.name).font(.subheadline.weight(.semibold)).foregroundStyle(Color.ink)
                        ForEach(group.records) { record in
                            HStack(alignment: .firstTextBaseline) {
                                Text(record.title).foregroundStyle(Color.muted)
                                Spacer(minLength: 8)
                                Text(record.result).fontWeight(.medium).monospacedDigit().foregroundStyle(Color.ink)
                            }
                            .font(.footnote)
                            .accessibilityElement(children: .combine)
                        }
                    }
                    .padding(.vertical, 12)
                    if group.name != shown.last?.name || groups.count > 4 { Divider() }
                }
                if groups.count > 4 { Button(showsAll ? "Show less" : "Show all") { showsAll.toggle() }.font(.subheadline.weight(.semibold)).frame(maxWidth: .infinity, minHeight: 44) }
            }
            .padding(.horizontal, 14)
            .card(padding: 0)
        }
    }
}

/// Creates a public link after confirmation and opens the share sheet.
struct WorkoutShareButton<Label: View>: View {
    var kind: String
    var sourceID: String
    @ViewBuilder var label: () -> Label
    @State private var confirms = false
    @State private var busy = false
    @State private var link: SharedFile?
    @State private var error: APIError?

    var body: some View {
        Button { confirms = true } label: { label().opacity(busy ? 0 : 1).overlay { if busy { ProgressView() } } }
            .disabled(busy)
            .alert(kind == "routine" ? "Share this routine?" : "Share this workout?", isPresented: $confirms) {
                Button("Create share link") { create() }
                Button("Cancel", role: .cancel) {}
            } message: { Text("Anyone with the link can view this read-only copy until you revoke it. Your notes and body weight are not included.") }
            .sheet(item: $link) { ShareSheet(items: [$0.url]).presentationDetents([.medium, .large]) }
            .errorAlert($error)
    }

    private func create() {
        busy = true
        Task {
            do { link = SharedFile(url: try await WorkoutStore.shared.share(kind: kind, sourceID: sourceID)) } catch { self.error = .from(error) }
            busy = false
        }
    }
}
