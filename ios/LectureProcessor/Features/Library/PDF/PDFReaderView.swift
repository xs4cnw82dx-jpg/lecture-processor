import PDFKit
import SwiftUI

/// Reads one PDF of a study pack: search, contents, marks, and the lecture that can play along.
struct PDFReaderView: View {
    var fileID: String
    /// Opens with these words found.
    var query: String?
    var startPage: Int?

    enum Sheet: String, Identifiable { case contents, results; var id: String { rawValue } }

    @State private var model: PDFReaderModel
    @State private var sheet: Sheet?
    @State private var isSearching = false
    @State private var words = ""
    @State private var asksPage = false
    @State private var pageText = ""
    @State private var asksRemove = false
    @FocusState private var isTyping: Bool
    @AppStorage("pdfTrims") private var trims = true
    @AppStorage("pdfPaged") private var isPaged = false
    @AppStorage("pdfDark") private var isDark = false
    @Environment(Router.self) private var router
    private var shelf: PDFShelf { .shared }
    private var player: AudioPlayer { .shared }

    init(fileID: String, query: String? = nil, startPage: Int? = nil) {
        (self.fileID, self.query, self.startPage) = (fileID, query, startPage)
        _model = State(initialValue: PDFReaderModel(fileID: fileID))
    }

    private var file: PackPDF? { shelf.file(fileID) }

