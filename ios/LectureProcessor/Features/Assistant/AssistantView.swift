import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// Claude or ChatGPT with knowledge of the user's planning, studying and training.
struct AssistantView: View {
    @State private var model = AssistantModel.shared
    @State private var text = ""
    @State private var files: [AssistantFile] = []
    @State private var showsSettings = false
    @State private var handing: AssistantJob?
    @State private var showsCamera = false
    @State private var showsFiles = false
    @State private var showsPhotos = false
    @State private var photos: [PhotosPickerItem] = []
    /// A job that starts as soon as its screenshots are chosen.
    @State private var pending: AssistantJob?
    @State private var editing: (entry: UUID, change: UUID, draft: PlannerDraft)?
    @State private var error: APIError?
    @FocusState private var isTyping: Bool
    @Environment(\.dismiss) private var dismiss
    @Environment(Router.self) private var router

    var body: some View {
        NavigationStack {
            Group { if model.isEmpty { start } else { conversation } }
                .background(Color.canvas)
                .safeAreaInset(edge: .bottom, spacing: 0) { if model.hasKey { composer } else if !model.isEmpty { after } }
                .navigationTitle("Assistant")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { toolbar }
        }
        .sheet(isPresented: $showsSettings) { AssistantSettingsView(model: model) }
        .sheet(item: $handing) { AssistantHandoffSheet(job: $0) }
        .sheet(isPresented: Binding(get: { editing != nil }, set: { if !$0 { editing = nil } })) {
            if let editing { PlannerEditor(editing.draft, onChange: { model.replace(editing.change, in: editing.entry, with: $0) }, onRemove: { model.toggle(editing.change, in: editing.entry) }) }
        }
        .fullScreenCover(isPresented: $showsCamera) { CameraPicker { add($0) }.ignoresSafeArea() }
        .photosPicker(isPresented: $showsPhotos, selection: $photos, maxSelectionCount: 8, matching: .images)
        .fileImporter(isPresented: $showsFiles, allowedContentTypes: [.pdf, .image]) { result in if case .success(let url) = result { add(url) } }
        .takesFiles(model.hasKey ? [.pdf, .image] : []) { $0.forEach { add($0) } }
        .onChange(of: photos) { _, items in guard !items.isEmpty else { return }; photos = []; Task { await use(items) } }
        .errorAlert($error)
        .sensoryFeedback(.success, trigger: model.waiting) { old, new in old == nil && new != nil }
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .cancellationAction) { CloseButton { dismiss() } }
        ToolbarItem(placement: .principal) {
            Menu {
                Picker("Provider", selection: $model.provider) { ForEach(AssistantProvider.allCases) { Text(verbatim: $0.name).tag($0) } }
                if model.hasKey { Picker("Model", selection: Binding(get: { model.model.id }, set: { model.choose(model.provider.model($0)) })) { ForEach(model.provider.models) { Text(verbatim: $0.name).tag($0.id) } } }
            } label: {
                HStack(spacing: 5) { Text(verbatim: model.hasKey ? model.model.name : model.provider.name).font(.app(.headline)); Image(systemName: "chevron.down").font(.app(.caption).weight(.bold)) }.foregroundStyle(Color.ink)
            }
        }
        ToolbarItem(placement: .topBarTrailing) {
            if model.isEmpty { Button("Assistant settings", systemImage: "gearshape") { showsSettings = true }.tint(.ink) } else {
                Menu("More", systemImage: "ellipsis") {
                    Button("New conversation", systemImage: "square.and.pencil") { withAnimation { model.reset() } }
                    Button("Assistant settings", systemImage: "gearshape") { showsSettings = true }
                    if model.cost > 0 { Section { Text("This conversation: about \(model.cost.formatted(.currency(code: "USD").precision(.fractionLength(model.cost < 0.1 ? 3 : 2)).locale(AppLanguage.current)))") } }
                }
                .tint(.ink)
            }
        }
    }

    // MARK: Start

    private var start: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if let waiting = AssistantDesk.shared.current { AssistantWaitingCard(waiting: waiting) }
                VStack(alignment: .leading, spacing: 4) {
                    Text("What shall we do?").font(.app(.title2).bold()).foregroundStyle(Color.ink)
                    Text(model.hasKey ? "Hold a job to do it in the Claude or ChatGPT app instead." : "\(model.provider.name) does the thinking, you decide here what changes.").font(.app(.subheadline)).foregroundStyle(Color.muted)
                }
                let jobs = AssistantJob.all(training: AppSession.shared.isAdmin), training = jobs.filter(\.isTraining), others = jobs.filter { !$0.isTraining }
                // The jobs of the tab this was opened from come first.
                if training.isEmpty { list(others) } else if router.assistantTab == .training { list(training, "Training"); list(others, "Planning and studying") } else { list(others, "Planning and studying"); list(training, "Training") }
                if AssistantDesk.shared.current == nil { AssistantPasteCard(model: model) }
            }
            .padding(16)
            .frame(maxWidth: Metrics.readableWidth)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
    }

    private func list(_ jobs: [AssistantJob], _ title: LocalizedStringKey? = nil) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            if let title { SectionTitle(title) }
            VStack(spacing: 0) {
                ForEach(jobs) { job in
                    row(job)
                    if job.id != jobs.last?.id { Divider().padding(.leading, 66) }
                }
            }
            .card(padding: 0)
        }
    }

    @ViewBuilder private func row(_ job: AssistantJob) -> some View {
        let label = HStack(spacing: 12) {
            IconTile(icon: job.icon, tone: job.tone, size: 40)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: job.title).font(.app(.body).weight(.medium)).foregroundStyle(Color.ink)
                Text(verbatim: job.detail).font(.app(.footnote)).foregroundStyle(Color.muted).lineLimit(2)
            }
            .multilineTextAlignment(.leading)
            Spacer(minLength: 0)
            Image(systemName: "chevron.right").font(.app(.footnote).weight(.semibold)).foregroundStyle(Color.muted.opacity(0.6))
        }
        .padding(14).contentShape(.rect)
        if model.hasKey { Button { begin(job) } label: { label }.buttonStyle(.plain).contextMenu { Button("In the Claude or ChatGPT app", systemImage: "arrow.up.forward.app") { handing = job } } } else { Button { handing = job } label: { label }.buttonStyle(.plain) }
    }
    private func begin(_ job: AssistantJob) {
        switch job.needs {
        case .nothing: model.send(job.prompt, title: job.title)
        case .words(let start): text = start; isTyping = true
        case .screenshots: pending = job; showsPhotos = true
        case .file(let start): pending = nil; text = start; if CameraPicker.isAvailable { showsCamera = true } else if Platform.isMac { showsFiles = true } else { showsPhotos = true }
        }
    }

    /// Below a pasted answer, when there is no conversation in the app itself.
    private var after: some View {
        HStack(spacing: 12) {
            Button { withAnimation { model.reset() } } label: { Label("All jobs", systemImage: "chevron.left").frame(maxWidth: .infinity) }.buttonStyle(.secondary)
            PasteButton(payloadType: String.self) { texts in if let text = texts.first { Task { @MainActor in await model.paste(text) } } }.labelStyle(.titleAndIcon).buttonBorderShape(.capsule).tint(.brandFill)
        }
        .padding(.horizontal, 16).padding(.vertical, 10).background(.bar)
    }

    // MARK: Conversation

    private var conversation: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 16) {
                    ForEach(model.entries) { entry in view(entry).id(entry.id) }
                    if model.isRunning, model.waiting == nil { AssistantThinking().id("thinking") }
                    Color.clear.frame(height: 1).id("end")
                }
                .padding(16)
                .frame(maxWidth: Metrics.readableWidth)
                .frame(maxWidth: .infinity)
                .animation(.smooth(duration: 0.25), value: model.entries.count)
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: model.entries.count) { withAnimation(.smooth) { proxy.scrollTo("end", anchor: .bottom) } }
        }
    }

    @ViewBuilder private func view(_ entry: AssistantModel.Entry) -> some View {
        switch entry.content {
        case .user(let text, let names):
            VStack(alignment: .trailing, spacing: 6) {
                ForEach(names, id: \.self) { Label($0, systemImage: "paperclip").font(.app(.footnote)).foregroundStyle(Color.muted).lineLimit(1) }
                if !text.isEmpty { Text(verbatim: text).foregroundStyle(Color.ink).padding(.horizontal, 14).padding(.vertical, 10).background(Color.brandSoft, in: .rect(cornerRadius: 18)).textSelection(.enabled) }
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
            .padding(.leading, 48)
        case .answer(let text): MarkdownView(text).foregroundStyle(Color.ink).textSelection(.enabled)
        case .step(let step): Label { Text(step.text) } icon: { Image(systemName: step.icon) }.font(.app(.footnote).weight(.medium)).foregroundStyle(Color.muted)
        case .proposal(let proposal):
            AssistantProposalCard(proposal: proposal, toggle: { model.toggle($0, in: entry.id) }, edit: { editing = (entry.id, $0, $1) }, decide: { model.decide(entry.id, approve: $0) })
        case .problem(let message, let canRetry):
            Banner(verbatim: message, tone: .danger, icon: "exclamationmark.triangle.fill") { if canRetry { Button("Try again") { model.retry() } } }
        }
    }

    // MARK: Writing

    private var composer: some View {
        VStack(spacing: 8) {
            if !files.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(Array(files.enumerated()), id: \.offset) { index, file in
                            HStack(spacing: 6) {
                                Image(systemName: file.isPDF ? "doc.fill" : "photo")
                                Text(verbatim: file.name).lineLimit(1).frame(maxWidth: 140)
                                Button("Remove", systemImage: "xmark") { files.remove(at: index) }.labelStyle(.iconOnly).font(.app(.caption2).weight(.bold)).buttonStyle(AreaButtonStyle(width: 36, height: 36))
                            }
                            .font(.app(.footnote).weight(.medium)).foregroundStyle(Color.inkSoft).padding(.leading, 12).background(Color.surfaceSoft, in: .capsule)
                        }
                    }
                }
            }
            HStack(alignment: .bottom, spacing: 8) {
                Menu {
                    if CameraPicker.isAvailable { Button("Take a photo", systemImage: "camera") { showsCamera = true } }
                    Button("Photos", systemImage: "photo.on.rectangle") { pending = nil; showsPhotos = true }
                    Button("PDF or file", systemImage: "doc") { showsFiles = true }
                } label: { Image(systemName: "plus").font(.app(.headline)).foregroundStyle(Color.ink).frame(width: 44, height: 44).background(Color.surfaceSoft, in: .circle) }
                .accessibilityLabel("Add a file")
                TextField("Ask or instruct…", text: $text, axis: .vertical).lineLimit(1...6).focused($isTyping).returnSends { if canSend, !model.isRunning { send() } }.padding(.horizontal, 14).padding(.vertical, 11).background(Color.surfaceSoft, in: .rect(cornerRadius: 22))
                Button(model.isRunning ? "Stop" : "Send", systemImage: model.isRunning ? "stop.fill" : "arrow.up") { if model.isRunning { model.stop() } else { send() } }
                    .labelStyle(.iconOnly).font(.app(.headline).weight(.bold)).foregroundStyle(.white).buttonStyle(AreaButtonStyle(width: 44, height: 44)).background(Color.brandFill.opacity(canSend || model.isRunning ? 1 : 0.4), in: .circle).disabled(!canSend && !model.isRunning)
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(.bar)
    }
    private func use(_ items: [PhotosPickerItem]) async {
        let job = pending
        pending = nil
        for item in items { if let data = try? await item.loadTransferable(type: Data.self), let image = PlatformImage(data: data) { add(image) } }
        guard let job, !files.isEmpty else { return }
        model.send(job.prompt, files: files, title: job.title)
        files = []
    }
    private var canSend: Bool { !text.trimmed.isEmpty || !files.isEmpty }
    private func send() {
        model.send(text, files: files)
        (text, files, isTyping) = ("", [], false)
    }

    private func add(_ image: PlatformImage) { if let file = AssistantFile.image(image, number: files.count + 1) { files.append(file) } }
    private func add(_ url: URL) {
        let isOpen = url.startAccessingSecurityScopedResource()
        defer { if isOpen { url.stopAccessingSecurityScopedResource() } }
        guard let data = try? Data(contentsOf: url) else { error = APIError(message: loc("This file could not be opened.")); return }
        if UTType(filenameExtension: url.pathExtension)?.conforms(to: .pdf) == true {
            guard data.count <= 20_000_000 else { error = APIError(message: loc("A PDF can be up to 20 MB here.")); return }
            files.append(AssistantFile(name: url.lastPathComponent, type: "application/pdf", data: data))
        } else if let image = PlatformImage(data: data) { add(image) } else { error = APIError(message: loc("This file could not be opened.")) }
    }
}

