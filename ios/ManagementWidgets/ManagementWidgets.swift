import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

@main
struct ManagementWidgets: WidgetBundle {
    var body: some Widget {
        FocusActivityWidget()
        WorkoutActivityWidget()
    }
}

private let accent = Color(red: 0.54, green: 0.68, blue: 1), rest = Color(red: 0.36, green: 0.79, blue: 0.48)

/// A round button on the lock screen.
private struct ActionButton<Intent: LiveActivityIntent>: View {
    var intent: Intent
    var icon: String
    var label: LocalizedStringKey
    var isMain = false
    var size: CGFloat = 46
    var body: some View {
        Button(intent: intent) {
            Image(systemName: icon).font(.system(size: size * 0.38, weight: .bold)).foregroundStyle(isMain ? .black : .white).frame(width: size, height: size).background(isMain ? AnyShapeStyle(accent) : AnyShapeStyle(.white.opacity(0.16)), in: .circle)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

// MARK: Focus

struct FocusActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: FocusActivityAttributes.self) { context in
            let state = context.state, color = state.isBreak ? rest : accent, isOver = context.isStale && state.end != nil && state.paused == nil
            VStack(spacing: 12) {
                HStack(spacing: 14) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(verbatim: state.title).font(.headline).lineLimit(1)
                        Text(verbatim: isOver ? state.finished : state.detail).font(.subheadline).foregroundStyle(.white.opacity(0.65)).lineLimit(1)
                    }
                    Spacer(minLength: 8)
                    if !isOver { FocusClockText(state: state).font(.system(size: 38, weight: .medium).monospacedDigit()).foregroundStyle(color).frame(maxWidth: 150, alignment: .trailing).multilineTextAlignment(.trailing) }
                    if !isOver { ActionButton(intent: FocusToggleIntent(), icon: state.paused == nil ? "pause.fill" : "play.fill", label: state.paused == nil ? "Pause" : "Resume", isMain: state.paused != nil) } else { Image(systemName: "checkmark.circle.fill").font(.largeTitle).foregroundStyle(rest) }
                }
                if let end = state.end, !isOver {
                    if let paused = state.paused { ProgressView(value: min(1, max(0, 1 - paused / max(1, end.timeIntervalSince(state.start))))).tint(color) } else { ProgressView(timerInterval: state.start...max(end, state.start.addingTimeInterval(1)), countsDown: false, label: { EmptyView() }, currentValueLabel: { EmptyView() }).tint(color) }
                }
            }
            .padding(16)
            .foregroundStyle(.white)
            .activityBackgroundTint(Color(red: 0.11, green: 0.11, blue: 0.12))
            .activitySystemActionForegroundColor(.white)
            .widgetURL(URL(string: "lectureprocessor://focus"))
        } dynamicIsland: { context in
            let state = context.state, color = state.isBreak ? rest : accent
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) { VStack(alignment: .leading, spacing: 2) { Text(verbatim: state.title).font(.headline).lineLimit(1); Text(verbatim: state.detail).font(.caption).foregroundStyle(.secondary).lineLimit(1) }.padding(.leading, 6) }
                DynamicIslandExpandedRegion(.trailing) { FocusClockText(state: state).font(.title.monospacedDigit()).foregroundStyle(color).multilineTextAlignment(.trailing).frame(maxWidth: 120, alignment: .trailing) }
                DynamicIslandExpandedRegion(.bottom) { HStack(spacing: 16) { ActionButton(intent: FocusToggleIntent(), icon: state.paused == nil ? "pause.fill" : "play.fill", label: state.paused == nil ? "Pause" : "Resume", isMain: true); if state.end == nil { ActionButton(intent: FocusFinishIntent(), icon: "stop.fill", label: "Finish") } } }
            } compactLeading: { Image(systemName: state.isBreak ? "cup.and.saucer.fill" : "timer").foregroundStyle(color) } compactTrailing: { FocusClockText(state: state).monospacedDigit().foregroundStyle(color).frame(maxWidth: 52) } minimal: { Image(systemName: "timer").foregroundStyle(color) }
                .widgetURL(URL(string: "lectureprocessor://focus"))
        }
    }
}

