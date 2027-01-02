import SwiftUI

extension Color {
    /// The body map has two colors, the same in light and dark: red for primary muscles and yellow for secondary ones.
    nonisolated static let musclePrimary = Color(light: 0xD23B31, dark: 0xD23B31)
    nonisolated static let muscleSecondary = Color(light: 0xF0C14B, dark: 0xF0C14B)
    nonisolated static let muscleIdle = Color(light: 0xD4D5DB, dark: 0x5A5A5F)
}

/// The front or the back of a body, with a color for each muscle.
struct BodyFigure: View {
    var isFront: Bool
    var color: (Muscle) -> Color
    var selected: Muscle?
    var onTap: ((Muscle?) -> Void)?

    private var parts: [(muscle: Muscle, path: Path)] { isFront ? BodyShape.frontPaths : BodyShape.backPaths }

    var body: some View {
        Canvas { context, size in
            let scale = size.width / BodyShape.size.width
            context.scaleBy(x: scale, y: scale)
            for (muscle, path) in parts {
                context.fill(path, with: .color(color(muscle)))
                context.stroke(path, with: .color(.surface), style: StrokeStyle(lineWidth: 1, lineJoin: .round))
            }
            context.stroke(BodyShape.body, with: .color(.muted.opacity(0.75)), style: StrokeStyle(lineWidth: 1.3, lineCap: .round, lineJoin: .round))
            if let selected, let path = parts.first(where: { $0.muscle == selected })?.path { context.stroke(path, with: .color(.ink), style: StrokeStyle(lineWidth: 2, lineJoin: .round)) }
        }
        .aspectRatio(BodyShape.size, contentMode: .fit)
        .overlay {
            if let onTap {
                GeometryReader { proxy in
                    Color.clear.contentShape(.rect).gesture(SpatialTapGesture().onEnded { tap in
                        let scale = BodyShape.size.width / proxy.size.width
                        onTap(Self.muscle(at: CGPoint(x: tap.location.x * scale, y: tap.location.y * scale), in: parts))
                    })
                }
            }
        }
        .accessibilityHidden(true)
    }

    /// The muscle under a finger. Small ones count from a little further away.
    static func muscle(at point: CGPoint, in parts: [(muscle: Muscle, path: Path)]) -> Muscle? {
        if let hit = parts.first(where: { $0.path.contains(point) }) { return hit.muscle }
        for distance in [4.0, 8, 12] {
            for step in 0..<12 {
                let angle = Double(step) * .pi / 6, near = CGPoint(x: point.x + cos(angle) * distance, y: point.y + sin(angle) * distance)
                if let hit = parts.first(where: { $0.path.contains(near) }) { return hit.muscle }
            }
        }
        return nil
    }
}

/// Front and back with a legend. A tap on a muscle shows the exercises behind it.
struct WorkoutMuscleMap: View {
    var load: MuscleLoad
    var showsSets = true
    var height: CGFloat = 260
    @State private var selected: Muscle?

    private func color(_ muscle: Muscle) -> Color { load.main(muscle) > 0 ? .musclePrimary : load.also(muscle) > 0 ? .muscleSecondary : .muscleIdle }

    var body: some View {
        VStack(spacing: 14) {
            HStack(spacing: 24) {
                ForEach([true, false], id: \.self) { isFront in
                    BodyFigure(isFront: isFront, color: color, selected: selected, onTap: showsSets ? { muscle in selected = muscle == selected ? nil : muscle } : nil)
                }
            }
            .frame(height: height)
            .frame(maxWidth: .infinity)
            legend
            if !showsSets { names } else if let selected { detail(selected) } else if !load.isEmpty { Text("Tap a muscle to see its exercises.").font(.app(.footnote)).foregroundStyle(Color.muted) }
        }
        .sensoryFeedback(.selection, trigger: selected)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(spoken)
        .onChange(of: load) { selected = nil }
    }

    private var legend: some View {
        VStack(spacing: 8) {
            ViewThatFits {
                HStack(spacing: 18) { key(.musclePrimary, "Primary muscles"); key(.muscleSecondary, "Secondary muscles") }
                VStack(spacing: 8) { key(.musclePrimary, "Primary muscles"); key(.muscleSecondary, "Secondary muscles") }
            }
            key(.muscleIdle, "Untargeted muscles")
        }
        .accessibilityHidden(true)
    }
    private func key(_ color: Color, _ title: LocalizedStringKey) -> some View {
        HStack(spacing: 6) { Circle().fill(color).frame(width: 12, height: 12); Text(title).font(.app(.footnote)).foregroundStyle(Color.inkSoft) }
    }