extension AssistantModel.AssistantStep {
    var text: LocalizedStringKey {
        switch self {
        case .planning: "Looked at your planning"
        case .freeTime: "Looked for free time"
        case .searching: "Searched your items"
        case .study: "Looked at your study packs"
        case .pack: "Read a study pack"
        case .focus: "Looked at your focus time"
        case .voice: "Read your voice notes"
        case .training: "Looked at your training"
        case .running: "Looked at your runs"
        case .web: "Searched the web"
        }
    }
    var icon: String {
        switch self {
        case .planning: "calendar"
        case .freeTime: "clock"
        case .searching: "magnifyingglass"
        case .study: "graduationcap"
        case .pack: "book"
        case .focus: "timer"
        case .voice: "mic"
        case .training: "dumbbell"
        case .running: "figure.run"
        case .web: "globe"
        }
    }
}

private struct AssistantThinking: View {
    @State private var isBright = false
    var body: some View {
        HStack(spacing: 8) { Image(systemName: "sparkles"); Text("Working on it…") }
            .font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.brand).opacity(isBright ? 1 : 0.45)
            .onAppear { withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) { isBright = true } }
    }
}

/// What the assistant wants to change. Every line can be switched off or changed first.
struct AssistantProposalCard: View {
    var proposal: AssistantProposal
    var toggle: (UUID) -> Void
    var edit: (UUID, PlannerDraft) -> Void
    var decide: (Bool) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                Image(systemName: proposal.state == .done ? "checkmark.circle.fill" : proposal.state == .declined ? "xmark.circle.fill" : "wand.and.sparkles").foregroundStyle(proposal.state == .done ? Tone.success.ink : proposal.state == .declined ? Color.muted : .brand)
                Text(verbatim: proposal.summary.isEmpty ? loc("Proposal") : proposal.summary).font(.app(.headline)).foregroundStyle(Color.ink)
            }
            .padding(14)
            ForEach(proposal.changes) { change in
                Divider().padding(.leading, 14)
                row(change)
            }
            if proposal.state == .open || proposal.state == .saving {
                Divider()
                HStack(spacing: 10) {
                    Button("Do not do this") { decide(false) }.font(.app(.headline)).foregroundStyle(Color.inkSoft).buttonStyle(AreaButtonStyle(width: 44, height: 48, isWide: true)).background(Color.surfaceSoft, in: .rect(cornerRadius: 14))
                    Button { decide(true) } label: { Group { if proposal.state == .saving { ProgressView().tint(.white) } else { Text(proposal.changes.count == 1 ? "Agree" : "Do \(proposal.chosen)") } }.font(.app(.headline)).foregroundStyle(.white).frame(maxWidth: .infinity, minHeight: 48).background(Color.brandFill.opacity(proposal.chosen == 0 ? 0.4 : 1), in: .rect(cornerRadius: 14)) }.disabled(proposal.chosen == 0)
                }
                .buttonStyle(.plain).disabled(proposal.state == .saving).padding(14)
            } else if proposal.state == .declined { Text("Not carried out").font(.app(.footnote)).foregroundStyle(Color.muted).padding([.horizontal, .bottom], 14) }
        }
        .background(Color.surface, in: .rect(cornerRadius: Metrics.radius))
        .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(proposal.state == .open ? Color.brand.opacity(0.5) : .line, lineWidth: 1))
    }

    private func row(_ change: AssistantChange) -> some View {
        let isOpen = proposal.state == .open
        return HStack(alignment: .top, spacing: 4) {
            Button { if let draft = change.draft { edit(change.id, draft) } } label: {
                HStack(alignment: .top, spacing: 12) {
                    Image(systemName: change.icon).font(.app(.subheadline).weight(.semibold)).foregroundStyle(change.tone.ink).frame(width: 30, height: 30).background(change.tone.soft, in: .circle)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(verbatim: change.title).font(.app(.body).weight(.medium)).foregroundStyle(Color.ink).strikethrough(change.isRemoval)
                        ForEach(change.details, id: \.self) { Text(verbatim: $0).font(.app(.footnote)).foregroundStyle(Color.muted) }
                        if change.hasFailed, let outcome = change.outcome { Text(verbatim: outcome).font(.app(.footnote)).foregroundStyle(Tone.danger.ink) }
                    }
                    .multilineTextAlignment(.leading)
                    Spacer(minLength: 0)
                }
                .contentShape(.rect)
            }
            // Not `disabled`: that would make the text grey.
            .buttonStyle(.plain).allowsHitTesting(isOpen && change.draft != nil)
            if isOpen {
                Button { toggle(change.id) } label: { Image(systemName: change.isOn ? "checkmark.circle.fill" : "circle").font(.app(.title2)).foregroundStyle(change.isOn ? Color.brand : .muted).frame(width: 44, height: 44) }
                    .buttonStyle(.plain).accessibilityLabel(change.isOn ? "Included" : "Left out")
            } else if proposal.state == .done, change.isOn { Image(systemName: change.hasFailed ? "exclamationmark.triangle.fill" : "checkmark").foregroundStyle(change.hasFailed ? Tone.danger.ink : Tone.success.ink).frame(width: 44, height: 30) }
        }
        .padding(.leading, 14).padding(.trailing, 6).padding(.vertical, 10)
        .opacity(change.isOn ? 1 : 0.45)
    }
}

