import SwiftUI

/// Takes over what a typed line says, except for what was chosen by hand.
nonisolated struct QuickAddReading {
    enum Part: Hashable { case date, place, priority, list, kind }
    /// The day, or the time in a timeline, from which the screen was opened. It counts as long as the text names no other.
    var base: PlannerDraft
    /// Chosen by hand, so typing on does not change it.
    var fixed: Set<Part> = []

    /// Every letter reads the whole line again, because halfway it can say something else: "om 1" is on its way to "om 16:00".
    func draft(_ text: String, from draft: PlannerDraft, reader: PlannerReader) -> PlannerDraft {
        let found = reader.single(from: text, on: base.start)
        var next = draft
        // Who types only "ui" or "AH" means that.
        next.title = found.title.isEmpty && found.start == nil ? text.trimmed : found.title
        next.source = text
        next.alerts = found.alerts
        if !fixed.contains(.date) {
            (next.start, next.end, next.hasTime) = found.start == nil ? (base.start, base.end, base.hasTime) : (found.start, found.end, found.hasTime)
            next.repeats = found.repeats
        }
        if !fixed.contains(.place) { next.place = found.place }
        if !fixed.contains(.priority) { next.priority = found.priority }
        if !fixed.contains(.list) { next.listName = found.listName }
        if !fixed.contains(.kind) { next.kind = found.kind == .event ? .event : PlannerReader.kind(next) } else { next.keepsOneDay() }
        return next
    }

    /// A line with more than one thing in it: "maandag les en vrijdag tentamen". Empty for one thing, and as soon as something was chosen by hand.
    /// Without a day or time it stays one line: then nothing of it gets lost.
    func several(_ text: String, reader: PlannerReader) -> [PlannerDraft] {
        guard fixed.isEmpty else { return [] }
        var found = reader.drafts(in: text)
        guard found.count > 1, found.contains(where: { $0.start != nil }) else { return [] }
        // On another day of the list or timeline "gym om 7 uur en tandarts om 10 uur" is about that day.
        if let day = base.start, !Calendar.current.isDate(day, inSameDayAs: reader.reference), !PlannerReader.namesDay(text) {
            var there = reader
            there.reference = Calendar.current.startOfDay(for: day)
            let all = there.drafts(in: text)
            if all.count == found.count, all.allSatisfy({ $0.start.map { Calendar.current.isDate($0, inSameDayAs: day) } ?? true }) { found = all }
        }
        return found.map { draft in
            guard draft.start == nil else { return draft }
            var draft = draft
            (draft.start, draft.end, draft.hasTime) = (base.start, base.end, base.hasTime)
            draft.kind = PlannerReader.kind(draft)
            return draft
        }
    }
}

/// One line is enough: "Rapport schrijven morgen 14:00 p1 #werk". What is recognised appears as a chip that can be changed or removed.
struct QuickAddView: View {
    private enum Panel: Identifiable { case date, place; var id: Self { self } }

    @State private var text = ""
    @State private var draft: PlannerDraft
    @State private var reading: QuickAddReading
    @State private var panel: Panel?
    @State private var error: APIError?
    @State private var added = 0
    /// Where the last one went. A toast would lie behind this sheet.
    @State private var confirmation = ""
    /// What the line says, when that is more than one thing.
    @State private var several: [PlannerDraft] = []
    /// Several that were just added together, with the line they came from. The app made them of one line, so they can go back together.
    @State private var last: (ids: [String], text: String)?
    @State private var height: CGFloat = 196
    @FocusState private var isFocused: Bool
    @Environment(\.dismiss) private var dismiss
    private var store: PlannerStore { .shared }
    private let start: PlannerDraft

    init(_ draft: PlannerDraft) {
        start = draft
        _draft = State(initialValue: draft)
        _reading = State(initialValue: QuickAddReading(base: draft))
    }

