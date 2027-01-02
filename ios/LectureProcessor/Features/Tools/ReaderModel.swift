import PhotosUI
import SwiftUI

struct ReaderImage: Identifiable {
    let id = UUID()
    var url: URL
    var thumbnail: PlatformImage
    var name: String { url.lastPathComponent }
}

/// Questions that are ready to use. The key goes to the server with the request, as in the website's statistics.
struct ReaderTemplate: Identifiable {
    var id: String
    var name: String
    var text: String

    static func options(_ source: ReaderSource) -> [ReaderTemplate] {
        let questions = ReaderTemplate(id: "qa", name: loc("Five study questions"), text: loc("Answer these 5 questions from this source: 1) Main topic? 2) Most important facts? 3) Common pitfalls? 4) Likely exam questions? 5) Final quick recap."))
        let results = ReaderTemplate(id: "simple_results", name: loc("Results in simple language"), text: loc("Explain the results section of this study in simple language"))
        let text = ReaderTemplate(id: "text_only", name: loc("Text only"), text: loc("Extract only the text, exactly as written, without notes or explanations."))
        let answers = ReaderTemplate(id: "answers", name: loc("Your own questions"), text: loc("Answer the following questions about this source:") + "\n1. ")
        return switch source {
        case .document: [questions, results, answers]
        case .image: [text, questions, answers]
        case .url: [results, questions, answers]
        }
    }
}

@Observable
final class ReaderModel {
    nonisolated static let imageLimit = 5
    static let questionLimit = 6000
    nonisolated private static let maxImageBytes = 20 * 1024 * 1024

    let source: ReaderSource
    let run: ToolRun
    var document: PickedFile?
    var images: [ReaderImage] = []
    var address = ""
    var question = ""
    var error: APIError?
    private(set) var importing = false
    private var template: ReaderTemplate?

    private init(source: ReaderSource) {
        self.source = source
        run = .named("reader-\(source.rawValue)")
    }

    /// The file and the question stay when somebody looks at another page in between.
    private static var all: [ReaderSource: ReaderModel] = [:]
    static func of(_ source: ReaderSource) -> ReaderModel {
        if let model = all[source] { return model }
        let model = ReaderModel(source: source)
        all[source] = model
        return model
    }
    static func forget() { all = [:] }

    var isReady: Bool {
        switch source {
        case .document: document != nil
        case .image: !images.isEmpty && !importing
        case .url: !address.trimmed.isEmpty
        }
    }

    func apply(_ template: ReaderTemplate) {
        self.template = template
        question = template.text
    }

    func questionChanged(_ value: String) {
        if value != template?.text { template = nil }
        if value.count > Self.questionLimit { question = String(value.prefix(Self.questionLimit)) }
    }

    func reset() {
        document = nil
        images = []
        address = ""
        question = ""
    }

    func start() {
        var fields = [("source_type", source.rawValue)], files: [UploadFile] = [], name = ""
        switch source {
        case .document:
            guard let document else { return }
            files = [UploadFile(field: "file", url: document.url)]
            name = document.name
        case .image:
            guard !images.isEmpty else { return }
            files = images.map { UploadFile(field: "files", url: $0.url) }
            name = images.count == 1 ? images[0].name : loc("\(images.count) images")
        case .url:
            let text = address.trimmed.contains("://") ? address.trimmed : "https://" + address.trimmed
            guard let url = URL(string: text), ["http", "https"].contains(url.scheme?.lowercased() ?? ""), url.host()?.contains(".") == true else {
                error = APIError(message: loc("Enter a valid web address beginning with https:// or http://."))
                return
            }
            address = text
            fields.append(("source_url", text))
            name = url.host() ?? text
        }
        if !question.trimmed.isEmpty {
            fields.append(("custom_prompt", question.trimmed))
            if let template { fields.append(("prompt_template_key", template.id)) }
        }
        run.start(source: name, path: "/api/tools/extract", fields: fields, files: files)
    }

    // MARK: Images

