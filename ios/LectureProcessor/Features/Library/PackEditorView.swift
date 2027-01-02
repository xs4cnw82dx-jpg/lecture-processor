import PhotosUI
import SwiftUI

/// Which part of the editor opens first.
enum PackEditorStart: Identifiable, Hashable {
    case details, cards, card(Int), questions, question(Int), folder(String)
    var id: Self { self }
}

/// Creates a pack (`nil`) or edits all of it: details, notes, flashcards and questions.
struct PackEditorView: View {
    var packID: String?
    var start = PackEditorStart.details
    /// The pack as it was on screen a moment ago, so the editor opens at once. Saving finds out when it is older than what the server has.
    var pack: LibraryPackDetail?
    /// Called with the id of a new pack. Without it the editor opens the pack itself.
    var onCreated: ((String) -> Void)?

    enum Pane: String, CaseIterable { case details, cards, questions }
    private enum Sheet: Identifiable { case card(UUID), question(UUID), notes, folder, importCSV; var id: String { String(describing: self) } }

    @State private var draft: PackDraft
    /// The list as it was when a sheet opened. Behind the sheet nobody sees it, and with a thousand items it takes too long to follow every letter.
    @State private var behind: PackContent?
    private var shown: PackContent { behind ?? draft.content }
    @State private var pane = Pane.details
    @State private var sheet: Sheet?
    @State private var confirmsLeave = false
    @State private var confirmsIncomplete = false
    @State private var confirmsDoubles = false
    @State private var showsMore = false
    @State private var editMode = EditMode.inactive
    @State private var saving = false
    @State private var failure: APIError?
    @FocusState private var titleFocused: Bool
    @Environment(Router.self) private var router
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    private var store = LibraryStore.shared

    init(packID: String?, start: PackEditorStart = .details, pack: LibraryPackDetail? = nil, onCreated: ((String) -> Void)? = nil) {
        self.packID = packID
        self.start = start
        self.pack = pack
        self.onCreated = onCreated
        _draft = State(initialValue: PackDraft(packID: packID))
    }

    var body: some View {
        Group {
            if draft.loaded { editor } else {
                ScrollView { LoadState(value: Bool?.none, error: draft.error, retry: load) { _ in EmptyView() } }.background(Color.canvas)
            }
        }
        .navigationTitle(packID == nil ? "New study pack" : "Edit pack")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden()
        .toolbar { toolbar }
        .hidesTabBar()
        .interactiveDismissDisabled(draft.isDirty || saving)
        // The list of the library is only needed for the names of folders, so the pack does not wait for it.
        .task { await store.start() }
        .task { await load() }
        .onChange(of: scenePhase) { _, phase in if phase != .active { draft.keepNow() } }
        .keeps(draft)
        .onDisappear { draft.keepNow() }
        .sheet(item: $sheet, content: sheetContent)
        .onChange(of: sheet?.id) { _, id in behind = id == nil ? nil : draft.content }
        .sheet(item: $draft.conflict) { conflict in
            PackConflictSheet(conflict: conflict, packID: packID ?? "") { fields in draft.resolve(conflict, keepingMine: fields); save() }
        }
        .alert("Save your changes?", isPresented: $confirmsLeave) {
            Button("Save", action: checkAndSave)
            Button("Close and keep the draft") { draft.keepNow(); dismiss() }
            Button("Discard changes", role: .destructive) { draft.discard(); dismiss() }
            Button("Cancel", role: .cancel) {}
        } message: { Text("A draft stays on this device and opens again with this editor.") }
        .alert("Some items are incomplete", isPresented: $confirmsIncomplete) {
            Button("Keep editing", role: .cancel) { pane = draft.incompleteCards > 0 ? .cards : .questions }
            Button("Leave them out and save", role: .destructive) { draft.removeIncomplete(); save() }
        } message: { Text("\([draft.incompleteCards > 0 ? LibraryCount.cards(draft.incompleteCards) : "", draft.incompleteQuestions > 0 ? LibraryCount.questions(draft.incompleteQuestions) : ""].filter { !$0.isEmpty }.joined(separator: " · ")) without all text. The server only keeps complete items.") }
        .alert("Some questions have the same text", isPresented: $confirmsDoubles) {
            Button("Keep editing", role: .cancel) { pane = .questions }
            Button("Save only the first of each", role: .destructive) { save() }
        } message: { Text("A pack keeps one question for each text, also when the options are different. Add a word to keep both.") }
        .errorAlert($failure)
    }

