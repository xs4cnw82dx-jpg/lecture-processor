import SwiftUI

/// Everything for studying: what to do now, your packs, making new ones, and the study plan.
struct StudyHubView: View {
    @State private var model = HomeModel.shared
    @State private var showsGoal = false
    @Environment(Router.self) private var router
    @Environment(JobCenter.self) private var jobs
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Screen(spacing: 24) {
            if let error = model.error {
                Banner(verbatim: error.isOffline ? loc("You are offline. This is your last saved overview.") : error.message, tone: .warning, icon: error.isOffline ? "wifi.slash" : "exclamationmark.triangle.fill") {
                    AsyncButton("Try again") { await model.load() }.buttonStyle(.roomy).frame(minHeight: 32)
                }
            }
            if !jobs.jobs.isEmpty { HomeJobs() }
            HomeNextStep(model: model)
            stats
            if let due = model.due, !due.isEmpty { dueCards(due) }
            packs
            VStack(spacing: 0) {
                link("Study plan", model.nextSession.map { "\(PlanText.day($0.date, today: StudyProgressStore.shared.today)) \($0.time) · \($0.title)" } ?? loc("Divides your cards over the time until your exam"), "calendar", .success) { router.open(.plan) }
            }
            .card(padding: 0)
        }
        .navigationTitle("Study")
        .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("New study material", systemImage: "plus") { router.open(.createHub) }.tint(.ink) } }
        .refreshable { await model.load() }
        .task(id: jobs.finishedCount) { await model.load() }
        .onChange(of: scenePhase) { old, phase in if phase == .active, old == .background { Task { await model.load() } } }
        .sheet(isPresented: $showsGoal) { DailyGoalSheet() }
    }

    private func link(_ title: LocalizedStringKey, _ detail: String, _ icon: String, _ tone: Tone, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                IconTile(icon: icon, tone: tone)
                VStack(alignment: .leading, spacing: 2) { Text(title).font(.body.weight(.medium)).foregroundStyle(Color.ink); Text(verbatim: detail).font(.footnote).foregroundStyle(Color.muted).lineLimit(1) }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Color.muted.opacity(0.6))
            }
            .padding(14).contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    private var stats: some View {
        HStack(alignment: .top, spacing: 10) {
            Button { router.open(.progress) } label: { HomeStat(title: "Streak", value: "\(model.streak)", unit: model.streak == 1 ? "day" : "days", icon: "flame.fill", tone: .warning) }
            Button { router.open(.study(model.dueReview)) } label: {
                HomeStat(title: "Due today", value: model.due == nil ? "–" : "\(model.dueCount)", unit: model.dueCount == 1 ? "card" : "cards", icon: "tray.full.fill", tone: .violet)
            }
            .allowsHitTesting(model.dueCount > 0)
            Button { showsGoal = true } label: {
                HomeStat(title: "Daily goal", value: "\(min(model.answeredToday, model.dailyGoal))", unit: "of \(model.dailyGoal)", icon: "target", tone: .success,
                         progress: Double(model.answeredToday) / Double(max(1, model.dailyGoal)))
            }
            .accessibilityHint("Changes your daily goal")
        }
        .fixedSize(horizontal: false, vertical: true)
        .buttonStyle(.plain)
    }

    private func dueCards(_ due: [HomeModel.DuePack]) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle("Cards to review") {
                // Without a session today, the review of all cards is the button at the top.
                if due.count > 1, model.sessionToday != nil { Button("Review all") { router.open(.study(model.dueReview)) }.buttonStyle(.roomy) }
            }
            VStack(spacing: 0) {
                ForEach(Array(due.prefix(5).enumerated()), id: \.element.id) { index, pack in
                    if index > 0 { Divider().padding(.leading, 14) }
                    NavigationLink(value: Route.study(StudyRequest(packIDs: [pack.id], mode: .flashcards, dueOnly: true))) {
                        HomeRow(title: pack.title, detail: pack.isPlanned ? loc("In study plan") : pack.cards.prefix(3).map(\.front).filter { !$0.isEmpty }.joined(separator: " · "), icon: "rectangle.on.rectangle.angled", tone: .violet) {
                            Badge(verbatim: StudyText.cards(pack.count), tone: .violet)
                        }
                    }
                }
            }
            .card(padding: 0)
            .buttonStyle(.plain)
        }
    }

    @ViewBuilder private var packs: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle("Your packs") { Button("All packs and folders") { router.open(.library) }.buttonStyle(.roomy) }
            if let packs = model.packs {
                if packs.isEmpty {
                    HomeHint(text: "Study packs that you make from lectures, slides or your own notes appear here.", action: "New study material") { router.open(.createHub) }
                } else {
                    VStack(spacing: 0) {
                        ForEach(Array(packs.prefix(5).enumerated()), id: \.element.id) { index, pack in
                            if index > 0 { Divider().padding(.leading, 14) }
                            NavigationLink(value: Route.pack(pack.id)) {
                                HomeRow(title: pack.title, detail: StudyText.material(cards: pack.cards, questions: pack.questions), icon: PlanText.icon(mode: pack.mode), tone: .brand) {}
                            }
                        }
                    }
                    .card(padding: 0)
                    .buttonStyle(.plain)
                }
            } else { HomeSkeleton(isLoading: model.error == nil) }
        }
    }
}

