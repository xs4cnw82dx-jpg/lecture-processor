import SwiftUI

/// Makes or changes a goal in four steps. Nothing is saved before the schedule is accepted.
struct PlanGoalView: View {
    var goalID: String?
    var packIDs: [String] = []
    @State private var model = PlanGoalModel()
    @State private var confirmsClose = false
    /// Saved, deleted or thrown away: nothing to keep for later.
    @State private var isDone = false
    @State private var confirmsDelete = false
    @State private var error: APIError?
    @Environment(Router.self) private var router
    @Environment(\.dismiss) private var dismiss
    private var store: PlanStore { .shared }

    var body: some View {
        Group {
            if model.isReady { steps } else {
                LoadState<Void, EmptyView>(value: nil, error: store.error, retry: { await prepare() }) { _ in EmptyView() }.frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(Color.canvas)
        .navigationTitle(goalID == nil ? "New study goal" : "Study goal")
        .navigationBarTitleDisplayMode(.inline)
        .hidesTabBar()
        .navigationBarBackButtonHidden(model.step != .packs || model.hasChanges)
        .toolbar { toolbar }
        .task { await prepare() }
        .alert("Discard your changes?", isPresented: $confirmsClose) {
            Button("Discard", role: .destructive) { isDone = true; dismiss() }
            Button("Cancel", role: .cancel) {}
        } message: { Text("This schedule is not saved yet.") }
        .planGoalDeletion(model.goal, isPresented: $confirmsDelete, error: $error) { isDone = true; dismiss() }
        .onDisappear { if !isDone { model.keep(goalID) } }
    }

    private func prepare() async {
        if !model.isReady, packIDs.isEmpty, let earlier = PlanGoalModel.resume(goalID) { model = earlier; return }
        // The short answer has only the packs of the plan, and a pack that was just made is in neither.
        if !store.hasAllPacks || packIDs.contains(where: { store.pack($0) == nil }) || LibraryStore.shared.packs.contains(where: { $0.kind != .voiceNote && store.pack($0.id) == nil }) { await store.load() }
        model.prepare(goalID: goalID, packIDs: packIDs)
        #if DEBUG
        // Lets a screenshot start at a later step: -LPGoalStep 1, 2 or 3.
        if AppConfig.usesPreviewServer, model.step == .packs {
            let step = UserDefaults.standard.integer(forKey: "LPGoalStep")
            if step > 0, model.packIDs.isEmpty { model.packIDs = store.packs.prefix(2).map(\.id); model.title = "Anatomy final"; model.preset = .custom }
            for _ in 0..<step { try? await model.next() }
        }
        #endif
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        if model.step != .packs {
            ToolbarItem(placement: .topBarLeading) { Button("Previous step", systemImage: "chevron.left") { withAnimation(.snappy) { model.back() } }.tint(.ink) }
        } else if model.hasChanges {
            ToolbarItem(placement: .topBarLeading) { CloseButton { confirmsClose = true } }
        }
        if model.goal != nil {
            ToolbarItem(placement: .topBarTrailing) { Button("Delete goal", systemImage: "trash", role: .destructive) { confirmsDelete = true }.tint(.ink) }
        } else if model.step != .packs {
            ToolbarItem(placement: .topBarTrailing) { CloseButton { confirmsClose = true } }
        }
    }

    private var steps: some View {
        VStack(spacing: 0) {
            HStack(spacing: 6) {
                ForEach(PlanGoalModel.Step.allCases, id: \.self) { step in
                    Capsule().fill(step.rawValue <= model.step.rawValue ? Color.brand : .line).frame(height: 4)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
            .accessibilityElement()
            .accessibilityLabel(Text("Step \(model.step.rawValue + 1) of 4"))
            Group {
                switch model.step {
                case .packs: PlanPacksStep(model: model)
                case .goal: PlanDeadlineStep(model: model)
                case .times: PlanTimesStep(model: model)
                case .preview: PlanPreviewStep(model: model)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .safeAreaInset(edge: .bottom) { if !store.packs.isEmpty { bottom } }
        .animation(.snappy, value: model.message)
    }

    private var bottom: some View {
        StudyBottomBar {
            if let message = model.message {
                Banner(verbatim: message, tone: .danger, icon: "exclamationmark.circle.fill")
            }
            switch model.step {
            case .packs, .goal: AsyncButton("Continue") { try await model.next() }.buttonStyle(.primary)
            case .times: AsyncButton("Make a schedule") { try await model.next() }.buttonStyle(.primary)
            case .preview:
                if model.needsNewPreview { AsyncButton("Make a new schedule") { try await model.refreshPreview() }.buttonStyle(.primary) } else if model.proposal?.canApply == true {
                    AsyncButton(model.goal == nil ? "Accept this plan" : "Save this plan") {
                        guard try await model.accept() else { return }
                        Toasts.shared.show(model.goal == nil ? loc("Your study plan is ready") : loc("Goal and schedule updated"))
                        isDone = true
                        // It may have been opened from another tab.
                        router.pop()
                        router.show(.study, .plan)
                    }
                    .buttonStyle(.primary)
                } else {
                    Button("Change study times") { withAnimation(.snappy) { model.go(to: .times) } }.buttonStyle(.primary)
                }
            }
        }
        .background(Color.canvas)
    }
}

// MARK: Packs

private struct PlanPacksStep: View {
    enum Filter: CaseIterable { case all, cards, questions, notes }
    @Bindable var model: PlanGoalModel
    @State private var search = ""
    @State private var filter = Filter.all
    @Environment(Router.self) private var router
    private var store: PlanStore { .shared }

    private var packs: [PlanPack] {
        store.packs.filter { pack in
            switch filter {
            case .all: true
            case .cards: pack.cards > 0
            case .questions: pack.questions > 0
            case .notes: pack.cards == 0 && pack.questions == 0
            }
        }
        .filter { $0.searchText.hasWords(of: search) }
    }

    var body: some View {
        if store.packs.isEmpty {
            EmptyState("No study packs yet", message: "Make a pack with notes, flashcards or questions first.", icon: "books.vertical") {
                Button("Upload a lecture") { router.show(.study, .create(.lectureNotes)) }.buttonStyle(.primaryCompact)
            }
        } else {
            List {
                Section {
                    ForEach(packs) { row($0) }
                    if packs.isEmpty { Text("No packs match this search.").foregroundStyle(Color.muted) }
                } header: {
                    VStack(alignment: .leading, spacing: 12) {
                        Text("What do you need to study?").font(.app(.title2).bold()).foregroundStyle(Color.ink)
                        Picker("Filter", selection: $filter) {
                            Text("All").tag(Filter.all)
                            Text("Cards").tag(Filter.cards)
                            Text("Questions").tag(Filter.questions)
                            Text("Notes").tag(Filter.notes)
                        }
                        .pickerStyle(.segmented).labelsHidden()
                        Text("\(model.packIDs.count) selected").font(.app(.footnote).weight(.medium)).foregroundStyle(Color.muted)
                    }
                    .textCase(nil)
                    .padding(.vertical, 6)
                    .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 4))
                } footer: { if store.hasPersonalPace { Text("The schedule uses your own recent study pace.") } }
            }
            .appBackground()
            .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search your study packs")
        }
    }

    private func row(_ pack: PlanPack) -> some View {
        let isSelected = model.packIDs.contains(pack.id)
        return Button {
            if isSelected { model.packIDs.removeAll { $0 == pack.id } } else { model.packIDs.append(pack.id) }
        } label: {
            HStack(spacing: 12) {
                Image(systemName: isSelected ? "checkmark.circle.fill" : "circle").font(.app(.title2)).foregroundStyle(isSelected ? Color.brand : .line)
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: pack.title).font(.app(.body).weight(.medium)).foregroundStyle(Color.ink)
                    Text(verbatim: [StudyText.material(cards: pack.cards, questions: pack.questions), pack.folder].filter { !$0.isEmpty }.joined(separator: " · ")).font(.app(.footnote)).foregroundStyle(Color.muted)
                }
                Spacer(minLength: 0)
                if pack.isInPlan { Badge("In plan", tone: .success) }
            }
            .contentShape(.rect)
        }
        .listRowBackground(Color.row)
        .sensoryFeedback(.selection, trigger: isSelected)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

// MARK: Deadline

private struct PlanDeadlineStep: View {
    @Bindable var model: PlanGoalModel
    @FocusState private var isTyping: Bool
    var body: some View {
        Screen(spacing: 18) {
            Text("Name the goal and choose the deadline").font(.app(.title2).bold()).foregroundStyle(Color.ink)
            VStack(alignment: .leading, spacing: 8) {
                Text("Goal name").font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.inkSoft)
                TextField("Anatomy final", text: $model.title)
                    .focused($isTyping).submitLabel(.done)
                    .padding(14).background(Color.surface, in: .rect(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(isTyping ? Color.brand : .line))
                    .onChange(of: model.title) { if model.title.count > 120 { model.title = String(model.title.prefix(120)) } }
            }
            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Text("Exam or deadline").font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.inkSoft)
                    Spacer()
                    Text(verbatim: PlanText.countdown(model.examDate, today: PlanStore.shared.today)).font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.brand)
                }
                DatePicker("Exam or deadline", selection: Binding(get: { Format.day(model.examDate) ?? .now }, set: { model.examDate = Format.dayKey($0) }),
                           in: (Format.day(model.firstDay) ?? .now)...(Format.day(model.lastDay) ?? .distantFuture), displayedComponents: .date)
                    .datePickerStyle(.graphical)
                    .labelsHidden()
            }
            .card(padding: 14)
        }
        .onAppear { if model.title.isEmpty { isTyping = true } }
    }
}

// MARK: Times

private struct PlanTimesStep: View {
    @Bindable var model: PlanGoalModel
    private let lengths = [30, 45, 60, 90]

