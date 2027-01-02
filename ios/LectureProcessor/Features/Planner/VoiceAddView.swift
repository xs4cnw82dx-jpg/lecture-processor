import SwiftUI

/// Say everything at once. Tasks and appointments appear as cards while you talk.
struct VoiceAddView: View {
    @State private var listener = SpeechListener()
    @State private var cards: [PlannerDraft] = []
    /// Cards that were changed by hand stay as they are.
    @State private var changed: [UUID: PlannerCards.Edit] = [:]
    @State private var removed: [PlannerDraft] = []
    /// Cards that belong with the one above.
    @State private var joined: Set<String> = []
    @State private var editing: PlannerDraft?
    @State private var improvedFor = ""
    @State private var isImproving = false
    @State private var error: APIError?
    @State private var confirmsClose = false
    /// Words of a test.
    @State private var heard = ""
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var store: PlannerStore { .shared }
    private var reader: PlannerReader {
        var reader = store.reader
        reader.joined = joined
        return reader
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                round("Close", "xmark") {
                    // Nothing may be added any more behind the question.
                    finishing?.cancel()
                    isFinishing = false
                    if cards.isEmpty { dismiss() } else { confirmsClose = true }
                }
                .key(.escape, loc("Close"))
                Spacer()
                Menu { Picker("Language", selection: Binding(get: { listener.isDutch }, set: { value in Task { await listener.setDutch(value) } })) { Text(verbatim: "Nederlands").tag(true); Text(verbatim: "English").tag(false) } } label: {
                    Text(verbatim: listener.isDutch ? "NL" : "EN").font(.app(.subheadline).weight(.bold)).foregroundStyle(Color.ink).frame(width: 48, height: 48).background(glass, in: .circle)
                }
                .accessibilityLabel("Language")
            }
            .padding(.horizontal, 18)
            .padding(.top, 18)
            if cards.isEmpty { Spacer(); hint; Spacer() } else { list }
            status.padding(.top, 10)
            controls
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background { VoiceBackground(isListening: listener.state == .listening && !reduceMotion) }
        .presentationDragIndicator(.hidden)
        .interactiveDismissDisabled(!cards.isEmpty)
        .task {
            listener.names = (store.lists + store.calendars).filter(\.isWritable).map(\.name)
            #if DEBUG
            // Words for a test, as if they were just said.
            if AppConfig.usesPreviewServer, let said = UserDefaults.standard.string(forKey: "LPSaid") { try? await Task.sleep(for: .seconds(1)); heard = said; show(reader.drafts(in: said)); return }
            #endif
            await listener.start()
        }
        .onDisappear { finishing?.cancel(); listener.stop() }
        .onChange(of: listener.text) { _, text in read(text) }
        .onChange(of: listener.pauses) { Task { await improve() } }
        .sensoryFeedback(.impact(weight: .light), trigger: cards.count)
        .sheet(item: $editing) { draft in
            PlannerEditor(draft, onChange: { change($0) }, onRemove: { remove(draft) })
        }
        .errorAlert($error)
        .alert("Close without adding?", isPresented: $confirmsClose) {
            Button("Close", role: .destructive) { dismiss() }
            Button("Cancel", role: .cancel) {}
        } message: { Text("What you said is not kept.") }
    }

    private var isRunning: Bool { [.listening, .starting].contains(listener.state) }
    private var glass: Color { Color(light: 0xFFFFFF, dark: 0x3D3F48).opacity(0.85) }

    // MARK: Cards

    private var list: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 12) {
                    ForEach(Array(cards.enumerated()), id: \.element.id) { index, card in
                        VoiceCard(draft: card, onSwitch: { change(card.switched()) }) { listener.pause(); editing = card }
                            // Slightly loose, like notes on a table, until they are added.
                            .rotationEffect(.degrees(reduceMotion ? 0 : [-0.9, 0.7, -0.4, 0.9][index % 4]))
                            .overlay(alignment: .top) { if index > 0 { link(card, index) } }
                            .transition(.scale(scale: 0.9).combined(with: .opacity).combined(with: .move(edge: .bottom)))
                            .contextMenu {
                                if index > 0 { Button("Join with the one above", systemImage: "link") { withAnimation(.snappy) { join(card, index) } } }
                                Button("Remove", systemImage: "trash", role: .destructive) { withAnimation(.snappy) { remove(card) } }
                            }
                            .id(card.id)
                    }
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 22)
                .animation(.spring(duration: 0.4, bounce: 0.25), value: cards)
            }
            .scrollBounceBehavior(.basedOnSize)
            .onChange(of: cards.count) { if let last = cards.last { withAnimation { proxy.scrollTo(last.id, anchor: .bottom) } } }
        }
    }

    /// On the edge between two cards, for when a pause was taken for something new.
    private func link(_ card: PlannerDraft, _ index: Int) -> some View {
        Button { withAnimation(.snappy) { join(card, index) } } label: {
            Image(systemName: "link").font(.app(.caption).weight(.bold)).foregroundStyle(Color.inkSoft).frame(width: 30, height: 30).background(glass, in: .circle).overlay(Circle().strokeBorder(Color.line)).frame(width: 60, height: 44).contentShape(.rect)
        }
        .buttonStyle(PressButtonStyle())
        .offset(y: -28)
        .accessibilityLabel("Join with the one above")
    }

    private var hint: some View {
        VStack(spacing: 10) {
            if let problem = listener.error {
                Text(verbatim: problem.message).font(.app(.headline)).foregroundStyle(Color.ink).multilineTextAlignment(.center)
                if problem.code == "access" { Button("Open Settings") { if let url = Platform.settings { openURL(url) } }.buttonStyle(.primaryCompact) } else { Button("Try again") { Task { await listener.start() } }.buttonStyle(.primaryCompact) }
            } else {
                Text("For example").font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.muted)
                VoiceExample()
            }
        }
        .padding(.horizontal, 32)
    }

    private var status: some View {
        VStack(spacing: 4) {
            Text(listener.state == .listening ? "Listening…" : listener.state == .paused ? "Paused" : listener.state == .starting ? "One moment…" : "Not listening").font(.app(.headline)).foregroundStyle(Color.ink)
            Group {
                if let problem = listener.error, !cards.isEmpty { Text(verbatim: problem.message) } else if listener.text.isEmpty { Text("Say everything you want to get done.") } else { Text(verbatim: recent) }
            }
            .font(.app(.subheadline)).foregroundStyle(Color.muted).lineLimit(2, reservesSpace: true).multilineTextAlignment(.center).padding(.horizontal, 28)
        }
    }

    /// The last words, cut at a space.
    private var recent: String {
        let text = listener.text
        guard text.count > 84 else { return text }
        return "…" + (text.suffix(84).firstIndex(of: " ").map { String(text.suffix(84)[$0...]) } ?? String(text.suffix(84)))
    }

    private var controls: some View {
        HStack(spacing: 16) {
            round(isRunning ? "Pause" : "Continue", isRunning ? "pause.fill" : "mic.fill", size: 60) { if isRunning { listener.pause() } else { Task { await listener.start() } } }
                .key(.space, isRunning ? loc("Pause") : loc("Continue"))
                .sensoryFeedback(.impact, trigger: isRunning)
            VoiceLevels(levels: listener.levels).frame(height: 44)
            Button(action: finish) {
                Group { if isFinishing { ProgressView().tint(.white) } else { Image(systemName: "checkmark").font(.app(.title2).weight(.bold)) } }
                    .foregroundStyle(.white).frame(width: 66, height: 66).background(Color.brandFill.opacity(cards.isEmpty ? 0.45 : 1), in: .circle)
            }
            .buttonStyle(PressButtonStyle()).disabled(cards.isEmpty || isFinishing).accessibilityLabel("Add everything").key(.return, loc("Add everything"))
        }
        .padding(.horizontal, 26).padding(.top, 14).padding(.bottom, 18)
    }

    private func round(_ title: LocalizedStringKey, _ icon: String, size: CGFloat = 48, action: @escaping () -> Void) -> some View {
        // The circle is part of the label. Outside it, only the small icon would react.
        Button(action: action) { Image(systemName: icon).font(size > 50 ? .app(.title2) : .app(.headline)).foregroundStyle(Color.ink).contentTransition(.symbolEffect(.replace)).frame(width: size, height: size).background(glass, in: .circle).contentShape(.circle) }.buttonStyle(PressButtonStyle()).accessibilityLabel(title)
    }

    // MARK: Reading

    /// Every new word is read on the phone at once.
    private func read(_ text: String) {
        guard text != improvedFor else { return }
        show(reader.drafts(in: text))
    }

    private func show(_ found: [PlannerDraft]) {
        cards = PlannerCards.next(found, cards: cards, changed: changed, removed: removed)
    }

    /// The server understands loose sentences and corrections better. Its answer replaces the cards, unless more was said meanwhile.
    private func improve() async {
        let text = listener.text
        guard !text.isEmpty, text != improvedFor, !isImproving else { return }
        isImproving = true
        defer { isImproving = false }
        let reader = reader
        guard let better = await PlannerExtractor.items(in: reader.whole(text), lists: store.lists.map(\.name), calendars: reader.calendars), text == listener.text, reader.joined == joined else { return }
        improvedFor = text
        show(PlannerReader.keep(of: reader.drafts(in: text), in: better))
    }

    private func change(_ draft: PlannerDraft) {
        guard let index = cards.firstIndex(where: { $0.id == draft.id }) else { return }
        changed[draft.id] = PlannerCards.Edit(before: changed[draft.id]?.before ?? cards[index], after: draft)
        cards[index] = draft
    }
    /// Two cards that are about one thing. What is still said later is read in the same way.
    private func join(_ card: PlannerDraft, _ index: Int) {
        let text = listener.text.isEmpty ? heard : listener.text, known = reader.drafts(in: text)
        joined.insert(known.count == cards.count ? known[index].source : card.source)
        let next = reader.drafts(in: text)
        guard next.count < known.count else { return }
        cards.remove(at: index)
        for id in [card.id, cards[index - 1].id] { changed[id] = nil }
        improvedFor = ""
        show(next)
        Task { await improve() }
    }
    private func remove(_ draft: PlannerDraft) {
        removed.append(contentsOf: [draft] + (changed.removeValue(forKey: draft.id).map { [$0.before] } ?? []))
        cards.removeAll { $0.id == draft.id }
    }

    // MARK: Adding

    @State private var isFinishing = false
    @State private var finishing: Task<Void, Never>?
    private func finish() {
        listener.pause()
        isFinishing = true
        finishing = Task {
            // The last words may not have been improved yet. Waiting longer than this is not worth it.
            let deadline = Date.now.addingTimeInterval(4)
            await listener.settle()
            var hasTried = false
            while !Task.isCancelled, improvedFor != listener.text, Date.now < deadline {
                if !isImproving {
                    if hasTried { break }
                    hasTried = true
                    Task { await improve() }
                }
                try? await Task.sleep(for: .milliseconds(100))
            }
            // Closed in the meantime.
            guard !Task.isCancelled else { return }
            save()
            isFinishing = false
        }
    }
    private func save() {
        let all = cards, batch = UUID()
        var saved = 0, known = 0
        do {
            for card in all where !card.title.trimmed.isEmpty {
                if store.twin(of: card) != nil { known += 1 } else { try store.save(card, from: .voice, batch: batch); saved += 1 }
                // When a later one fails, the first is not added twice.
                remove(card)
            }
        } catch { self.error = .from(error); return }
        listener.stop()
        dismiss()
        if saved == 0, known > 0 { return Toasts.shared.show(known == 1 ? loc("This was already in your planning") : loc("These were already in your planning")) }
        let added = saved == 1 ? loc("Added") : loc("\(saved) items added")
        Toasts.shared.show(known == 0 ? added : added + ". " + (known == 1 ? loc("1 was already there") : loc("\(known) were already there")), action: ("View", { PlannerSheets.shared.sheet = .recent }))
    }
}

