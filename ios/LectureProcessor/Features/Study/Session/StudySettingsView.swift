import SwiftUI

/// Mode, order and answer settings, with an overview of how well the pack is known.
struct StudySettingsView: View {
    @Bindable var model: StudySessionModel
    @State private var before = StudySettings()
    @State private var onlyDueBefore = false
    @State private var error: APIError?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form { Group {
                Section("Study mode") {
                    ForEach(StudyMode.allCases) { mode in
                        if mode != .notes || model.hasNotes { modeRow(mode) }
                    }
                }
                if model.cardCount > 0 {
                    mastery
                    order
                }
                // Learn and the planned mix always begin with the front.
                let hasSides = [.flashcards, .write].contains(model.mode)
                if model.planned == nil || hasSides || model.questionCount > 0 { Section {
                    if model.planned == nil {
                        Picker("Items per session", selection: $model.settings.limit) {
                            Text("All").tag(0)
                            ForEach([10, 20, 30, 50], id: \.self) { Text(verbatim: "\($0)").tag($0) }
                        }
                    }
                    if model.canChooseDue, model.cardCount > 0 { Toggle("Only cards that are due", isOn: $model.onlyDue) }
                    if hasSides {
                        Toggle("Show the back first", isOn: $model.settings.swapSides)
                        Toggle("Swap sides at random", isOn: $model.settings.randomSwap)
                    }
                    if model.questionCount > 0 { Toggle("Shuffle questions", isOn: $model.settings.shuffleQuestions) }
                } header: { Text("Cards and questions") } }
                Section {
                    Toggle("Case sensitive", isOn: $model.settings.caseSensitive)
                    Toggle("Ignore articles (a, the, de, het, een)", isOn: $model.settings.ignoreArticles)
                    Toggle("Ignore ; , and /", isOn: $model.settings.ignoreDeterminers)
                    Toggle("Ignore text in brackets", isOn: $model.settings.ignoreBrackets)
                } header: { Text("Typed answers") }
            }.listRowBackground(Color.row) }
            .appBackground()
            .navigationTitle("Study settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { ConfirmButton { dismiss() } } }
            .errorAlert($error)
        }
        .onAppear { before = model.settings; onlyDueBefore = model.onlyDue }
        .onDisappear(perform: apply)
    }

    /// Changes in what is asked start the queue again, changes in grading do not.
    private func apply() {
        model.saveSettings()
        let new = model.settings
        let changesQueue = (new.slots, new.limit, new.swapSides) != (before.slots, before.limit, before.swapSides) || new.isListOrder != before.isListOrder || new.randomSwap != before.randomSwap || new.shuffleQuestions != before.shuffleQuestions || model.onlyDue != onlyDueBefore
        if changesQueue, [.flashcards, .test, .write, .learn].contains(model.mode), !(model.planned != nil && model.mode == .learn) { model.begin(model.mode, fresh: true) }
    }

    private func modeRow(_ mode: StudyMode) -> some View {
        Button {
            guard mode != model.mode else { return dismiss() }
            before = model.settings
            onlyDueBefore = model.onlyDue
            if let planned = model.planned {
                Task {
                    do { try await model.startPlanned(mode, timer: planned.run.timerMode); dismiss() } catch { self.error = .from(error) }
                }
            } else {
                model.begin(mode)
                dismiss()
            }
        } label: {
            HStack(spacing: 12) {
                Image(systemName: mode.icon).foregroundStyle(mode.tone.ink).frame(width: 28)
                Text(verbatim: mode == .learn && model.planned != nil ? loc("Planned mix") : mode.name).foregroundStyle(Color.ink)
                Spacer()
                if mode == model.mode { Image(systemName: "checkmark").foregroundStyle(Color.brand).fontWeight(.semibold) }
            }
            .contentShape(.rect)
        }
        .disabled(!model.isAvailable(mode) || model.isStarting)
        .opacity(model.isAvailable(mode) ? 1 : 0.45)
        .accessibilityAddTraits(mode == model.mode ? .isSelected : [])
    }

    private var order: some View {
        Section {
            Picker("Order", selection: Binding(get: { model.settings.isListOrder ? .list : model.settings.preset.map(OrderChoice.preset) ?? .custom }, set: choose)) {
                Text("As in the list").tag(OrderChoice.list)
                ForEach(ReviewPreset.allCases, id: \.self) { Text(verbatim: $0.name).tag(OrderChoice.preset($0)) }
                if model.settings.preset == nil { Text("Custom").tag(OrderChoice.custom) }
            }
            if !model.settings.isListOrder {
                DisclosureGroup("Adjust the pattern") {
                    ForEach(Array(model.settings.slots.enumerated()), id: \.offset) { index, slot in
                        Picker("Slot \(index + 1)", selection: Binding(get: { slot }, set: { model.settings.slots[index] = $0 })) {
                            ForEach(ReviewSlot.allCases, id: \.self) { Text(verbatim: $0.name).tag($0) }
                        }
                    }
                }
            }
        } header: { Text("Card order") } footer: {
            Text(model.settings.isListOrder ? "The cards come in the order in which they were added to the pack." : "The five slots repeat through the session. Cards that need attention come first. Remaster means a card that was mastered before and is due again or has slipped.")
        }
    }

    private enum OrderChoice: Hashable { case list, preset(ReviewPreset), custom }
    private func choose(_ order: OrderChoice) {
        model.settings.keepsListOrder = order == .list ? true : nil
        if case .preset(let preset) = order { model.settings.slots = preset.slots }
    }

    private var mastery: some View {
        let overview = model.mastery
        return Section("Mastery") {
            VStack(alignment: .leading, spacing: 12) {
                MasteryBar(overview: overview)
                HStack {
                    Text("\(overview.seen) of \(overview.total) cards seen")
                    Spacer()
                    Text("\(overview.due) due today").foregroundStyle(overview.due > 0 ? Tone.warning.ink : .muted)
                }
                .font(.app(.footnote)).foregroundStyle(Color.muted)
                if overview.seen > 0 {
                    FlowLayout {
                        ForEach(ReviewAction.allCases, id: \.self) { action in
                            HStack(spacing: 4) { Text(action.name); Text(verbatim: "\(overview.actions[action] ?? 0)").fontWeight(.bold) }
                                .font(.app(.caption)).foregroundStyle(action.tone.ink).padding(.horizontal, 10).padding(.vertical, 5).background(action.tone.soft, in: .capsule)
                        }
                    }
                }
                if let pace = examPace(overview) { Text(verbatim: pace).font(.app(.footnote)).foregroundStyle(Color.muted) }
            }
            .padding(.vertical, 4)
        }
    }
    private func examPace(_ overview: MasteryOverview) -> String? {
        let ids = Set(model.packs.map(\.id)), today = model.store.today
        // The goal of an exam that has passed can have the same pack.
        guard let goal = PlanStore.shared.activeGoals.first(where: { $0.examDate >= today && !ids.isDisjoint(with: $0.packIDs) }),
              let pace = ExamPace.dailyTarget(unmastered: overview.unmastered, examDate: goal.examDate, today: today) else { return nil }
        return pace.daysLeft == 0 ? loc("\(goal.title) is today. \(StudyText.cards(pace.cards)) not mastered yet.") : loc("\(StudyText.days(pace.daysLeft)) until \(goal.title). Master \(StudyText.cards(pace.cards)) a day to be ready.")
    }
}