    var body: some View {
        Screen(spacing: 18) {
            VStack(alignment: .leading, spacing: 6) {
                Text("When can you study?").font(.app(.title2).bold()).foregroundStyle(Color.ink)
                Text("Study every day, or give the times that are free and let the work decide.").font(.app(.subheadline)).foregroundStyle(Color.muted)
            }
            VStack(spacing: 10) {
                option(.balanced, "Balanced week", loc("Mon and Wed 17:00–19:00, Sat 10:00–12:00"), "calendar")
                option(.evenings, "Weekdays", loc("Monday to Friday, \(model.timeRange)"), "briefcase")
                option(.daily, "A little every day", loc("Every day, \(model.timeRange)"), "sun.max")
                option(.custom, "Choose exact times", loc("Set each day yourself"), "slider.horizontal.3")
            }
            VStack(spacing: 0) {
                if model.preset == .daily || model.preset == .evenings {
                    DatePicker("Start time", selection: time($model.startTime), displayedComponents: .hourAndMinute).frame(minHeight: 48)
                    Divider()
                }
                HStack {
                    Text("Session length")
                    Spacer()
                    Picker("Session length", selection: $model.sessionMinutes) {
                        ForEach(Array(Set(lengths + [model.sessionMinutes])).sorted(), id: \.self) { Text(verbatim: StudyText.minutes($0)).tag($0) }
                    }
                    .labelsHidden()
                }
                .frame(minHeight: 48)
            }
            .card(padding: 14)
            if model.preset == .custom { days }
            Text("Times are in \(model.zoneName).").font(.app(.footnote)).foregroundStyle(Color.muted)
        }
        .animation(.snappy, value: model.preset)
    }