/// A recognised task or appointment, with where it will go. The sign on the left switches between the two.
struct VoiceCard: View {
    var draft: PlannerDraft
    var onSwitch: (() -> Void)?
    var action: () -> Void = {}

    var body: some View {
        HStack(alignment: .top, spacing: 0) {
            Button { onSwitch?() } label: {
                Group {
                    if draft.kind == .task { Circle().strokeBorder(draft.priority.color, lineWidth: 2.2).background(draft.priority == .none ? .clear : draft.priority.color.opacity(0.16), in: .circle) } else {
                        RoundedRectangle(cornerRadius: 7).fill(Color.brandSoft).overlay { Image(systemName: "calendar").font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.brand) }
                    }
                }
                .frame(width: 24, height: 24).padding(.leading, 16).padding(.trailing, 12).padding(.vertical, 16).contentShape(.rect)
            }
            .buttonStyle(.plain).disabled(onSwitch == nil)
            .accessibilityLabel(draft.kind == .task ? "Task. Make it an appointment" : "Appointment. Make it a task")
            Button(action: action) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(verbatim: draft.title).font(.app(.body).weight(.medium)).foregroundStyle(Color.ink).multilineTextAlignment(.leading)
                    FlowLayout(spacing: 10) {
                        if let start = draft.start { PlannerDetail(text: PlannerText.when(start, draft.end, hasTime: draft.hasTime), icon: "clock", color: PlannerText.color(start, hasTime: draft.hasTime)) }
                        if let rule = draft.repeats { PlannerDetail(text: rule.name, icon: "repeat") }
                        if let alerts = draft.alerts { PlannerDetail(text: alerts.isEmpty ? loc("No notification") : PlannerAlert.names(alerts), icon: alerts.isEmpty ? "bell.slash" : "bell") }
                        if let place = draft.place { PlannerDetail(text: place.name.components(separatedBy: "\n")[0], icon: "mappin.and.ellipse") }
                        if draft.priority != .none { PlannerDetail(text: "P\(draft.priority.rawValue)", icon: "flag.fill", color: draft.priority.color) }
                        if let target = PlannerStore.shared.target(of: draft) { PlannerDetail(text: target.name, icon: draft.kind == .task ? "tray" : "calendar") }
                    }
                    .font(.app(.footnote))
                }
                .padding(.vertical, 16).padding(.trailing, 16)
                .frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityHint("Opens it to change")
        }
        .background(Color(light: 0xFFFFFF, dark: 0x2A2B30), in: .rect(cornerRadius: 22))
        .shadow(color: .black.opacity(0.08), radius: 8, y: 3)
    }
}

