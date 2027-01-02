import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// Document, image and URL reader: extracts a source to Markdown, with an optional question.
struct ReaderToolView: View {
    var source: ReaderSource
    @State private var model: ReaderModel
    @Environment(AppSession.self) private var session
    @Environment(Router.self) private var router

    init(source: ReaderSource) {
        self.source = source
        _model = State(initialValue: .of(source))
    }

    var body: some View {
        let run = model.run
        ScrollViewReader { proxy in
            Screen {
                Text(subtitle).foregroundStyle(Color.muted).id("top")
                if run.phase == .done {
                    ToolRunResult(run: run, title: "Extracted content", exportTitle: exportTitle, exportName: "reader-output-\(Format.dayKey(.now))")
                    Button("Read another source", systemImage: "arrow.counterclockwise") {
                        run.clear()
                        model.reset()
                        proxy.scrollTo("top", anchor: .bottom)
                    }
                    .buttonStyle(.secondary)
                } else {
                    form.disabled(run.isBusy).opacity(run.isBusy ? 0.6 : 1)
                    ToolRunError(run: run)
                    if run.isBusy { ToolRunProgress(run: run) } else {
                        VStack(alignment: .leading, spacing: 10) {
                            CreditCostView(actions: ["tools_extraction"])
                            Button("Extract") { model.start() }
                                .buttonStyle(.primary)
                                .disabled(!model.isReady || !session.canAfford(["tools_extraction"]))
                        }
                    }
                }
            }
        }
        #if os(iOS)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        #else
        // One place in the sidebar for all three.
        .navigationTitle("Reader")
        .toolbar {
            ToolbarItem(placement: .principal) {
                Picker("Reader", selection: Binding(get: { source }, set: { source in
                    UserDefaults.standard.set(source.rawValue, forKey: "readerSource")
                    router.show(.more, .reader(source))
                })) {
                    Text("Document").tag(ReaderSource.document)
                    Text("Images").tag(ReaderSource.image)
                    Text("Web address").tag(ReaderSource.url)
                }
                .pickerStyle(.segmented)
            }
        }
        #endif
        .errorAlert($model.error)
        .sensoryFeedback(.success, trigger: run.phase) { $1 == .done }
        .onAppear { run.isVisible = true }
        #if DEBUG
        .task { await model.fillForPreview() }
        #endif
        .onDisappear { run.isVisible = false }
    }

    private var title: LocalizedStringKey {
        switch source {
        case .document: "Document reader"
        case .image: "Image reader"
        case .url: "URL reader"
        }
    }
    private var subtitle: LocalizedStringKey {
        switch source {
        case .document: "Extract the content of a PDF, PowerPoint or Word document, or ask questions about it."
        case .image: "Extract text from up to five images at once."
        case .url: "Get the main points of an article, or have complex findings explained."
        }
    }
    private var exportTitle: String {
        switch source {
        case .document: "Document Reader Output"
        case .image: "Image Reader Output"
        case .url: "URL Reader Output"
        }
    }

    @ViewBuilder private var form: some View {
        Group {
            switch source {
            case .document:
                FilePickerRow(title: "Choose a document", hint: "PDF, PPTX or DOCX, up to 50 MB", icon: "doc.fill",
                              types: [.pdf, .pptx, .docx], maxBytes: 50 * 1024 * 1024, file: $model.document)
            case .image: ReaderImagesField(model: model)
            case .url: ReaderURLField(address: $model.address)
            }
        }
        .card()
        ReaderQuestionField(model: model).card()
    }
}

private struct ReaderURLField: View {
    @Binding var address: String
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Web address").font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink)
            HStack(spacing: 8) {
                TextField("https://example.com/article", text: $address)
                    .keyboardType(.URL).textContentType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled().submitLabel(.done)
                    .toolsField()
                PasteButton(payloadType: String.self) { values in
                    guard let value = values.first?.trimmed else { return }
                    Task { @MainActor in address = value }
                }
                .labelStyle(.iconOnly)
                .buttonBorderShape(.capsule)
                .tint(.brandFill)
            }
        }
    }
}