    private func load() async {
        var folder = ""
        if case .folder(let id) = start { folder = id }
        let first = !draft.loaded
        if let pack { draft.start(from: pack, isCopy: false) }
        await draft.load(folderID: folder)
        guard first, draft.loaded else { return }
        showsMore = !draft.content.semester.isEmpty || !draft.content.block.isEmpty
        switch start {
        case .details: break
        case .folder: if draft.content.title.isEmpty { titleFocused = true }
        case .cards: pane = .cards; if draft.content.cards.isEmpty { addCard() }
        case .questions: pane = .questions
        // The number is the place in the saved pack. In a draft that was kept, the card can stand somewhere else.
        case .card(let index): pane = .cards; sheet = draft.content.cards.first { $0.origin == index }.map { .card($0.id) }
        case .question(let index): pane = .questions; sheet = draft.content.questions.first { $0.origin == index }.map { .question($0.id) }
        }
        #if DEBUG
        // "edit/<id>/<state>"
        switch LibraryDebug.state {
        case "cards": pane = .cards
        case "questions": pane = .questions
        case "card": pane = .cards; sheet = draft.content.cards.first.map { .card($0.id) }
        case "question": pane = .questions; sheet = draft.content.questions.first.map { .question($0.id) }
        case "notes": sheet = .notes
        case "import": sheet = .importCSV
        case "conflict":
            var mine = draft.content
            mine.notes += "\n\nAn extra paragraph from the phone."
            draft.conflict = PackConflict(saved: draft.content, mine: mine, fields: [.notes, .cards], revision: "")
        default: break
        }
        #endif
    }

    // MARK: Layout

