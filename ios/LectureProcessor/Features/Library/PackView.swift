import SwiftUI

/// One study pack: read and mark the notes, look through cards and questions, and start studying.
struct PackView: View {
    var packID: String

    enum Pane: String, Hashable { case notes, summary, sections, cards, questions, transcript, slides }
    enum Sheet: String, Identifiable { case outline, export, share, goal, rename, move; var id: String { rawValue } }

    @State private var model: PackModel
    @State private var pane: Pane?
    @State private var sheet: Sheet?
    @State private var editorStart: PackEditorStart?
    @State private var writing: Writing?
    @State private var translating: CardTranslationDraft?
    @State private var conflict: PackConflict?
    @State private var marker: NotesMarker?
    @State private var picker = NotesPicker()
    @State private var visible = VisibleNotes()
    @State private var lastColor = NotesHighlightColor.yellow
    @State private var target: NotesTarget?
    @State private var search = NotesSearch()
    @State private var hidesAnswers = false
    @State private var showsTitle = false
    @State private var headerHeight: CGFloat = .infinity
    @State private var isPastHeader = false
    @State private var confirmsDelete = false
    @State private var confirmsClear = false
    @State private var confirmsReset = false
    /// What the page is busy with, and then nothing else can be chosen.
    @State private var busy: LocalizedStringKey?
    @State private var isAddingPDF = false
    @State private var failure: APIError?
    @State private var picksPDF = false
    @FocusState private var searching: Bool
    @Environment(Router.self) private var router
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var store = LibraryStore.shared
    private var player = AudioPlayer.shared
    private var translations = CardTranslations.shared