    private func time(_ value: Binding<String>) -> Binding<Date> { Binding(get: { PlanText.date(time: value.wrappedValue) }, set: { value.wrappedValue = PlanText.time($0) }) }

    private func option(_ preset: PlanGoalModel.Preset, _ title: LocalizedStringKey, _ detail: String, _ icon: String) -> some View {
        let isSelected = model.preset == preset
        return Button { model.preset = preset } label: {
            HStack(spacing: 12) {
                IconTile(icon: icon)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.app(.headline)).foregroundStyle(Color.ink)
                    Text(verbatim: detail).font(.app(.footnote)).foregroundStyle(Color.muted).multilineTextAlignment(.leading)
                }
                Spacer(minLength: 0)
                Image(systemName: isSelected ? "checkmark.circle.fill" : "circle").font(.app(.title3)).foregroundStyle(isSelected ? Color.brand : .line)
            }
            .padding(12)
            .background(isSelected ? Color.brandSoft : .surface, in: .rect(cornerRadius: Metrics.radius))
            .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(isSelected ? Color.brand : .line, lineWidth: isSelected ? 1.5 : 1))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    private var days: some View {
        VStack(spacing: 0) {
            ForEach($model.days) { $day in
                if day.weekday > 0 { Divider() }
                VStack(spacing: 4) {
                    Toggle(isOn: $day.isOn) { Text(verbatim: name(day.weekday)).font(.app(.body).weight(.medium)) }.frame(minHeight: 48)
                    if day.isOn {
                        HStack {
                            DatePicker("Start", selection: time($day.start), displayedComponents: .hourAndMinute).labelsHidden()
                            Text("to").foregroundStyle(Color.muted)
                            DatePicker("End", selection: time($day.end), displayedComponents: .hourAndMinute).labelsHidden()
                            Spacer()
                        }
                        .padding(.bottom, 10)
                    }
                }
            }
        }
        .card(padding: 14)
        .animation(.snappy, value: model.days.map(\.isOn))
    }
    /// 4 January 2027 is a Monday.
    private func name(_ weekday: Int) -> String { StudyDay.label(StudyDay.adding(weekday, to: "2027-01-04"), .dateTime.weekday(.wide)) }
}

