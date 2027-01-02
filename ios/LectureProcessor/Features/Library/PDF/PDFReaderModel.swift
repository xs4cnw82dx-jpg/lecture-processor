import PDFKit
import SwiftUI

#if os(iOS)
/// Shows a PDF, with own actions in the menu of selected text.
final class ReaderPDFView: PDFView {
    var actions: () -> [UIMenuElement] = { [] }
    var onSize: () -> Void = {}
    private var width: CGFloat = 0

    override func buildMenu(with builder: any UIMenuBuilder) {
        super.buildMenu(with: builder)
        let own = actions()
        if !own.isEmpty { builder.insertChild(UIMenu(title: "", options: .displayInline, children: own), atStartOfMenu: .root) }
    }
    override func layoutSubviews() {
        super.layoutSubviews()
        if abs(bounds.width - width) > 1 { width = bounds.width; onSize() }
    }
}

struct PDFCanvas: UIViewRepresentable {
    var view: ReaderPDFView
    func makeUIView(context: Context) -> ReaderPDFView { view }
    func updateUIView(_ view: ReaderPDFView, context: Context) {}
}
#endif

/// One open PDF: where you are, what you search and what you marked.
@Observable
final class PDFReaderModel: NSObject {
    struct Match: Identifiable { var id: Int; var page: Int; var selection: PDFSelection; var snippet: PDFSnippet }
    struct Heading: Identifiable { var id: Int; var title: String; var depth: Int; var page: Int; var destination: PDFDestination? }

    let fileID: String
    @ObservationIgnored let view = ReaderPDFView()
    private(set) var isOpen = false
    private(set) var isMissing = false
    private(set) var page = 0
    private(set) var pageCount = 0
    private(set) var headings: [Heading] = []

    private(set) var matches: [Match] = []
    private(set) var index = 0
    private(set) var searched = ""
    @ObservationIgnored private var searching: Task<Void, Never>?

    /// A mark that was tapped, and text that becomes a flashcard.
    var tapped: PDFMark?
    var cardText: String?
    /// Selected text to look for.
    var wanted: String?

    /// The text of the pages as the document on screen has it, by page.
    @ObservationIgnored private var texts: [Int: String] = [:]
    /// The same from the time the PDF was added. With it, only pages with a result have to be read.
    @ObservationIgnored private var known: [String] = []
    private var isTrimmed = false
    @ObservationIgnored private var boxes: [CGRect] = []
    @ObservationIgnored private var trimmed: [CGRect] = []
    @ObservationIgnored private var observers: [NSObjectProtocol] = []
    /// The size was chosen by the app, so it follows a narrower window.
    @ObservationIgnored private var fitted: CGFloat?
    @ObservationIgnored private var lastColor: NotesHighlightColor { NotesHighlightColor(rawValue: UserDefaults.standard.string(forKey: "pdfColor") ?? "") ?? .yellow }
    private var shelf: PDFShelf { .shared }

    init(fileID: String) { self.fileID = fileID; super.init() }
    deinit { MainActor.assumeIsolated { observers.forEach(NotificationCenter.default.removeObserver) } }

    // MARK: Opening