    init(packID: String) {
        self.packID = packID
        _model = State(initialValue: PackModel(packID: packID))
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LoadState(value: model.pack, error: model.error, retry: { await model.load() }) { pack in
                    LazyVStack(alignment: .leading, spacing: 14, pinnedViews: .sectionHeaders) {
                        header(pack).onGeometryChange(for: CGFloat.self) { $0.size.height } action: { headerHeight = $0 }
                            .padding(.bottom, -14)
                        Color.clear.frame(height: 0).id("content")
                        Section { content(pack) } header: { paneBar(pack) }
                    }
                    .scrollTargetLayout()
                    .frame(maxWidth: Metrics.readableWidth)
                    .padding(.horizontal, 16)
                    .padding(.bottom, 24)
                    .frame(maxWidth: .infinity)
                }
            }
            .background(Color.canvas)
            .scrollDismissesKeyboard(.interactively)
            .onScrollTargetVisibilityChange(idType: String.self, threshold: 0.01) { visible.ids = $0 }
            .onScrollGeometryChange(for: Bool.self) { $0.contentOffset.y + $0.contentInsets.top > 44 } action: { _, scrolled in withAnimation(.easeInOut(duration: 0.15)) { showsTitle = scrolled } }
            .onScrollGeometryChange(for: Bool.self) { $0.contentOffset.y + $0.contentInsets.top > headerHeight } action: { _, past in isPastHeader = past }
            .onChange(of: target) { _, target in if let target { scroll(to: target, proxy) } }
            // Another part starts at its beginning, not halfway at the place where the last part was.
            .onChange(of: pane) { if isPastHeader { proxy.scrollTo("content", anchor: .top) } }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { if let pack = model.pack { bottomBar(pack) } }
        .navigationBarTitleDisplayMode(.inline)
        .navigationTitle(model.pack?.summary.displayTitle ?? "")
        .staysOnWhileReading(model.pack.map { current($0) == .notes && !model.document.isEmpty } ?? false)
        .toolbar { toolbar }
        .hidesTabBar()
        .reloads { await model.load() }
        .task(id: packID) {
            if model.packID != packID { model = PackModel(packID: packID); pane = nil; marker = nil; picker.clear(); search = NotesSearch(); busy = nil }
            await model.load()
            await store.start()
            applyDebugState()
        }
        .onDisappear { marker = nil; picker.clear(); Task { await model.sendHighlights() } }
        .sheet(item: $sheet, content: sheetContent)
        .sheet(item: $writing) { writing in
            WritingSheet(draft: writing.draft, cursor: writing.cursor) { Task { await model.finishWriting(writing.draft); conflict = model.notesDraft?.conflict } }
        }
        .sheet(item: $translating) { CardTranslationEditor(draft: $0) }
        .sheet(item: $conflict) { found in PackConflictSheet(conflict: found, packID: packID) { fields in Task { await model.resolve(found, keepingMine: fields); conflict = model.notesDraft?.conflict } } }
        .sheet(item: $editorStart, onDismiss: reload) { start in NavigationStack { PackEditorView(packID: packID, start: start, pack: model.recent) } }
        .alert("Delete “\(model.pack?.summary.displayTitle ?? "")”?", isPresented: $confirmsDelete) {
            Button("Delete pack", role: .destructive, action: delete)
            Button("Cancel", role: .cancel) {}
        } message: { Text(hasPDF ? "The notes, PDFs, cards, questions, progress and recording are removed. This cannot be undone." : "The notes, cards, questions, progress and recording are removed. This cannot be undone.") }
        .alert("Reset “\(model.pack?.summary.displayTitle ?? "")”?", isPresented: $confirmsReset) {
            Button("Reset pack", role: .destructive, action: reset)
            Button("Cancel", role: .cancel) {}
        } message: { Text(isInPlan ? "All cards and questions become new again, and the pack leaves your study plan. The pack itself and your streak stay. This cannot be undone." : "All cards and questions become new again. The pack itself and your streak stay. This cannot be undone.") }
        .overlay { if let busy { ProgressView(busy).padding(24).background(.regularMaterial, in: .rect(cornerRadius: 18)) } }
        .disabled(busy != nil)
        .alert("Remove all highlights?", isPresented: $confirmsClear) {
            Button("Remove all highlights", role: .destructive) { model.clearHighlights() }
            Button("Cancel", role: .cancel) {}
        } message: { Text("You can undo this while the pack stays open.") }
        .errorAlert($failure)
        .fileImporter(isPresented: $picksPDF, allowedContentTypes: [.pdf], allowsMultipleSelection: true, onCompletion: addPDF)
        .takesFiles([.pdf]) { addPDF(.success($0)) }
        .sensoryFeedback(.selection, trigger: pane)
    }

    // MARK: Header

    @ViewBuilder private func header(_ pack: LibraryPackDetail) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 8) {
                Text(verbatim: pack.summary.displayTitle).font(.app(.title2).bold()).foregroundStyle(Color.ink).accessibilityAddTraits(.isHeader)
                if !pack.summary.details.isEmpty { Text(verbatim: pack.summary.details.joined(separator: " · ")).font(.app(.subheadline)).foregroundStyle(Color.muted) }
                FlowLayout(spacing: 6) {
                    Badge(verbatim: pack.summary.kind.label, tone: pack.summary.kind.tone, icon: pack.summary.kind.icon)
                    if !pack.summary.folderID.isEmpty {
                        Button { router.goUp(to: .folder(pack.summary.folderID)) } label: { Badge(verbatim: pack.summary.folderName, icon: "folder.fill").padding(.vertical, 6).contentShape(.rect) }.buttonStyle(.plain).padding(.vertical, -6)
                    }
                    if store.plannedIDs.contains(pack.id) { Badge("In study plan", tone: .success, icon: "calendar") }
                    if let goal = pack.summary.dailyGoal { Badge(goal == 1 ? "1 card a day" : "\(goal) cards a day", icon: "target") }
                    ForEach(pack.summary.tags, id: \.self) { Badge(verbatim: $0, icon: "tag.fill") }
                }
            }
            .padding(.top, 4)
            if let savedAt = model.savedAt, let error = model.error {
                Banner("\(error.isOffline ? loc("You are offline.") : error.message) This is the copy from \(Format.dateTime(savedAt.timeIntervalSince1970)).", tone: .warning, icon: "wifi.slash")
            }
            if pack.summary.kind == .interview { InterviewCodingCard(packID: pack.id) }
            if pack.summary.kind == .voiceNote {
                NavigationLink(value: Route.voiceNote(pack.id)) { Label("Open in Voice notes", systemImage: "mic.fill") }.buttonStyle(.secondary(.success))
            }
            if !pack.cards.isEmpty || !pack.questions.isEmpty { StudyPanel(pack: pack, stats: model.stats, isPlanned: isInPlan) { editorStart = $0 == .test ? .questions : .cards } } else if ![.interview, .voiceNote].contains(pack.summary.kind) {
                Button { editorStart = .cards } label: { Label("Add flashcards", systemImage: "plus") }.buttonStyle(.secondary)
            }
            if pack.hasAudio {
                VStack(alignment: .leading, spacing: 4) {
                    AudioPlayerBar(id: pack.id, title: pack.summary.displayTitle) { try await model.audioURL() }
                    Text("The recording is temporary. Export the audio file to keep it.").font(.app(.caption)).foregroundStyle(Color.muted)
                }
                .card()
            } else if !pack.audioMessage.isEmpty {
                Label(pack.audioMessage, systemImage: "waveform.slash").font(.app(.footnote)).foregroundStyle(Color.muted)
            }
        }
    }

    private func panes(_ pack: LibraryPackDetail) -> [(pane: Pane, label: LocalizedStringKey)] {
        var panes: [(Pane, LocalizedStringKey)] = []
        panes.append((.notes, "Notes"))
        if !pack.cards.isEmpty { panes.append((.cards, "Flashcards \(pack.cards.count)")) }
        if !pack.questions.isEmpty { panes.append((.questions, "Questions \(pack.questions.count)")) }
        if !pack.interviewSummary.isEmpty { panes.append((.summary, "Summary")) }
        if !pack.interviewSections.isEmpty { panes.append((.sections, "Sections")) }
        if !pack.segments.isEmpty || pack.hasTranscriptSource { panes.append((.transcript, "Transcript")) }
        if pack.hasSlidesSource { panes.append((.slides, "Slide text")) }
        return panes
    }
    private func current(_ pack: LibraryPackDetail) -> Pane {
        let available = panes(pack).map(\.pane)
        // Without notes, the page opens with what there is.
        return pane.flatMap { available.contains($0) ? $0 : nil } ?? available.first { $0 != .notes || !pack.notes.trimmed.isEmpty || hasPDF } ?? .notes
    }

    private func paneBar(_ pack: LibraryPackDetail) -> some View {
        let selected = current(pack)
        return ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(panes(pack), id: \.pane) { item in
                        Button { select(item.pane) } label: {
                            Text(item.label).font(.app(.subheadline).weight(.semibold))
                                .foregroundStyle(selected == item.pane ? .white : Color.inkSoft)
                                .padding(.horizontal, 14).frame(minHeight: Metrics.chip)
                                .background(selected == item.pane ? Color.brandFill : .surface, in: .capsule)
                                .overlay(Capsule().strokeBorder(selected == item.pane ? .clear : Color.line))
                                .frame(minHeight: Metrics.chipArea)
                                .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(selected == item.pane ? .isSelected : [])
                        .id(item.pane)
                    }
                }
                .padding(.horizontal, 16)
            }
            .onChange(of: selected) { _, pane in withAnimation(.snappy) { proxy.scrollTo(pane, anchor: .center) } }
        }
        .padding(.vertical, 2)
        .background(Color.canvas)
        .padding(.horizontal, -16)
    }

    private func select(_ next: Pane) {
        withAnimation(reduceMotion ? nil : .snappy) { pane = next; marker = nil }
        picker.clear()
        endSearch()
    }

    // MARK: Content

    @ViewBuilder private func content(_ pack: LibraryPackDetail) -> some View {
        switch current(pack) {
        case .notes:
            notesNotice
            PackPDFList(packID: pack.id)
            // Reading the text of a book takes a while.
            if isAddingPDF { HStack(spacing: 12) { ProgressView(); Text("Adding PDF…").font(.app(.subheadline)).foregroundStyle(Color.muted) }.frame(maxWidth: .infinity, alignment: .leading).card() }
            if model.document.isEmpty, hasPDF {
                Button { write(pack, from: 0) } label: { Label("Write notes of your own", systemImage: "square.and.pencil") }.buttonStyle(.secondary)
            } else if model.document.isEmpty {
                EmptyState("No notes yet", message: "What you write here stays with this pack.", icon: "text.book.closed") {
                    Button("Write notes") { write(pack, from: 0) }.buttonStyle(.primaryCompact)
                    Button("Add PDF") { picksPDF = true }.controlSize(.large).disabled(isAddingPDF)
                }
            } else {
                if let notice = model.highlightNotice { Banner(verbatim: notice, tone: .warning, icon: "highlighter") }
                NotesParts(document: model.document, marks: marks, picker: picker, paint: { model.paint($0, $1) }, region: { model.region(at: $0) }, audio: audio(pack))
                // Below short notes there is only empty space: tapping it goes on writing, as in a notebook.
                if isShort(pack), marker == nil {
                    Button { write(pack, from: pack.notes.count) } label: {
                        Text("Continue writing").foregroundStyle(Color.muted).frame(maxWidth: .infinity, minHeight: 160, alignment: .topLeading).contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                }
            }
        case .summary: NotesTextPane(text: pack.interviewSummary)
        case .sections: NotesTextPane(text: pack.interviewSections)
        case .cards:
            ForEach(Array(pack.cards.enumerated()), id: \.offset) { index, card in
                CardRow(number: index + 1, card: translations.shown(card), packID: pack.id, level: level(index), hidesAnswer: hidesAnswers)
                    .contextMenu { Button("Edit flashcard", systemImage: "pencil") { if editsDutch(pack) { translating = CardTranslationDraft(card) } else { editorStart = .card(index) } } }
            }
        case .questions:
            ForEach(Array(pack.questions.enumerated()), id: \.offset) { index, question in
                QuestionRow(number: index + 1, question: translations.shown(question), hidesAnswer: hidesAnswers)
                    .contextMenu { Button("Edit question", systemImage: "pencil") { if editsDutch(pack) { translating = CardTranslationDraft(question) } else { editorStart = .question(index) } } }
            }
        case .transcript:
            if pack.segments.isEmpty { sourcePane(.transcript) } else {
                ForEach(Array(pack.segments.enumerated()), id: \.offset) { _, segment in
                    SegmentRow(segment: segment, canPlay: pack.hasAudio) { Task { await model.play(from: segment.start) } }
                }
            }
        case .slides: sourcePane(.slides)
        }
    }

    @ViewBuilder private var notesNotice: some View {
        switch model.notesState {
        case .waiting:
            Banner("Your notes are saved on this device and are sent when you are online.", tone: .warning, icon: "wifi.slash") { AsyncButton("Try again") { await model.sendNotes() }.buttonStyle(.roomy).frame(minHeight: 32) }
        case .failed(let message):
            Banner("Your notes are saved on this device, but not on the server. \(message)", tone: .danger, icon: "exclamationmark.triangle.fill") { AsyncButton("Try again") { await model.sendNotes() }.buttonStyle(.roomy).frame(minHeight: 32) }
        case .clash:
            Banner("These notes were also changed somewhere else. Your version is saved on this device.", tone: .warning, icon: "arrow.triangle.branch") { Button("Choose a version") { conflict = model.notesDraft?.conflict }.buttonStyle(.roomy).frame(minHeight: 32) }
        case .saved, .saving: EmptyView()
        }
    }

    private func isShort(_ pack: LibraryPackDetail) -> Bool { pack.notes.count < 1200 }

    /// Opens the notes for writing, at the place that is on screen.
    private func write(_ pack: LibraryPackDetail, from start: Int? = nil) {
        withAnimation(.snappy) { marker = nil }
        picker.clear()
        guard let draft = model.startWriting() else { return }
        // A draft that was kept can differ from what is on screen.
        writing = Writing(draft: draft, cursor: start.map { $0 > 0 ? draft.content.notes.count : 0 } ?? place(pack) ?? (isShort(pack) ? draft.content.notes.count : 0))
    }
    private func place(_ pack: LibraryPackDetail) -> Int? {
        guard isPastHeader else { return nil }
        // The first part is often half behind the bar at the top.
        let parts = visible.ids.compactMap { $0.hasPrefix("notes-") ? Int($0.dropFirst(6)) : nil }.sorted()
        return (parts.count > 2 ? parts[1] : parts.first).flatMap { model.document.place(of: $0, in: pack.notes) }
    }

    /// What is on screen is what gets edited.
    private func editsDutch(_ pack: LibraryPackDetail) -> Bool { translations.language == .dutch && translations.has(pack) }

    private func level(_ index: Int) -> String { model.stats.flatMap { $0.levels.indices.contains(index) ? $0.levels[index] : nil } ?? "" }

    private func sourcePane(_ source: PackModel.Source) -> some View {
        LoadState(value: model.sources[source], error: model.sourceErrors[source], retry: { await model.loadSource(source) }) { NotesTextPane(text: $0) }
            .task { await model.loadSource(source) }
    }

    private var marks: NotesMarks { NotesMarks(highlights: model.highlights, matches: search.matches, current: search.current, marker: marker, target: target) }

    private func audio(_ pack: LibraryPackDetail) -> NotesAudio? {
        guard pack.hasAudio, !pack.audioSections.isEmpty else { return nil }
        return NotesAudio(active: { model.activeSection }, isPlaying: { player.isPlaying && player.sourceID == pack.id },
                          has: { model.audioSection($0) != nil },
                          toggle: { index in if let section = model.audioSection(index) { Task { await model.play(from: section.start, section: index) } } })
    }

    private func scroll(to target: NotesTarget, _ proxy: ScrollViewProxy) {
        guard let block = model.document.block(at: target.range.lowerBound), let part = model.document.part(containing: block.id) else { return }
        // Brings the part into the lazy stack; its text view then scrolls to the exact line.
        proxy.scrollTo(NotesParts.anchor(part.id), anchor: part.kind == .table ? .center : .top)
    }

    // MARK: Bars

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        #if os(iOS)
        ToolbarItem(placement: .principal) {
            Text(verbatim: model.pack?.summary.displayTitle ?? "").font(.app(.headline)).lineLimit(1).opacity(showsTitle ? 1 : 0).accessibilityHidden(true)
        }
        #endif
        #if os(macOS)
        ToolbarItemGroup(placement: .primaryAction) { if let pack = model.pack { tools(pack) } }
        #endif
        ToolbarItemGroup(placement: .topBarTrailing) {
            if let pack = model.pack {
                Menu("More", systemImage: "ellipsis") {
                    Section {
                        Button("Edit pack", systemImage: "square.and.pencil") { editorStart = .details }
                        Button("Add PDF", systemImage: "doc.badge.plus") { picksPDF = true }.disabled(isAddingPDF)
                        Button("Share", systemImage: "person.crop.circle.badge.plus") { sheet = .share }
                        Button("Export", systemImage: "square.and.arrow.up") { sheet = .export }
                    }
                    Section {
                        Button("Rename", systemImage: "pencil") { sheet = .rename }
                        Button("Move to folder", systemImage: "folder") { sheet = .move }
                        if !pack.cards.isEmpty { Button("Daily card goal", systemImage: "target") { sheet = .goal } }
                        else if pack.summary.kind == .voiceNote { Button("Add flashcards", systemImage: "rectangle.on.rectangle.angled") { editorStart = .cards } }
                        if pack.summary.kind != .voiceNote {
                            if store.plannedIDs.contains(pack.id) { Button("Open study plan", systemImage: "calendar") { router.show(.study, .plan) } }
                            else { Button("Add to study plan", systemImage: "calendar.badge.plus") { router.open(.planGoal(nil, packIDs: [pack.id])) } }
                        }
                    }
                    Section {
                        if !pack.cards.isEmpty || !pack.questions.isEmpty { Button("Reset pack", systemImage: "arrow.counterclockwise") { confirmsReset = true } }
                        Button("Delete pack", systemImage: "trash", role: .destructive) { confirmsDelete = true }
                    }
                }.tint(.ink)
            }
        }
    }

    @ViewBuilder private func bottomBar(_ pack: LibraryPackDetail) -> some View {
        let isReading = current(pack) == .notes
        if search.isActive { bar { searchBar } } else if isReading, let pick = picker.pick { bar { pickBar(pick) } } else if marker != nil { bar { markerBar } }
        // On a Mac these stand at the top of the window.
        else if !Platform.isMac, isReading ? !model.document.isEmpty || player.sourceID == pack.id : [.cards, .questions].contains(current(pack)) || player.sourceID == pack.id { bar { mainBar(pack) } }
    }
    #if os(macOS)
    @ViewBuilder private func tools(_ pack: LibraryPackDetail) -> some View {
        switch current(pack) {
        case .notes where !model.document.isEmpty:
            if model.document.headings.count > 1 { Button("Contents", systemImage: "list.bullet.indent") { sheet = .outline }.help("Contents") }
            Button("Search in notes", systemImage: "magnifyingglass") { search.isActive = true; searching = true }.keyboardShortcut("f").help("Search in notes")
            Button("Mark text", systemImage: "highlighter") { withAnimation(.snappy) { marker = marker == nil ? .color(lastColor) : nil } }.help("Mark text")
            if !model.undoStack.isEmpty { Button("Undo", systemImage: "arrow.uturn.backward") { withAnimation(.snappy) { model.undo() } }.help("Undo") }
            Button("Edit notes", systemImage: "square.and.pencil") { write(pack) }.keyboardShortcut("e").help("Edit notes")
        case .cards, .questions:
            let isCards = current(pack) == .cards
            if translations.has(pack) { CardLanguageSwitch() }
            Button(hidesAnswers ? "Show answers" : "Hide answers", systemImage: hidesAnswers ? "eye" : "eye.slash") { withAnimation(.snappy) { hidesAnswers.toggle() } }.help(hidesAnswers ? "Show answers" : "Hide answers")
            Button(isCards ? "Edit cards" : "Edit questions", systemImage: "square.and.pencil") { editorStart = isCards ? .cards : .questions }.keyboardShortcut("e").help(isCards ? "Edit cards" : "Edit questions")
        default: EmptyView()
        }
    }
    /// A small panel that floats over the notes, for searching and marking.
    private func bar(@ViewBuilder _ content: () -> some View) -> some View {
        content()
            .padding(.horizontal, 14).padding(.vertical, 6)
            .frame(maxWidth: 560)
            .background(.regularMaterial, in: .rect(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Color.line))
            .shadow(color: .black.opacity(0.14), radius: 14, y: 5)
            .padding(.horizontal, 16).padding(.bottom, 12)
    }
    #else
    private func bar(@ViewBuilder _ content: () -> some View) -> some View {
        content()
            .dynamicTypeSize(...DynamicTypeSize.xLarge)
            .frame(maxWidth: Metrics.readableWidth)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity)
            .background(.bar)
            .overlay(alignment: .top) { Divider() }
    }
    #endif

    private func mainBar(_ pack: LibraryPackDetail) -> some View {
        HStack(spacing: 2) {
            switch current(pack) {
            case .notes where !model.document.isEmpty:
                if model.document.headings.count > 1 { BarButton("Contents", icon: "list.bullet.indent") { sheet = .outline } }
                BarButton("Search in notes", icon: "magnifyingglass") { search.isActive = true; searching = true }.command("f")
                BarButton("Mark text", icon: "highlighter") { withAnimation(.snappy) { marker = .color(lastColor) } }
                if !model.undoStack.isEmpty { BarButton("Undo", icon: "arrow.uturn.backward") { withAnimation(.snappy) { model.undo() } } }
            case .cards, .questions:
                BarButton(hidesAnswers ? "Show answers" : "Hide answers", icon: hidesAnswers ? "eye" : "eye.slash") { withAnimation(.snappy) { hidesAnswers.toggle() } }
                if translations.has(pack) { CardLanguageSwitch().padding(.leading, 6) }
            default: EmptyView()
            }
            if player.sourceID == pack.id {
                BarButton(player.isPlaying ? "Pause" : "Play", icon: player.isPlaying ? "pause.fill" : "play.fill") { player.toggle() }
            }
            Spacer(minLength: 6)
            // Studying and coding start with the panels at the top.
            switch current(pack) {
            case .notes where !model.document.isEmpty: BarAction("Edit notes", short: "Edit") { write(pack) }
            case .cards: BarAction("Edit cards", short: "Edit") { editorStart = .cards }
            case .questions: BarAction("Edit questions", short: "Edit") { editorStart = .questions }
            default: EmptyView()
            }
        }
    }

    private var markerBar: some View {
        VStack(spacing: 6) {
            Text(marker == .eraser ? "Tap a highlight or drag over it to clear it" : "Drag over text or tap a word to highlight it").font(.app(.footnote)).foregroundStyle(Color.muted)
            HStack(spacing: 2) {
                swatches(marker?.color) { marker = .color($0); lastColor = $0 }
                BarButton("Eraser", icon: marker == .eraser ? "eraser.fill" : "eraser") { marker = .eraser }
                Spacer(minLength: 0)
                BarButton("Undo", icon: "arrow.uturn.backward") { model.undo() }.disabled(model.undoStack.isEmpty)
                Menu {
                    Button("Redo", systemImage: "arrow.uturn.forward") { model.redo() }.disabled(model.redoStack.isEmpty)
                    Button("Remove all highlights", systemImage: "eraser", role: .destructive) { confirmsClear = true }.disabled(model.highlights.isEmpty)
                } label: { Image(systemName: "ellipsis").font(.app(.title3)).frame(width: 44, height: 44).contentShape(.rect) }
                .accessibilityLabel("More")
                Button { withAnimation(.snappy) { marker = nil } } label: { Text("Done").font(.app(.headline)).padding(.leading, 4).frame(minHeight: 44).contentShape(.rect) }
            }
        }
    }

    /// Colours for the selected text, or for the highlight that was tapped.
    private func pickBar(_ pick: NotesPick) -> some View {
        let color = pick.region.flatMap { NotesHighlights.color(model.highlights, in: $0) }
        return VStack(spacing: 6) {
            Text(pick.region == nil ? "Choose a colour to highlight the selected words" : "Choose a colour. Drag the handles first to change the size.").font(.app(.footnote)).foregroundStyle(Color.muted)
            HStack(spacing: 2) {
                swatches(color) { apply(pick, $0); lastColor = $0 }
                if pick.region != nil || model.highlights.contains(where: { $0.end > pick.range.lowerBound && $0.start < pick.range.upperBound }) {
                    BarButton("Remove highlight", icon: "eraser") { apply(pick, nil) }
                }
                Spacer(minLength: 0)
                Button { picker.clear() } label: { Text("Cancel").font(.app(.headline)).padding(.leading, 4).frame(minHeight: 44).contentShape(.rect) }
            }
        }
    }
    private func apply(_ pick: NotesPick, _ color: NotesHighlightColor?) {
        withAnimation(.snappy) { model.mark(pick, color) }
        picker.clear()
    }

    private func swatches(_ selected: NotesHighlightColor?, choose: @escaping (NotesHighlightColor) -> Void) -> some View {
        ForEach(NotesHighlightColor.allCases, id: \.self) { color in
            Button { choose(color) } label: {
                Circle().fill(color.color).frame(width: 28, height: 28)
                    .overlay(Circle().strokeBorder(selected == color ? Color.brand : .line, lineWidth: selected == color ? 3 : 1).padding(-4))
                    .frame(width: 44, height: 44).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(color.label)
            .accessibilityAddTraits(selected == color ? .isSelected : [])
        }
    }

    private var searchBar: some View {
        HStack(spacing: 4) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(Color.muted)
                TextField("Search in notes", text: $search.query).focused($searching).submitLabel(.search).autocorrectionDisabled()
                    .onSubmit { step(1) }
                    .onChange(of: search.query) { find() }
                if !search.query.isEmpty {
                    Text(verbatim: search.matches.isEmpty ? "0" : "\(search.index + 1)/\(search.matches.count)").font(.app(.footnote).monospacedDigit()).foregroundStyle(Color.muted)
                        .accessibilityLabel("\(search.matches.count) results")
                }
            }
            .padding(.horizontal, 12)
            .frame(minHeight: 44)
            .background(Color.surfaceSoft, in: .capsule)
            BarButton("Previous result", icon: "chevron.up") { step(-1) }.disabled(search.matches.isEmpty)
            BarButton("Next result", icon: "chevron.down") { step(1) }.disabled(search.matches.isEmpty)
            Button(action: endSearch) { Text("Done").font(.app(.headline)).frame(minHeight: 44).contentShape(.rect) }
        }
    }

    private func find() {
        search.matches = model.document.matches(search.query)
        search.index = 0
        show()
    }
    private func step(_ by: Int) {
        guard !search.matches.isEmpty else { return }
        search.index = (search.index + by + search.matches.count) % search.matches.count
        show()
    }
    private func show() { if let current = search.current { target = NotesTarget(range: current) } }
    private func endSearch() { search = NotesSearch(); searching = false }

    // MARK: Sheets

    @ViewBuilder private func sheetContent(_ sheet: Sheet) -> some View {
        if let pack = model.pack {
            switch sheet {
            case .outline:
                NotesOutline(headings: model.document.headings) { heading in
                    guard let block = model.document.blocks.first(where: { $0.id == heading.id }), !block.webRange.isEmpty else { return }
                    target = NotesTarget(range: block.webRange, toTop: true)
                }
            case .export: PackExportSheet(model: model, pack: pack)
            case .share: LibraryShareSheet(entity: .pack(pack.id), name: pack.summary.displayTitle)
            case .goal: PackGoalSheet(pack: pack, stats: model.stats, examDate: store.folder(pack.summary.folderID)?.examDate ?? "", onSaved: reload)
            case .rename: LibraryRenameSheet(title: "Rename pack", name: pack.summary.title) { try await store.update(pack.id, ["title": .string($0)]); await model.load() }
            case .move:
                FolderPicker(title: "Move to folder", selection: pack.summary.folderID) { folder in
                    try await store.move([pack.id], to: folder)
                    await model.load()
                    Toasts.shared.show(loc("Study pack moved."))
                }
            }
        }
    }

    private func reload() { Task { await model.load() } }

    private var hasPDF: Bool { !PDFShelf.shared.files(of: packID).isEmpty }
    private func addPDF(_ result: Result<[URL], any Error>) {
        guard !isAddingPDF else { return }
        Task {
            defer { isAddingPDF = false }
            do {
                PDFShelf.shared.activate()
                var added = 0, problems: [String] = []
                // One that cannot be opened does not stop the others.
                let urls = try result.get()
                (isAddingPDF, pane) = (true, .notes)
                for url in urls {
                    do {
                        let picked = try PickedFile(importing: url)
                        defer { try? FileManager.default.removeItem(at: picked.url.deletingLastPathComponent()) }
                        try await PDFShelf.shared.add(picked.url, packID: packID)
                        added += 1
                    } catch { problems.append("\(url.lastPathComponent): \(APIError.from(error).message)") }
                }
                if added > 0 { Toasts.shared.show(loc("PDF added. It is kept on this device.")) }
                if !problems.isEmpty { failure = APIError(message: problems.joined(separator: "\n\n")) }
            } catch { if !APIError.isCancellation(error) { failure = .from(error) } }
        }
    }

    /// In a goal, or with a session of its own.
    private var isInPlan: Bool { store.plannedIDs.contains(packID) || PlanStore.shared.suggestedIDs.contains(packID) }
    /// First out of the plan: when that does not work, nothing is wiped.
    private func reset() {
        busy = "Resetting…"
        Task {
            defer { busy = nil }
            do {
                try await PlanStore.shared.remove(packID: packID)
                try await StudyProgressStore.shared.reset(packID)
                await model.load()
                Toasts.shared.show(loc("The pack is new again"))
                await HomeModel.shared.load()
            } catch { failure = .from(error) }
        }
    }
    private func delete() {
        let id = packID
        busy = "Deleting…"
        Task {
            defer { busy = nil }
            do {
                try await store.delete([id])
                Toasts.shared.show(loc("Study pack deleted."))
                // Only this page: somebody can have opened another one meanwhile.
                router.close(.pack(id))
            } catch { failure = .from(error) }
        }
    }

    private func applyDebugState() {
        #if DEBUG
        let state = LibraryDebug.state.components(separatedBy: "=")
        guard let name = state.first, !name.isEmpty, model.pack != nil else { return }
        if let next = Pane(rawValue: name) { pane = next }
        if let next = Sheet(rawValue: name) { sheet = next }
        if name == "mark" { marker = .color(.green) }
        if name == "find", state.count > 1 { search.isActive = true; search.query = state[1]; find() }
        if name == "jump", let index = Int(state.last ?? ""), model.document.headings.indices.contains(index), let block = model.document.blocks.first(where: { $0.id == model.document.headings[index].id }) { target = NotesTarget(range: block.webRange, toTop: true) }
        if name == "card" { editorStart = .card(0) }
        if name == "dutch" { translating = model.pack?.questions.first.map(CardTranslationDraft.init) }
        if name == "offline" { APIClient.shared.tokenProvider = { _ in throw APIError.offline }; model = PackModel(packID: packID); reload() }
        if name == "play" { Task { await model.play(from: model.pack?.audioSections.dropFirst().first?.start ?? 0) } }
        if name == "marked" { for match in model.document.matches("system").prefix(3) { model.paint(match, .yellow) }; for (word, color) in [("output of the brain", NotesHighlightColor.green), ("nociceptors in the tissue", .blue), ("Sharp, well localised", .pink)] { model.document.matches(word).prefix(1).forEach { model.paint($0, color) } } }
        if name == "bottom" { target = model.document.blocks.last.map { NotesTarget(range: $0.webRange) } }
        #endif
    }
}

