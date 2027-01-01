import SwiftUI

/// The form for lecture notes, slides extraction or an interview.
struct CreateView: View {
    var mode: CreateMode
    @State private var form: CreateModel
    @State private var center: CreateCenter
    @State private var confirmReset = false
    @Environment(AppSession.self) private var session
    @Environment(Router.self) private var router

    init(mode: CreateMode) {
        self.mode = mode
        let center = CreateCenter.current()
        _center = State(initialValue: center)
        _form = State(initialValue: center.form(mode))
    }

    var body: some View {
        ScrollViewReader { proxy in
            Screen(maxWidth: Platform.isMac ? Metrics.wideWidth : Metrics.readableWidth) {
                Text(verbatim: mode.summary).foregroundStyle(Color.muted)
                notices.id("notices")
                if Platform.isMac {
                    Columns {
                        Group { title; sources }.disabled(form.upload != nil).column(spacing: 16)
                        Group { options.disabled(form.upload != nil); estimate; start }.column(spacing: 16)
                    }
                } else {
                    Group { title; sources; options }.disabled(form.upload != nil)
                    estimate
                }
            }
            .onChange(of: form.problem?.message) { _, message in if message != nil { withAnimation { proxy.scrollTo("notices", anchor: .center) } } }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { if !Platform.isMac { start } }
        #if DEBUG
        .modifier(CreateDemoScroll())
        #endif
        .navigationTitle(mode.title)
        .navigationBarTitleDisplayMode(.inline)
        .hidesTabBar()
        .toolbar {
            if !form.isEmpty, form.upload == nil {
                Button("Clear form", systemImage: "eraser") { confirmReset = true }
                    .alert("Clear this form?", isPresented: $confirmReset) {
                        Button("Clear form", role: .destructive) { form.reset() }
                        Button("Cancel", role: .cancel) {}
                    } message: { Text("The title and the files are removed from the form. Recordings stay on this phone.") }
            }
        }
        .task {
            #if DEBUG
            await CreateDemo.run(form)
            #endif
            if let route = await form.resolveInterruption() { replace(with: route) }
        }
        .onChange(of: form.startedJob) { _, job in if let job { replace(with: .job(job)) } }
        .onChange(of: form.arrivedPack) { _, pack in if let pack { replace(with: .pack(pack)) } }
        .sensoryFeedback(.success, trigger: form.startedJob) { $1 != nil }
        .sensoryFeedback(.error, trigger: form.problem?.message) { $1 != nil }
    }

    private var start: some View {
        CreateStartBar(label: mode.startLabel, actions: form.actions, missing: form.missing, upload: form.upload,
                       blockedUntil: center.blockedUntil, start: form.start, cancel: form.cancelUpload)
    }
    @ViewBuilder private var estimate: some View {
        if form.totalBytes > 0 { Label { Text(verbatim: mode.estimate) } icon: { Image(systemName: "clock") }.font(.app(.footnote)).foregroundStyle(Color.muted) }
    }
    @ViewBuilder private var sources: some View {
        if mode.needsSlides { slides }
        if mode.needsAudio {
            CreateSection(mode == .interview ? "Interview recording" : "Lecture recording", hint: "MP3, M4A, WAV, WEBM or a video · at most 500 MB") {
                CreateAudioPicker(slot: form.audio, recordingName: form.cleanTitle.isEmpty ? mode.itemName : form.cleanTitle)
            }
        }
    }
    @ViewBuilder private var options: some View {
        if mode.hasStudyTools {
            CreateSection("Study tools") { CreateStudyToolsEditor(tools: $form.tools) }
        } else {
            CreateSection("Extras") { CreateExtrasEditor(extras: $form.extras) }
        }
        CreateLanguageEditor(language: $form.language, remembers: true).card()
    }

    @ViewBuilder private var notices: some View {
        if let problem = form.problem {
            Banner(verbatim: problem.message, tone: .danger, icon: "exclamationmark.triangle.fill") {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Your files are still in this form.").fontWeight(.regular).foregroundStyle(Color.inkSoft)
                    // With unified credits the bar at the bottom already links to them.
                    if problem.needsCredits, !session.usesUnifiedCredits { Button("Get credits") { router.open(.credits) } }
                }
            }
        } else if form.interruptedSince != nil, form.upload == nil {
            Banner(form.didNotArrive ? "The app was closed during this upload and the files did not arrive. You can start again."
                   : form.isStillSending ? "Your files are still being sent. That goes on when the app is closed, so you do not have to start again."
                   : "The app was closed during this upload. Check your library before you start it again.", tone: .warning, icon: "arrow.up.circle.badge.clock")
        }
    }

    private var title: some View {
        CreateSection(mode.titleLabel) {
            TextField(mode.titlePlaceholder, text: Binding(get: { form.title }, set: { form.title = String($0.prefix(120)) }))
                .submitLabel(.done)
                .padding(12)
                .background(Color.surfaceSoft, in: .rect(cornerRadius: Metrics.smallRadius))
        }
    }

    private var slides: some View {
        CreateSection("Lecture slides", hint: "PDF or PPTX · at most 50 MB") {
            CreateDocumentPicker(kind: .slides, addLabel: "Choose slides", icon: "doc.fill", file: form.slides, adding: form.addingSlides,
                                 choose: form.chooseSlides, remove: form.removeSlides) { form.slidesProblem = $0.message }
            if let problem = form.slidesProblem { Banner(verbatim: problem, tone: .danger, icon: "exclamationmark.triangle.fill") }
        }
    }

    /// Puts the job in the place of the form, so "back" returns to the start.
    private func replace(with route: Route) {
        guard router.paths[router.tab]?.last == .create(mode) else { return }
        router.pop()
        router.open(route)
    }
}

extension CreateMode {
    var itemName: String { self == .interview ? loc("Interview") : loc("Lecture") }
}

/// Chooses, replaces or removes one document.
struct CreateDocumentPicker: View {
    var kind: CreateFileKind
    var addLabel: LocalizedStringKey
    var icon: String
    var file: CreateFile?
    var adding: Bool
    var choose: (URL) -> Void
    var remove: () -> Void
    var failed: (APIError) -> Void
    @State private var picking = false

    var body: some View {
        Group {
            if adding {
                HStack(spacing: 12) { ProgressView().frame(width: 40, height: 40); Text("Adding the file…").font(.app(.subheadline)); Spacer() }
            } else if let file {
                CreateFileRow(icon: "checkmark", name: file.name, detail: Format.bytes(file.size)) {
                    Menu("File options", systemImage: "ellipsis") {
                        Button("Replace", systemImage: "arrow.triangle.2.circlepath") { picking = true }
                        Button("Remove", systemImage: "trash", role: .destructive, action: remove)
                    }
                }
            } else {
                Button { picking = true } label: {
                    Label(addLabel, systemImage: icon)
                        .font(.app(.subheadline).weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: 48)
                        .foregroundStyle(Color.brand)
                        .background(Color.brandSoft, in: .rect(cornerRadius: Metrics.smallRadius))
                }
                .buttonStyle(.plain)
            }
        }
        .takesFiles(kind.types) { choose($0[0]) }
        .fileImporter(isPresented: $picking, allowedContentTypes: kind.types) { result in
            switch result {
            case .success(let url): choose(url)
            case .failure(let error): failed(.from(error))
            }
        }
    }
}