private struct FocusClockText: View {
    var state: FocusActivityAttributes.ContentState
    var body: some View {
        if let paused = state.paused { Text(verbatim: clock(paused, hours: state.end == nil)) } else if let end = state.end { Text(timerInterval: state.start...max(end, state.start.addingTimeInterval(1)), countsDown: true, showsHours: false) } else {
            Text(timerInterval: state.start...state.start.addingTimeInterval(86_400), countsDown: false)
        }
    }
    /// A countdown has no hours, also while it runs: "119:30".
    private func clock(_ seconds: Double, hours: Bool) -> String {
        let total = max(0, Int(seconds))
        return hours && total >= 3600 ? String(format: "%d:%02d:%02d", total / 3600, total / 60 % 60, total % 60) : String(format: "%02d:%02d", total / 60, total % 60)
    }
}

// MARK: Workout

struct WorkoutActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: WorkoutActivityAttributes.self) { context in
            let state = context.state, isResting = state.restEnd != nil && !context.isStale
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    Text(verbatim: state.exercise).font(.headline).lineLimit(1)
                    Spacer(minLength: 0)
                    if state.total > 0 { Text(verbatim: "\(state.done)/\(state.total)").font(.subheadline.monospacedDigit()).foregroundStyle(.white.opacity(0.65)) }
                }
                HStack(spacing: 12) {
                    if isResting || state.timedSince != nil { WorkoutRestText(state: state).font(.system(size: 34, weight: .medium).monospacedDigit()).multilineTextAlignment(.leading).frame(width: 92, alignment: .leading) }
                    VStack(alignment: .leading, spacing: 1) {
                        Text(verbatim: state.set).font(.subheadline).foregroundStyle(.white.opacity(0.65))
                        if !state.target.isEmpty { Text(verbatim: state.target).font((isResting ? Font.subheadline : .title3).weight(.semibold)) }
                    }
                    .lineLimit(1).minimumScaleFactor(0.8)
                    Spacer(minLength: 0)
                    if isResting {
                        ActionButton(intent: WorkoutMoreRestIntent(), icon: "goforward.30", label: "Rest 30 seconds longer")
                        ActionButton(intent: WorkoutSkipRestIntent(), icon: "forward.end.fill", label: "Skip the rest", isMain: true)
                    } else if state.done < state.total {
                        WorkoutRepsButton(state: state, change: -1)
                        WorkoutRepsButton(state: state, change: 1)
                        WorkoutSetButton(state: state, size: 50)
                    } else { Text(verbatim: state.finished).font(.subheadline.weight(.semibold)).foregroundStyle(rest) }
                }
                .frame(minHeight: 50)
                if state.timedSince == nil, let title = state.effortTitle { WorkoutEffortButtons(title: title, state: state) } else if isResting, let end = state.restEnd, let start = state.restStart { ProgressView(timerInterval: start...max(end, start.addingTimeInterval(1)), countsDown: true, label: { EmptyView() }, currentValueLabel: { EmptyView() }).tint(rest) } else { ProgressView(value: Double(state.done), total: Double(max(1, state.total))).tint(accent) }
            }
            .padding(16)
            .foregroundStyle(.white)
            .activityBackgroundTint(Color(red: 0.11, green: 0.11, blue: 0.12))
            .activitySystemActionForegroundColor(.white)
            .widgetURL(URL(string: "lectureprocessor://training"))
        } dynamicIsland: { context in
            let state = context.state
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) { VStack(alignment: .leading, spacing: 2) { Text(verbatim: state.exercise).font(.headline).lineLimit(1); Text(verbatim: "\(state.set) · \(state.target)").font(.caption).foregroundStyle(.secondary).lineLimit(1) }.padding(.leading, 6) }
                DynamicIslandExpandedRegion(.trailing) { WorkoutRestText(state: state).font(.title.monospacedDigit()).multilineTextAlignment(.trailing) }
                DynamicIslandExpandedRegion(.bottom) { if state.restEnd == nil || context.isStale { if state.done < state.total { HStack(spacing: 16) { WorkoutRepsButton(state: state, change: -1); WorkoutSetButton(state: state); WorkoutRepsButton(state: state, change: 1) } } } else { ActionButton(intent: WorkoutSkipRestIntent(), icon: "forward.end.fill", label: "Skip the rest", isMain: true) } }
            } compactLeading: { Image(systemName: "dumbbell.fill").foregroundStyle(accent) } compactTrailing: { WorkoutRestText(state: state).monospacedDigit().multilineTextAlignment(.trailing).frame(maxWidth: 48) } minimal: { Image(systemName: "dumbbell.fill").foregroundStyle(accent) }
                .widgetURL(URL(string: "lectureprocessor://training"))
        }
    }
}