    var body: some View {
        ZStack {
            Color.canvas.ignoresSafeArea()
            if model.isMissing || (model.isOpen && file == nil) {
                EmptyState("This PDF is gone", message: "It was removed from this device.", icon: "doc.questionmark")
            } else {
                PDFCanvas(view: model.view).modifier(DarkPages(isOn: isDark)).opacity(model.isOpen ? 1 : 0).ignoresSafeArea(edges: .horizontal)
                if !model.isOpen { ProgressView().controlSize(.large).accessibilityLabel("Loading") }
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { if model.isOpen { bar } }
        .navigationTitle(file?.title ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { toolbar }
        .toolbar(.hidden, for: .tabBar)
        .task {
            await model.open(at: startPage, trims: trims, isPaged: isPaged)
            if let query, model.isOpen, words.isEmpty { words = query; isSearching = true; model.search(query) }
            applyDebugState()
        }
        .staysOnWhileReading(model.isOpen)
        .onDisappear { model.remember() }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)) { _ in model.remember() }
        .onChange(of: model.wanted) { _, text in if let text { model.wanted = nil; words = text; isSearching = true; model.search(text) } }
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case .contents: PDFContentsSheet(model: model)
            case .results: PDFResultsSheet(model: model, words: words) { hit in self.sheet = nil; router.open(.pdf(hit.fileID, query: words, page: hit.page)) }
            }
        }
        .sheet(isPresented: Binding(get: { model.cardText != nil }, set: { if !$0 { model.cardText = nil } })) { if let file { PDFCardSheet(packID: file.packID, text: model.cardText ?? "") } }
        .confirmationDialog(Text(verbatim: model.tapped.map { String($0.text.prefix(90)) } ?? ""), isPresented: Binding(get: { model.tapped != nil }, set: { if !$0 { model.tapped = nil } }), titleVisibility: .visible, presenting: model.tapped) { mark in
            Button("Make flashcard") { model.cardText = mark.text }
            ForEach(NotesHighlightColor.allCases.filter { $0 != mark.color }, id: \.self) { color in Button(color.label) { model.recolor(mark, color) } }
            Button("Copy") { UIPasteboard.general.string = mark.text }
            Button("Remove mark", role: .destructive) { model.remove(mark) }
        }
        .alert("Go to page", isPresented: $asksPage) {
            TextField("1–\(model.pageCount)", text: $pageText).keyboardType(.numberPad)
            Button("Go") { if let number = Int(pageText.trimmed) { model.go(to: number - 1) } }
            Button("Cancel", role: .cancel) {}
        }
        .alert("Delete this PDF?", isPresented: $asksRemove) {
            Button("Delete", role: .destructive) { router.pop(); shelf.remove(fileID) }
            Button("Cancel", role: .cancel) {}
        } message: { Text("The PDF, your marks and your bookmarks are removed from this device.") }
        .sensoryFeedback(.selection, trigger: file?.bookmarks)
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            if let file, model.isOpen {
                Menu("More", systemImage: "ellipsis") {
                    Section {
                        if model.canTrim { Toggle("Cut off white margins", systemImage: "crop", isOn: Binding(get: { trims }, set: { trims = $0; model.set(trims: $0) })) }
                        Toggle("Dark pages", systemImage: "moon", isOn: $isDark)
                        Toggle("Page by page", systemImage: "book.pages", isOn: Binding(get: { isPaged }, set: { isPaged = $0; model.set(isPaged: $0) }))
                    }
                    Section {
                        Button("Go to page", systemImage: "arrow.right.to.line") { pageText = ""; asksPage = true }
                        if !isFromPack(file) { Button("Open study pack", systemImage: "books.vertical") { router.open(.pack(file.packID)) } }
                        ShareLink(item: SharedPDF(id: file.id), preview: SharePreview(file.title)) { Label("Share PDF", systemImage: "square.and.arrow.up") }
                    }
                    Section { Button("Delete PDF", systemImage: "trash", role: .destructive) { asksRemove = true } }
                }
                .tint(.ink).toggleStyle(.automatic)
            }
        }
    }
    /// Then the way back is the pack.
    private func isFromPack(_ file: PackPDF) -> Bool { router.paths[router.tab]?.dropLast().last == .pack(file.packID) }

    // MARK: Bar

    private var bar: some View {
        Group { if isSearching { searchBar } else { mainBar } }
            .dynamicTypeSize(...DynamicTypeSize.xLarge)
            .frame(maxWidth: Metrics.readableWidth)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity)
            .background(.bar)
            .overlay(alignment: .top) { Divider() }
    }

    private var mainBar: some View {
        HStack(spacing: 2) {
            BarButton("Search in this PDF", icon: "magnifyingglass") { isSearching = true; isTyping = true }
            BarButton("Contents and pages", icon: "list.bullet.indent") { sheet = .contents }
            BarButton(model.isBookmarked ? "Remove bookmark" : "Bookmark this page", icon: model.isBookmarked ? "bookmark.fill" : "bookmark") { model.toggleBookmark() }
            if let note { BarButton(isListening ? "Pause" : "Listen to this lecture", icon: isListening ? "pause.fill" : "headphones") { listen(note) } }
            Spacer(minLength: 6)
            Button { pageText = ""; asksPage = true } label: {
                Text(verbatim: "\(model.page + 1) / \(model.pageCount)").font(.subheadline.weight(.semibold).monospacedDigit()).padding(.horizontal, 14).frame(minHeight: 36).background(Color.surfaceSoft, in: .capsule).frame(minHeight: 44).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Page \(model.page + 1) of \(model.pageCount)")
            .accessibilityHint("Goes to another page")
        }
        .foregroundStyle(Color.ink)
    }

    private var searchBar: some View {
        VStack(spacing: 4) {
            HStack(spacing: 4) {
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass").foregroundStyle(Color.muted)
                    TextField("Search in this PDF", text: $words).focused($isTyping).submitLabel(.search).autocorrectionDisabled().textInputAutocapitalization(.never)
                        .onSubmit { model.step(1) }
                        .onChange(of: words) { _, text in model.search(text) }
                    if !words.isEmpty { Button("Clear", systemImage: "xmark.circle.fill") { words = ""; isTyping = true }.labelStyle(.iconOnly).foregroundStyle(Color.muted).buttonStyle(.plain).frame(width: 30, height: 40) }
                }
                .padding(.leading, 12).padding(.trailing, 4)
                .frame(minHeight: 44)
                .background(Color.surfaceSoft, in: .capsule)
                Button { isSearching = false; isTyping = false; words = ""; model.endSearch() } label: { Text("Done").font(.headline).frame(minHeight: 44).padding(.leading, 8).contentShape(.rect) }
            }
            if words.trimmed.count >= 2 {
                HStack(spacing: 2) {
                    Button { isTyping = false; sheet = .results } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "list.bullet")
                            if model.matches.isEmpty { Text(model.searched.isEmpty ? "Searching…" : "Not here. Look in all PDFs") } else { Text("\(model.index + 1) of \(model.matches.count)").monospacedDigit() }
                        }
                        .font(.subheadline.weight(.medium)).frame(minHeight: 40).padding(.horizontal, 8).contentShape(.rect)
                    }
                    Spacer()
                    BarButton("Previous result", icon: "chevron.up") { model.step(-1) }.disabled(model.matches.isEmpty)
                    BarButton("Next result", icon: "chevron.down") { model.step(1) }.disabled(model.matches.isEmpty)
                }
            }
        }
    }

    // MARK: Listening along

    private var note: ListenNote? { file.flatMap { file in VoiceShelf.shared.notes.first { $0.packID == file.packID } } }
    private var isListening: Bool { note.map { player.sourceID == VoiceShelf.playerPrefix + $0.id && player.isPlaying } ?? false }
    private func listen(_ note: ListenNote) { if isListening { player.pause() } else { VoiceShelf.shared.play(note) } }

    private func applyDebugState() {
        #if DEBUG
        for step in (UserDefaults.standard.string(forKey: "LPPDF") ?? "").split(separator: ",") {
            let parts = step.split(separator: "=").map(String.init)
            switch parts.first {
            case "search": words = parts.last ?? ""; isSearching = true; model.search(words)
            case "contents": sheet = .contents
            case "results": Task { try? await Task.sleep(for: .seconds(1)); sheet = .results }
            case "page": model.go(to: (Int(parts.last ?? "") ?? 1) - 1)
            case "card": model.cardText = "Voert bloed van het hart af."
            default: break
            }
        }
        #endif
    }
}

