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
struct PickedFile: Identifiable, Hashable {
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
        try FileManager.default.copyItem(at: source, to: url)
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
                if file == nil { Image(systemName: "plus.circle.fill").font(.app(.title3)).foregroundStyle(Color.brand) }
            }
            .foregroundStyle(Color.ink)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .overlay(alignment: .trailing) {
            if file != nil {
                Button("Remove file", systemImage: "xmark.circle.fill") { file = nil }.labelStyle(.iconOnly).font(.app(.title3)).foregroundStyle(Color.muted).buttonStyle(AreaButtonStyle(width: 44, height: 44))
            }
        }
        .fileImporter(isPresented: $picking, allowedContentTypes: types, onCompletion: take)
        .takesFiles(types) { take(.success($0[0])) }
        .errorAlert($error)
    }

    private func take(_ result: Result<URL, Error>) {
        do {
            let picked = try PickedFile(importing: result.get())
            guard picked.size <= maxBytes else { throw APIError(message: loc("This file is larger than \(Format.bytes(maxBytes)).")) }
            file = picked
        } catch { if (error as? CocoaError)?.code != .userCancelled { self.error = .from(error) } }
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