private struct WorkoutSetButton: View {
    var state: WorkoutActivityAttributes.ContentState
    var size: CGFloat = 44
    var body: some View {
        let intent = WorkoutSetIntent(set: state.setRef ?? "")
        if state.needsTime { ActionButton(intent: intent, icon: "stopwatch", label: "Start stopwatch", isMain: true, size: size) } else { ActionButton(intent: intent, icon: "checkmark", label: "Complete the set", isMain: true, size: size) }
    }
}
/// One rep more or less than the set shows, before it is completed.
private struct WorkoutRepsButton: View {
    var state: WorkoutActivityAttributes.ContentState
    var change: Int
    var body: some View {
        if state.hasReps == true, let set = state.setRef { ActionButton(intent: WorkoutRepsIntent(change: change, set: set), icon: change < 0 ? "minus" : "plus", label: change < 0 ? "One rep less" : "One rep more", size: 44) }
    }
}
/// One tap says how many reps were left in the last set. The estimate has an outline, the answer is filled.
private struct WorkoutEffortButtons: View {
    var title: String
    var state: WorkoutActivityAttributes.ContentState
    var body: some View {
        HStack(spacing: 6) {
            Text(verbatim: title).font(.subheadline.weight(.medium)).foregroundStyle(.white.opacity(0.65)).lineLimit(1).minimumScaleFactor(0.8)
            Spacer(minLength: 2)
            ForEach(0..<5, id: \.self) { left in
                let isChosen = state.effortLeft == left, isOwn = isChosen && state.effortIsOwn == true
                Button(intent: WorkoutEffortIntent(left: left, set: state.effortSet ?? "")) {
                    Text(verbatim: left == 4 ? "4+" : "\(left)").font(.subheadline.weight(.semibold).monospacedDigit()).foregroundStyle(isOwn ? .black : .white)
                        .frame(width: 42, height: 32)
                        .background(isOwn ? AnyShapeStyle(accent) : AnyShapeStyle(.white.opacity(0.14)), in: .rect(cornerRadius: 10))
                        .overlay { if isChosen, !isOwn { RoundedRectangle(cornerRadius: 10).strokeBorder(accent, lineWidth: 2) } }
                }
                .buttonStyle(.plain)
                .accessibilityLabel(left == 4 ? "4 or more reps left" : "\(left) reps left")
            }
        }
    }
}
private struct WorkoutTimedText: View {
    var since: Date
    var body: some View { Text(timerInterval: since...since.addingTimeInterval(5 * 3600), countsDown: false, showsHours: false).foregroundStyle(accent) }
}
private struct WorkoutRestText: View {
    var state: WorkoutActivityAttributes.ContentState
    var body: some View {
        if let since = state.timedSince { WorkoutTimedText(since: since) } else
        if let end = state.restEnd, let start = state.restStart { Text(timerInterval: start...max(end, start.addingTimeInterval(1)), countsDown: true, showsHours: false).foregroundStyle(rest) } else { Text(verbatim: "\(state.done)/\(state.total)").foregroundStyle(accent) }
    }
}