// MARK: Preview

private struct PlanPreviewStep: View {
    var model: PlanGoalModel
    var body: some View {
        if let proposal = model.proposal {
            let sessions = (proposal.sessions.map { ($0, false) } + proposal.keptSessions.map { ($0, true) }).sorted { $0.0.sortKey < $1.0.sortKey }
            Screen(spacing: 18) {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Look before you save").font(.app(.title2).bold()).foregroundStyle(Color.ink)
                    if model.goal != nil { Text("Completed work, learning progress and sessions in progress stay as they are.").font(.app(.subheadline)).foregroundStyle(Color.muted) }
                }
                HStack(spacing: 10) {
                    StatTile(title: "Study sessions", value: "\(sessions.count)", icon: "calendar")
                    StatTile(title: "Study days", value: "\(Set(sessions.map(\.0.date)).count)", icon: "sun.max", tone: .warning)
                    if proposal.isPersonalPace { StatTile(title: "At your pace", value: StudyText.minutes(proposal.requiredMinutes), icon: "speedometer", tone: .success) }
                }
                notices(proposal)
                if sessions.isEmpty {
                    Banner("No sessions fit. Add study times, choose a later deadline or select packs with remaining work.", tone: .warning, icon: "calendar.badge.exclamationmark")
                } else {
                    VStack(spacing: 0) {
                        ForEach(Array(sessions.enumerated()), id: \.element.0.id) { index, item in
                            if index > 0 { Divider() }
                            row(item.0, isKept: item.1)
                        }
                    }
                    .card(padding: 14)
                }
            }
        }
    }

    @ViewBuilder private func notices(_ proposal: PlanProposal) -> some View {
        if !proposal.conflicts.isEmpty {
            let list = proposal.conflicts.prefix(3).map { "\(StudyDay.label($0.date)) \($0.time)" }.joined(separator: ", ")
            Banner("These times overlap with other sessions: \(list). Choose another start time or change the other sessions.", tone: .danger, icon: "exclamationmark.triangle.fill")
        }
        if proposal.shortageMinutes > 0 {
            Banner("You are \(StudyText.minutes(proposal.shortageMinutes)) short. The plan stays within your study times.", tone: .warning, icon: "hourglass") {
                FlowLayout(spacing: 16) {
                    Button("Add study times") { model.go(to: .times) }
                    Button("Fewer packs") { model.go(to: .packs) }
                    Button("Later deadline") { model.go(to: .goal) }
                }
            }
        }
        if proposal.isDaily { Label("Every session has the same length. Revision fills the time after the first round.", systemImage: "arrow.triangle.2.circlepath").font(.app(.footnote)).foregroundStyle(Color.muted) }
        if proposal.excludedDays > 0 { Label("\(StudyText.days(proposal.excludedDays)) that you removed stay free.", systemImage: "calendar.badge.minus").font(.app(.footnote)).foregroundStyle(Color.muted) }
    }

    private func row(_ session: PlanSession, isKept: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: StudyDay.label(session.date, .dateTime.weekday(.abbreviated).day().month(.abbreviated))).font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink)
                Text(verbatim: session.time).font(.app(.footnote).monospacedDigit()).foregroundStyle(Color.muted)
            }
            .frame(width: 96, alignment: .leading)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: session.title).font(.app(.subheadline)).foregroundStyle(Color.ink)
                Text(verbatim: [StudyText.minutes(session.duration), isKept ? loc("Stays as planned") : session.intent == "mixed" ? loc("With revision") : session.intent == "review" ? loc("Revision") : StudyText.work(session)].joined(separator: " · "))
                    .font(.app(.footnote)).foregroundStyle(Color.muted)
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 10)
        .accessibilityElement(children: .combine)
    }
}