private struct VoiceExample: View {
    @State private var index = 0
    private let examples: [LocalizedStringKey] = ["“Tomorrow at half past three, meeting with Sanne at the Coffee Company”", "“Finish the report on Friday, that’s urgent”", "“Every Monday, take out the rubbish”", "“Buy milk, and call grandma tonight”", "“Gym on Friday from nine till eleven, put that in my personal calendar”", "“Dentist on Tuesday at three, remind me a day and an hour before”"]
    var body: some View {
        Text(examples[index]).font(.app(.title2).weight(.semibold)).foregroundStyle(Color.brand).multilineTextAlignment(.center).id(index).transition(.opacity)
            .frame(minHeight: 110)
            .task {
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(4))
                    withAnimation(.easeInOut(duration: 0.6)) { index = (index + 1) % examples.count }
                }
            }
    }
}

/// The sound level as a row of small bars, newest on the right.
struct VoiceLevels: View {
    var levels: [Double]
    var body: some View {
        Canvas { context, size in
            let count = 26, step = size.width / CGFloat(count)
            for index in 0..<count {
                let position = levels.count - count + index, level = levels.indices.contains(position) ? levels[position] : 0
                let height = max(4, size.height * level), rect = CGRect(x: CGFloat(index) * step + step / 2 - 2, y: (size.height - height) / 2, width: 4, height: height)
                context.fill(Path(roundedRect: rect, cornerRadius: 2), with: .color(.brand.opacity(0.35 + 0.65 * Double(index) / Double(count))))
            }
        }
        .animation(.linear(duration: 0.08), value: levels)
        .accessibilityHidden(true)
    }
}

/// A slow glow that shows the app is listening.
struct VoiceBackground: View {
    var isListening: Bool
    @State private var isWide = false
    var body: some View {
        ZStack {
            Color(light: 0xEEF2FE, dark: 0x17181C)
            RadialGradient(colors: [Color(light: 0xB9CBFF, dark: 0x2C4691), .clear], center: .init(x: isWide ? 0.75 : 0.95, y: isWide ? 0.95 : 0.8), startRadius: 10, endRadius: isWide ? 560 : 420)
            RadialGradient(colors: [Color(light: 0xD9CCFF, dark: 0x352C63), .clear], center: .init(x: isWide ? 0.1 : 0.25, y: 0.75), startRadius: 10, endRadius: isWide ? 380 : 300).opacity(0.8)
        }
        .ignoresSafeArea()
        .animation(isListening ? .easeInOut(duration: 4).repeatForever(autoreverses: true) : .easeOut(duration: 0.6), value: isWide)
        .onAppear { isWide = isListening }
        .onChange(of: isListening) { _, value in isWide = value }
    }
}
