import SwiftUI

/// Loads pictures that need the user's sign-in. Kept in memory only.
final class RemoteImageStore {
    static let shared = RemoteImageStore()
    private let cache: NSCache<NSString, PlatformImage> = { let cache = NSCache<NSString, PlatformImage>(); cache.totalCostLimit = 120 * 1024 * 1024; return cache }()
    private var loading: [String: Task<PlatformImage, Error>] = [:]

    func image(_ path: String) async throws -> PlatformImage {
        if let image = cache.object(forKey: path as NSString) { return image }
        if let task = loading[path] { return try await task.value }
        let task = Task { () throws -> PlatformImage in
            let data = try await APIClient.shared.send("GET", path).data
            guard let image = await PlatformImage(data: data)?.byPreparingForDisplay() else { throw APIError(message: loc("Picture unavailable.")) }
            return image
        }
        loading[path] = task
        defer { loading[path] = nil }
        let image = try await task.value
        let size = image.pixels
        cache.setObject(image, forKey: path as NSString, cost: Int(size.width * size.height * 4))
        return image
    }
    func clear() { cache.removeAllObjects() }
}

struct RemoteImage: View {
    var path: String
    var contentMode: ContentMode = .fit
    @State private var image: PlatformImage?
    @State private var failed = false
    var body: some View {
        Group {
            if let image { Image(platform: image).resizable().aspectRatio(contentMode: contentMode) }
            else if failed { Label("Picture unavailable", systemImage: "photo.badge.exclamationmark").font(.app(.footnote)).foregroundStyle(Color.muted).padding() }
            else { ProgressView().frame(minWidth: 60, minHeight: 60) }
        }
        .task(id: path) {
            failed = false
            do { image = try await RemoteImageStore.shared.image(path) } catch { if !APIError.isCancellation(error) { failed = true } }
        }
    }
}

/// Full-screen picture with pinch and double-tap zoom.
struct ImageViewer: View {
    var image: PlatformImage
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        ZoomableImage(image: image)
            .ignoresSafeArea()
            .background(.black)
            .overlay(alignment: .topTrailing) {
                Button("Close", systemImage: "xmark") { dismiss() }
                    .labelStyle(.iconOnly).font(.app(.headline)).foregroundStyle(.white)
                    .frame(width: 44, height: 44).background(.black.opacity(0.5), in: .circle).padding()
            }
    }
    #if os(iOS)
    private struct ZoomableImage: UIViewRepresentable {
        var image: UIImage
        func makeUIView(context: Context) -> UIScrollView {
            let scroll = UIScrollView()
            scroll.maximumZoomScale = 6
            scroll.delegate = context.coordinator
            scroll.showsVerticalScrollIndicator = false
            scroll.showsHorizontalScrollIndicator = false
            let view = context.coordinator.view
            view.image = image
            view.contentMode = .scaleAspectFit
            view.frame = scroll.bounds
            view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            scroll.addSubview(view)
            let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.toggle(_:)))
            tap.numberOfTapsRequired = 2
            scroll.addGestureRecognizer(tap)
            return scroll
        }
        func updateUIView(_ view: UIScrollView, context: Context) {}
        func makeCoordinator() -> Coordinator { Coordinator() }
        final class Coordinator: NSObject, UIScrollViewDelegate {
            let view = UIImageView()
            func viewForZooming(in scrollView: UIScrollView) -> UIView? { view }
            @objc func toggle(_ tap: UITapGestureRecognizer) {
                guard let scroll = tap.view as? UIScrollView else { return }
                scroll.setZoomScale(scroll.zoomScale > 1 ? 1 : 2.5, animated: true)
            }
        }
    }
    #endif
}
