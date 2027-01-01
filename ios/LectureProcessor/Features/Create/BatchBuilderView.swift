import SwiftUI

/// The form for a batch: pick many files at once, check the rows and start.
struct BatchBuilderView: View {
    var mode: BatchMode
    var instant: Bool
    @State private var batch: BatchModel
    @State private var center: CreateCenter
    @State private var picking = false
    @State private var editing: BatchRow?
    @State private var confirmReset = false
    @State private var appliedSpeed = false
    @Environment(AppSession.self) private var session
    @Environment(Router.self) private var router

    init(mode: BatchMode, instant: Bool) {
        self.mode = mode
        self.instant = instant
        let center = CreateCenter.current()
        _center = State(initialValue: center)
        _batch = State(initialValue: center.batch(mode))
    }

    var body: some View {
        ScrollViewReader { proxy in
            Screen(maxWidth: Platform.isMac ? Metrics.wideWidth : Metrics.readableWidth) {
                notices.id("notices")
                if Platform.isMac {
                    Columns {
                        Group { title; rows }.disabled(batch.upload != nil).column(spacing: 16)
                        Group { Group { speed; options }.disabled(batch.upload != nil); start }.column(spacing: 16)
                    }
                } else { Group { speed; title; rows; options }.disabled(batch.upload != nil) }
            }
            .onChange(of: batch.problem?.message) { _, message in if message != nil { withAnimation { proxy.scrollTo("notices", anchor: .center) } } }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { if !Platform.isMac { start } }
        .navigationTitle(loc("Batch · \(mode.title)"))
        .navigationBarTitleDisplayMode(.inline)
        .hidesTabBar()
        .toolbar {
            if !batch.isEmpty, batch.upload == nil {
                Button("Clear form", systemImage: "eraser") { confirmReset = true }
                    .alert("Clear this batch?", isPresented: $confirmReset) {
                        Button("Clear batch", role: .destructive) { batch.reset() }
                        Button("Cancel", role: .cancel) {}
                    } message: { Text("The title and all files are removed from the form. Recordings stay on this phone.") }
            }
        }
        .takesFiles(batch.pickedTypes.flatMap(\.types)) { urls in Task { await batch.add(urls) } }
        .fileImporter(isPresented: $picking, allowedContentTypes: batch.pickedTypes.flatMap(\.types), allowsMultipleSelection: true) { result in
            switch result {
            case .success(let urls): Task { await batch.add(urls) }
            case .failure(let error): batch.problem = .from(error)
            }
        }
        .sheet(item: $editing) { row in BatchRowEditor(batch: batch, row: row) }
        .onAppear {
            guard !appliedSpeed else { return }
            appliedSpeed = true
            if batch.upload == nil, batch.submissionID == nil { batch.instant = instant }
        }
        #if DEBUG
        .task { await CreateDemo.run(batch); if CreateDemo.opensRow { editing = batch.rows.last } }
        .modifier(CreateDemoScroll())
        #endif
        .onChange(of: batch.startedBatch) { _, id in if let id { open(id) } }
        .sensoryFeedback(.success, trigger: batch.startedBatch) { $1 != nil }
        .sensoryFeedback(.error, trigger: batch.problem?.message) { $1 != nil }
    }

    private var start: some View {
        CreateStartBar(label: batch.instant ? loc("Start instant batch") : loc("Start batch"), actions: batch.actions, overnight: !batch.instant,
                       missing: batch.missing, upload: batch.upload, blockedUntil: center.blockedUntil, start: batch.start, cancel: batch.cancelUpload)
    }

    private func open(_ id: String) {
        guard case .batch(let shown, _)? = router.paths[router.tab]?.last, shown == mode else { return }
        router.pop()
        router.open(.batchDetail(id, instant: batch.instant))
    }

    @ViewBuilder private var notices: some View {
        if let problem = batch.problem {
            Banner(verbatim: problem.message, tone: .danger, icon: "exclamationmark.triangle.fill") {
                if problem.needsCredits, !session.usesUnifiedCredits { Button("Get credits") { router.open(.credits) } }
            }
        }
        if batch.submissionID != nil, batch.upload == nil {
            Banner("The app did not see the end of the last upload. Start again without changes: a batch that already arrived is not charged twice.", tone: .warning, icon: "arrow.up.circle.badge.clock")
        }
    }

    // MARK: Speed and title

    private var speed: some View {
        VStack(alignment: .leading, spacing: 8) {
            Picker("Processing speed", selection: $batch.instant) {
                Text("Overnight").tag(false)
                Text("Instant").tag(true)
            }
            .pickerStyle(.segmented).labelsHidden()
            Text(batch.instant ? "Starts now, at the normal price. Two items run at the same time. At most 20 items." : isHalfPrice ? "Half the price. Results can take up to 24 hours. At most 100 items." : "Results can take up to 24 hours. At most 100 items.")
                .font(.app(.footnote)).foregroundStyle(Color.muted)
        }
    }
    private var isHalfPrice: Bool {
        guard let cost = session.costs[mode.creditAction], let overnight = cost.overnight else { return false }
        return overnight * 2 == cost.instant
    }

    private var title: some View {
        CreateSection("Batch title", hint: "Also the name of the folder in your library.") {
            TextField(mode.titlePlaceholder, text: Binding(get: { batch.title }, set: { batch.title = String($0.prefix(120)) }))
                .submitLabel(.done)
                .padding(12)
                .background(Color.surfaceSoft, in: .rect(cornerRadius: Metrics.smallRadius))
        }
    }

    // MARK: Rows

    private var rows: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle(mode.itemsTitle) { Text(verbatim: "\(batch.rows.count)").monospacedDigit().foregroundStyle(Color.muted) }
            Button { picking = true } label: {
                HStack(spacing: 12) {
                    if batch.adding != nil { ProgressView().frame(width: 40, height: 40) } else { IconTile(icon: "plus.rectangle.on.folder.fill") }
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Add files").font(.app(.headline)).foregroundStyle(Color.brand)
                        Text(verbatim: batch.adding ?? pickHint).font(.app(.footnote)).foregroundStyle(Color.muted)
                    }
                    Spacer(minLength: 0)
                }
                .multilineTextAlignment(.leading)
                .padding(14)
                .background(Color.brandSoft.opacity(0.55), in: .rect(cornerRadius: Metrics.radius))
                .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Color.brand.opacity(0.35), style: StrokeStyle(lineWidth: 1, dash: [5, 4])))
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(batch.adding != nil)
            ForEach(Array(batch.rows.enumerated()), id: \.element.id) { index, row in
                BatchRowCard(batch: batch, row: row, number: index + 1) { editing = row }
            }
            Button(mode.addItemLabel, systemImage: "plus") { withAnimation(.snappy) { batch.addRow() } }
                .font(.app(.subheadline).weight(.semibold)).frame(minHeight: 44)
                .disabled(batch.rows.count >= BatchMode.maxRows(instant: batch.instant))
        }
    }

    private var pickHint: String {
        switch mode {
        case .lectureNotes: loc("Choose all slides and recordings at once. Files with matching names are put together.")
        case .slidesOnly: loc("Choose several PDF or PPTX files at once.")
        case .interview, .audioTranscription: loc("Choose several recordings at once.")
        case .textCombine: loc("Choose all .txt files at once. Slide text and transcripts with matching names are put together.")
        }
    }

    // MARK: Settings

    private var options: some View {
        Group {
            if mode.hasStudyTools {
                CreateSection("Study tools", hint: "For all items. You can change this for one item.") { CreateStudyToolsEditor(tools: $batch.tools) }
            }
            VStack(alignment: .leading, spacing: 10) {
                CreateLanguageEditor(language: $batch.language)
                Divider()
                Toggle(isOn: $batch.combinedDocument) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("One combined Word document").font(.app(.subheadline).weight(.semibold))
                        Text("Added to the ZIP, next to the separate files.").font(.app(.caption)).foregroundStyle(Color.muted)
                    }
                }
                .tint(.brandFill)
                .frame(minHeight: 44)
            }
            .card()
        }
    }
}

