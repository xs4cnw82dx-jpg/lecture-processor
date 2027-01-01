import SwiftUI

/// A pack or folder that somebody shared, read-only. Works without an account.
/// A pack inside a shared folder has the token "<token>/packs/<id>".
struct SharedStudyView: View {
    var token: String

    private enum Content { case pack(LibraryPackDetail), folder(LibraryFolder, [LibraryPack]) }
    private enum Pane: Hashable { case notes, cards, questions }

    @State private var content: Content?
    @State private var loadedToken = ""
    @State private var error: APIError?
    @State private var pane = Pane.notes
    @State private var hidesAnswers = true
    @State private var query = ""
    @State private var showsTitle = false

    private var root: String { token.components(separatedBy: "/packs/").first ?? token }

    var body: some View {
        Group {
            switch content {
            case .folder(let folder, let packs): folderList(folder, packs)
            case .pack(let pack): packPage(pack)
            case nil: ScrollView { LoadState(value: Bool?.none, error: error, retry: load) { _ in EmptyView() } }.background(Color.canvas)
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .task(id: token) { if loadedToken != token { content = nil; await load() } }
        .reloads { await load() }
    }

    private func load() async {
        do {
            let parts = token.components(separatedBy: "/packs/")
            if parts.count == 2 {
                content = .pack(LibraryPackDetail(try await APIClient.shared.json("GET", "/api/shared/\(parts[0].pathEscaped)/packs/\(parts[1].pathEscaped)")))
            } else {
                let answer = try await APIClient.shared.json("GET", "/api/shared/\(token.pathEscaped)")
                content = answer.entity_type.string == "folder" ? .folder(LibraryFolder(answer.folder), answer.study_packs.array.map(LibraryPack.init)) : .pack(LibraryPackDetail(answer.study_pack))
            }
            if case .pack(let pack) = content, pack.readableNotes.isEmpty { pane = pack.cards.isEmpty ? .questions : .cards }
            error = nil
            loadedToken = token
        } catch {
            let failure = APIError.from(error)
            if failure.code == "cancelled" { return }
            self.error = failure.status == 404 ? APIError(status: 404, message: loc("This link is private, or the content no longer exists.")) : failure
        }
    }

    // MARK: Folder

    private func folderList(_ folder: LibraryFolder, _ packs: [LibraryPack]) -> some View {
        let found = packs.filter { $0.matches(query) }
        return List {
            Section {
                ForEach(found) { pack in
                    NavigationLink(value: Route.sharedStudy(token: "\(root)/packs/\(pack.id)")) {
                        HStack(alignment: .top, spacing: 12) {
                            IconTile(icon: pack.kind.icon, tone: pack.kind.tone, size: 36)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(verbatim: pack.displayTitle).font(.app(.body).weight(.semibold)).foregroundStyle(Color.ink)
                                Text(verbatim: pack.summary).font(.app(.subheadline)).foregroundStyle(Color.inkSoft)
                                if !pack.details.isEmpty { Text(verbatim: pack.details.joined(separator: " · ")).font(.app(.footnote)).foregroundStyle(Color.muted) }
                            }
                        }
                    }
                }
            } header: {
                if !packs.isEmpty { Text("\(LibraryCount.packs(packs.count)), read-only").textCase(nil) }
            }
            .listRowBackground(Color.row)
        }
        .appBackground()
        .searchable(text: $query, prompt: "Search in this folder")
        .overlay {
            if packs.isEmpty { EmptyState("No packs in this shared folder", message: "Ask the owner to add packs or to share another folder.", icon: "folder") }
            else if found.isEmpty { ContentUnavailableView.search(text: query) }
        }
        .navigationTitle(folder.name.isEmpty ? loc("Shared folder") : folder.name)
    }

    // MARK: Pack

    private func packPage(_ pack: LibraryPackDetail) -> some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 14, pinnedViews: .sectionHeaders) {
                VStack(alignment: .leading, spacing: 10) {
                    Text(verbatim: pack.summary.displayTitle).font(.app(.title2).bold()).foregroundStyle(Color.ink).accessibilityAddTraits(.isHeader)
                    if !pack.summary.details.isEmpty { Text(verbatim: pack.summary.details.joined(separator: " · ")).font(.app(.subheadline)).foregroundStyle(Color.muted) }
                    FlowLayout(spacing: 6) {
                        Badge(verbatim: pack.summary.kind.label, tone: pack.summary.kind.tone, icon: pack.summary.kind.icon)
                        Badge("Read-only", icon: "lock.fill")
                    }
                    if pack.hasAudio || !pack.audioMessage.isEmpty { Text("The recording is not part of a shared link. Ask the owner for a copy.").font(.app(.footnote)).foregroundStyle(Color.muted) }
                }
                Section {
                    switch pane {
                    case .notes:
                        if pack.readableNotes.isEmpty { EmptyState("No notes shared", message: "This pack does not include notes.", icon: "text.book.closed") } else { NotesTextPane(text: pack.readableNotes) }
                    case .cards:
                        if pack.cards.isEmpty { EmptyState("No flashcards shared", message: "This pack can still include notes or questions.", icon: "rectangle.on.rectangle.angled") } else {
                            answersToggle
                            ForEach(Array(pack.cards.enumerated()), id: \.offset) { CardRow(number: $0 + 1, card: $1, packID: pack.id, hidesAnswer: hidesAnswers) }
                        }
                    case .questions:
                        if pack.questions.isEmpty { EmptyState("No practice questions shared", message: "This pack can still include notes or flashcards.", icon: "checklist") } else {
                            answersToggle
                            ForEach(Array(pack.questions.enumerated()), id: \.offset) { QuestionRow(number: $0 + 1, question: $1, hidesAnswer: hidesAnswers) }
                        }
                    }
                } header: {
                    Picker("Part", selection: $pane) {
                        Text("Notes").tag(Pane.notes)
                        Text("Flashcards \(pack.cards.count)").tag(Pane.cards)
                        Text("Questions \(pack.questions.count)").tag(Pane.questions)
                    }
                    .pickerStyle(.segmented).labelsHidden().padding(.vertical, 8).background(Color.canvas)
                }
            }
            .frame(maxWidth: Metrics.readableWidth)
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity)
        }
        .background(Color.canvas)
        .navigationTitle(pack.summary.displayTitle)
        .onScrollGeometryChange(for: Bool.self) { $0.contentOffset.y + $0.contentInsets.top > 44 } action: { _, scrolled in withAnimation(.easeInOut(duration: 0.15)) { showsTitle = scrolled } }
        #if os(iOS)
        .toolbar { ToolbarItem(placement: .principal) { Text(verbatim: pack.summary.displayTitle).font(.app(.headline)).lineLimit(1).opacity(showsTitle ? 1 : 0).accessibilityHidden(true) } }
        #endif
    }

    private var answersToggle: some View {
        Toggle("Hide answers", isOn: $hidesAnswers.animation(.snappy)).font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.inkSoft)
    }
}

