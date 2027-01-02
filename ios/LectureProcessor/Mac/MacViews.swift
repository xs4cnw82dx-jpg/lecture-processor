#if os(macOS)
import SwiftUI
import WebKit

/// Pages that follow each other without an end: a day, a week or a month. Two fingers sideways on the trackpad turn the page.
struct PageTurner<Page: View>: View {
    @Binding var page: Int
    @ViewBuilder var content: (Int) -> Page
    @State private var isForward = true
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            content(page).id(page)
                .transition(reduceMotion ? .opacity : .asymmetric(insertion: .move(edge: isForward ? .trailing : .leading), removal: .move(edge: isForward ? .leading : .trailing)).combined(with: .opacity))
        }
        .clipped()
        .animation(.smooth(duration: 0.28), value: page)
        .background(SidewaysScroll { step in isForward = step > 0; page += step })
        .onChange(of: page) { old, new in isForward = new > old }
    }
}

/// Turns one page for every sideways movement of two fingers over the view it lies behind.
private struct SidewaysScroll: NSViewRepresentable {
    var onTurn: (Int) -> Void

    func makeNSView(context: Context) -> Catcher { Catcher() }
    func updateNSView(_ view: Catcher, context: Context) { view.onTurn = onTurn }
    static func dismantleNSView(_ view: Catcher, coordinator: ()) { view.stop() }

    final class Catcher: NSView {
        var onTurn: (Int) -> Void = { _ in }
        private var monitor: Any?
        private var moved = CGSize.zero
        private var isSideways = false, hasTurned = false

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            stop()
            guard window != nil else { return }
            // Scroll views inside the page get the movement first, so this looks at it before they do.
            monitor = NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { [weak self] event in
                MainActor.assumeIsolated { self?.take(event) ?? false } ? nil : event
            }
        }
        func stop() { monitor.map(NSEvent.removeMonitor); monitor = nil }
        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        /// Whether this movement belongs to turning a page.
        private func take(_ event: NSEvent) -> Bool {
            guard event.window === window, event.hasPreciseScrollingDeltas, bounds.contains(convert(event.locationInWindow, from: nil)) else { return false }
            if event.phase == .began { (moved, isSideways, hasTurned) = (.zero, false, false) }
            guard event.momentumPhase.isEmpty else { return isSideways }
            moved.width += event.scrollingDeltaX
            moved.height += event.scrollingDeltaY
            if !isSideways { isSideways = abs(moved.width) > 8 && abs(moved.width) > abs(moved.height) * 1.5 }
            if isSideways, !hasTurned, abs(moved.width) > 50 { hasTurned = true; onTurn(moved.width < 0 ? 1 : -1) }
            return isSideways
        }
    }
}

/// A picture that zooms with two fingers, a double click or the scroll bars.
struct ZoomableImage: NSViewRepresentable {
    var image: NSImage
    func makeNSView(context: Context) -> Scroller {
        let scroll = Scroller()
        scroll.contentView = Centered()
        scroll.drawsBackground = false
        scroll.allowsMagnification = true
        scroll.minMagnification = 1
        scroll.maxMagnification = 6
        scroll.hasVerticalScroller = true
        scroll.hasHorizontalScroller = true
        scroll.autohidesScrollers = true
        let view = NSImageView()
        view.image = image
        view.imageScaling = .scaleProportionallyUpOrDown
        scroll.documentView = view
        return scroll
    }
    func updateNSView(_ view: Scroller, context: Context) { (view.documentView as? NSImageView)?.image = image }

    final class Scroller: NSScrollView {
        override func layout() {
            super.layout()
            if magnification == 1, documentView?.frame.size != contentSize { documentView?.frame = CGRect(origin: .zero, size: contentSize) }
        }
        override func mouseDown(with event: NSEvent) {
            guard event.clickCount == 2 else { return super.mouseDown(with: event) }
            animator().setMagnification(magnification > 1 ? 1 : 2.5, centeredAt: contentView.convert(event.locationInWindow, from: nil))
        }
    }
    private final class Centered: NSClipView {
        override func constrainBoundsRect(_ proposed: NSRect) -> NSRect {
            var box = super.constrainBoundsRect(proposed)
            guard let size = documentView?.frame.size else { return box }
            if box.width > size.width { box.origin.x = (size.width - box.width) / 2 }
            if box.height > size.height { box.origin.y = (size.height - box.height) / 2 }
            return box
        }
    }
}

/// What to do with a file that was made: keep it, open it or send it.
struct ShareSheet: View {
    var items: [Any]
    @Environment(\.dismiss) private var dismiss
    private var url: URL? { items.compactMap { $0 as? URL }.first }