/// A row in the batch form. Tapping opens the editor with all options.
private struct BatchRowCard: View {
    var batch: BatchModel
    var row: BatchRow
    var number: Int
    var edit: () -> Void
    @Environment(AppSession.self) private var session

    var body: some View {
        Button(action: edit) {
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .firstTextBaseline) {
                    Text(verbatim: "\(batch.mode.itemName) \(number)").font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink)
                    Spacer()
                    if let price = session.cost(of: batch.actions(row), overnight: !batch.instant), price > 0 {
                        Text("\(price) credits").font(.app(.footnote)).foregroundStyle(Color.muted)
                    }
                    Image(systemName: "chevron.right").font(.app(.caption).weight(.semibold)).foregroundStyle(Color.muted.opacity(0.6)).accessibilityHidden(true)
                }
                if batch.mode.needsSlides { slot("Add slides", icon: "doc.fill", file: row.files[.slides], busy: row.adding.contains(.slides)) }
                if batch.mode.needsAudio { audio }
                if batch.mode.needsText {
                    slot("Add slide text", icon: "doc.text.fill", file: row.files[.slideText], busy: row.adding.contains(.slideText), optional: row.files[.transcript] != nil)
                    slot("Add a transcript", icon: "text.quote", file: row.files[.transcript], busy: row.adding.contains(.transcript), optional: row.files[.slideText] != nil)
                }
                if row.guessed { Label("Matched by order. Check that these files belong together.", systemImage: "questionmark.circle.fill").font(.app(.footnote)).foregroundStyle(Tone.warning.ink) }
                if let problem = row.problem ?? row.audio.problem { Label { Text(verbatim: problem) } icon: { Image(systemName: "exclamationmark.triangle.fill") }.font(.app(.footnote)).foregroundStyle(Tone.danger.ink) }
                badges
            }
            .multilineTextAlignment(.leading)
            .card(padding: 14)
        }
        .buttonStyle(.plain)
        .contextMenu {
            Button("Edit", systemImage: "slider.horizontal.3", action: edit)
            Button("Remove", systemImage: "trash", role: .destructive) { withAnimation(.snappy) { batch.remove(row) } }
        }
        .accessibilityAction(named: "Remove") { batch.remove(row) }
    }

    @ViewBuilder private var badges: some View {
        if row.tools != nil || !row.extras.isEmpty {
            FlowLayout(spacing: 6) {
                if let tools = row.tools { Badge(verbatim: tools.summary, tone: .brand, icon: "slider.horizontal.3") }
                ForEach(CreateInterviewExtra.allCases.filter(row.extras.contains)) { Badge($0.title, tone: .violet) }
            }
        }
    }

    @ViewBuilder private var audio: some View {
        if let activity = row.audio.activity { line(icon: nil, text: Text(verbatim: activity), tone: .muted) }
        else if let audio = row.audio.audio { line(icon: "waveform", text: Text(verbatim: audio.name), detail: audio.detail, tone: .ink) }
        else if !row.audio.address.isEmpty { line(icon: "link", text: Text("Imported when the batch starts"), tone: .ink) }
        else { line(icon: "waveform", text: Text("Add a recording"), tone: .brand, adds: true) }
    }

    @ViewBuilder private func slot(_ title: LocalizedStringKey, icon: String, file: CreateFile?, busy: Bool, optional: Bool = false) -> some View {
        if busy { line(icon: nil, text: Text("Adding the file…"), tone: .muted) }
        else if let file { line(icon: icon, text: Text(verbatim: file.name), detail: Format.bytes(file.size), tone: .ink) }
        else { line(icon: icon, text: optional ? Text("\(Text(title)) (optional)") : Text(title), tone: optional ? .muted : .brand, adds: true) }
    }

    private func line(icon: String?, text: Text, detail: String? = nil, tone: Color, adds: Bool = false) -> some View {
        HStack(spacing: 10) {
            Group { if let icon { Image(systemName: icon) } else { ProgressView().controlSize(.small) } }.frame(width: 22).foregroundStyle(tone == .ink ? Color.muted : tone)
            text.font(.app(.subheadline)).foregroundStyle(tone).lineLimit(1).truncationMode(.middle)
            Spacer(minLength: 0)
            if let detail { Text(verbatim: detail).font(.app(.caption)).foregroundStyle(Color.muted).lineLimit(1).layoutPriority(1) }
            else if adds { Image(systemName: "plus.circle.fill").foregroundStyle(tone) }
        }
    }
}