/// New, familiar and mastered cards as one bar.
struct MasteryBar: View {
    var overview: MasteryOverview
    var body: some View {
        let parts: [(LocalizedStringKey, Int, Color)] = [("Mastered", overview.mastered, Tone.success.ink), ("Familiar", overview.familiar, .brand), ("New", overview.total - overview.seen, .line)]
        VStack(alignment: .leading, spacing: 8) {
            GeometryReader { area in
                HStack(spacing: 2) {
                    ForEach(Array(parts.enumerated()), id: \.offset) { _, part in
                        if part.1 > 0 { RoundedRectangle(cornerRadius: 3).fill(part.2).frame(width: max(4, area.size.width * Double(part.1) / Double(max(1, overview.total)) - 2)) }
                    }
                }
            }
            .frame(height: 12)
            .accessibilityHidden(true)
            HStack(spacing: 14) {
                ForEach(Array(parts.enumerated()), id: \.offset) { _, part in
                    HStack(spacing: 5) {
                        Circle().fill(part.2).frame(width: 8, height: 8)
                        Text(part.0)
                        Text(verbatim: "\(overview.total > 0 ? Int((Double(part.1) / Double(overview.total) * 100).rounded()) : 0)%").fontWeight(.semibold).monospacedDigit()
                    }
                }
            }
            .font(.app(.caption))
            .foregroundStyle(Color.inkSoft)
        }
        .accessibilityElement(children: .combine)
    }
}
