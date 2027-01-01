import SwiftUI

/// Resets the study plan: a new schedule from today for the same goals, or no plan at all.
struct PlanResetSheet: View {
    enum Choice { case restart, remove }
    @State private var picked: Choice?
    @State private var error: APIError?
    @Environment(\.dismiss) private var dismiss
    private var store: PlanStore { .shared }
    private var choice: Choice { store.restartable.isEmpty ? .remove : picked ?? .restart }

    var body: some View {
        let over = store.activeGoals.filter { $0.examDate <= store.today }
        NavigationStack {
            Screen(spacing: 18) {
                VStack(spacing: 10) {
                    if !store.restartable.isEmpty {
                        option(.restart, "Start again from today", "The same exams, packs and study times, with a new schedule.", "arrow.counterclockwise")
                    }
                    option(.remove, "Remove the plan", "No goals and no planned sessions. You can make a new plan later.", "trash")
                }
                VStack(alignment: .leading, spacing: 14) {
                    list("This goes", "minus.circle.fill", .danger, [
                        loc("All planned sessions, also the ones you missed and the ones you added yourself"),
                        choice == .remove && !store.activeGoals.isEmpty ? loc("Your goals: \(names(store.activeGoals))") : nil,
                        choice == .restart && !over.isEmpty ? loc("Goals with an exam date that has passed: \(names(over))") : nil,
                    ])
                    Divider()
                    list("This stays", "checkmark.circle.fill", .success, [
                        loc("Your learning progress and streak"), loc("Your study packs"), loc("Sessions that you completed"),
                    ])
                }
                .card()
                Text("This cannot be undone.").font(.app(.footnote)).foregroundStyle(Color.muted)
            }
            .safeAreaInset(edge: .bottom) {
                StudyBottomBar {
                    AsyncButton(choice == .restart ? "Start again from today" : "Remove the plan") { await run() }
                        .buttonStyle(.primary(choice == .restart ? .brand : .danger))
                }
                .background(Color.canvas)
            }
            .navigationTitle("Reset study plan")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { dismiss() }.disabled(store.isRestarting) } }
        }
        .interactiveDismissDisabled(store.isRestarting)
        .errorAlert($error)
    }

    private func names(_ goals: [PlanGoal]) -> String { goals.map(\.title).joined(separator: ", ") }

    private func option(_ value: Choice, _ title: LocalizedStringKey, _ detail: LocalizedStringKey, _ icon: String) -> some View {
        let isOn = choice == value
        return Button { withAnimation(.snappy) { picked = value } } label: {
            HStack(spacing: 12) {
                IconTile(icon: icon, tone: value == .remove ? .danger : .brand)
                VStack(alignment: .leading, spacing: 3) {
                    Text(title).font(.app(.headline)).foregroundStyle(Color.ink)
                    Text(detail).font(.app(.subheadline)).foregroundStyle(Color.muted)
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                Image(systemName: isOn ? "checkmark.circle.fill" : "circle").font(.app(.title3)).foregroundStyle(isOn ? Color.brand : Color.line)
            }
            .card(padding: 14)
            .overlay { if isOn { RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Color.brand, lineWidth: 2) } }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }

    private func list(_ title: LocalizedStringKey, _ icon: String, _ tone: Tone, _ lines: [String?]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink)
            ForEach(lines.compactMap { $0 }, id: \.self) { line in
                Label { Text(verbatim: line).foregroundStyle(Color.inkSoft) } icon: { Image(systemName: icon).foregroundStyle(tone.ink) }.font(.app(.subheadline))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func run() async {
        do {
            if choice == .restart {
                let count = try await store.restart()
                Toasts.shared.show(loc("New schedule from today: \(StudyText.sessions(count))"))
            } else {
                try await store.clear()
                Toasts.shared.show(loc("Your study plan is removed"))
            }
            dismiss()
        } catch {
            // The old plan is gone already: the plan page tells how to go on.
            if store.hasUnfinishedRestart { dismiss() } else { self.error = .from(error) }
        }
    }
}

/// The old plan is removed, but a new schedule could not be made yet.
struct PlanRestartBanner: View {
    var store: PlanStore
    @Binding var error: APIError?
    var body: some View {
        Banner("Your old plan is removed, but the new schedule is not saved yet.", tone: .warning, icon: "arrow.counterclockwise") {
            HStack(spacing: 20) {
                AsyncButton("Make the schedule") {
                    let count = try await store.finishRestart()
                    if !store.hasUnfinishedRestart, count > 0 { Toasts.shared.show(loc("New schedule from today: \(StudyText.sessions(count))")) }
                }
                Button("Leave it empty") { withAnimation { store.forgetRestart() } }.foregroundStyle(Color.muted)
            }
            .buttonStyle(.roomy)
            .frame(minHeight: 32)
        }
    }
}