extension CreateStudyTools {
    var summary: String {
        switch features {
        case "both": loc("Flashcards \(Self.label(flashcardAmount)) · Test \(Self.label(questionAmount))")
        case "flashcards": loc("Flashcards \(Self.label(flashcardAmount))")
        case "test": loc("Test \(Self.label(questionAmount))")
        default: loc("Only notes")
        }
    }
    private static func label(_ amount: String) -> String { amount == "auto" ? loc("auto") : amount }
}

/// Files and options of one row.
private struct BatchRowEditor: View {
    var batch: BatchModel
    @Bindable var row: BatchRow
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Screen {
                if batch.mode.needsSlides {
                    CreateSection("Slides", hint: "PDF or PPTX · at most 50 MB") { document(.slides, kind: .slides, label: "Choose slides", icon: "doc.fill") }
                }
                if batch.mode.needsAudio {
                    CreateSection("Recording", hint: "MP3, M4A, WAV, WEBM or a video · at most 500 MB") {
                        CreateAudioPicker(slot: row.audio, recordingName: recordingName, allowsLink: batch.mode.allowsLink)
                        let others = batch.rows.filter { $0.id != row.id && $0.audio.audio != nil }
                        if batch.mode.needsSlides, row.audio.audio != nil, !others.isEmpty {
                            Menu("Swap with another item", systemImage: "arrow.up.arrow.down") {
                                ForEach(others) { other in Button("\(batch.label(other)): \(other.audio.audio?.name ?? "")") { batch.swapAudio(row, other) } }
                            }
                            .font(.app(.subheadline).weight(.semibold)).frame(minHeight: 44)
                        }
                    }
                }
                if batch.mode.needsText {
                    CreateSection("Slide text", hint: "A .txt file · at most 2 MB") { document(.slideText, kind: .text, label: "Choose slide text", icon: "doc.text.fill") }
                    CreateSection("Transcript", hint: "A .txt file · at most 2 MB") { document(.transcript, kind: .text, label: "Choose a transcript", icon: "text.quote") }
                }
                if let problem = row.problem { Banner(verbatim: problem, tone: .danger, icon: "exclamationmark.triangle.fill") }
                if batch.mode == .interview { CreateSection("Extras") { CreateExtrasEditor(extras: $row.extras, overnight: !batch.instant) } }
                if batch.mode.hasStudyTools {
                    CreateSection("Study tools") {
                        Toggle("Different settings for this item", isOn: Binding(get: { row.tools != nil }, set: { row.tools = $0 ? batch.tools : nil }))
                            .font(.app(.subheadline).weight(.semibold)).tint(.brandFill).frame(minHeight: 44)
                        if row.tools != nil {
                            Divider()
                            CreateStudyToolsEditor(tools: Binding(get: { row.tools ?? batch.tools }, set: { row.tools = $0 }))
                        }
                    }
                }
                DeleteButton("Remove from the batch") { dismiss(); batch.remove(row) }
            }
            .navigationTitle(batch.label(row))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { ConfirmButton { dismiss() } } }
        }
        .onAppear { if row.guessed == true { row.guessed = false } }
    }

    private var recordingName: String { [batch.cleanTitle, batch.label(row)].filter { !$0.isEmpty }.joined(separator: " ") }

    private func document(_ field: BatchRow.Field, kind: CreateFileKind, label: LocalizedStringKey, icon: String) -> some View {
        CreateDocumentPicker(kind: kind, addLabel: label, icon: icon, file: row.files[field], adding: row.adding.contains(field),
                             choose: { batch.choose($0, field, for: row) }, remove: { batch.removeFile(field, from: row) }) { row.problem = $0.message }
    }
}
