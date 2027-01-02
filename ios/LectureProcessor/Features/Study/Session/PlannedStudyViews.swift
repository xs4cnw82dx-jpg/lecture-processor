import SwiftUI

/// What a planned session contains, with the choice of mode and timer.
struct PlannedIntroView: View {
    var model: StudySessionModel
    var planned: PlannedSession
    @State private var mode = StudyMode.learn
    @State private var timer = StudyTimerMode.countdown

    var body: some View {
        Screen {
            VStack(alignment: .leading, spacing: 8) {
                Text(verbatim: planned.session.title).font(.app(.title2).bold()).foregroundStyle(Color.ink)
                Text(verbatim: "\(StudyDay.label(planned.session.date, .dateTime.weekday(.wide).day().month())) · \(planned.session.time) · \(StudyText.minutes(planned.session.duration))")
                    .font(.app(.subheadline)).foregroundStyle(Color.muted)
            }
            HStack(spacing: 10) {
                let pending = planned.run.pending
                StatTile(title: "Cards left", value: "\(pending.count { $0.kind == .card })", icon: "rectangle.on.rectangle.angled")
                StatTile(title: "Questions left", value: "\(pending.count { $0.kind == .question })", icon: "checklist")
                StatTile(title: "Minutes done", value: "\(planned.run.activeSeconds / 60)", icon: "clock")
            }
            if planned.status == .onDevice {
                Banner("You are offline. Your answers are saved on this device and sent later.", tone: .warning, icon: "wifi.slash")
            }
            SectionTitle("Study mode")
            VStack(spacing: 10) {
                ForEach([StudyMode.learn, .flashcards, .test, .write, .match, .notes]) { option in
                    if option != .notes || model.hasNotes {
                        StudyChoiceRow(icon: option.icon, tone: option.tone, title: Text(verbatim: option == .learn ? loc("Planned mix") : option.name),
                                       detail: Text(verbatim: option == .learn ? loc("Everything in the planned order") : option.summary),
                                       isSelected: mode == option, isAvailable: model.isAvailable(option)) { mode = option }
                    }
                }
            }
            SectionTitle("Timer")
            Picker("Timer", selection: $timer) {
                Text("Countdown").tag(StudyTimerMode.countdown)
                Text("Pomodoro").tag(StudyTimerMode.pomodoro)
            }
            .pickerStyle(.segmented).labelsHidden()
            .disabled(planned.run.slotSeconds > 0)
            Text(planned.run.slotSeconds > 0 ? "The timer type stays the same during a session." : timer == .pomodoro ? "25 minutes of focus, then a break of 5 minutes." : "Counts down the planned time. It pauses when you leave the app.")
                .font(.app(.footnote)).foregroundStyle(Color.muted)
        }
        .safeAreaInset(edge: .bottom) {
            StudyBottomBar {
                AsyncButton(planned.isStarted ? "Continue session" : "Start session") { try await model.startPlanned(mode, timer: timer) }.buttonStyle(.primary).key(.return, loc("Return"))
            }
            .background(Color.canvas)
        }
        .onAppear {
            mode = model.isAvailable(model.mode) ? model.mode : .learn
            timer = planned.run.timerMode
        }
    }
}

/// Timer, targets and save state during a planned session.
struct PlannedBar: View {
    var planned: PlannedSession
    var onReload: () async -> Void
    var onFinish: () async throws -> Void

    var body: some View {
        VStack(spacing: 8) {
            HStack(spacing: 12) {
                Button(planned.isRunning ? "Pause" : "Continue", systemImage: planned.isRunning ? "pause.fill" : "play.fill") { planned.isRunning ? planned.pause() : planned.resume() }
                    .labelStyle(.iconOnly).buttonStyle(StudyIconButtonStyle()).disabled(planned.isFinished || planned.isConflict)
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: StudyText.clock(planned.run.phaseSeconds)).font(.app(.headline).monospacedDigit()).foregroundStyle(Color.ink).contentTransition(.numericText(countsDown: true))
                    Text(phase).font(.app(.caption)).foregroundStyle(Color.muted)
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 1) {
                    Text("\(planned.run.answers.count) of \(planned.run.targetCount) answers").font(.app(.caption).weight(.medium)).foregroundStyle(Color.inkSoft)
                    status
                }
                if planned.run.canFinish { AsyncButton("Finish", action: onFinish).buttonStyle(StudyIconButtonStyle(isMain: true)) }
            }
            if planned.status == .slotComplete {
                Banner("Your planned time is over. Finish the session, or continue studying.", tone: .success, icon: "flag.checkered")
            } else if case .conflict(let message) = planned.status {
                Banner(verbatim: message, tone: .warning, icon: "arrow.triangle.2.circlepath") { AsyncButton("Open the current version") { await onReload() }.buttonStyle(.roomy).frame(minHeight: 32) }
            } else if case .problem(let message) = planned.status {
                Banner(verbatim: message, tone: .danger, icon: "exclamationmark.triangle.fill")
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .background(Color.surface)
        .overlay(alignment: .bottom) { Divider() }
    }