    func open(at wantedPage: Int?, trims: Bool, isPaged: Bool, activates: Bool = true) async {
        if activates { shelf.activate() }
        guard !isOpen else { return }
        let url = shelf.url(fileID), kept = shelf.margins(fileID)
        guard let file = shelf.file(fileID), let document = PDFDocument(url: url), document.pageCount > 0 else { isMissing = true; return }
        // The text was read when the PDF was added. Reading it from a whole book again takes seconds.
        let words = shelf.textFile(fileID)
        (trimmed, known) = await Task.detached(priority: .userInitiated) {
            let words = ToolsStorage.read([String].self, from: words) ?? []
            if let known = ToolsStorage.read([CGRect].self, from: kept) { return (known, words) }
            let boxes = PDFMargins.boxes(of: url)
            try? ToolsStorage.write(boxes, to: kept)
            return (boxes, words)
        }.value
        let pages = (0..<document.pageCount).compactMap(document.page)
        boxes = pages.map { $0.bounds(for: .cropBox) }
        if trimmed.count != pages.count { trimmed = boxes }
        if known.count != pages.count { known = [] }
        isTrimmed = trims
        if trims { for (page, box) in zip(pages, trimmed) { page.setBounds(box, for: .cropBox) } }
        pageCount = pages.count
        view.backgroundColor = .clear
        view.displayBox = .cropBox
        view.displaysPageBreaks = true
        view.pageShadowsEnabled = false
        #if os(iOS)
        view.pageBreakMargins = UIEdgeInsets(top: 3, left: 0, bottom: 5, right: 0)
        #else
        view.pageBreakMargins = NSEdgeInsets(top: 6, left: 0, bottom: 10, right: 0)
        #endif
        turnPages(isPaged)
        view.document = document
        view.autoScales = true
        for mark in file.marks { draw(mark) }
        headings = Self.headings(document)
        view.actions = { [weak self] in self?.menu() ?? [] }
        view.onSize = { [weak self] in self?.fit() }
        #if os(iOS)
        let tap = UITapGestureRecognizer(target: self, action: #selector(tap(_:)))
        tap.delegate = self
        view.addGestureRecognizer(tap)
        #else
        view.onClick = { [weak self] point in
            guard let self, let mark = mark(at: point) else { return }
            tapped = mark
        }
        #endif
        observers.append(NotificationCenter.default.addObserver(forName: .PDFViewPageChanged, object: view, queue: .main) { [weak self] _ in MainActor.assumeIsolated { self?.turned() } })
        #if os(macOS)
        observers.append(NotificationCenter.default.addObserver(forName: .PDFViewVisiblePagesChanged, object: view, queue: .main) { [weak self] _ in MainActor.assumeIsolated { self?.turned() } })
        #endif
        // The view needs its size before it can go to a place.
        try? await Task.sleep(for: .milliseconds(60))
        fit()
        if let wantedPage { go(to: wantedPage) } else if file.page > 0 || file.top != nil { go(to: file.page, top: file.top) }
        turned()
        shelf.update(fileID) { $0.openedAt = Date.now.timeIntervalSince1970 }
        isOpen = true
    }
    private func fit() {
        guard view.bounds.width > 0 else { return }
        let scale = view.scaleFactorForSizeToFit
        guard scale > 0 else { return }
        #if os(macOS)
        // As wide as the window the letters would be huge. A size that was chosen with two fingers stays. Asked first, because the limits below turn it off.
        let follows = view.autoScales || fitted.map { abs($0 - view.scaleFactor) < 0.01 } == true, wanted = min(scale, 1.45)
        (view.minScaleFactor, view.maxScaleFactor) = (min(0.25, scale), max(6, scale * 5))
        if follows { (view.autoScales, view.scaleFactor, fitted) = (false, wanted, wanted) }
        #else
        view.minScaleFactor = min(scale, view.minScaleFactor > 0 && !view.autoScales ? view.scaleFactor : scale)
        view.maxScaleFactor = max(6, scale * 5)
        #endif
    }
    func set(trims: Bool) {
        guard let document = view.document else { return }
        isTrimmed = trims
        let place = page
        for (index, box) in (trims ? trimmed : boxes).enumerated() { document.page(at: index)?.setBounds(box, for: .cropBox) }
        view.layoutDocumentView()
        view.autoScales = true
        fit()
        go(to: place)
    }
    /// Page by page is another way to turn, so the view is set up again.
    func set(isPaged: Bool) {
        let place = page
        turnPages(isPaged)
        view.autoScales = true
        fit()
        go(to: place)
    }
    private func turnPages(_ isPaged: Bool) {
        #if os(iOS)
        if isPaged || view.isUsingPageViewController { view.usePageViewController(isPaged) }
        view.displayDirection = isPaged ? .horizontal : .vertical
        view.displayMode = .singlePageContinuous
        #else
        view.displayDirection = .vertical
        view.displayMode = isPaged ? .singlePage : .singlePageContinuous
        #endif
    }
    /// Zoomed or cut margins say nothing about the parts of a page that are not shown.
    var canTrim: Bool { zip(boxes, trimmed).contains { $0.width - $1.width > 8 } }

    private static func headings(_ document: PDFDocument) -> [Heading] {
        var result: [Heading] = []
        func walk(_ outline: PDFOutline, _ depth: Int) {
            for index in 0..<outline.numberOfChildren {
                guard let child = outline.child(at: index) else { continue }
                let target = child.destination, page = target?.page.map(document.index) ?? 0
                if let title = child.label?.trimmed, !title.isEmpty { result.append(Heading(id: result.count, title: title, depth: depth, page: page, destination: target)) }
                if depth < 5 { walk(child, depth + 1) }
            }
        }
        if let root = document.outlineRoot { walk(root, 0) }
        return result
    }

    /// A page for the overview of all pages.
    func picture(_ index: Int) -> PDFPictures.Page {
        PDFPictures.Page(url: shelf.url(fileID), index: index, box: isTrimmed && trimmed.indices.contains(index) ? trimmed[index] : nil, marks: shelf.file(fileID)?.marks.filter { $0.page == index } ?? [], version: shelf.file(fileID)?.version ?? 0)
    }

    // MARK: Places

    private func turned() {
        guard let document = view.document else { return }
        #if os(macOS)
        // Several pages fit in a window, and PDFKit takes the one in the middle. People mean the one they begin to read, or the one they just chose.
        if let chosen, Date.now < chosen.until { page = chosen.page; return }
        let top = CGPoint(x: view.bounds.midX, y: view.isFlipped ? view.bounds.minY + 60 : view.bounds.maxY - 60)
        guard let current = view.page(for: top, nearest: true) ?? view.currentPage else { return }
        #else
        guard let current = view.currentPage else { return }
        #endif
        page = document.index(for: current)
    }
    #if os(macOS)
    @ObservationIgnored private var chosen: (page: Int, until: Date)?
    #endif
    func go(to index: Int, top: Double? = nil) {
        guard let target = view.document?.page(at: max(0, min(pageCount - 1, index))) else { return }
        #if os(macOS)
        // The last page cannot always reach the top of the window.
        chosen = (max(0, min(pageCount - 1, index)), .now.addingTimeInterval(0.6))
        #endif
        view.go(to: PDFDestination(page: target, at: CGPoint(x: kPDFDestinationUnspecifiedValue, y: top.map { CGFloat($0) } ?? target.bounds(for: .cropBox).maxY)))
        page = max(0, min(pageCount - 1, index))
    }
    func go(to heading: Heading) { go(to: heading.page, top: heading.destination.map { $0.point.y }.flatMap { $0 > 0 && $0 < 100_000 ? Double($0) : nil }) }
    /// Keeps where reading stopped.
    func remember() {
        guard isOpen, let place = view.currentDestination, let current = place.page, let document = view.document else { return }
        // In a window the place can be on a page that is still just in sight.
        let index = Platform.isMac ? page : document.index(for: current), top = index == document.index(for: current) ? Double(place.point.y) : .infinity
        shelf.update(fileID) { $0.page = index; $0.top = top.isFinite && abs(top) < 100_000 ? top : nil }
    }
    var currentHeading: Int? { headings.last { $0.page <= page }?.id }

    var isBookmarked: Bool { shelf.file(fileID)?.bookmarks.contains(page) ?? false }
    func toggleBookmark(_ index: Int? = nil) {
        let index = index ?? page
        shelf.update(fileID) { if $0.bookmarks.contains(index) { $0.bookmarks.removeAll { $0 == index } } else { $0.bookmarks = ($0.bookmarks + [index]).sorted() } }
    }

    // MARK: Searching

    func search(_ query: String) {
        let query = query.trimmed
        searching?.cancel()
        guard query != searched else { return }
        searching = Task {
            try? await Task.sleep(for: .milliseconds(matches.isEmpty && searched.isEmpty ? 0 : 180))
            guard !Task.isCancelled, let document = view.document else { return }
            var found: [Match] = []
            if query.count >= 2 {
                for index in 0..<pageCount {
                    if texts[index] == nil, known.indices.contains(index), PDFFinder.ranges(of: query, in: known[index]).isEmpty { continue }
                    guard let page = document.page(at: index) else { continue }
                    let text = texts[index] ?? PDFFinder.flat(page.string ?? "")
                    texts[index] = text
                    for range in PDFFinder.ranges(of: query, in: text) {
                        guard let selection = page.selection(for: NSRange(range, in: text)) else { continue }
                        found.append(Match(id: found.count, page: index, selection: selection, snippet: PDFSnippet(text, range)))
                    }
                    if index % 6 == 5 { await Task.yield(); if Task.isCancelled { return } }
                }
            }
            searched = query
            matches = found
            // The first one from here on.
            show(found.firstIndex { $0.page >= page } ?? 0)
        }
    }
    func step(_ count: Int) { if !matches.isEmpty { show((index + count + matches.count) % matches.count) } }
    func show(_ next: Int) {
        index = next
        for match in matches { match.selection.color = match.id == next ? PlatformColor(red: 1, green: 0.55, blue: 0.1, alpha: 0.75) : PlatformColor(red: 1, green: 0.85, blue: 0.2, alpha: 0.5) }
        view.highlightedSelections = matches.isEmpty ? nil : matches.map(\.selection)
        guard matches.indices.contains(next), let target = view.document?.page(at: matches[next].page) else { return }
        // A third from the top, so the lines around it are on screen too.
        let rect = matches[next].selection.bounds(for: target), above = view.bounds.height / max(0.1, view.scaleFactor) * 0.3
        go(to: matches[next].page, top: Double(min(target.bounds(for: .cropBox).maxY, rect.maxY + above)))
    }
    func endSearch() { searching?.cancel(); (matches, searched, index) = ([], "", 0); view.highlightedSelections = nil }

    // MARK: Marking

    private var selected: String? {
        let text = PDFFinder.flat(view.currentSelection?.string ?? "").split(separator: " ").joined(separator: " ").trimmed
        return text.isEmpty ? nil : text
    }
    #if os(iOS)
    private func menu() -> [UIMenuElement] {
        guard let text = selected else { return [] }
        let colors = NotesHighlightColor.allCases.map { color in UIAction(title: color.label, image: UIImage(systemName: "circle.fill")?.withTintColor(color.paper, renderingMode: .alwaysOriginal)) { [weak self] _ in self?.mark(color) } }
        return [UIAction(title: loc("Mark"), image: UIImage(systemName: "highlighter")) { [weak self] _ in self.map { $0.mark($0.lastColor) } },
                UIAction(title: loc("Make flashcard"), image: UIImage(systemName: "rectangle.on.rectangle.angled")) { [weak self] _ in self?.cardText = text },
                UIAction(title: loc("Find in PDF"), image: UIImage(systemName: "magnifyingglass")) { [weak self] _ in self?.wanted = text },
                UIMenu(title: loc("Color"), image: UIImage(systemName: "paintpalette"), children: colors)]
    }
    #else
    private func menu() -> [NSMenuItem] {
        guard let text = selected else { return [] }
        return [MenuAction(loc("Mark"), icon: "highlighter") { [weak self] in self.map { $0.mark($0.lastColor) } },
                MenuAction(loc("Color"), icon: "paintpalette", items: NotesHighlightColor.allCases.map { color in MenuAction(color.label, icon: "circle.fill", tint: color.paper) { [weak self] in self?.mark(color) } }),
                MenuAction(loc("Make flashcard"), icon: "rectangle.on.rectangle.angled") { [weak self] in self?.cardText = text },
                MenuAction(loc("Find in PDF"), icon: "magnifyingglass") { [weak self] in self?.wanted = text }]
    }
    #endif
    func mark(_ color: NotesHighlightColor) {
        guard let selection = view.currentSelection, let document = view.document else { return }
        UserDefaults.standard.set(color.rawValue, forKey: "pdfColor")
        var new: [PDFMark] = []
        for page in selection.pages {
            let rects = selection.selectionsByLine().filter { $0.pages.contains(page) }.map { $0.bounds(for: page) }.filter { $0.width > 1 && $0.height > 1 }
            // The text of this page only.
            let text = selection.selectionsByLine().filter { $0.pages.contains(page) }.compactMap(\.string).joined(separator: " ")
            if !rects.isEmpty { new.append(PDFMark(page: document.index(for: page), rects: rects, text: text, color: color)) }
        }
        new.forEach(draw)
        shelf.update(fileID) { $0.marks += new }
        view.clearSelection()
    }
    private func draw(_ mark: PDFMark) {
        guard let page = view.document?.page(at: mark.page) else { return }
        mark.annotations.forEach(page.addAnnotation)
    }
    private func erase(_ mark: PDFMark) {
        guard let page = view.document?.page(at: mark.page) else { return }
        for annotation in page.annotations where annotation.userName == mark.id { page.removeAnnotation(annotation) }
    }
    func remove(_ mark: PDFMark) { erase(mark); shelf.update(fileID) { $0.marks.removeAll { $0.id == mark.id } } }
    func recolor(_ mark: PDFMark, _ color: NotesHighlightColor) {
        var next = mark
        next.color = color
        erase(mark); draw(next)
        shelf.update(fileID) { if let index = $0.marks.firstIndex(where: { $0.id == mark.id }) { $0.marks[index] = next } }
    }

    private func mark(at point: CGPoint) -> PDFMark? {
        guard let page = view.page(for: point, nearest: false), let id = page.annotation(at: view.convert(point, to: page))?.userName else { return nil }
        return shelf.file(fileID)?.marks.first { $0.id == id }
    }
    #if os(iOS)
    @objc private func tap(_ recognizer: UITapGestureRecognizer) { if let mark = mark(at: recognizer.location(in: view)) { tapped = mark } }
    func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool { mark(at: touch.location(in: view)) != nil }
    func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
    #endif
}
#if os(iOS)
extension PDFReaderModel: UIGestureRecognizerDelegate {}
#endif

nonisolated extension NotesHighlightColor {
    /// On the white paper of a PDF.
    var paper: PlatformColor {
        switch self {
        case .yellow: PlatformColor(hex: 0xFDE047)
        case .green: PlatformColor(hex: 0x86EFAC)
        case .blue: PlatformColor(hex: 0x93C5FD)
        case .pink: PlatformColor(hex: 0xF9A8D4)
        }
    }
}

/// Finds the white around the text, so that a page fills a phone.
nonisolated enum PDFMargins {
    /// For every page the part with something on it. All pages keep the same width, so the text has one size.
    static func boxes(of url: URL) -> [CGRect] {
        guard let document = PDFDocument(url: url) else { return [] }
        let pages = (0..<document.pageCount).compactMap(document.page), full = pages.map { $0.bounds(for: .cropBox) }
        // Long books take too long, and turned or mixed pages have no shared margin.
        guard let first = full.first, pages.count <= 400, pages.allSatisfy({ $0.rotation == 0 }), full.allSatisfy({ abs($0.width - first.width) < 2 && abs($0.minX - first.minX) < 2 }) else { return full }
        let filled = pages.map(content)
        let left = filled.compactMap { $0?.minX }.min() ?? 0, right = filled.compactMap { $0?.maxX }.max() ?? 1
        let pad: CGFloat = 12
        return zip(full, filled).map { box, content in
            let x0 = max(box.minX, box.minX + left * box.width - pad), x1 = min(box.maxX, box.minX + right * box.width + pad)
            guard let content else { return CGRect(x: x0, y: box.minY, width: x1 - x0, height: box.height) }
            // From above in the picture, from below in the PDF.
            let y0 = max(box.minY, box.maxY - content.maxY * box.height - pad), y1 = min(box.maxY, box.maxY - content.minY * box.height + pad)
            return CGRect(x: x0, y: y0, width: x1 - x0, height: max(60, y1 - y0))
        }
    }
    /// The part of a page that is not white, from 0 to 1.
    private static func content(_ page: PDFPage) -> CGRect? {
        let box = page.bounds(for: .cropBox), size = CGSize(width: 180, height: 180 * box.height / max(1, box.width))
        guard let image = page.thumbnail(of: size, for: .cropBox).cgImage else { return nil }
        let width = image.width, height = image.height
        var pixels = [UInt8](repeating: 255, count: width * height)
        let isDrawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return false }
            context.setFillColor(gray: 1, alpha: 1)
            context.fill(CGRect(x: 0, y: 0, width: width, height: height))
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard isDrawn else { return nil }
        var (x0, x1, y0, y1) = (width, -1, height, -1)
        // The outermost pixels are the edge of the paper.
        for y in 1..<max(2, height - 1) {
            for x in 1..<max(2, width - 1) where pixels[y * width + x] < 236 { x0 = min(x0, x); x1 = max(x1, x); y0 = min(y0, y); y1 = max(y1, y) }
        }
        guard x1 >= x0, y1 >= y0 else { return nil }
        return CGRect(x: CGFloat(x0) / CGFloat(width), y: CGFloat(y0) / CGFloat(height), width: CGFloat(x1 - x0 + 1) / CGFloat(width), height: CGFloat(y1 - y0 + 1) / CGFloat(height))
    }
}
