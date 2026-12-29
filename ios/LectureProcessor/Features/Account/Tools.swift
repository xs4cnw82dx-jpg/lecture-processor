import SwiftUI

/// The website's tool catalog (domains/shared/tool_catalog.py) without Book Studio and the Video Overlay
/// Builder, which stay on the website. Ids are saved as favourites on the account.
struct AppTool: Identifiable, Hashable {
    enum Category: String, CaseIterable, Identifiable {
        case create, read, transcribe, batch, media
        var id: String { rawValue }
        var title: String {
            switch self {
            case .create: loc("Create study material")
            case .read: loc("Read sources")
            case .transcribe: loc("Transcribe audio")
            case .batch: loc("Batch processing")
            case .media: loc("Media")
            }
        }
        var tone: Tone {
            switch self {
            case .create: .brand
            case .read: .success
            case .transcribe: .violet
            case .batch: .warning
            case .media: .danger
            }
        }
    }
    var id: String
    var name: String
    var description: String
    var category: Category
    var icon: String
    var route: Route

    static var all: [AppTool] {
        [
            .init(id: "lecture-notes", name: loc("Lecture Notes"), description: loc("Turn slides and audio into notes, flashcards, and practice tests."), category: .create, icon: "book.fill", route: .create(.lectureNotes)),
            .init(id: "slides-extraction", name: loc("Slides Extraction"), description: loc("Extract clear study text from your slide decks."), category: .create, icon: "rectangle.on.rectangle.angled", route: .create(.slidesOnly)),
            .init(id: "document-reader", name: loc("Document Reader"), description: loc("Ask questions about a PDF, PowerPoint, or Word document."), category: .read, icon: "doc.text.magnifyingglass", route: .reader(.document)),
            .init(id: "image-reader", name: loc("Image Reader"), description: loc("Extract text from up to five images at once."), category: .read, icon: "text.viewfinder", route: .reader(.image)),
            .init(id: "url-reader", name: loc("URL Reader"), description: loc("Understand articles and simplify complex findings."), category: .read, icon: "link", route: .reader(.url)),
            .init(id: "general-transcriber", name: loc("General Transcriber"), description: loc("Create a clean transcript from an audio recording."), category: .transcribe, icon: "waveform", route: .transcriber),
            .init(id: "interview-transcription", name: loc("Interview Transcription"), description: loc("Transcribe conversations with timestamps and optional summaries."), category: .transcribe, icon: "person.2.wave.2.fill", route: .create(.interview)),
            .init(id: "batch-mode", name: loc("Batch Mode"), description: loc("Process several lectures together and download one ZIP."), category: .batch, icon: "square.stack.3d.up.fill", route: .batch(.lectureNotes, instant: false)),
            .init(id: "instant-batch", name: loc("Instant Batch"), description: loc("Start lecture rows as you add them and follow their progress."), category: .batch, icon: "bolt.fill", route: .batch(.lectureNotes, instant: true)),
            .init(id: "batch-transcriber", name: loc("Batch Transcriber"), description: loc("Transcribe multiple recordings in a single batch."), category: .batch, icon: "waveform.badge.plus", route: .batch(.audioTranscription, instant: false)),
            .init(id: "batch-combine-text", name: loc("Batch Combine Text"), description: loc("Combine extracted slide text and transcripts into lecture notes."), category: .batch, icon: "doc.on.doc.fill", route: .batch(.textCombine, instant: false)),
            .init(id: "lecture-downloader", name: loc("Lecture Downloader"), description: loc("Save a supported lecture link as video, audio, or both."), category: .media, icon: "arrow.down.circle.fill", route: .lectureDownloader),
        ]
    }
}

struct ToolRow: View {
    var tool: AppTool
    var body: some View {
        HStack(spacing: 12) {
            IconTile(icon: tool.icon, tone: tool.category.tone)
            VStack(alignment: .leading, spacing: 2) {
                Text(tool.name).font(.body.weight(.medium)).foregroundStyle(Color.ink)
                Text(tool.description).font(.caption).foregroundStyle(Color.muted).lineLimit(2)
            }
        }
        .padding(.vertical, 2)
    }
}

struct ToolsView: View {
    @Environment(AppSession.self) private var session
    @State private var search = ""

    private var results: [AppTool] {
        let words = search.lowercased().split(separator: " ")
        return AppTool.all.filter { tool in words.allSatisfy { "\(tool.name) \(tool.description) \(tool.category.title)".lowercased().contains($0) } }
    }