/// The one thing to do now.
private struct HomeNextStep: View {
    var model: HomeModel
    @Environment(Router.self) private var router

    var body: some View {
        // What is due today goes before a session on a later day.
        if let next = model.sessionToday ?? (model.dueCount == 0 ? model.nextSession : nil), !next.packID.isEmpty {
            let isToday = next.date == StudyProgressStore.shared.today
            hero(isToday ? loc("Today at \(next.time)") : "\(StudyDay.label(next.date, .dateTime.weekday(.wide).day().month())) · \(next.time)", next.title, StudyText.work(next), next.hasRun ? "Continue session" : "Start session") {
                router.open(.study(StudyRequest(packIDs: [next.packID], mode: .learn, sessionID: next.id)))
            }
        } else if model.dueCount > 0 {
            hero(loc("Due today"), loc("Review \(StudyText.cards(model.dueCount))"), model.due?.prefix(3).map(\.title).joined(separator: " · ") ?? "", "Start reviewing") {
                router.open(.study(model.dueReview))
            }
        } else if let pack = model.planPack ?? model.packs?.first(where: { $0.cards > 0 }) {
            hero(loc("Continue"), pack.title, StudyText.material(cards: pack.cards, questions: pack.questions), "Study this pack") {
                router.open(.study(StudyRequest(packIDs: [pack.id], mode: pack.cards > 0 ? .flashcards : .test)))
            }
        } else if model.packs?.isEmpty == true {
            hero(loc("Start here"), loc("Upload your first lecture"), loc("Turn a recording or slides into notes, flashcards and a practice test."), "Upload a lecture") {
                router.open(.create(.lectureNotes))
            }
        } else if model.packs != nil {
            hero(loc("Study plan"), loc("Plan your next session"), loc("Choose what to study and when you have time."), "Open the plan") { router.open(.plan) }
        } else {
            RoundedRectangle(cornerRadius: 22).fill(Color.brandSoft).frame(height: 168).opacity(model.error == nil ? 1 : 0.5).accessibilityHidden(true)
        }
    }

    private func hero(_ moment: String, _ title: String, _ detail: String, _ button: LocalizedStringKey, action: @escaping () -> Void) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 5) {
                Text(verbatim: moment).font(.subheadline.weight(.semibold)).foregroundStyle(Color.brand)
                Text(verbatim: title).font(.title2.bold()).foregroundStyle(Color.ink).lineLimit(3)
                Text(verbatim: detail).font(.subheadline).foregroundStyle(Color.muted)
            }
            Button(action: action) { Label(button, systemImage: "play.fill") }.buttonStyle(.primary)
        }
        .card(padding: 18)
    }
}

/// Jobs that run on the server, and those that just ended.
private struct HomeJobs: View {
    @Environment(JobCenter.self) private var jobs
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle("Processing")
            VStack(spacing: 0) {
                ForEach(Array(jobs.jobs.sorted { $0.startedAt > $1.startedAt }.enumerated()), id: \.element.id) { index, job in
                    if index > 0 { Divider().padding(.leading, 14) }
                    HStack(spacing: 4) {
                        NavigationLink(value: job.isComplete && !job.packID.isEmpty ? Route.pack(job.packID) : Route.job(job.id)) {
                            HStack(spacing: 12) {
                                if job.isActive { ProgressView().frame(width: 40, height: 40) } else {
                                    IconTile(icon: job.isComplete ? "checkmark" : "exclamationmark.triangle", tone: job.isComplete ? .success : .danger)
                                }
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(verbatim: job.title.isEmpty ? loc("Untitled") : job.title).font(.subheadline.weight(.semibold)).foregroundStyle(Color.ink).lineLimit(1)
                                    Text(verbatim: detail(job)).font(.footnote).foregroundStyle(Color.muted).lineLimit(2)
                                }
                                Spacer(minLength: 0)
                            }
                            .padding(.vertical, 12)
                            .contentShape(.rect)
                        }
                        if !job.isActive {
                            Button { withAnimation { jobs.dismiss(job.id) } } label: {
                                Label("Dismiss", systemImage: "xmark").labelStyle(.iconOnly).font(.footnote.weight(.bold)).foregroundStyle(Color.muted).frame(width: 44, height: 44).contentShape(.rect)
                            }
                        }
                    }
                    .padding(.leading, 14)
                }
            }
            .card(padding: 0)
            .buttonStyle(.plain)
        }
    }
    private func detail(_ job: RuntimeJob) -> String {
        if job.isActive { return job.stepDescription.isEmpty ? loc("Waiting to start") : job.stepDescription }
        return job.isComplete ? loc("Ready to study") : job.error.isEmpty ? loc("Processing failed") : job.error
    }
}

