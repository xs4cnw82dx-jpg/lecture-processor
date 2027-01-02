import AVFoundation
import QuickLook
import SwiftUI
import UniformTypeIdentifiers

extension UTType {
    nonisolated static let pptx = UTType(filenameExtension: "pptx") ?? .presentation
    nonisolated static let docx = UTType(filenameExtension: "docx") ?? .data
    /// What the server accepts as slides (50 MB) and as recordings (500 MB).
    nonisolated static let slides: [UTType] = [.pdf, .pptx]
    nonisolated static let recordings: [UTType] = [.audio, .mpeg4Movie, UTType(filenameExtension: "webm") ?? .movie, UTType(filenameExtension: "ogg") ?? .audio, UTType(filenameExtension: "flac") ?? .audio]
}

extension FileManager {
    /// Copies a file that somebody picked. One that is only in iCloud is downloaded first.
    nonisolated func fetch(_ source: URL, to target: URL) throws {
        var failure: Error?, coordination: NSError?
        NSFileCoordinator().coordinate(readingItemAt: source, options: .withoutChanges, error: &coordination) { url in
            do { try copyItem(at: url, to: target) } catch { failure = error }
        }
        if let error = failure ?? coordination { throw error }
    }
}

/// Brings a picked recording into the app. Only the sound of a video is kept, and what the server refuses becomes .m4a.
nonisolated enum AudioImport {
    /// The extensions that the server accepts.
    static let accepted: Set<String> = ["mp3", "m4a", "wav", "aac", "ogg", "flac", "webm", "mp4"]
    /// Videos, of which only the sound is needed, and Apple formats that the server refuses.
    static let convertible: Set<String> = ["mp4", "mov", "m4v", "qt", "qta", "caf", "aif", "aiff", "aifc", "m4b", "3gp", "3g2", "amr"]
    static let maxBytes: Int64 = 500 << 20

    /// - Parameter place: Where the file goes, by its extension.
    @concurrent
    static func take(_ source: URL, to place: @Sendable (String) -> URL) async throws -> URL {
        let scoped = source.startAccessingSecurityScopedResource()
        defer { if scoped { source.stopAccessingSecurityScopedResource() } }
        let suffix = source.pathExtension.lowercased(), isAccepted = accepted.contains(suffix)
        if convertible.contains(suffix) || !isAccepted {
            let target = place("m4a")
            if await sound(of: source, to: target) { return try check(target, source) }
            if !isAccepted { throw APIError(message: loc("The sound of this file cannot be read. Export it as M4A or MP3 and try again.")) }
        }
        // Before copying, because a video can be larger than what is free.
        if size(source) > maxBytes { throw tooLarge(source) }
        let target = place(suffix)
        do { try FileManager.default.fetch(source, to: target) } catch {
            try? FileManager.default.removeItem(at: target)
            throw error
        }
        return try check(target, source)
    }

    private static func sound(of source: URL, to target: URL) async -> Bool {
        guard let export = AVAssetExportSession(asset: AVURLAsset(url: source), presetName: AVAssetExportPresetAppleM4A) else { return false }
        do { try await export.export(to: target, as: .m4a); return true } catch {
            try? FileManager.default.removeItem(at: target)
            return false
        }
    }
    private static func check(_ file: URL, _ source: URL) throws -> URL {
        let size = size(file)
        guard size > 0, size <= maxBytes else {
            try? FileManager.default.removeItem(at: file)
            throw size == 0 ? APIError(message: loc("This file is empty.")) : tooLarge(source)
        }
        return file
    }
    private static func tooLarge(_ source: URL) -> APIError { APIError(message: loc("“\(source.lastPathComponent)” is larger than \(Format.bytes(maxBytes)).")) }
    private static func size(_ url: URL) -> Int64 { Int64((try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) }
}

/// Picked files, exports and forms for uploads are made in the temporary folder, and a lecture can be hundreds of megabytes.
/// iOS only clears it when the phone is nearly full.
nonisolated enum TemporaryFiles {
    @concurrent
    static func clean(_ folder: URL = .temporaryDirectory, olderThan age: TimeInterval = 86_400) async {
        for file in (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey])) ?? [] {
            guard let date = try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate, date.timeIntervalSinceNow < -age else { continue }
            try? FileManager.default.removeItem(at: file)
        }
    }
}