extension AssistantChange {
    var draft: PlannerDraft? { switch action { case .create(let draft), .update(let draft): draft; default: nil } }
    var isRemoval: Bool { if case .delete = action { true } else { false } }
    var icon: String {
        switch action {
        case .create(let draft): draft.kind == .task ? "plus" : "calendar.badge.plus"
        case .update: "pencil"
        case .complete: "checkmark"
        case .delete: "trash"
        case .pack: "rectangle.on.rectangle.angled"
        case .routine: "dumbbell"
        case .run: "figure.run"
        case .race: "flag.checkered"
        case .runPlan: "calendar"
        case .maxHeartRate: "heart"
        }
    }
    var tone: Tone {
        switch action {
        case .create, .pack, .routine, .run, .race, .runPlan, .maxHeartRate: .brand
        case .update: .warning
        case .complete: .success
        case .delete: .danger
        }
    }
    var title: String {
        switch action {
        case .create(let draft), .update(let draft): draft.title
        case .complete(let item), .delete(let item): item.title
        case .pack(let body): body.title.string
        case .routine(let routine): routine.name
        case .run(let run): "\(run.kind.name) · \(RunFormat.km(run.km))"
        case .race(let race): race.name
        case .runPlan(let items): loc("Running plan with \(items.count) runs")
        case .maxHeartRate(let value): loc("Maximum heart rate \(value)")
        }
    }
    /// What is new or different, one line each.
    var details: [String] {
        switch action {
        case .create(let draft):
            var parts: [String] = []
            if draft.start != nil { parts.append(PlannerText.when(draft.start, draft.end, hasTime: draft.hasTime)) }
            if let rule = draft.repeats { parts.append(rule.name) }
            if let place = draft.place { parts.append(place.name) }
            if draft.priority != .none { parts.append(draft.priority.name) }
            return [parts.joined(separator: " · "), draft.notes.trimmed].filter { !$0.isEmpty }
        case .update(let draft):
            guard let old = draft.original else { return [] }
            var lines: [String] = []
            if old.title != draft.title { lines.append(loc("Was: \(old.title)")) }
            if old.start != draft.start || old.hasTime != draft.hasTime || (draft.hasTime && old.end != draft.end && draft.kind == .event) { lines.append("\(PlannerText.when(old.start, old.end, hasTime: old.hasTime)) → \(PlannerText.when(draft.start, draft.end, hasTime: draft.hasTime))") }
            if old.priority != draft.priority { lines.append("\(old.priority.name) → \(draft.priority.name)") }
            if old.place != draft.place?.name ?? "" { lines.append(loc("Place: \(draft.place?.name ?? loc("None"))")) }
            if old.repeats != draft.repeats { lines.append(draft.repeats?.name ?? loc("No longer repeats")) }
            if old.notes != draft.notes { lines.append(loc("Notes changed")) }
            if let list = draft.listID, list != old.list.id, let name = (PlannerStore.shared.lists + PlannerStore.shared.calendars).first(where: { $0.id == list })?.name { lines.append("\(old.list.name) → \(name)") }
            return lines
        case .complete: return [loc("Tick off")]
        case .delete(let item): return [loc("Delete"), item.isRepeating && item.kind == .task ? loc("The task and all its repeats are deleted.") : ""].filter { !$0.isEmpty }
        case .pack(let body): return [loc("\(body.flashcards.array.count) flashcards, \(body.test_questions.array.count) questions")] + body.flashcards.array.prefix(3).map { "• " + $0.front.string }
        case .run(let run):
            var parts = [Format.duration(Double(run.seconds)), "\(RunFormat.pace(run.pace))/km"]
            if let rate = run.heartRate { parts.append(loc("heart rate \(rate)")) }
            var lines = ["\(RunFormat.day(run.date)) \(run.date.formatted(.dateTime.hour().minute().locale(AppLanguage.current)))", parts.joined(separator: " · ")]
            if !run.splits.isEmpty { lines.append(loc("\(run.splits.count) splits")) }
            if let remark { lines.append(remark) }
            return lines
        case .race(let race): return [[RunFormat.day(race.date), RunFormat.km(race.km), race.goalSeconds.map { loc("goal \(Format.duration(Double($0)))") } ?? loc("goal: finish")].joined(separator: " · ")]
        case .maxHeartRate: return [loc("Used to see how easy your runs are")]
        case .runPlan(let items):
            let lines = items.prefix(12).map { [RunFormat.day($0.day), $0.title, $0.pace].filter { !$0.isEmpty }.joined(separator: " · ") }
            return (remark.map { [$0] } ?? []) + lines + (items.count > 12 ? [loc("and \(items.count - 12) more up to \(RunFormat.day(items.last?.day ?? .now))")] : [])
        case .routine(let routine): return routine.exercises.map { "\(WorkoutStore.shared.name(of: $0)): \($0.sets) × \($0.repMin)–\($0.repMax)\($0.startKg > 0 ? ", \(WorkoutFormat.kg($0.startKg))" : "")" }
        }
    }
}
