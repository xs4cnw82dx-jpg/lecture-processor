import SwiftUI

/// Everything for studying: what to do now, your packs, making new ones, and the study plan.
struct StudyHubView: View {
    @State private var model = HomeModel.shared
    @State private var showsGoal = false
    @Environment(Router.self) private var router
    @Environment(JobCenter.self) private var jobs
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Screen(spacing: 24, maxWidth: Platform.isMac ? Metrics.wideWidth : Metrics.readableWidth) {
            if let error = model.error {
                Banner(verbatim: error.isOffline ? loc("You are offline. This is your last saved overview.") : error.message, tone: .warning, icon: error.isOffline ? "wifi.slash" : "exclamationmark.triangle.fill") {
                    AsyncButton("Try again") { await model.load() }.buttonStyle(.roomy).frame(minHeight: 32)
                }
            }
            StudyPackImportCard()
            if Platform.isMac {
                Columns {
                    Group { StudyTodayCard(model: model); packs }.column()
                    Group { if !jobs.jobs.isEmpty { HomeJobs() }; stats; planLink }.column()
                }
            } else {
                if !jobs.jobs.isEmpty { HomeJobs() }
                StudyTodayCard(model: model)
                stats
                planLink
                packs
            }
        }
        .navigationTitle("Study")
        .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("New study material", systemImage: "plus") { router.open(.createHub) }.tint(.ink) } }
        .reloads { await model.load() }
        .task(id: jobs.finishedCount) { await model.open(finished: jobs.finishedCount) }
        .onReturn { await model.returned() }
        .sheet(isPresented: $showsGoal) { DailyGoalSheet() }
    }

    private var planLink: some View {
        link("Study plan", PlanStore.shared.outline ?? loc("Divides your cards over the time until your exam"), "calendar", .success) { router.open(.plan) }.card(padding: 0)
    }

    private func link(_ title: LocalizedStringKey, _ detail: String, _ icon: String, _ tone: Tone, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                IconTile(icon: icon, tone: tone)
                VStack(alignment: .leading, spacing: 2) { Text(title).font(.app(.body).weight(.medium)).foregroundStyle(Color.ink); Text(verbatim: detail).font(.app(.footnote)).foregroundStyle(Color.muted).lineLimit(1) }
                Spacer(minLength: 0)
                RowChevron()
            }
            .padding(14).contentShape(.rect).lightsUp(Metrics.radius)
        }
        .buttonStyle(.plain)
    }

    private var stats: some View {
        let due = model.due, count = due?.reduce(0) { $0 + $1.count } ?? 0
        // Three next to each other leave no room for words in large text.
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 10)) : AnyLayout(HStackLayout(alignment: .top, spacing: 10))
        return layout {
            Button { router.open(.progress) } label: { HomeStat(title: "Streak", value: "\(model.streak)", unit: model.streak == 1 ? "day" : "days", icon: "flame.fill", tone: .warning) }
            let review = HomeStat(title: "To review", value: due == nil ? "–" : "\(count)", unit: count == 1 ? "card" : "cards", icon: "tray.full.fill", tone: .violet)
            if count > 0 { Button { router.open(.study(model.dueReview)) } label: { review } } else { review }
            Button { showsGoal = true } label: {
                HomeStat(title: "Daily goal", value: "\(min(model.answeredToday, model.dailyGoal))", unit: "of \(model.dailyGoal)", icon: "target", tone: .success,
                         progress: Double(model.answeredToday) / Double(max(1, model.dailyGoal)))
            }
            .accessibilityHint("Changes your daily goal")
        }
        .fixedSize(horizontal: false, vertical: true)
        .buttonStyle(.plain)
    }

    @ViewBuilder private var packs: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle("Your packs") { Button("All packs and folders") { router.open(.library) }.buttonStyle(.roomy) }
            if let packs = model.packs {
                if packs.isEmpty {
                    HomeHint(text: "Study packs that you make from lectures, slides or your own notes appear here.", action: "New study material") { router.open(.createHub) }
                } else {
                    VStack(spacing: 0) {
                        ForEach(Array(packs.prefix(Platform.isMac ? 8 : 5).enumerated()), id: \.element.id) { index, pack in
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

/// Everything for today with one button for the first of it. The plan page and Today show the same work.
private struct StudyTodayCard: View {
    var model: HomeModel
    @Environment(Router.self) private var router

    var body: some View {
        let today = model.today, plan = PlanStore.shared
        if let today, !today.left.isEmpty { work(today) } else if let next = plan.upcoming, !next.packID.isEmpty {
            hero(today?.items.isEmpty == false || model.answeredToday > 0 ? loc("Done for today") : loc("Nothing planned today"), next.title,
                 "\(PlanText.day(next.date, today: plan.today)) \(next.time) · \(StudyText.work(next))", next.hasRun ? "Continue session" : "Start it now", isQuiet: true) { PlanStore.start(next, router) }
        } else if let pack = model.planPack {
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

    private func work(_ today: StudyToday) -> some View {
        let first = today.items.first { !$0.isDone && !$0.session.packID.isEmpty }
        return VStack(alignment: .leading, spacing: 0) {
            StudyWorkTitle(work: today.left).padding([.horizontal, .top], 18).padding(.bottom, 10)
            StudyTodayRows(today: today)
            Group {
                if let first {
                    Button { PlanStore.start(first.session, router) } label: { Label(first.session.hasRun ? "Continue session" : "Start session", systemImage: "play.fill") }
                // Otherwise only a task of your own is left, and that has nothing to open here.
                } else if !today.reviews.isEmpty {
                    Button { router.open(.study(model.otherReview)) } label: { Label("Start reviewing", systemImage: "play.fill") }
                }
            }
            .buttonStyle(.primary)
            .padding(18)
        }
        .card(padding: 0)
    }

    private func hero(_ moment: String, _ title: String, _ detail: String, _ button: LocalizedStringKey, isQuiet: Bool = false, action: @escaping () -> Void) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 5) {
                Text(verbatim: moment).font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.brand)
                Text(verbatim: title).font(.app(.title2).bold()).foregroundStyle(Color.ink).lineLimit(3)
                Text(verbatim: detail).font(.app(.subheadline)).foregroundStyle(Color.muted)
            }
            Group { if isQuiet { Button(button, action: action).buttonStyle(.secondary) } else { Button(action: action) { Label(button, systemImage: "play.fill") }.buttonStyle(.primary) } }
        }
        .card(padding: 18)
    }
}

/// "46 cards" with what of it is a review and what is new.
struct StudyWorkTitle: View {
    var work: StudyWork
    var day: LocalizedStringKey? = "Today"
    var body: some View {
        let split = StudyText.split(work), isOneKind = [work.reviews, work.new, work.extra, work.questions, work.notesMinutes + work.openMinutes].count { $0 > 0 } == 1
        VStack(alignment: .leading, spacing: 5) {
            if let day { Text(day).font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.brand) }
            Text(verbatim: isOneKind ? (work.reviews > 0 ? (work.reviews == 1 ? loc("1 card to review") : loc("\(work.reviews) cards to review")) : split) : StudyText.amount(work)).font(.app(.title2).bold()).foregroundStyle(Color.ink)
            if !isOneKind { Text(verbatim: split).font(.app(.subheadline)).foregroundStyle(Color.muted) }
        }
        .accessibilityElement(children: .combine)
    }
}

/// The sessions of today and the reviews beside them. Together they are the number above them. What is finished takes one line.
struct StudyTodayRows: View {
    var today: StudyToday
    @Environment(Router.self) private var router

    var body: some View {
        let left = today.items.filter { !$0.isDone }, done = today.items.count - left.count
        VStack(spacing: 0) {
            ForEach(left) { item in
                Button { if item.session.packID.isEmpty { router.open(.plan) } else { PlanStore.start(item.session, router) } } label: {
                    HomeRow(title: item.session.title, detail: "\(item.session.time) · \(StudyText.work(item.session))", icon: "calendar", tone: .brand) {}
                }
                if item.id != left.last?.id || !today.reviews.isEmpty { Divider().padding(.leading, 66) }
            }
            StudyReviewRows(reviews: today.reviews)
            if done > 0 {
                Label { Text("\(StudyText.sessions(done)) done").foregroundStyle(Color.muted) } icon: { Image(systemName: "checkmark.circle.fill").foregroundStyle(Tone.success.ink) }
                    .font(.app(.subheadline))
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 18).padding(.top, 10)
            }
        }
        .buttonStyle(.plain)
    }
}