private struct HomeStat: View {
    var title: LocalizedStringKey
    var value: String
    var unit: LocalizedStringKey
    var icon: String
    var tone: Tone
    var progress: Double?
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Image(systemName: icon).font(.subheadline.weight(.semibold)).foregroundStyle(tone.ink).frame(height: 20)
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Text(verbatim: value).font(.title2.bold().monospacedDigit()).foregroundStyle(Color.ink).contentTransition(.numericText())
                Text(unit).font(.caption).foregroundStyle(Color.muted)
            }
            .lineLimit(1)
            .minimumScaleFactor(0.6)
            Text(title).font(.caption).foregroundStyle(Color.muted).lineLimit(1).minimumScaleFactor(0.8)
            if let progress { ProgressView(value: min(1, max(0, progress))).tint(tone.ink) }
            Spacer(minLength: 0)
        }
        .card(padding: 13)
        .frame(maxHeight: .infinity)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }
}

/// A line in a panel: icon, title and one line of detail.
struct HomeRow<Trailing: View>: View {
    var title: String
    var detail: String
    var icon: String
    var tone: Tone
    @ViewBuilder var trailing: () -> Trailing
    var body: some View {
        HStack(spacing: 12) {
            IconTile(icon: icon, tone: tone)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: title).font(.subheadline.weight(.semibold)).foregroundStyle(Color.ink).lineLimit(2).multilineTextAlignment(.leading)
                if !detail.isEmpty { Text(verbatim: detail).font(.footnote).foregroundStyle(Color.muted).lineLimit(1) }
            }
            Spacer(minLength: 0)
            trailing()
            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Color.muted.opacity(0.6))
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        .contentShape(.rect)
    }
}

private struct HomeHint: View {
    var text: LocalizedStringKey
    var action: LocalizedStringKey
    var perform: () -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(text).font(.subheadline).foregroundStyle(Color.muted)
            Button(action, action: perform).font(.subheadline.weight(.semibold)).buttonStyle(.roomy).frame(minHeight: 32)
        }
        .card()
    }
}

private struct HomeSkeleton: View {
    var isLoading: Bool
    var body: some View {
        if isLoading {
            VStack(spacing: 14) {
                ForEach(0..<2, id: \.self) { _ in HomeRow(title: "Placeholder title", detail: "Placeholder detail text", icon: "calendar", tone: .neutral) {} }
            }
            .redacted(reason: .placeholder)
            .card(padding: 0)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Loading")
        } else {
            Text("Could not load this.").font(.subheadline).foregroundStyle(Color.muted).card()
        }
    }
}

/// The number of answers a day, the same on every device.
struct DailyGoalSheet: View {
    @State private var goal = StudyProgressStore.shared.dailyGoal
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            VStack(spacing: 20) {
                HStack(spacing: 24) {
                    step(-5, "minus")
                    VStack(spacing: 0) {
                        Text(verbatim: "\(goal)").font(.system(size: 56, weight: .bold, design: .rounded)).monospacedDigit().contentTransition(.numericText()).foregroundStyle(Color.ink)
                        Text("answers a day").font(.subheadline).foregroundStyle(Color.muted)
                    }
                    .frame(minWidth: 130)
                    step(5, "plus")
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Daily goal")
                .accessibilityValue(Text("\(goal) answers a day"))
                .accessibilityAdjustableAction { change(by: $0 == .increment ? 5 : -5) }
                Slider(value: Binding(get: { Double(min(goal, 100)) }, set: { goal = max(1, Int($0)) }), in: 1...100, step: 1).accessibilityHidden(true)
                AsyncButton("Save") {
                    try await StudyProgressStore.shared.setDailyGoal(goal)
                    dismiss()
                }
                .buttonStyle(.primary)
            }
            .padding(20)
            .frame(maxHeight: .infinity, alignment: .top)
            .navigationTitle("Daily goal")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .sensoryFeedback(.selection, trigger: goal)
        }
        .presentationDetents([.height(330), .medium])
    }
    private func step(_ amount: Int, _ icon: String) -> some View {
        Button { change(by: amount) } label: { Image(systemName: icon).font(.title3.weight(.semibold)).frame(width: 52, height: 52).background(Color.brandSoft, in: .circle) }
            .accessibilityHidden(true)
    }
    private func change(by amount: Int) { withAnimation(.snappy) { goal = min(DailyGoal.range.upperBound, max(1, goal == 1 && amount > 0 ? amount : goal + amount)) } }
}