/// White paper becomes dark. Turning the colours back keeps red red and blue blue.
private struct DarkPages: ViewModifier {
    var isOn: Bool
    func body(content: Content) -> some View { if isOn { content.colorInvert().hueRotation(.degrees(180)) } else { content } }
}

/// The headings, all pages, and what was marked.
struct PDFContentsSheet: View {
    var model: PDFReaderModel
    enum Pane: Hashable { case contents, pages, marks }
    @State private var pane = Pane.contents
    @Environment(\.dismiss) private var dismiss
    private var file: PackPDF? { PDFShelf.shared.file(model.fileID) }

    var body: some View {
        NavigationStack {
            Group {
                switch pane {
                case .contents: contents
                case .pages: pages
                case .marks: marks
                }
            }
            .background(Color.canvas)
            .safeAreaInset(edge: .top) {
                Picker("Show", selection: $pane) {
                    if !model.headings.isEmpty { Text("Contents").tag(Pane.contents) }
                    Text("Pages").tag(Pane.pages)
                    Text("Marks").tag(Pane.marks)
                }
                .pickerStyle(.segmented).padding(.horizontal, 16).padding(.bottom, 8).background(Color.canvas)
            }
            .navigationTitle(file?.title ?? "")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { ConfirmButton { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
        .onAppear { if model.headings.isEmpty { pane = .pages } }
    }

    private var contents: some View {
        ScrollViewReader { proxy in
            List(model.headings) { heading in
                Button { model.go(to: heading); dismiss() } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text(verbatim: heading.title).font(heading.depth == 0 ? .body.weight(.semibold) : .subheadline).foregroundStyle(heading.id == model.currentHeading ? Color.brand : heading.depth == 0 ? .ink : .inkSoft).multilineTextAlignment(.leading)
                        Spacer()
                        Text(verbatim: "\(heading.page + 1)").font(.subheadline.monospacedDigit()).foregroundStyle(Color.muted)
                    }
                    .padding(.leading, CGFloat(min(heading.depth, 3)) * 16)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .listRowBackground(Color.canvas)
                .id(heading.id)
            }
            .listStyle(.plain)
            .onAppear { if let id = model.currentHeading, id > 6 { proxy.scrollTo(id, anchor: .center) } }
        }
    }

    private var pages: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 96), spacing: 14)], spacing: 18) {
                    ForEach(0..<model.pageCount, id: \.self) { index in
                        Button { model.go(to: index); dismiss() } label: {
                            VStack(spacing: 6) {
                                PDFPageThumb(document: model.view.document, index: index)
                                    .overlay { RoundedRectangle(cornerRadius: 6).strokeBorder(index == model.page ? Color.brand : .line, lineWidth: index == model.page ? 3 : 1) }
                                    .overlay(alignment: .topTrailing) { if file?.bookmarks.contains(index) == true { Image(systemName: "bookmark.fill").foregroundStyle(Color.brandFill).padding(.trailing, 8).offset(y: -3) } }
                                Text(verbatim: "\(index + 1)").font(.caption.weight(index == model.page ? .bold : .regular).monospacedDigit()).foregroundStyle(index == model.page ? Color.brand : .muted)
                            }
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Page \(index + 1)")
                        .id(index)
                    }
                }
                .padding(16)
            }
            .onAppear { if model.page > 6 { proxy.scrollTo(model.page, anchor: .center) } }
        }
    }

    @ViewBuilder private var marks: some View {
        let marks = (file?.marks ?? []).sorted { ($0.page, -($0.rects.first?.maxY ?? 0)) < ($1.page, -($1.rects.first?.maxY ?? 0)) }, bookmarks = file?.bookmarks ?? []
        if marks.isEmpty, bookmarks.isEmpty {
            EmptyState("Nothing marked yet", message: "Hold a word to select text, then choose Mark. The bookmark at the bottom keeps a page.", icon: "highlighter")
        } else {
            List {
                if !bookmarks.isEmpty {
                    Section("Bookmarks") {
                        ForEach(bookmarks, id: \.self) { index in
                            row(index) { Label { Text(verbatim: model.headings.last { $0.page <= index }?.title ?? loc("Page \(index + 1)")).foregroundStyle(Color.ink).lineLimit(2) } icon: { Image(systemName: "bookmark.fill").foregroundStyle(Color.brand) } } action: { model.go(to: index) }
                                .swipeActions { Button("Remove", systemImage: "trash", role: .destructive) { model.toggleBookmark(index) }.tint(.deleteFill) }
                        }
                    }
                    .listRowBackground(Color.surface)
                }
                if !marks.isEmpty {
                    Section {
                        ForEach(marks) { mark in
                            row(mark.page) { HStack(alignment: .top, spacing: 10) { RoundedRectangle(cornerRadius: 2).fill(Color(mark.color.ink)).frame(width: 5); Text(verbatim: mark.text).font(.subheadline).foregroundStyle(Color.ink).multilineTextAlignment(.leading) } } action: { model.go(to: mark.page, top: mark.rects.first.map { Double($0.maxY) + 90 }) }
                                .swipeActions {
                                    Button("Remove", systemImage: "trash", role: .destructive) { withAnimation { model.remove(mark) } }.tint(.deleteFill)
                                    Button("Flashcard", systemImage: "rectangle.on.rectangle.angled") { dismiss(); model.cardText = mark.text }.tint(.brandFill)
                                }
                        }
                    } header: {
                        HStack { Text("Marked text"); Spacer(); ShareLink(item: marks.map { "• " + $0.text }.joined(separator: "\n")) { Label("Share", systemImage: "square.and.arrow.up").labelStyle(.iconOnly) } }
                    }
                    .listRowBackground(Color.surface)
                }
            }
            .scrollContentBackground(.hidden).contentMargins(.top, 6, for: .scrollContent)
        }
    }
    private func row(_ page: Int, @ViewBuilder label: () -> some View, action: @escaping () -> Void) -> some View {
        Button { action(); dismiss() } label: { HStack(alignment: .firstTextBaseline, spacing: 12) { label(); Spacer(); Text(verbatim: "\(page + 1)").font(.subheadline.monospacedDigit()).foregroundStyle(Color.muted) }.contentShape(.rect) }.buttonStyle(.plain)
    }
}