    var body: some View {
        List {
            ForEach(AppTool.Category.allCases) { category in
                let tools = results.filter { $0.category == category }
                if !tools.isEmpty {
                    Section(category.title) { ForEach(tools) { row($0) } }
                }
            }
        }
        .appBackground()
        .overlay { if results.isEmpty { ContentUnavailableView.search(text: search) } }
        .searchable(text: $search, prompt: "Search tools")
        .navigationTitle("Tools")
    }

    private func row(_ tool: AppTool) -> some View {
        let isFavorite = session.favoriteTools.contains(tool.id)
        return HStack {
            NavigationLink(value: tool.route) { ToolRow(tool: tool) }
            Button(isFavorite ? "Remove from favorites" : "Add to favorites", systemImage: isFavorite ? "star.fill" : "star") { toggle(tool) }
                .labelStyle(.iconOnly).buttonStyle(.borderless).foregroundStyle(isFavorite ? Color(light: 0xD97706, dark: 0xF3CE8A) : .muted)
                .frame(width: 40, height: 44)
        }
        .listRowBackground(Color.surface)
    }

    private func toggle(_ tool: AppTool) {
        var ids = session.favoriteTools
        if let index = ids.firstIndex(of: tool.id) { ids.remove(at: index) } else { ids.append(tool.id) }
        Task { do { try await session.save(["favorite_tools": JSONValue(ids)]) } catch { Toasts.shared.show(error) } }
    }
}

struct MoreView: View {
    @Environment(AppSession.self) private var session
    @Environment(AuthStore.self) private var auth
    @State private var confirmSignOut = false

    private var favorites: [AppTool] { session.favoriteTools.compactMap { id in AppTool.all.first { $0.id == id } } }

    var body: some View {
        List { Group {
            Section {
                NavigationLink(value: Route.settings) {
                    HStack(spacing: 14) {
                        Text(verbatim: String(session.email.first ?? "?").uppercased()).font(.title2.bold()).foregroundStyle(.white).frame(width: 52, height: 52).background(Color.brandFill.gradient, in: .circle).accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(verbatim: session.email.isEmpty ? auth.account?.email ?? "" : session.email).font(.headline).foregroundStyle(Color.ink).lineLimit(1).truncationMode(.middle)
                            Text("Account and settings").font(.subheadline).foregroundStyle(Color.muted)
                        }
                    }
                    .padding(.vertical, 4)
                }
                NavigationLink(value: Route.credits) {
                    LabeledContent { if session.loaded { Text(verbatim: "\(session.credits)").fontWeight(.semibold).monospacedDigit() } } label: { Label("Credits", systemImage: "circle.hexagongrid.fill") }
                }
            }
            if !favorites.isEmpty {
                Section("Your favorites") {
                    ForEach(favorites) { tool in NavigationLink(value: tool.route) { ToolRow(tool: tool) } }
                        .onMove(perform: move)
                }
            }
            Section("Tools") {
                NavigationLink(value: Route.focus) { Label("Focus timer", systemImage: "timer") }
                NavigationLink(value: Route.tools) { Label("All tools", systemImage: "square.grid.2x2.fill") }
                NavigationLink(value: Route.voiceNotes) { Label("Voice notes", systemImage: "mic.fill") }
                NavigationLink(value: Route.batchList) { Label("Batch status", systemImage: "square.stack.3d.up.fill") }
            }
            if session.isAdmin {
                Section("Owner") {
                    NavigationLink(value: Route.workout) { Label("Workout", systemImage: "dumbbell.fill") }
                    NavigationLink(value: Route.admin) { Label("Admin", systemImage: "chart.bar.xaxis") }
                }
            }
            Section {
                NavigationLink(value: Route.help) { Label("Help", systemImage: "questionmark.circle.fill") }
                Button("Sign out", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) { confirmSignOut = true }
            }
        }.listRowBackground(Color.surface) }
        .appBackground()
        .navigationTitle("More")
        .refreshable { await session.refresh() }
        .alert("Sign out of this device?", isPresented: $confirmSignOut) {
            Button("Sign out", role: .destructive) { auth.signOut() }
            Button("Cancel", role: .cancel) {}
        }
    }

    private func move(_ from: IndexSet, _ to: Int) {
        var ids = favorites.map(\.id)
        ids.move(fromOffsets: from, toOffset: to)
        // Favourites that exist only on the website stay on the account.
        ids += session.favoriteTools.filter { !ids.contains($0) }
        Task { do { try await session.save(["favorite_tools": JSONValue(ids)]) } catch { Toasts.shared.show(error) } }
    }
}
