import SwiftUI

/// One line is enough: "Rapport schrijven morgen 14:00 p1 #werk". What is recognised appears as a chip that can be changed or removed.
struct QuickAddView: View {
    private enum Part: Hashable { case date, place, priority, list, kind }
    private enum Panel: Identifiable { case date, place; var id: Self { self } }

    @State private var text = ""
    @State private var draft: PlannerDraft
    /// Chosen by hand, so typing on does not change it.
    @State private var fixed: Set<Part> = []
    @State private var panel: Panel?
    @State private var error: APIError?
    @State private var added = 0
    @State private var height: CGFloat = 196
    @FocusState private var isFocused: Bool
    @Environment(\.dismiss) private var dismiss
    private var store: PlannerStore { .shared }
    private let start: PlannerDraft

    init(_ draft: PlannerDraft) {
        start = draft
        _draft = State(initialValue: draft)
        _fixed = State(initialValue: draft.start == nil ? [] : [.date])
    }

    private var list: PlannerList? {
        let all = draft.kind == .task ? store.lists : store.calendars
        return all.first { $0.id == draft.listID } ?? draft.listName.flatMap { name in all.first { $0.name.caseInsensitiveCompare(name) == .orderedSame } } ?? (draft.kind == .task ? store.defaultList : store.defaultCalendar)
    }
    private var isChanged: Bool { !draft.title.isEmpty && draft.title.caseInsensitiveCompare(text.trimmed) != .orderedSame }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 6) {
                TextField("For example: call Sanne tomorrow at 3", text: $text, axis: .vertical)
                    .font(.title3).foregroundStyle(Color.ink).lineLimit(1...5).focused($isFocused).submitLabel(.send)
                    .onSubmit { add(); isFocused = true }
                    .onChange(of: text) { _, value in
                        // Return adds, also in a field with several lines.
                        if value.contains("\n") { text = value.replacingOccurrences(of: "\n", with: " "); add(); return }
                        read(value)
                    }
                if isChanged { Label { Text(verbatim: draft.title).lineLimit(1) } icon: { Image(systemName: draft.kind == .task ? "circle" : "calendar") }.font(.subheadline).foregroundStyle(Color.muted).transition(.opacity) }
            }
            .padding(.top, 22)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    chip(draft.start == nil ? loc("Date") : PlannerText.when(draft.start, draft.end, hasTime: draft.hasTime), draft.repeats == nil ? "calendar" : "repeat", color: draft.start.map { PlannerText.color($0, hasTime: draft.hasTime) }, clear: draft.start == nil ? nil : { fixed.insert(.date); draft.move(to: nil, hasTime: false) }) { panel = .date }
                    if draft.kind == .task {
                        Menu { Picker("Priority", selection: Binding(get: { draft.priority }, set: { draft.priority = $0; fixed.insert(.priority) })) { ForEach(PlannerPriority.allCases) { Label($0.name, systemImage: $0 == .none ? "flag" : "flag.fill").tag($0) } } } label: {
                            chipLabel(draft.priority == .none ? loc("Priority") : "P\(draft.priority.rawValue)", draft.priority == .none ? "flag" : "flag.fill", color: draft.priority == .none ? nil : draft.priority.color)
                        }
                    }
                    chip(draft.place?.name.components(separatedBy: "\n")[0] ?? loc("Place"), "mappin.and.ellipse", color: draft.place == nil ? nil : .inkSoft, clear: draft.place == nil ? nil : { draft.place = nil; fixed.insert(.place) }) { panel = .place }
                    Menu {
                        Picker("Kind", selection: Binding(get: { draft.kind }, set: setKind)) {
                            Label("Task", systemImage: "checkmark.circle").tag(PlannerItem.Kind.task)
                            Label("Appointment", systemImage: "calendar").tag(PlannerItem.Kind.event)
                        }
                    } label: { chipLabel(draft.kind == .task ? loc("Task") : loc("Appointment"), draft.kind == .task ? "checkmark.circle" : "calendar.badge.clock", color: draft.kind == .event ? .brand : nil) }
                }
                .padding(.horizontal, 18)
            }
            .padding(.horizontal, -18)
            Divider().padding(.horizontal, -18)
            HStack(spacing: 12) {
                Menu {
                    Picker("List", selection: Binding(get: { list?.id ?? "" }, set: { draft.listID = $0; draft.listName = nil; fixed.insert(.list) })) { ForEach((draft.kind == .task ? store.lists : store.calendars).filter(\.isWritable)) { Text(verbatim: $0.name).tag($0.id) } }
                } label: {
                    HStack(spacing: 8) {
                        Circle().fill(list?.color ?? .muted).frame(width: 10, height: 10)
                        Text(verbatim: list?.name ?? loc("Default")).lineLimit(1)
                        Image(systemName: "chevron.down").font(.caption.weight(.semibold))
                    }
                    .font(.subheadline.weight(.medium)).foregroundStyle(Color.inkSoft).frame(minHeight: 44).contentShape(.rect)
                }
                Spacer()
                Button("Add by voice", systemImage: "waveform") { dismiss(); Task { try? await Task.sleep(for: .milliseconds(450)); PlannerSheets.shared.sheet = .voice } }
                    .labelStyle(.iconOnly).font(.headline).foregroundStyle(Color.brand).frame(width: 46, height: 46).background(Color.brandSoft, in: .circle).buttonStyle(PressButtonStyle())
                Button("Add", systemImage: "arrow.up", action: add)
                    .labelStyle(.iconOnly).font(.headline.weight(.bold)).foregroundStyle(.white).frame(width: 46, height: 46).background(Color.brandFill.opacity(draft.title.trimmed.isEmpty ? 0.4 : 1), in: .circle).buttonStyle(PressButtonStyle())
                    .disabled(draft.title.trimmed.isEmpty)
            }
        }
        .padding(.horizontal, 18)
        .padding(.bottom, 10)
        // The sheet is exactly as high as what is in it.
        .fixedSize(horizontal: false, vertical: true)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        .frame(maxHeight: .infinity, alignment: .top)
        .background(Color.surface)
        .animation(.snappy(duration: 0.2), value: draft)
        .presentationDetents([.height(max(150, height))])
        .presentationDragIndicator(.visible)
        .presentationBackground(Color.surface)
        .sensoryFeedback(.success, trigger: added)
        .onAppear { isFocused = true }
        .sheet(item: $panel, onDismiss: { isFocused = true }) { panel in
            switch panel {
            case .date: PlannerDateSheet(draft: Binding(get: { draft }, set: { draft = $0; fixed.insert(.date) }))
            case .place: PlannerPlaceSheet(place: Binding(get: { draft.place }, set: { draft.place = $0; fixed.insert(.place) }))
            }
        }
        .errorAlert($error)
    }

    private func chip(_ text: String, _ icon: String, color: Color?, clear: (() -> Void)?, action: @escaping () -> Void) -> some View {
        HStack(spacing: 0) {
            Button(action: action) { chipText(text, icon, color).padding(.leading, 12).padding(.trailing, clear == nil ? 12 : 4) }
            if let clear { Button("Remove", systemImage: "xmark", action: clear).labelStyle(.iconOnly).font(.caption2.weight(.bold)).foregroundStyle(Color.muted).frame(width: 30, height: 38).contentShape(.rect) }
        }
        .buttonStyle(.plain)
        .overlay(Capsule().strokeBorder(Color.line))
    }
    private func chipText(_ text: String, _ icon: String, _ color: Color?) -> some View {
        HStack(spacing: 6) { Image(systemName: icon).imageScale(.small); Text(verbatim: text).lineLimit(1) }.font(.subheadline.weight(.medium)).foregroundStyle(color ?? .muted).frame(maxWidth: 220).fixedSize(horizontal: true, vertical: false).frame(height: 38).contentShape(.rect)
    }
    private func chipLabel(_ text: String, _ icon: String, color: Color?) -> some View { chipText(text, icon, color).padding(.horizontal, 12).overlay(Capsule().strokeBorder(Color.line)) }

    private func setKind(_ kind: PlannerItem.Kind) {
        fixed.insert(.kind)
        draft.kind = kind
        draft.listID = nil
        if kind == .event, draft.start == nil { draft.move(to: Calendar.current.dateInterval(of: .hour, for: .now)?.end, hasTime: true); fixed.insert(.date) }
    }

    /// Takes over what the text says, except for what was chosen by hand.
    private func read(_ value: String) {
        let found = PlannerReader(lists: store.lists.map(\.name)).draft(from: value)
        var next = draft
        next.title = found.title
        next.source = value
        if !fixed.contains(.date) || (found.start != nil && start.start != nil && draft.start == start.start) {
            (next.start, next.end, next.hasTime, next.repeats) = (found.start ?? start.start, found.end, found.hasTime, found.repeats)
        }
        if !fixed.contains(.place) { next.place = found.place }
        if !fixed.contains(.priority) { next.priority = found.priority }
        if !fixed.contains(.list) { next.listName = found.listName }
        if !fixed.contains(.kind) { next.kind = PlannerReader.kind(next) }
        draft = next
    }

    private func add() {
        guard !draft.title.trimmed.isEmpty else { return }
        do {
            try store.save(draft)
            added += 1
            Toasts.shared.show(draft.start == nil ? loc("Added") : loc("Added for \(PlannerText.when(draft.start, nil, hasTime: draft.hasTime).lowercasedFirst)"))
            // Stay open: the next one is often right behind it.
            text = ""
            draft = start
            draft.id = UUID()
            fixed = start.start == nil ? [] : [.date]
        } catch { self.error = .from(error) }
    }
}