    var body: some View {
        VStack(spacing: 18) {
            if let url {
                Image(nsImage: NSWorkspace.shared.icon(forFile: url.path)).resizable().frame(width: 72, height: 72).accessibilityHidden(true)
                VStack(spacing: 4) {
                    Text(verbatim: url.lastPathComponent).font(.app(.headline)).multilineTextAlignment(.center).lineLimit(3)
                    Text(verbatim: Format.bytes(Int64((try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0))).font(.app(.subheadline)).foregroundStyle(Color.muted)
                }
                HStack(spacing: 10) {
                    Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
                    ShareLink(item: url) { Text("Share…") }
                    Button("Open") { NSWorkspace.shared.open(url); dismiss() }
                    Button("Save…") { save(url) }.keyboardShortcut(.defaultAction)
                }
                .controlSize(.large)
            }
        }
        .padding(28)
        .frame(width: 440)
    }
    private func save(_ url: URL) { if MacFiles.save(url) { dismiss() } }
}

enum MacFiles {
    /// Asks where a copy has to go. Returns false when nothing was saved.
    @discardableResult
    static func save(_ url: URL) -> Bool {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = url.lastPathComponent
        panel.canCreateDirectories = true
        guard panel.runModal() == .OK, let target = panel.url else { return false }
        do {
            // The panel already asked whether an older file may be replaced.
            if FileManager.default.fileExists(atPath: target.path) {
                // First the whole copy, and only then in the place of the old one.
                let copy = try FileManager.default.url(for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: target, create: true).appending(path: target.lastPathComponent)
                try FileManager.default.copyItem(at: url, to: copy)
                _ = try FileManager.default.replaceItemAt(target, withItemAt: copy)
            } else { try FileManager.default.copyItem(at: url, to: target) }
            Toasts.shared.show(loc("Saved"))
            return true
        } catch { Toasts.shared.show(error); return false }
    }
}

/// Photos come from the library or a file here.
struct CameraPicker: View {
    static let isAvailable = false
    var onImage: (NSImage) -> Void
    var body: some View { EmptyView() }
}

/// A page of the website inside the app. Links to other pages open in the browser.
struct WebPage: View {
    var url: URL
    @State private var isLoaded = false
    @State private var error: APIError?
    /// A new number loads the page again.
    @State private var attempt = 0
    var body: some View {
        WebPageView(url: url, attempt: attempt) { error in (self.error, isLoaded) = (error, error == nil) }
            .overlay {
                if !isLoaded || error != nil {
                    LoadState<Bool, EmptyView>(value: nil, error: error, retry: { load() }) { _ in EmptyView() }.frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.canvas)
                }
            }
            .reloads { await load() }
    }
    private func load() { (error, isLoaded) = (nil, false); attempt += 1 }

    /// A link to another part of the page that is open, such as the topics above the questions.
    nonisolated static func isOnPage(_ link: URL, _ page: URL?) -> Bool {
        func whole(_ url: URL?) -> String? { url?.absoluteString.components(separatedBy: "#")[0] }
        return link.fragment() != nil && whole(link) == whole(page)
    }
}

private struct WebPageView: NSViewRepresentable {
    var url: URL
    var attempt: Int
    var onEnd: (APIError?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onEnd) }
    func makeNSView(context: Context) -> WKWebView {
        let view = WKWebView()
        view.navigationDelegate = context.coordinator
        context.coordinator.attempt = attempt
        view.load(URLRequest(url: url))
        return view
    }
    func updateNSView(_ view: WKWebView, context: Context) {
        context.coordinator.onEnd = onEnd
        guard context.coordinator.attempt != attempt else { return }
        context.coordinator.attempt = attempt
        view.load(URLRequest(url: url))
    }
    final class Coordinator: NSObject, WKNavigationDelegate {
        var onEnd: (APIError?) -> Void
        var attempt = 0
        init(_ onEnd: @escaping (APIError?) -> Void) { self.onEnd = onEnd }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard action.navigationType == .linkActivated, let url = action.request.url, !WebPage.isOnPage(url, webView.url) else { return .allow }
            NSWorkspace.shared.open(url)
            return .cancel
        }
        func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { onEnd(nil) }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) { failed(error) }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) { failed(error) }
        /// Loading again stops the page that was on its way.
        private func failed(_ error: any Error) { if !APIError.isCancellation(error) { onEnd(.from(error)) } }
    }
}

/// Paying happens in the browser, where passwords and cards already are.
struct BrowserCheckout: View {
    var url: URL
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        VStack(spacing: 16) {
            Image(systemName: "safari").font(.system(size: 44)).foregroundStyle(Color.brand).accessibilityHidden(true)
            Text("Pay in your browser").font(.app(.title3).bold())
            Text("The payment page is open in your browser. Come back here when you are done.").font(.app(.subheadline)).foregroundStyle(Color.muted).multilineTextAlignment(.center)
            HStack(spacing: 10) {
                Button("Open again") { NSWorkspace.shared.open(url) }
                Button("Done") { dismiss() }.keyboardShortcut(.defaultAction)
            }
            .controlSize(.large)
        }
        .padding(28)
        .frame(width: 380)
        .onAppear { NSWorkspace.shared.open(url) }
    }
}

struct MacHover: ViewModifier {
    var radius: CGFloat
    @State private var isHovered = false
    func body(content: Content) -> some View {
        content.background(Color.primary.opacity(isHovered ? 0.04 : 0), in: .rect(cornerRadius: radius)).onHover { isHovered = $0 }
    }
}
#endif