/// A file the user picked, copied into the app so it stays readable.
nonisolated struct PickedFile: Identifiable, Hashable {
    let id = UUID()
    var url: URL
    var name: String { url.lastPathComponent }
    var size: Int64 { Int64((try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) }

    init(url: URL) { self.url = url }

    /// Copies a file from the document picker, a drop or the Photos library.
    init(importing source: URL) throws {
        let scoped = source.startAccessingSecurityScopedResource()
        defer { if scoped { source.stopAccessingSecurityScopedResource() } }
        let folder = FileManager.default.temporaryDirectory.appending(path: "picked-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        url = folder.appending(path: source.lastPathComponent)
        try FileManager.default.fetch(source, to: url)
    }
}

/// A row to choose, replace and remove one file.
struct FilePickerRow: View {
    var title: LocalizedStringKey
    var hint: LocalizedStringKey
    var icon: String
    var types: [UTType]
    var maxBytes: Int64
    @Binding var file: PickedFile?
    @State private var picking = false
    @State private var adding = false
    @State private var error: APIError?

    var body: some View {
        Button { picking = true } label: {
            HStack(spacing: 12) {
                IconTile(icon: file == nil ? icon : "checkmark", tone: file == nil ? .brand : .success)
                VStack(alignment: .leading, spacing: 2) {
                    if let file { Text(verbatim: file.name).font(.app(.subheadline).weight(.semibold)).lineLimit(1).truncationMode(.middle) } else { Text(title).font(.app(.subheadline).weight(.semibold)) }
                    if let file { Text(verbatim: Format.bytes(file.size)).font(.app(.caption)).foregroundStyle(Color.muted) } else { Text(hint).font(.app(.caption)).foregroundStyle(Color.muted) }
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                if adding { ProgressView() } else if file == nil { Image(systemName: "plus.circle.fill").font(.app(.title3)).foregroundStyle(Color.brand) }
            }
            .foregroundStyle(Color.ink)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(adding)
        .overlay(alignment: .trailing) {
            if file != nil, !adding {
                Button("Remove file", systemImage: "xmark.circle.fill") { file = nil }.labelStyle(.iconOnly).font(.app(.title3)).foregroundStyle(Color.muted).buttonStyle(AreaButtonStyle(width: 44, height: 44))
            }
        }
        .fileImporter(isPresented: $picking, allowedContentTypes: types, onCompletion: take)
        .takesFiles(types) { take(.success($0[0])) }
        .errorAlert($error)
    }

    private func take(_ result: Result<URL, Error>) {
        adding = true
        Task {
            do { file = try await Self.copy(result.get(), under: maxBytes) } catch { if (error as? CocoaError)?.code != .userCancelled { self.error = .from(error) } }
            adding = false
        }
    }
    /// Off the main thread, because a file in iCloud is fetched first.
    @concurrent private static func copy(_ url: URL, under limit: Int64) async throws -> PickedFile {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard ((try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) <= limit else { throw APIError(message: loc("This file is larger than \(Format.bytes(limit)).")) }
        return try PickedFile(importing: url)
    }
}

/// Downloads an export and opens the share sheet, where the user can save, print or send it.
struct ExportButton<Label: View>: View {
    var export: () async throws -> URL
    @ViewBuilder var label: () -> Label
    @State private var shared: SharedFile?
    var body: some View {
        AsyncButton { shared = SharedFile(url: try await export()) } label: { label() }
            .sheet(item: $shared) { ShareSheet(items: [$0.url]).presentationDetents([.medium, .large]) }
    }
}
extension ExportButton where Label == SwiftUI.Label<Text, Image> {
    init(_ title: LocalizedStringKey, systemImage: String = "square.and.arrow.up", export: @escaping () async throws -> URL) {
        self.init(export: export) { SwiftUI.Label(title, systemImage: systemImage) }
    }
}

struct SharedFile: Identifiable {
    var url: URL
    var id: URL { url }
}

#if os(iOS)
struct ShareSheet: UIViewControllerRepresentable {
    var items: [Any]
    func makeUIViewController(context: Context) -> UIActivityViewController { UIActivityViewController(activityItems: items, applicationActivities: nil) }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

/// The camera, for pages, slides and drawings.
struct CameraPicker: UIViewControllerRepresentable {
    static var isAvailable: Bool { UIImagePickerController.isSourceTypeAvailable(.camera) }
    var onImage: (UIImage) -> Void
    @Environment(\.dismiss) private var dismiss
    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }
    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(self) }
    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let parent: CameraPicker
        init(_ parent: CameraPicker) { self.parent = parent }
        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            if let image = info[.originalImage] as? UIImage { parent.onImage(image) }
            parent.dismiss()
        }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { parent.dismiss() }
    }
}
#endif
