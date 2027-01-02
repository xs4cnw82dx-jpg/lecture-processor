import SwiftUI

/// The result of a session and what can follow it.
struct StudySummaryView: View {
    var model: StudySessionModel
    var close: () -> Void
    private var store: StudyProgressStore { model.store }
    private var summary: StudySessionModel.Summary { model.summary }

    var body: some View {
        Screen(spacing: 20) {
            VStack(spacing: 14) {
                if summary.answered > 0 { ScoreRing(correct: summary.correct, total: summary.answered) } else {
                    Image(systemName: "checkmark.circle.fill").font(.system(size: 64)).foregroundStyle(Tone.success.ink)
                }
                Text(title).font(.app(.title2).bold()).foregroundStyle(Color.ink).multilineTextAlignment(.center)
                if model.mode == .match, model.planned == nil { matchResult }
            }
            .frame(maxWidth: .infinity)
            .padding(.top, 12)

            if let planned = model.planned { plannedProgress(planned) } else {
                HStack(spacing: 10) {
                    StatTile(title: "Streak", value: StudyText.days(store.currentStreak), icon: "flame.fill", tone: .warning)
                    StatTile(title: "Daily goal", value: "\(min(store.answeredToday, store.dailyGoal)) / \(store.dailyGoal)", icon: "target", tone: .brand)
                }
            }
            ForEach(model.completedSessions, id: \.self) { title in
                Label("This also completes “\(title)” in your plan today.", systemImage: "calendar.badge.checkmark").font(.app(.subheadline)).foregroundStyle(Tone.success.ink)
            }
            if store.hasUnsyncedChanges || model.planned?.status == .onDevice {
                Label("Saved on this device. It syncs when there is a connection.", systemImage: StudyText.deviceIcon).font(.app(.footnote)).foregroundStyle(Color.muted)
            }
            if !summary.missed.isEmpty { missed }
        }
        .safeAreaInset(edge: .bottom) { StudyBottomBar { buttons }.background(Color.canvas) }
        .onAppear { Haptics.play(.success) }
    }

    private var title: LocalizedStringKey {
        if let planned = model.planned { return planned.isFinished ? "Session complete" : planned.run.pending.isEmpty ? "Everything answered" : "Progress saved" }
        switch model.mode {
        case .match: return "All pairs found"
        case .notes: return "Notes read"
        default: return summary.answered == 0 ? "End of the queue" : summary.missed.isEmpty ? "Everything right" : "Session done"
        }
    }

    private var matchResult: some View {
        VStack(spacing: 6) {
            Text(verbatim: StudyText.seconds(model.matchSeconds, digits: 2)).font(.app(.largeTitle).bold().monospacedDigit()).foregroundStyle(Color.ink)
            if let rank = model.bestTimes.firstIndex(of: model.matchSeconds), rank < 3, model.bestTimes.count > 1 || rank == 0 {
                Badge(rank == 0 ? "Best time" : rank == 1 ? "Second best time" : "Third best time", tone: rank == 0 ? .warning : .neutral, icon: "trophy.fill")
            }
            if model.bestTimes.count > 1 {
                Text(verbatim: model.bestTimes.prefix(3).enumerated().map { "\($0.offset + 1). " + StudyText.seconds($0.element, digits: 2) }.joined(separator: "   ")).font(.app(.footnote).monospacedDigit()).foregroundStyle(Color.muted)
            }
        }
    }