/// Packs with due cards that no session of today takes.
struct StudyReviewRows: View {
    var reviews: [DuePack]
    @State private var showsAll = false
    @Environment(Router.self) private var router

    var body: some View {
        let limit = showsAll || reviews.count <= 4 ? reviews.count : 3
        VStack(spacing: 0) {
            ForEach(reviews.prefix(limit)) { pack in
                Button { router.open(.study(StudyRequest(packIDs: [pack.id], mode: .flashcards, dueOnly: true))) } label: {
                    HomeRow(title: pack.title, detail: pack.taken > 0 ? loc("\(pack.count + pack.taken) to review, \(pack.taken) of them in your session") : loc("\(pack.count) to review"), icon: "rectangle.on.rectangle.angled", tone: .violet) {}
                }
                if pack.id != reviews.last?.id { Divider().padding(.leading, 66) }
            }
            if limit < reviews.count {
                Button { withAnimation(.snappy) { showsAll = true } } label: {
                    Text(reviews.count - limit == 1 ? "Show 1 more pack" : "Show \(reviews.count - limit) more packs").font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.brand).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).padding(.leading, 66).contentShape(.rect)
                }
            }
        }
        .buttonStyle(.plain)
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
                                    Text(verbatim: job.title.isEmpty ? loc("Untitled") : job.title).font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink).lineLimit(1)
                                    Text(verbatim: detail(job)).font(.app(.footnote)).foregroundStyle(Color.muted).lineLimit(2)
                                }
                                Spacer(minLength: 0)
                            }
                            .padding(.vertical, 12)
                            .contentShape(.rect)
                        }
                        if !job.isActive {
                            Button { withAnimation { jobs.dismiss(job.id) } } label: {
                                Label("Dismiss", systemImage: "xmark").labelStyle(.iconOnly).font(.app(.footnote).weight(.bold)).foregroundStyle(Color.muted).frame(width: 44, height: 44).contentShape(.rect)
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
            Image(systemName: icon).font(.app(.subheadline).weight(.semibold)).foregroundStyle(tone.ink).frame(height: 20)
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Text(verbatim: value).font(.app(.title2).bold().monospacedDigit()).foregroundStyle(Color.ink).contentTransition(.numericText())
                Text(unit).font(.app(.caption)).foregroundStyle(Color.muted)
            }
            .lineLimit(1)
            .minimumScaleFactor(0.6)
            Text(title).font(.app(.caption)).foregroundStyle(Color.muted).lineLimit(1).minimumScaleFactor(0.8)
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
            IconTile(icon: icon, tone: tone, size: Platform.isMac ? 34 : 40)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: title).font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink).lineLimit(2).multilineTextAlignment(.leading)
                if !detail.isEmpty { Text(verbatim: detail).font(.app(.footnote)).foregroundStyle(Color.muted).lineLimit(1) }
            }
            Spacer(minLength: 0)
            trailing()
            RowChevron()
        }
        .padding(.horizontal, 14)
        .padding(.vertical, Platform.isMac ? 8 : 11)
        .contentShape(.rect)
        .lightsUp()
    }
}

private struct HomeHint: View {
    var text: LocalizedStringKey
    var action: LocalizedStringKey
    var perform: () -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(text).font(.app(.subheadline)).foregroundStyle(Color.muted)
            Button(action, action: perform).font(.app(.subheadline).weight(.semibold)).buttonStyle(.roomy).frame(minHeight: 32)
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
            Text("Could not load this.").font(.app(.subheadline)).foregroundStyle(Color.muted).card()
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
                        Text("answers a day").font(.app(.subheadline)).foregroundStyle(Color.muted)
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
            .toolbar { ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { dismiss() } } }
            .sensoryFeedback(.selection, trigger: goal)
        }
        .presentationDetents([.height(330), .medium])
    }
    private func step(_ amount: Int, _ icon: String) -> some View {
        Button { change(by: amount) } label: { Image(systemName: icon).font(.app(.title3).weight(.semibold)).frame(width: 52, height: 52).background(Color.brandSoft, in: .circle) }
            .accessibilityHidden(true)
    }
    private func change(by amount: Int) { withAnimation(.snappy) { goal = min(DailyGoal.range.upperBound, max(1, goal == 1 && amount > 0 ? amount : goal + amount)) } }
}