private struct PDFPageThumb: View {
    var document: PDFDocument?
    var index: Int
    @State private var image: UIImage?
    var body: some View {
        ZStack { Color.white; if let image { Image(uiImage: image).resizable().scaledToFit() } }
            .aspectRatio(0.72, contentMode: .fit)
            .clipShape(.rect(cornerRadius: 6))
            .task(id: index) {
                await Task.yield()
                image = document?.page(at: index)?.thumbnail(of: CGSize(width: 260, height: 360), for: .cropBox)
            }
    }
}

/// Every place where the words are, here or in all PDFs.
struct PDFResultsSheet: View {
    var model: PDFReaderModel
    var words: String
    var onOpen: (PDFHit) -> Void
    @State private var isEverywhere = false
    @State private var hits: [PDFHit]?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Group {
                if isEverywhere {
                    if let hits {
                        if hits.isEmpty { ContentUnavailableView.search(text: words) } else {
                            List(hits) { hit in Button { if hit.fileID == model.fileID { isEverywhere = false } else { onOpen(hit) } } label: { PDFHitRow(hit: hit) }.buttonStyle(.plain).listRowBackground(Color.surface) }.scrollContentBackground(.hidden).contentMargins(.top, 6, for: .scrollContent)
                        }
                    } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
                } else if model.matches.isEmpty { ContentUnavailableView.search(text: words) } else {
                    List(model.matches) { match in
                        Button { model.show(match.id); dismiss() } label: {
                            HStack(alignment: .firstTextBaseline, spacing: 12) {
                                VStack(alignment: .leading, spacing: 3) {
                                    if let title = heading(match.page) { Text(verbatim: title).font(.caption.weight(.semibold)).foregroundStyle(Color.muted).lineLimit(1) }
                                    PDFSnippetText(snippet: match.snippet)
                                }
                                Spacer(minLength: 0)
                                Text(verbatim: "\(match.page + 1)").font(.subheadline.monospacedDigit()).foregroundStyle(Color.muted)
                            }
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .listRowBackground(match.id == model.index ? Color.brandSoft : Color.surface)
                    }
                    .scrollContentBackground(.hidden).contentMargins(.top, 6, for: .scrollContent)
                }
            }
            .background(Color.canvas)
            .safeAreaInset(edge: .top) {
                Picker("Where", selection: $isEverywhere) {
                    Text("This PDF").tag(false)
                    Text("All PDFs").tag(true)
                }
                .pickerStyle(.segmented).padding(.horizontal, 16).padding(.bottom, 8).background(Color.canvas)
            }
            .navigationTitle(Text(verbatim: "“\(words.trimmed)”"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { ConfirmButton { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
        .onAppear { if model.matches.isEmpty { isEverywhere = true } }
        .task(id: isEverywhere) { if isEverywhere, hits == nil { hits = await PDFShelf.shared.search(words) } }
    }
    private func heading(_ page: Int) -> String? { model.headings.last { $0.page <= page }?.title }
}

struct PDFSnippetText: View {
    var snippet: PDFSnippet
    var body: some View {
        (Text(verbatim: snippet.before) + Text(verbatim: snippet.match).bold().foregroundStyle(Color.brand) + Text(verbatim: snippet.after)).font(.subheadline).foregroundStyle(Color.ink).lineLimit(3).multilineTextAlignment(.leading)
    }
}

/// A PDF in which something was found.
struct PDFHitRow: View {
    var hit: PDFHit
    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            IconTile(icon: "doc.richtext", tone: .danger, size: 34)
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: PDFShelf.shared.file(hit.fileID)?.title ?? "").font(.body.weight(.semibold)).foregroundStyle(Color.ink).lineLimit(2)
                PDFSnippetText(snippet: hit.snippet)
                Text(hit.count == 1 ? "1 time · from page \(hit.page + 1)" : hit.count == 0 ? "All words on page \(hit.page + 1)" : "\(hit.count) times · from page \(hit.page + 1)").font(.caption).foregroundStyle(Color.muted)
            }
        }
        .padding(.vertical, 2)
        .contentShape(.rect)
    }
}