/// The parts of the notes on screen. A plain object, so scrolling does not redraw the page.
private final class VisibleNotes { var ids: [String] = [] }

private struct Writing: Identifiable {
    var id = UUID()
    var draft: PackDraft
    var cursor: Int
}

/// The editor for the notes of the page. Closing it keeps what was written, in every way it can be closed.
private struct WritingSheet: View {
    @Bindable var draft: PackDraft
    var cursor: Int
    var onClose: () -> Void
    @Environment(\.scenePhase) private var scenePhase
    var body: some View {
        NotesEditor(text: $draft.content.notes, cursor: cursor)
            .onChange(of: scenePhase) { _, phase in if phase != .active { draft.keepNow() } }
            .keeps(draft)
            .onDisappear(perform: onClose)
    }
}

private struct NotesSearch {
    var isActive = false
    var query = ""
    var matches: [Range<Int>] = []
    var index = 0
    var current: Range<Int>? { matches.indices.contains(index) ? matches[index] : nil }
}

/// An icon button for the bar at the bottom, large enough for a thumb.
struct BarButton: View {
    var title: LocalizedStringKey
    var icon: String
    var action: () -> Void
    init(_ title: LocalizedStringKey, icon: String, action: @escaping () -> Void) { self.title = title; self.icon = icon; self.action = action }
    var body: some View {
        Button(action: action) { Label(title, systemImage: icon).labelStyle(.iconOnly).font(.app(.title3)).frame(width: 46, height: 46).contentShape(.rect) }.tint(.ink)
    }
}