/// Opens a share link that was copied from a message.
struct OpenShareLinkSheet: View {
    @State private var link = ""
    @State private var problem = false
    @FocusState private var focused: Bool
    @Environment(Router.self) private var router
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            SurfaceForm {
                Section {
                    TextField("https://lectureprocessor.com/shared/…", text: $link, axis: .vertical).wrapsOnly().keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled().focused($focused).onChange(of: link) { problem = false }
                    PasteButton(payloadType: String.self) { values in link = values.first?.trimmed ?? link }.buttonBorderShape(.capsule)
                } footer: {
                    if problem { Text("This is not a Lecture Processor link.").foregroundStyle(Tone.danger.ink) } else { Text("Paste the link that you received. Shared content is read-only.") }
                }
            }
            .navigationTitle("Open share link")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Open", action: open).tint(.brandFill).disabled(link.trimmed.isEmpty) }
            }
        }
        .presentationDetents([.medium])
        .onAppear { focused = true }
    }

    private func open() {
        // A message around the link is fine. A bare token works too.
        let words = link.split(whereSeparator: \.isWhitespace).map(String.init)
        let url = words.compactMap { word in URL(string: word.contains("://") ? word : word.contains("/") ? "https://\(word)" : "") }.first { $0.host() != nil }
        let token = words.count == 1 && words[0].wholeMatch(of: /[A-Za-z0-9_-]{20,64}/) != nil ? words[0] : nil
        guard url != nil || token != nil else { problem = true; return }
        dismiss()
        Task {
            try? await Task.sleep(for: .milliseconds(350))
            if let token { router.open(.sharedStudy(token: token)) } else if let url, !openShared(url) { Toasts.shared.show(loc("This is not a Lecture Processor link."), error: true) }
        }
    }

    /// Keeps the library on the stack for study links; `Router` handles workouts and other pages.
    private func openShared(_ url: URL) -> Bool {
        let parts = url.pathComponents.filter { $0 != "/" }, hosts = [AppConfig.baseURL.host(), AppConfig.productionURL.host()]
        if hosts.contains(url.host()?.replacingOccurrences(of: "www.", with: "")), parts.first == "shared", parts.count > 1 { router.open(.sharedStudy(token: parts[1])); return true }
        return router.open(url)
    }
}