    private var editor: some View {
        Group {
            // A form on a Mac shows which lines can be filled in. Only a list can be put in another order.
            if Platform.isMac, pane == .details { Form { notices; details } } else {
                List {
                    notices
                    switch pane {
                    case .details: details
                    case .cards: cards
                    case .questions: questions
                    }
                }
                .listStyle(.insetGrouped)
            }
        }
        .contentMargins(.top, 8, for: .scrollContent)
        .reorders($editMode)
        .appBackground()
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .top, spacing: 0) {
            Picker("Part", selection: $pane) {
                Text("Details").tag(Pane.details)
                Text("Flashcards \(shown.cards.count)").tag(Pane.cards)
                Text("Questions \(shown.questions.count)").tag(Pane.questions)
            }
            .pickerStyle(.segmented).labelsHidden()
            .padding(.horizontal, 16).padding(.vertical, 8)
            .background(Color.canvas)
        }
        .onChange(of: pane) { editMode = .inactive }
        .safeAreaInset(edge: .bottom, spacing: 0) { if pane != .details { bottomBar } }
        // What is typed after a new pack was sent would be in neither of the two.
        .disabled(saving && packID == nil)
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { if draft.isDirty { confirmsLeave = true } else { draft.keepNow(); dismiss() } }.disabled(saving) }
        ToolbarItem(placement: .confirmationAction) {
            ConfirmButton("Save", isBusy: saving, action: checkAndSave)
                .disabled(saving || !draft.loaded || (packID == nil ? isEmpty : !draft.isDirty))
        }
    }
    /// A folder alone is not a pack yet.
    private var isEmpty: Bool { shown.changes(from: PackContent()).allSatisfy { $0 == .folder } }

    private var bottomBar: some View {
        HStack(spacing: 12) {
            Button("Import CSV", systemImage: "tablecells") { sheet = .importCSV }.font(.app(.subheadline).weight(.semibold)).buttonStyle(.roomy).frame(minHeight: 46)
            Spacer()
            Button { pane == .cards ? addCard() : addQuestion() } label: {
                Label(pane == .cards ? "Add flashcard" : "Add question", systemImage: "plus").font(.app(.headline)).foregroundStyle(.white).padding(.horizontal, 18).frame(minHeight: 46).background(Color.brandFill, in: .capsule)
            }
            .disabled((pane == .cards ? shown.cards.count : shown.questions.count) >= LibraryLimits.items)
        }
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
        .padding(.horizontal, 16).padding(.vertical, 8)
        .background(.bar)
        .overlay(alignment: .top) { Divider() }
    }

    @ViewBuilder private var notices: some View {
        Group {
            if let restoredAt = draft.restoredAt {
                Banner("Your unsaved changes from \(Format.relative(restoredAt.timeIntervalSince1970)) are back.", icon: "arrow.uturn.backward.circle.fill") { Button("Discard them", role: .destructive) { withAnimation { draft.discard() } } }
            }
            if draft.isOffline { Banner("You are offline. Your changes stay on this device until you save them.", tone: .warning, icon: "wifi.slash") }
            if !draft.isKept { Banner("The draft could not be stored on this device. Save before you close the app.", tone: .danger, icon: "exclamationmark.triangle.fill") }
        }
        .listRowInsets(EdgeInsets())
        .listRowBackground(Color.clear)
    }

    // MARK: Details

    @ViewBuilder private var details: some View {
        Group {
            Section {
                TextField("Title", text: $draft.content.title, axis: .vertical).wrapsOnly().font(.app(.headline)).focused($titleFocused).limited($draft.content.title, to: LibraryLimits.title)
                Button { sheet = .folder } label: {
                    HStack {
                        Text("Folder").foregroundStyle(Color.ink)
                        Spacer()
                        Text(verbatim: store.folder(shown.folderID)?.name ?? loc("No folder")).foregroundStyle(Color.muted)
                        Image(systemName: "chevron.up.chevron.down").font(.app(.footnote)).foregroundStyle(Color.muted)
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
            Section {
                Button { sheet = .notes } label: {
                    HStack(alignment: .top, spacing: 12) {
                        IconTile(icon: "text.book.closed.fill", size: 36)
                        VStack(alignment: .leading, spacing: 3) {
                            Text("Notes").font(.app(.body).weight(.semibold)).foregroundStyle(Color.ink)
                            Group {
                                if shown.notes.trimmed.isEmpty { Text("Write or paste notes in Markdown") } else { Text(verbatim: preview) }
                            }
                            .font(.app(.subheadline)).foregroundStyle(Color.muted).lineLimit(3).multilineTextAlignment(.leading)
                        }
                        Spacer(minLength: 0)
                        RowChevron().padding(.top, 4)
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
            Section("Details") {
                NamedField("Course", text: $draft.content.course)
                NamedField("Subject", text: $draft.content.subject)
                if showsMore {
                    NamedField("Semester", text: $draft.content.semester)
                    NamedField("Block", text: $draft.content.block)
                } else { Button("Add semester and block") { withAnimation { showsMore = true } } }
            }
            if packID == nil {
                Section {
                    Button("Import flashcards or questions from CSV", systemImage: "tablecells") { sheet = .importCSV }
                } footer: { Text("Your own AI assistant can fill the CSV template with questions about your study material. Check the answers before you import.") }
            }
        }
        .listRowBackground(Color.row)
    }

    private var preview: String {
        Markdown.plain(String(shown.notes.prefix(400)).split(separator: "\n").map { $0.trimmingCharacters(in: CharacterSet(charactersIn: "#>*- ")) }.filter { !$0.isEmpty && !$0.hasPrefix("<!--") }.joined(separator: " "))
    }

    // MARK: Lists

    @ViewBuilder private var cards: some View {
        if shown.cards.isEmpty {
            EmptyState("No flashcards yet", message: "Add one, or import a CSV file.", icon: "rectangle.on.rectangle.angled").listRowBackground(Color.clear)
        } else {
            Section {
                ForEach(Array(shown.cards.enumerated()), id: \.element.id) { index, card in
                    ItemRow(number: index + 1, title: card.front, detail: card.back, placeholder: "New flashcard", pictures: card.imageIDs.count, problem: card.isComplete || card.isBlank ? nil : loc("Front and back are required.")) { sheet = .card(card.id) }
                        .macMenu { MoveButtons(index: index, count: shown.cards.count) { draft.content.cards.move(fromOffsets: $0, toOffset: $1) }; Button("Delete", systemImage: "trash", role: .destructive) { draft.content.cards.removeAll { $0.id == card.id } } }
                }
                .onDelete { draft.content.cards.remove(atOffsets: $0) }
                .onMove { draft.content.cards.move(fromOffsets: $0, toOffset: $1) }
            } header: { listHeader(LibraryCount.cards(shown.cards.count)) } footer: { footer(count: shown.cards.count, duplicates: shown.duplicateCards, isTranslated: shown.cards.contains { CardTranslations.shared.dutch([$0.front, $0.back]) != nil }) }
            .listRowBackground(Color.row)
        }
    }

    @ViewBuilder private var questions: some View {
        if shown.questions.isEmpty {
            EmptyState("No practice questions yet", message: "Add one, or import a CSV file.", icon: "checklist").listRowBackground(Color.clear)
        } else {
            Section {
                ForEach(Array(shown.questions.enumerated()), id: \.element.id) { index, question in
                    ItemRow(number: index + 1, title: question.question, detail: question.options[question.correct], placeholder: "New question", pictures: 0, problem: question.isBlank ? nil : question.problem) { sheet = .question(question.id) }
                        .macMenu { MoveButtons(index: index, count: shown.questions.count) { draft.content.questions.move(fromOffsets: $0, toOffset: $1) }; Button("Delete", systemImage: "trash", role: .destructive) { draft.content.questions.removeAll { $0.id == question.id } } }
                }
                .onDelete { draft.content.questions.remove(atOffsets: $0) }
                .onMove { draft.content.questions.move(fromOffsets: $0, toOffset: $1) }
            } header: { listHeader(LibraryCount.questions(shown.questions.count)) } footer: { footer(count: shown.questions.count, duplicates: shown.duplicateQuestions, areQuestions: true, isTranslated: shown.questions.contains { CardTranslations.shared.dutch([$0.question] + $0.options.filter { !$0.isEmpty } + [$0.explanation]) != nil }) }
            .listRowBackground(Color.row)
        }
    }

    private func listHeader(_ title: String) -> some View {
        HStack {
            Text(verbatim: title)
            Spacer()
            // On a Mac a row can always be dragged.
            if !Platform.isMac { Button(editMode.isEditing ? "Done" : "Reorder") { withAnimation { editMode = editMode.isEditing ? .inactive : .active } }.font(.app(.subheadline).weight(.medium)).buttonStyle(.roomy).frame(minHeight: 32) }
        }
        .textCase(nil)
    }

    @ViewBuilder private func footer(count: Int, duplicates: Int, areQuestions: Bool = false, isTranslated: Bool) -> some View {
        if isTranslated { Text("You change the English text here. What you change has no Dutch text any more. To change the Dutch text, press and hold the card or question in the pack.") }
        if duplicates > 0, areQuestions { Text("Some questions have the same text. Only the first of each is saved, so make the texts different.").foregroundStyle(Tone.warning.ink) }
        else if duplicates > 0 { Text("Some flashcards are the same. Each one is saved once.") }
        else if count >= LibraryLimits.items { Text("A pack holds up to 500 items.") }
        else if count > 1 { Text("Hold and drag to change the order. Swipe left to delete.") }
    }

    private func addCard() {
        let card = DraftCard()
        draft.content.cards.append(card)
        sheet = .card(card.id)
    }
    private func addQuestion() {
        let question = DraftQuestion()
        draft.content.questions.append(question)
        sheet = .question(question.id)
    }

    @ViewBuilder private func sheetContent(_ sheet: Sheet) -> some View {
        switch sheet {
        case .card(let id): CardEditor(draft: draft, id: id)
        case .question(let id): QuestionEditor(draft: draft, id: id)
        case .notes: NotesEditor(text: $draft.content.notes)
        case .folder: FolderPicker(title: "Folder", selection: draft.content.folderID) { draft.content.folderID = $0 }
        case .importCSV: CSVImportSheet(target: .draft(draft))
        }
    }

    // MARK: Saving

    private func checkAndSave() {
        titleFocused = false
        if draft.incompleteCards + draft.incompleteQuestions > 0 { confirmsIncomplete = true } else if draft.duplicateQuestions > 0 { confirmsDoubles = true } else { save() }
    }

    private func save() {
        guard !saving else { return }
        saving = true
        draft.keepNow()
        Task {
            do {
                if let id = try await draft.save() {
                    Toasts.shared.show(loc("Study pack saved."))
                    dismiss()
                    if packID == nil { if let onCreated { onCreated(id) } else { try? await Task.sleep(for: .milliseconds(400)); router.open(.pack(id)) } }
                }
            } catch {
                draft.keepNow()
                failure = .from(error)
            }
            saving = false
        }
    }
}

private struct ItemRow: View {
    var number: Int
    var title: String
    var detail: String
    var placeholder: LocalizedStringKey
    var pictures: Int
    var problem: String?
    var action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(verbatim: "\(number)").font(.app(.footnote).weight(.semibold).monospacedDigit()).foregroundStyle(Color.muted).frame(minWidth: 22, alignment: .leading)
                VStack(alignment: .leading, spacing: 3) {
                    if title.trimmed.isEmpty { Text(placeholder).foregroundStyle(Color.muted) } else { Text(verbatim: title).font(.app(.body).weight(.medium)).foregroundStyle(Color.ink).lineLimit(2) }
                    if !detail.trimmed.isEmpty { Text(verbatim: detail).font(.app(.subheadline)).foregroundStyle(Color.muted).lineLimit(2) }
                    if let problem { Label(problem, systemImage: "exclamationmark.circle.fill").font(.app(.footnote).weight(.medium)).foregroundStyle(Tone.danger.ink) }
                    if pictures > 0 { Label(pictures == 1 ? "1 picture" : "\(pictures) pictures", systemImage: "photo").font(.app(.footnote)).foregroundStyle(Color.muted) }
                }
                .multilineTextAlignment(.leading)
                .labelStyle(TightLabelStyle())
                Spacer(minLength: 0)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

/// Previous, next and add, so many items can be edited without closing the sheet.
private struct ItemNavigation: View {
    var position: Int
    var count: Int
    var addTitle: LocalizedStringKey
    var go: (Int) -> Void
    var add: () -> Void
    var body: some View {
        HStack(spacing: 4) {
            BarButton("Previous", icon: "chevron.left") { go(position - 1) }.disabled(position <= 0)
            BarButton("Next", icon: "chevron.right") { go(position + 1) }.disabled(position >= count - 1)
            Spacer()
            Button(addTitle, systemImage: "plus", action: add).font(.app(.headline)).buttonStyle(.roomy).frame(minHeight: 46).disabled(count >= LibraryLimits.items)
        }
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
        .padding(.horizontal, 12).padding(.vertical, 4)
        .background(.bar)
        .overlay(alignment: .top) { Divider() }
    }
}

private struct CardEditor: View {
    @Bindable var draft: PackDraft
    @State var id: UUID
    @State private var confirmsDelete = false
    @FocusState private var front: Bool
    @Environment(\.dismiss) private var dismiss

    private var index: Int? { draft.content.cards.firstIndex { $0.id == id } }
    /// The pictures of one card. A picture that is still on its way belongs to this card, also when the next one is on screen by then.
    private func pictures(of id: UUID) -> Binding<[String]> {
        Binding(get: { [draft] in draft.content.cards.first { $0.id == id }?.imageIDs ?? [] }, set: { [draft] value in if let index = draft.content.cards.firstIndex(where: { $0.id == id }) { draft.content.cards[index].imageIDs = value } })
    }
    private var card: Binding<DraftCard> {
        Binding(get: { index.map { draft.content.cards[$0] } ?? DraftCard(id: id) }, set: { value in if let index { draft.content.cards[index] = value } })
    }

    var body: some View {
        NavigationStack {
            SurfaceForm {
                Section {
                    TextField("Question or term", text: card.front, axis: .vertical).lineLimit(2...12).focused($front).limited(card.front, to: LibraryLimits.itemText)
                } header: { Text("Front") } footer: {
                    let saved = PackContent.savedFront(card.wrappedValue.front)
                    if !saved.isEmpty, saved != card.wrappedValue.front.trimmed { Text("Saved as “\(saved)”") }
                }
                Section("Back") { TextField("Answer", text: card.back, axis: .vertical).lineLimit(3...16).limited(card.back, to: LibraryLimits.itemText) }
                if draft.picturesEnabled, let packID = draft.packID { PictureEditor(packID: packID, ids: pictures(of: id)).id(id) }
                Section { DeleteButton("Delete flashcard") { confirmsDelete = true } }
            }
            .navigationTitle("Flashcard \((index ?? 0) + 1) of \(draft.content.cards.count)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { ConfirmButton { dismiss() } } }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                ItemNavigation(position: index ?? 0, count: draft.content.cards.count, addTitle: "Add another", go: { id = draft.content.cards[$0].id }, add: {
                    guard !card.wrappedValue.isBlank else { front = true; return }
                    let next = DraftCard()
                    draft.content.cards.append(next)
                    id = next.id
                    front = true
                })
            }
            .alert("Delete this flashcard?", isPresented: $confirmsDelete) {
                Button("Delete flashcard", role: .destructive) { draft.content.cards.removeAll { $0.id == id }; dismiss() }
                Button("Cancel", role: .cancel) {}
            } message: { Text("Your other cards and progress stay.") }
        }
        .onAppear { if card.wrappedValue.isBlank { front = true } }
        .onDisappear { draft.content.cards.removeAll { $0.isBlank && $0.origin == nil } }
    }
}

private struct QuestionEditor: View {
    @Bindable var draft: PackDraft
    @State var id: UUID
    @State private var confirmsDelete = false
    @FocusState private var focused: Bool
    @Environment(\.dismiss) private var dismiss

    private var index: Int? { draft.content.questions.firstIndex { $0.id == id } }
    private var item: Binding<DraftQuestion> {
        Binding(get: { index.map { draft.content.questions[$0] } ?? DraftQuestion(id: id) }, set: { value in if let index { draft.content.questions[index] = value } })
    }

    var body: some View {
        NavigationStack {
            SurfaceForm {
                Section("Question") { TextField("Question", text: item.question, axis: .vertical).lineLimit(2...10).focused($focused).limited(item.question, to: LibraryLimits.itemText) }
                Section {
                    ForEach(0..<4, id: \.self) { option in
                        let correct = item.wrappedValue.correct == option
                        HStack(spacing: 10) {
                            Button { item.wrappedValue.correct = option } label: {
                                Image(systemName: correct ? "checkmark.circle.fill" : "circle").font(.app(.title3)).foregroundStyle(correct ? Tone.success.ink : .muted).frame(width: 34, height: 44).contentShape(.rect)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Option \(["A", "B", "C", "D"][option]) is correct")
                            .accessibilityAddTraits(correct ? .isSelected : [])
                            TextField("Option \(["A", "B", "C", "D"][option])", text: item.options[option], axis: .vertical).wrapsOnly().limited(item.options[option], to: LibraryLimits.itemText)
                        }
                    }
                } header: { Text("Options") } footer: {
                    if !item.wrappedValue.isBlank, let problem = item.wrappedValue.problem { Text(verbatim: problem).foregroundStyle(Tone.danger.ink) } else { Text("Tap the circle of the correct answer.") }
                }
                Section("Explanation") { TextField("Optional", text: item.explanation, axis: .vertical).lineLimit(2...12).limited(item.explanation, to: LibraryLimits.itemText) }
                Section { DeleteButton("Delete question") { confirmsDelete = true } }
            }
            .navigationTitle("Question \((index ?? 0) + 1) of \(draft.content.questions.count)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { ConfirmButton { dismiss() } } }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                ItemNavigation(position: index ?? 0, count: draft.content.questions.count, addTitle: "Add another", go: { id = draft.content.questions[$0].id }, add: {
                    guard !item.wrappedValue.isBlank else { focused = true; return }
                    let next = DraftQuestion()
                    draft.content.questions.append(next)
                    id = next.id
                    focused = true
                })
            }
            .alert("Delete this question?", isPresented: $confirmsDelete) {
                Button("Delete question", role: .destructive) { draft.content.questions.removeAll { $0.id == id }; dismiss() }
                Button("Cancel", role: .cancel) {}
            } message: { Text("Your other questions and progress stay.") }
        }
        .onAppear { if item.wrappedValue.isBlank { focused = true } }
        .onDisappear { draft.content.questions.removeAll { $0.isBlank && $0.origin == nil } }
        .sensoryFeedback(.selection, trigger: item.wrappedValue.correct)
    }
}

/// Up to eight pictures on a flashcard, from the photo library, the camera or a file.
private struct PictureEditor: View {
    var packID: String
    @Binding var ids: [String]
    @State private var photo: PhotosPickerItem?
    @State private var picksPhoto = false
    @State private var picksFile = false
    @State private var usesCamera = false
    /// How many pictures are on their way.
    @State private var uploading = 0
    @State private var failure: APIError?

    var body: some View {
        Section {
            if !ids.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 10) {
                        ForEach(ids, id: \.self) { id in
                            RemoteImage(path: LibraryAPI.picture(pack: packID, id: id), contentMode: .fill).frame(width: 96, height: 96).background(Color.surfaceSoft).clipShape(.rect(cornerRadius: 10))
                                .overlay(alignment: .topTrailing) {
                                    Button { withAnimation { ids.removeAll { $0 == id } } } label: {
                                        Label("Remove picture", systemImage: "xmark.circle.fill").labelStyle(.iconOnly).symbolRenderingMode(.palette).foregroundStyle(.white, .black.opacity(0.6)).font(.app(.title3)).frame(width: 44, height: 44).contentShape(.rect)
                                    }
                                    .buttonStyle(.borderless).offset(x: 8, y: -8)
                                }
                        }
                    }
                    .padding(.vertical, 4)
                }
            }
            Menu {
                Button("Choose a photo", systemImage: "photo.on.rectangle") { picksPhoto = true }
                if CameraPicker.isAvailable { Button("Take a photo", systemImage: "camera") { usesCamera = true } }
                Button("Choose a file", systemImage: "folder") { picksFile = true }
            } label: {
                HStack { Label(uploading > 0 ? "Saving picture" : "Add picture", systemImage: "photo.badge.plus"); Spacer(); if uploading > 0 { ProgressView() } }.frame(minHeight: 30)
            }
            .disabled(uploading > 0 || ids.count >= LibraryLimits.pictures)
            .takesFiles([.image]) { files in files.prefix(max(0, LibraryLimits.pictures - ids.count - uploading)).forEach { file in add { try Data(contentsOf: PickedFile(importing: file).url) } } }
        } header: { Text("Pictures") } footer: { Text("Up to 8 pictures of 10 MB. They show on the back of the card.") }
        .photosPicker(isPresented: $picksPhoto, selection: $photo, matching: .images)
        .onChange(of: photo) { _, item in
            guard let item else { return }
            photo = nil
            add { try await item.loadTransferable(type: Data.self) }
        }
        .fileImporter(isPresented: $picksFile, allowedContentTypes: [.image]) { result in add { try Data(contentsOf: PickedFile(importing: result.get()).url) } }
        .fullScreenCover(isPresented: $usesCamera) { CameraPicker { image in add { image.jpegData(compressionQuality: 0.95) } }.ignoresSafeArea() }
        .errorAlert($failure)
    }

    private func add(_ read: @escaping () async throws -> Data?) {
        uploading += 1
        Task {
            do {
                guard let data = try await read(), let picture = await Self.prepare(data) else { throw APIError(message: loc("This picture cannot be read.")) }
                guard picture.count <= LibraryLimits.pictureBytes else { throw APIError(message: loc("Choose a picture smaller than 10 MB.")) }
                let isPNG = picture.starts(with: [0x89, 0x50, 0x4E, 0x47])
                let url = FileManager.default.temporaryDirectory.appending(path: "card-\(UUID().uuidString).\(isPNG ? "png" : "jpg")")
                try picture.write(to: url)
                defer { try? FileManager.default.removeItem(at: url) }
                let answer = try await APIClient.shared.upload(LibraryAPI.pack(packID, "images"), files: [UploadFile(field: "image", url: url)])
                guard let id = answer.image.id.stringOrNil else { throw APIError(message: loc("Could not save the picture.")) }
                withAnimation { if !ids.contains(id) { ids.append(id) } }
            } catch { if (error as? CocoaError)?.code != .userCancelled, !APIError.isCancellation(error) { failure = .from(error) } }
            uploading -= 1
        }
    }

    /// The server takes PNG, JPEG and WebP. Photos become JPEG of a practical size, without location data.
    @concurrent private nonisolated static func prepare(_ data: Data) async -> Data? {
        if data.starts(with: [0x89, 0x50, 0x4E, 0x47]), data.count < 3 * 1024 * 1024 { return data }
        guard let image = PlatformImage(data: data) else { return nil }
        let pixels = image.pixels, factor = min(1, 2400 / max(pixels.width, pixels.height))
        let size = CGSize(width: (pixels.width * factor).rounded(), height: (pixels.height * factor).rounded())
        return image.resized(to: size, onWhite: true).jpegData(compressionQuality: 0.85)
    }
}