/// The main action of the bar at the bottom, with a shorter name when there is little room.
struct BarAction: View {
    var title: LocalizedStringKey
    var short: LocalizedStringKey
    var action: () -> Void
    init(_ title: LocalizedStringKey, short: LocalizedStringKey, action: @escaping () -> Void) { self.title = title; self.short = short; self.action = action }
    var body: some View {
        Button(action: action) {
            ViewThatFits(in: .horizontal) { label(title); label(short) }
                .foregroundStyle(Color.brand).frame(minHeight: 46).background(Color.brandSoft, in: .capsule).contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
    }
    private func label(_ text: LocalizedStringKey) -> some View {
        HStack(spacing: 7) { Image(systemName: "square.and.pencil"); Text(text).lineLimit(1) }.font(.app(.headline)).padding(.horizontal, 18).fixedSize()
    }
}

/// The headings of the notes.
private struct NotesOutline: View {
    var headings: [NotesDocument.Heading]
    var open: (NotesDocument.Heading) -> Void
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        let top = headings.map(\.level).min() ?? 1
        NavigationStack {
            List(headings) { heading in
                Button {
                    dismiss()
                    open(heading)
                } label: {
                    Text(verbatim: heading.text).font(heading.level <= top + 1 ? .app(.body).weight(heading.level == top ? .bold : .medium) : .app(.subheadline))
                        .foregroundStyle(heading.level <= top + 1 ? Color.ink : .muted)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.leading, CGFloat(min(3, heading.level - top)) * 16)
                }
                .listRowBackground(Color.row)
            }
            .listStyle(.plain)
            .appBackground()
            .navigationTitle("Contents")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { ConfirmButton { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }
}