    /// "Chest" and "Triceps, Front delts"
    private var names: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach([true, false], id: \.self) { isMain in
                let list = isMain ? load.mains : load.helpers
                if !list.isEmpty {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Circle().fill(isMain ? Color.musclePrimary : .muscleSecondary).frame(width: 8, height: 8)
                        Text(verbatim: list.map(\.name).joined(separator: ", ")).font(.app(.subheadline).weight(isMain ? .semibold : .regular)).foregroundStyle(isMain ? Color.ink : .inkSoft)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func detail(_ muscle: Muscle) -> some View {
        let main = load.main(muscle), also = load.also(muscle), parts = load.parts[muscle] ?? []
        return VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(verbatim: muscle.name).font(.app(.headline)).foregroundStyle(Color.ink)
                Spacer()
                Text(main + also == 0 ? loc("Not trained") : [main > 0 ? loc("\(main) sets") : "", also > 0 ? loc("\(also) as secondary") : ""].filter { !$0.isEmpty }.joined(separator: " · ")).font(.app(.subheadline).monospacedDigit()).foregroundStyle(Color.muted)
            }
            ForEach(parts.prefix(5), id: \.self) { part in
                HStack(spacing: 8) {
                    Circle().fill(part.isMain ? Color.musclePrimary : .muscleSecondary).frame(width: 7, height: 7)
                    Text(verbatim: part.name).foregroundStyle(Color.inkSoft).lineLimit(1)
                    Spacer(minLength: 4)
                    Text(verbatim: "\(part.sets)").foregroundStyle(Color.muted).monospacedDigit()
                }
                .font(.app(.subheadline))
            }
        }
        .padding(12)
        .background(Color.surfaceSoft.opacity(0.6), in: .rect(cornerRadius: 14))
        .transition(.opacity)
    }

    private var spoken: String {
        if load.isEmpty { return loc("No muscles trained yet") }
        let main = load.mains.map { "\($0.name) \(load.main($0))" }.joined(separator: ", "), also = load.helpers.map(\.name).joined(separator: ", ")
        return [loc("Primary muscles, with their sets: \(main)"), also.isEmpty ? "" : loc("Secondary muscles: \(also)")].filter { !$0.isEmpty }.joined(separator: ". ")
    }
}

/// The muscles of one workout, in a panel with a title.
struct WorkoutMuscleSection: View {
    var load: MuscleLoad
    var title: LocalizedStringKey = "Muscles you trained"
    /// False for one exercise: then the names are enough.
    var showsSets = true
    /// The workout that the picture to share is about.
    var session: WorkoutSession?
    var body: some View {
        if !load.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(title) { if let session { WorkoutMusclePictureButton(session: session) } }
                WorkoutMuscleMap(load: load, showsSets: showsSets, height: 230).card()
            }
        }
    }
}

/// The muscles of the last week or weeks, on the progress screen.
struct WorkoutMusclePeriodSection: View {
    enum Period: String, CaseIterable, Identifiable {
        case week, month, quarter
        var id: Self { self }
        var weeks: Int { switch self { case .week: 1; case .month: 4; case .quarter: 12 } }
        var name: LocalizedStringKey { switch self { case .week: "This week"; case .month: "4 weeks"; case .quarter: "12 weeks" } }
    }
    @State private var chosen: Period?

    private func sessions(_ period: Period) -> [WorkoutSession] {
        let first = Format.dayKey(Calendar.current.date(byAdding: .weekOfYear, value: 1 - period.weeks, to: WorkoutMath.monday(.now)) ?? .now)
        return WorkoutStore.shared.fullHistory.filter { $0.dayDone >= first }
    }

    var body: some View {
        // On a Monday the week is still empty: then the last four weeks say more.
        let period = chosen ?? (sessions(.week).isEmpty ? .month : .week), sessions = sessions(period)
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle("Muscles")
            VStack(spacing: 16) {
                Picker("Period", selection: Binding(get: { period }, set: { chosen = $0 })) { ForEach(Period.allCases) { Text($0.name).tag($0) } }.pickerStyle(.segmented).labelsHidden()
                WorkoutMuscleMap(load: MuscleLoad(sessions), height: 290)
            }
            .card()
        }
    }
}