/// Makes a flashcard of text from a PDF, at the end of its pack.
struct PDFCardSheet: View {
    var packID: String
    var text: String
    @State private var front = ""
    @State private var back = ""
    @FocusState private var isTyping: Bool
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section("Question") { TextField("What do you want to be asked?", text: $front, axis: .vertical).lineLimit(2...6).focused($isTyping).limited($front, to: LibraryLimits.itemText) }.listRowBackground(Color.surface)
                Section("Answer") { TextField("Answer", text: $back, axis: .vertical).lineLimit(3...12).limited($back, to: LibraryLimits.itemText) }.listRowBackground(Color.surface)
                Section { Button("Swap question and answer", systemImage: "arrow.up.arrow.down") { (front, back) = (back, front) } }.listRowBackground(Color.surface)
            }
            .appBackground()
            .navigationTitle("New flashcard")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { AsyncButton("Add") { try await add() }.tint(.brandFill).disabled(front.trimmed.isEmpty || back.trimmed.isEmpty) }
            }
        }
        .onAppear { back = text; isTyping = true }
    }
    private func add() async throws {
        try await Self.add(front: front, back: back, to: packID)
        Toasts.shared.show(loc("Flashcard added to the pack"))
        dismiss()
    }
    static func add(front: String, back: String, to packID: String) async throws {
        let draft = PackDraft(packID: packID)
        await draft.load(folderID: "")
        if let error = draft.error { throw error }
        guard draft.loaded else { throw APIError(message: loc("The pack could not be opened. Try again in a moment.")) }
        let card = DraftCard(front: front.trimmed, back: back.trimmed)
        draft.content.cards.append(card)
        do {
            guard try await draft.save(only: [.cards]) != nil else { throw APIError(message: loc("This pack was changed somewhere else. Open it to choose a version first.")) }
        } catch {
            // The card is still on screen here. In the draft it would come along with the next change of the pack as well.
            draft.content.cards.removeAll { $0.id == card.id }
            draft.keepNow()
            throw error
        }
    }
}