    private var phase: LocalizedStringKey {
        planned.isFinished ? "Session complete" : planned.run.isOnBreak ? "Break" : planned.isRunning ? "Focus" : "Paused"
    }
    @ViewBuilder private var status: some View {
        Group {
            switch planned.status {
            case .saving: Text("Saving…")
            case .onDevice: Label("Saved on this device", systemImage: StudyText.deviceIcon)
            case .saved, .slotComplete, .finished: Text("Saved")
            // The banner below tells what is wrong.
            case .problem, .conflict, .unavailable: EmptyView()
            }
        }
        .font(.app(.caption))
        .foregroundStyle(Color.muted)
        .lineLimit(1)
    }
}

/// Covers the study controls during a pomodoro break.
struct BreakView: View {
    var planned: PlannedSession
    var body: some View {
        VStack(spacing: 14) {
            Image(systemName: "cup.and.saucer.fill").font(.system(size: 44)).foregroundStyle(Color.brand)
            Text("Take a short break").font(.app(.title2).bold()).foregroundStyle(Color.ink)
            Text(verbatim: StudyText.clock(planned.run.phaseSeconds)).font(.app(.title).monospacedDigit().weight(.semibold)).foregroundStyle(Color.inkSoft)
            Text("Your cards return when the next focus period starts.").font(.app(.subheadline)).foregroundStyle(Color.muted).multilineTextAlignment(.center)
            Button("Skip break") { planned.skipBreak() }.buttonStyle(.roomy).frame(minHeight: 32)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.canvas)
    }
}

/// Cards, questions and notes in the order of the plan.
struct PlannedMixView: View {
    var model: StudySessionModel
    var body: some View {
        if let item = model.plannedItem, let run = model.planned?.run {
            VStack(spacing: 0) {
                if item.kind != .notes {
                    // A question is counted as soon as it is answered, and stays until "Continue".
                    StudyProgressHeader(position: run.answers.count + (item.isRetry || model.choice != nil ? 0 : 1), total: run.targetCount, label: Text(item.isRetry ? "Once more" : reason(item.reason)))
                }
                if item.kind == .notes { notes(item, run) } else if let card = model.plannedCard {
                    RatedCard(model: model, card: card, isSwapped: false).id(item)
                    StudyBottomBar {
                        RatingButtons(model: model, card: card)
                        Button("Undo last rating", systemImage: "arrow.uturn.backward") { withAnimation(.snappy) { model.undo() } }
                            .labelStyle(.iconOnly).buttonStyle(StudyIconButtonStyle()).key("z", "Z").disabled(!model.canUndo)
                    }
                } else if let question = model.plannedQuestion {
                    QuestionPanel(question: question, chosen: model.choice) { model.answerPlannedQuestion($0) }.id(item)
                    StudyBottomBar { Button("Continue") { withAnimation(.snappy) { model.continuePlannedQuestion() } }.buttonStyle(.primary).key(.return, loc("Return")).disabled(model.choice == nil) }
                } else {
                    EmptyState("Nothing to show", message: "This part of the pack is empty.", icon: "questionmark.square.dashed") { Button("Continue") { model.passPlannedItem() }.buttonStyle(.primaryCompact) }
                }
            }
            .onAppear { model.noteReading() }
            .onChange(of: item) { model.noteReading() }
        }
    }

    private func notes(_ item: PlannedRun.Item, _ run: PlannedRun) -> some View {
        StudyNotesView(model: model).safeAreaInset(edge: .bottom) {
            StudyBottomBar {
                Text("\(min(run.notesSeconds, item.seconds) / 60) of \(StudyText.minutes(max(1, item.seconds / 60))) read").font(.app(.footnote).weight(.medium)).foregroundStyle(Color.muted)
                Button("Continue without reading on") { model.skipNotes() }.buttonStyle(.secondary)
            }
            .background(Color.canvas)
        }
    }
    private func reason(_ value: String) -> LocalizedStringKey {
        switch value {
        case "Retry": "Retry"
        case "Due today": "Due today"
        case "New": "New"
        default: "Revision"
        }
    }
}