    private var list: PlannerList? { store.target(of: draft) }
    private var isChanged: Bool { several.isEmpty && !draft.title.isEmpty && draft.title.caseInsensitiveCompare(text.trimmed) != .orderedSame }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 6) {
                TextField("For example: call Sanne tomorrow at 3", text: $text, axis: .vertical)
                    .font(.app(.title3)).foregroundStyle(Color.ink).lineLimit(1...5).focused($isFocused).submitLabel(.send)
                    .onSubmit { add(); isFocused = true }
                    .returnSends { add(); isFocused = true }
                    .onChange(of: text) { _, value in
                        // Return adds, also in a field with several lines.
                        if value.contains("\n") {
                            let line = value.replacingOccurrences(of: "\n", with: " ")
                            text = line
                            // The keyboard can correct the last word together with Return.
                            read(line)
                            add()
                            return
                        }
                        if !value.isEmpty { confirmation = "" }
                        read(value)
                    }
                if !confirmation.isEmpty {
                    HStack(spacing: 12) {
                        Label { Text(verbatim: confirmation).lineLimit(1) } icon: { Image(systemName: "checkmark.circle.fill") }.foregroundStyle(Tone.success.ink)
                        if last != nil { Button("Undo", action: takeBack).fontWeight(.semibold).foregroundStyle(Color.brand).buttonStyle(AreaButtonStyle(width: 44, height: Platform.isMac ? 28 : 44)) }
                    }
                    .font(.app(.subheadline)).transition(.opacity)
                }
                ForEach(several) { item in
                    HStack(spacing: 8) {
                        Image(systemName: item.kind == .task ? "circle" : "calendar").foregroundStyle(Color.muted).frame(width: 20)
                        Text(verbatim: item.title).foregroundStyle(Color.ink).lineLimit(1)
                        Spacer(minLength: 4)
                        if let start = item.start { Text(verbatim: PlannerText.when(start, item.end, hasTime: item.hasTime)).foregroundStyle(PlannerText.color(start, hasTime: item.hasTime)).lineLimit(1).layoutPriority(1) }
                    }
                    .font(.app(.subheadline)).accessibilityElement(children: .combine).transition(.opacity)
                }
                if isChanged { Label { Text(verbatim: draft.title).lineLimit(1) } icon: { Image(systemName: draft.kind == .task ? "circle" : "calendar") }.font(.app(.subheadline)).foregroundStyle(Color.muted).transition(.opacity) }
            }
            .padding(.top, 22)
            // Each of several things has its own day, so there is nothing to choose for all of them.
            if several.isEmpty { ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    chip(draft.start == nil ? loc("Date") : PlannerText.when(draft.start, draft.end, hasTime: draft.hasTime), draft.repeats == nil ? "calendar" : "repeat", color: draft.start.map { PlannerText.color($0, hasTime: draft.hasTime) }, clear: draft.start == nil ? nil : { clearDate() }) { panel = .date }
                    // What was said about notifications has left the title, so it has to be visible here.
                    if let alerts = draft.alerts { chipLabel(alerts.isEmpty ? loc("No notification") : PlannerAlert.names(alerts, isShort: true), alerts.isEmpty ? "bell.slash" : "bell", color: .inkSoft) }
                    if draft.kind == .task {
                        Menu { Picker("Priority", selection: Binding(get: { draft.priority }, set: { draft.priority = $0; reading.fixed.insert(.priority) })) { ForEach(PlannerPriority.allCases) { Label($0.name, systemImage: $0 == .none ? "flag" : "flag.fill").tag($0) } } } label: {
                            chipLabel(draft.priority == .none ? loc("Priority") : "P\(draft.priority.rawValue)", draft.priority == .none ? "flag" : "flag.fill", color: draft.priority == .none ? nil : draft.priority.color)
                        }
                    }
                    chip(draft.place?.name.components(separatedBy: "\n")[0] ?? loc("Place"), "mappin.and.ellipse", color: draft.place == nil ? nil : .inkSoft, clear: draft.place == nil ? nil : { draft.place = nil; reading.fixed.insert(.place) }) { panel = .place }
                    Menu {
                        Picker("Kind", selection: Binding(get: { draft.kind }, set: setKind)) {
                            Label("Task", systemImage: "checkmark.circle").tag(PlannerItem.Kind.task)
                            Label("Appointment", systemImage: "calendar").tag(PlannerItem.Kind.event)
                        }
                    } label: { chipLabel(draft.kind == .task ? loc("Task") : loc("Appointment"), draft.kind == .task ? "checkmark.circle" : "calendar.badge.clock", color: draft.kind == .event ? .brand : nil) }
                }
                .padding(.horizontal, 18)
            }
            .padding(.horizontal, -18) }
            Divider().padding(.horizontal, -18)
            HStack(spacing: 12) {
                if !several.isEmpty { Text("\(several.count) items").font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.inkSoft).frame(minHeight: 44) } else { Menu {
                    Picker("List", selection: Binding(get: { list?.id ?? "" }, set: { draft.listID = $0; draft.listName = nil; reading.fixed.insert(.list) })) { ForEach((draft.kind == .task ? store.lists : store.calendars).filter(\.isWritable)) { Text(verbatim: $0.name).tag($0.id) } }
                } label: {
                    HStack(spacing: 8) {
                        Circle().fill(list?.color ?? .muted).frame(width: 10, height: 10)
                        Text(verbatim: list?.name ?? loc("Default")).lineLimit(1)
                        Image(systemName: "chevron.down").font(.app(.caption).weight(.semibold))
                    }
                    .font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.inkSoft).frame(minHeight: 44).contentShape(.rect)
                } }
                Spacer()
                // A phone has a swipe for this.
                if Platform.isMac { Button("Done") { dismiss() }.keyboardShortcut(.cancelAction).buttonStyle(.bordered) }
                Button("Add by voice", systemImage: "waveform") { dismiss(); Task { try? await Task.sleep(for: .milliseconds(450)); PlannerSheets.shared.sheet = .voice } }
                    .labelStyle(.iconOnly).font(.app(.headline)).foregroundStyle(Color.brand).buttonStyle(AreaButtonStyle(width: 46, height: 46)).background(Color.brandSoft, in: .circle)
                Button("Add", systemImage: "arrow.up", action: add)
                    .labelStyle(.iconOnly).font(.app(.headline).weight(.bold)).foregroundStyle(.white).buttonStyle(AreaButtonStyle(width: 46, height: 46)).background(Color.brandFill.opacity(draft.title.trimmed.isEmpty ? 0.4 : 1), in: .circle)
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
            case .date: PlannerDateSheet(draft: Binding(get: { draft }, set: { draft = $0; reading.fixed.insert(.date) }))
            case .place: PlannerPlaceSheet(place: Binding(get: { draft.place }, set: { draft.place = $0; reading.fixed.insert(.place) }))
            }
        }
        .errorAlert($error)
    }

    private func chip(_ text: String, _ icon: String, color: Color?, clear: (() -> Void)?, action: @escaping () -> Void) -> some View {
        HStack(spacing: 0) {
            Button(action: action) { chipText(text, icon, color).padding(.leading, 12).padding(.trailing, clear == nil ? 12 : 4) }
            if let clear { IconButton("Remove", "xmark", width: Platform.isMac ? 32 : 44, height: Self.chipHeight, action: clear).font(.app(.caption2).weight(.bold)).foregroundStyle(Color.muted) }
        }
        .buttonStyle(.plain)
        .overlay { chipLine }
    }
    /// The line is lower than what reacts to a finger.
    private static let chipHeight: CGFloat = Platform.isMac ? 38 : 44
    private var chipLine: some View { Capsule().strokeBorder(Color.line).frame(height: 38) }
    private func chipText(_ text: String, _ icon: String, _ color: Color?) -> some View {
        HStack(spacing: 6) { Image(systemName: icon).imageScale(.small); Text(verbatim: text).lineLimit(1) }.font(.app(.subheadline).weight(.medium)).foregroundStyle(color ?? .muted).frame(maxWidth: 220).fixedSize(horizontal: true, vertical: false).frame(height: Self.chipHeight).contentShape(.rect)
    }
    private func chipLabel(_ text: String, _ icon: String, color: Color?) -> some View { chipText(text, icon, color).padding(.horizontal, 12).overlay { chipLine } }

    private func setKind(_ kind: PlannerItem.Kind) {
        reading.fixed.insert(.kind)
        // An appointment gets a day when it has none.
        if kind == .event, draft.start == nil { reading.fixed.insert(.date) }
        draft = draft.chosen(kind)
    }

    private func read(_ value: String) {
        draft = reading.draft(value, from: draft, reader: store.reader)
        several = reading.several(value, reader: store.reader)
    }

    /// Takes the date away. One that was typed stays away; without the day of the list, a date that is typed after this still counts.
    private func clearDate() {
        if store.reader.single(from: text).start != nil { reading.fixed.insert(.date) }
        reading.base.move(to: nil, hasTime: false)
        draft.move(to: nil, hasTime: false)
    }

    private func add() {
        guard !draft.title.trimmed.isEmpty else { return }
        // On a Mac this opens before anybody was asked for access.
        guard !store.needsAccess else { Task { await store.requestAccess(); if !store.needsAccess { add() } }; return }
        guard several.isEmpty else { return addAll() }
        do {
            try store.save(draft, from: .typed)
            last = nil
            let message = draft.start == nil ? loc("Added") : loc("Added for \(PlannerText.inSentence(PlannerText.when(draft.start, draft.hasTime ? nil : draft.end, hasTime: draft.hasTime)))")
            Toasts.shared.show(message)
            clear(message)
        } catch { self.error = .from(error) }
    }
    /// All of them or none.
    private func addAll() {
        var ids: [String] = []
        let batch = UUID()
        do {
            for item in several where !item.title.trimmed.isEmpty { ids.append(try store.save(item, from: .typed, batch: batch)) }
            let message = loc("\(ids.count) items added")
            last = (ids, text)
            Toasts.shared.show(message, action: ("Undo", { PlannerActions.takeBack(ids) }))
            clear(message)
        } catch {
            PlannerActions.takeBack(ids)
            self.error = .from(error)
        }
    }
    private func takeBack() {
        guard let last else { return }
        PlannerActions.takeBack(last.ids)
        Toasts.shared.hideNow()
        withAnimation(.snappy) { (confirmation, self.last) = ("", nil) }
        // The line comes back, to change it or to choose something by hand.
        if text.isEmpty { text = last.text }
    }
    /// Stay open: the next one is often right behind it.
    private func clear(_ message: String) {
        added += 1
        text = ""
        several = []
        withAnimation(.snappy) { confirmation = message }
        draft = start
        draft.id = UUID()
        reading = QuickAddReading(base: start)
    }
}