// MARK: On the page of a pack

/// The PDFs of a pack, above its notes.
struct PackPDFList: View {
    var packID: String
    @State private var renaming: PackPDF?
    @State private var removing: PackPDF?
    @State private var name = ""
    private var shelf: PDFShelf { .shared }

    var body: some View {
        let files = shelf.files(of: packID)
        if !files.isEmpty {
            VStack(spacing: 10) {
                ForEach(files) { file in
                    NavigationLink(value: Route.pdf(file.id)) { PackPDFCard(file: file) }.buttonStyle(.plain)
                        .contextMenu {
                            Button("Rename", systemImage: "pencil") { name = file.title; renaming = file }
                            ShareLink(item: SharedPDF(id: file.id), preview: SharePreview(file.title)) { Label("Share PDF", systemImage: "square.and.arrow.up") }
                            Button("Delete PDF", systemImage: "trash", role: .destructive) { removing = file }
                        }
                }
            }
            .alert("Rename PDF", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } }), presenting: renaming) { file in
                TextField("Name", text: $name)
                Button("Save") { if !name.trimmed.isEmpty { shelf.update(file.id) { $0.title = name.trimmed } } }
                Button("Cancel", role: .cancel) {}
            }
            .alert("Delete this PDF?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing) { file in
                Button("Delete", role: .destructive) { withAnimation { shelf.remove(file.id) } }
                Button("Cancel", role: .cancel) {}
            } message: { _ in Text("The PDF, your marks and your bookmarks are removed from this device.") }
        }
    }
}

private struct PackPDFCard: View {
    var file: PackPDF
    @State private var cover: UIImage?
    private var detail: String {
        var parts = [file.pages == 1 ? loc("1 page") : loc("\(file.pages) pages")]
        if file.openedAt != nil, file.page > 0 { parts.append(loc("you are on page \(file.page + 1)")) }
        if !file.marks.isEmpty { parts.append(file.marks.count == 1 ? loc("1 mark") : loc("\(file.marks.count) marks")) }
        return parts.joined(separator: " · ")
    }
    var body: some View {
        HStack(spacing: 14) {
            ZStack { Color.white; if let cover { Image(uiImage: cover).resizable().scaledToFill() } }
                .frame(width: 54, height: 72).clipShape(.rect(cornerRadius: 6)).overlay { RoundedRectangle(cornerRadius: 6).strokeBorder(Color.line) }
            VStack(alignment: .leading, spacing: 4) {
                Label("PDF", systemImage: "doc.richtext").font(.caption.weight(.semibold)).foregroundStyle(Tone.danger.ink)
                Text(verbatim: file.title).font(.headline).foregroundStyle(Color.ink).lineLimit(2).multilineTextAlignment(.leading)
                Text(verbatim: detail).font(.footnote).foregroundStyle(Color.muted)
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Color.muted)
        }
        .card()
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
        .task(id: file.id) {
            let url = PDFShelf.shared.url(file.id)
            cover = await Task.detached { PDFDocument(url: url)?.page(at: 0)?.thumbnail(of: CGSize(width: 162, height: 216), for: .cropBox) }.value
        }
    }
}