private struct ReaderQuestionField: View {
    @Bindable var model: ReaderModel
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Question (optional)").font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink)
                Spacer()
                Menu {
                    ForEach(ReaderTemplate.options(model.source)) { template in Button(template.name) { model.apply(template) } }
                } label: { Label("Templates", systemImage: "text.badge.plus").font(.app(.subheadline).weight(.medium)).frame(minHeight: Metrics.chipArea).contentShape(.rect) }
            }
            TextField(placeholder, text: $model.question, axis: .vertical).lineLimit(3...10).toolsField()
            HStack(alignment: .top) {
                Text(help).font(.app(.footnote)).foregroundStyle(Color.muted)
                Spacer(minLength: 0)
                if model.question.count > ReaderModel.questionLimit - 500 {
                    Text(verbatim: "\(model.question.count)/\(ReaderModel.questionLimit)").font(.app(.footnote).monospacedDigit()).foregroundStyle(Color.muted)
                }
            }
        }
        .onChange(of: model.question) { _, value in model.questionChanged(value) }
    }
    private var placeholder: LocalizedStringKey {
        switch model.source {
        case .document: "Answer the following questions about this document:"
        case .image: "Extract text from images…"
        case .url: "Explain the results section of this study in simple language"
        }
    }
    private var help: LocalizedStringKey {
        switch model.source {
        case .document: "Without a question you get an outline, notes, key terms and review questions."
        case .image: "Without a question you get the raw text, notes, key terms and open questions."
        case .url: "Without a question you get a summary, an outline, key terms and review questions."
        }
    }
}

private struct ReaderImagesField: View {
    @Bindable var model: ReaderModel
    @State private var photos: [PhotosPickerItem] = []
    @State private var choosingPhotos = false
    @State private var choosingFiles = false
    @State private var usingCamera = false
    @State private var preview: ReaderImage?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Images").font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink)
                Spacer()
                Text("\(model.images.count) of \(ReaderModel.imageLimit)").font(.app(.footnote).monospacedDigit()).foregroundStyle(Color.muted)
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 96), spacing: 10)], spacing: 10) {
                ForEach(model.images) { image in
                    Button { preview = image } label: {
                        Color.surfaceSoft.aspectRatio(1, contentMode: .fit)
                            .overlay { Image(platform: image.thumbnail).resizable().scaledToFill() }
                            .clipShape(.rect(cornerRadius: Metrics.smallRadius))
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text(verbatim: image.name))
                    .overlay(alignment: .topTrailing) {
                        // The sign is inside the label, or a tap next to it would open the image.
                        Button { model.images.removeAll { $0.id == image.id } } label: { Label("Remove image", systemImage: "xmark.circle.fill").symbolRenderingMode(.palette).foregroundStyle(.white, .black.opacity(0.6)) }
                            .labelStyle(.iconOnly).font(.app(.title3)).buttonStyle(AreaButtonStyle(width: 44, height: 44)).offset(x: 8, y: -8)
                    }
                    .contextMenu {
                        if model.images.first?.id != image.id { Button("Move to the front", systemImage: "arrow.up.to.line") { model.moveToFront(image) } }
                        Button("Remove image", systemImage: "trash", role: .destructive) { model.images.removeAll { $0.id == image.id } }
                    }
                }
                if model.importing { ProgressView().frame(maxWidth: .infinity, minHeight: 96) }
            }
            if model.images.count < ReaderModel.imageLimit {
                HStack(spacing: 10) {
                    if CameraPicker.isAvailable { source("Camera", "camera.fill") { usingCamera = true } }
                    source("Photos", "photo.on.rectangle") { choosingPhotos = true }
                    source("Files", "folder.fill") { choosingFiles = true }
                }
            }
            Text("PNG, JPG, WEBP or HEIC. Pages are read in this order.").font(.app(.footnote)).foregroundStyle(Color.muted)
        }
        .photosPicker(isPresented: $choosingPhotos, selection: $photos, maxSelectionCount: max(1, ReaderModel.imageLimit - model.images.count),
                      selectionBehavior: .ordered, matching: .images)
        .onChange(of: photos) { _, items in
            guard !items.isEmpty else { return }
            photos = []
            Task { await model.add(photos: items) }
        }
        .fileImporter(isPresented: $choosingFiles, allowedContentTypes: [.png, .jpeg, .webP, .heic, .heif], allowsMultipleSelection: true) { result in
            Task { await model.add(files: result) }
        }
        .takesFiles([.png, .jpeg, .webP, .heic, .heif]) { urls in Task { await model.add(files: .success(urls)) } }
        .fullScreenCover(isPresented: $usingCamera) {
            CameraPicker { image in Task { await model.add(camera: image) } }.ignoresSafeArea()
        }
        .fullScreenCover(item: $preview) { ImageViewer(image: PlatformImage(contentsOfFile: $0.url.path) ?? $0.thumbnail) }
    }

    private func source(_ title: LocalizedStringKey, _ icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 6) {
                Image(systemName: icon).font(.app(.title3))
                Text(title).font(.app(.caption).weight(.semibold))
            }
            .foregroundStyle(Color.brand)
            .frame(maxWidth: .infinity, minHeight: 64)
            .background(Color.brandSoft, in: .rect(cornerRadius: Metrics.smallRadius))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}