    @ViewBuilder private func plannedProgress(_ planned: PlannedSession) -> some View {
        let pending = planned.run.pending
        HStack(spacing: 10) {
            StatTile(title: "Answers", value: "\(planned.run.answers.count) / \(planned.run.targetCount)", icon: "checklist", tone: .success)
            StatTile(title: "Time studied", value: StudyText.minutes(planned.run.activeSeconds / 60), icon: "clock")
        }
        if !planned.isFinished, !pending.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle("Left in this session")
                ForEach([StudyMode.flashcards, .test, .notes]) { mode in
                    let kind: PlannedRun.Kind = mode == .flashcards ? .card : mode == .test ? .question : .notes
                    let items = pending.filter { $0.kind == kind }
                    if let first = items.first, model.isAvailable(mode) {
                        AsyncButton { try await model.startPlanned(mode, timer: planned.run.timerMode) } label: {
                            HStack(spacing: 12) {
                                IconTile(icon: mode.icon, tone: mode.tone)
                                Text(verbatim: kind == .card ? StudyText.cards(items.count) : kind == .question ? StudyText.questions(items.count) : loc("\(max(1, (first.seconds - planned.run.notesSeconds) / 60)) min notes")).font(.app(.headline)).foregroundStyle(Color.ink)
                                Spacer()
                                RowChevron()
                            }
                            .card(padding: 12)
                        }
                        .buttonStyle(.plain)
                    }
                }
                if !planned.run.canFinish {
                    Text("You can finish when everything is answered or the planned time is over. Your progress is kept until then.").font(.app(.footnote)).foregroundStyle(Color.muted)
                }
            }
        }
    }

    private var missed: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle("To repeat")
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(summary.missed.enumerated()), id: \.element) { index, id in
                    if index > 0 { Divider() }
                    if let card = model.card(id) { missedRow(card.front, card.back, nil) } else if let question = model.question(id) {
                        missedRow(question.text, question.answer, question.explanation)
                    }
                }
            }
            .card(padding: 14)
        }
    }
    private func missedRow(_ front: String, _ back: String, _ explanation: String?) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(Markdown.card(front)).font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink)
            Text(Markdown.card(back)).font(.app(.subheadline)).foregroundStyle(Tone.success.ink)
            if let explanation, !explanation.isEmpty { Text(Markdown.card(explanation)).font(.app(.footnote)).foregroundStyle(Color.muted) }
        }
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var buttons: some View {
        if let planned = model.planned {
            if planned.isFinished { Button("Done", action: close).buttonStyle(.primary).key(.return, loc("Return")) } else {
                if planned.run.canFinish { AsyncButton(planned.isFinishing ? "Saving…" : "Finish session") { try await model.finishPlanned() }.buttonStyle(.primary).key(.return, loc("Return")) }
                Button("Continue later", action: close).buttonStyle(.secondary)
            }
        } else {
            // Return does what the blue button does.
            let left = model.itemsLeft, next = min(left, model.batch)
            if next > 0 { Button { model.begin(model.mode, fresh: true, goesOn: true) } label: { Text("Next \(next) · \(left) left") }.buttonStyle(.primary).key(.return, loc("Return")) }
            if !summary.missed.isEmpty {
                let missed = Button("Repeat \(model.missedToRepeat.ids.count) missed") { model.repeatMissed() }
                if next > 0 { missed.buttonStyle(.secondary) } else { missed.buttonStyle(.primary).key(.return, loc("Return")) }
            }
            HStack(spacing: 10) {
                if model.mode != .notes, !model.isDueReview, next == 0 { Button("Study again") { model.begin(model.mode, fresh: true) }.buttonStyle(.secondary) }
                if summary.missed.isEmpty, next == 0 { Button("Done", action: close).buttonStyle(.primary).key(.return, loc("Return")) } else { Button("Done", action: close).buttonStyle(.secondary) }
            }
        }
    }
}

struct ScoreRing: View {
    var correct: Int
    var total: Int
    var size: CGFloat = 132
    @State private var shown = 0.0
    var body: some View {
        let share = total > 0 ? Double(correct) / Double(total) : 0
        ZStack {
            Circle().stroke(Color.surfaceSoft, lineWidth: 12)
            Circle().trim(from: 0, to: shown).stroke(Tone.success.ink, style: StrokeStyle(lineWidth: 12, lineCap: .round)).rotationEffect(.degrees(-90))
            VStack(spacing: 0) {
                Text(verbatim: "\(Int((share * 100).rounded()))%").font(.app(.title).bold().monospacedDigit()).foregroundStyle(Color.ink)
                Text("\(correct) of \(total)").font(.app(.footnote)).foregroundStyle(Color.muted)
            }
        }
        .frame(width: size, height: size)
        .onAppear { withAnimation(.smooth(duration: 0.8)) { shown = share } }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("\(correct) of \(total) correct"))
    }
}