    func moveToFront(_ image: ReaderImage) {
        images.removeAll { $0.id == image.id }
        images.insert(image, at: 0)
    }

    func add(photos: [PhotosPickerItem]) async {
        importing = true
        defer { importing = false }
        for item in photos {
            do {
                guard let data = try await item.loadTransferable(type: Data.self) else { throw APIError(message: loc("This photo could not be loaded.")) }
                let ext = item.supportedContentTypes.compactMap(\.preferredFilenameExtension).first { Self.extensions.contains($0) }
                try await append(data, name: "photo-\(images.count + 1)", ext: ext)
            } catch { self.error = .from(error) }
        }
    }

    func add(files result: Result<[URL], Error>) async {
        importing = true
        defer { importing = false }
        do {
            let urls = try result.get(), room = Self.room(after: images.count)
            for url in urls.prefix(room) {
                try await append(Self.read(url), name: url.deletingPathExtension().lastPathComponent, ext: url.pathExtension.lowercased())
            }
            if urls.count > room { Toasts.shared.show(loc("Up to 5 images fit in one run."), error: true) }
        } catch { if (error as? CocoaError)?.code != .userCancelled { self.error = .from(error) } }
    }

    func add(camera image: PlatformImage) async {
        guard let data = image.jpegData(compressionQuality: 0.9) else { return }
        do { try await append(data, name: "camera-\(images.count + 1)", ext: "jpg") } catch { self.error = .from(error) }
    }

    nonisolated static func room(after count: Int) -> Int { max(0, imageLimit - count) }

    /// Off the main thread: a file in iCloud or on another disk can take a while.
    @concurrent private static func read(_ url: URL) async throws -> Data {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        return try Data(contentsOf: url)
    }

    private static let extensions: Set<String> = ["png", "jpg", "jpeg", "webp", "heic", "heif"]

    /// Keeps the original file. Only a picture over the server's limit, or in another format, becomes a JPEG.
    private func append(_ data: Data, name: String, ext: String?) async throws {
        guard images.count < Self.imageLimit else { throw APIError(message: loc("Up to 5 images fit in one run.")) }
        var data = data, ext = ext ?? ""
        guard let image = PlatformImage(data: data) else { throw APIError(message: loc("This image cannot be read.")) }
        if data.count > Self.maxImageBytes || !Self.extensions.contains(ext) {
            data = try await Self.jpeg(image, under: Self.maxImageBytes)
            ext = "jpg"
        }
        let folder = FileManager.default.temporaryDirectory.appending(path: "reader-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appending(path: "\(name.fileNameSafe).\(ext)")
        try data.write(to: url)
        let side = 400 / max(image.size.width, image.size.height, 1)
        let thumbnail = await image.byPreparingThumbnail(ofSize: CGSize(width: image.size.width * side, height: image.size.height * side)) ?? image
        images.append(ReaderImage(url: url, thumbnail: thumbnail))
    }

    /// Making a large photo smaller takes seconds, so the window must not wait for it.
    @concurrent private static func jpeg(_ image: PlatformImage, under limit: Int) async throws -> Data {
        var scale: CGFloat = 1
        while scale > 0.2 {
            let size = CGSize(width: image.pixels.width * scale, height: image.pixels.height * scale)
            if let data = image.resized(to: size).jpegData(compressionQuality: 0.88), data.count <= limit { return data }
            scale *= 0.75
        }
        throw APIError(message: loc("Each image must be 20 MB or smaller."))
    }

    #if DEBUG
    func fillForPreview() async {
        guard !isReady, run.phase == .idle || ToolsPreview.starts, !run.isBusy else { return }
        if let url = ToolsPreview.address { address = url }
        guard !ToolsPreview.files.isEmpty || !address.isEmpty else { return }
        if source == .document { document = ToolsPreview.files.first.flatMap { try? PickedFile(importing: $0) } }
        if source == .image { await add(files: .success(ToolsPreview.files)) }
        if ToolsPreview.starts { run.clear(); start() }
    }
    #endif
}
