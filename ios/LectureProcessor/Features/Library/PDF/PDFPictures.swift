import PDFKit
import SwiftUI

/// Small pictures of pages. They are drawn outside the main thread, with a document of their own: a page of PDFKit must not be used in two places at once.
actor PDFPictures {
    static let shared = PDFPictures()

    /// One page as it looks in the reader, with its margins cut off or not and with what is marked.
    struct Page: Hashable, Sendable {
        var url: URL
        var index: Int
        var box: CGRect?
        var marks: [PDFMark] = []
        var size = CGSize(width: 260, height: 360)
        /// Another number when the file was replaced, so a picture on screen is drawn again.
        var version = 0
    }
    private final class Key: NSObject {
        let page: Page
        init(_ page: Page) { self.page = page }
        override var hash: Int { page.hashValue }
        override func isEqual(_ object: Any?) -> Bool { (object as? Key)?.page == page }
    }
    /// About four hundred pages.
    private nonisolated(unsafe) static let cache: NSCache<Key, PlatformImage> = { let cache = NSCache<Key, PlatformImage>(); cache.totalCostLimit = 60 * 1024 * 1024; return cache }()
    private var open: (url: URL, document: PDFDocument)?

    /// What was drawn before, at once.
    nonisolated static func known(_ page: Page) -> PlatformImage? { cache.object(forKey: Key(page)) }

    func picture(_ page: Page) -> PlatformImage? {
        if let image = Self.known(page) { return image }
        // Scrolled past already.
        guard !Task.isCancelled else { return nil }
        if open?.url != page.url { open = PDFDocument(url: page.url).map { (page.url, $0) } }
        guard let sheet = open?.document.page(at: page.index) else { return nil }
        let full = sheet.bounds(for: .cropBox)
        if let box = page.box { sheet.setBounds(box, for: .cropBox) }
        let marks = page.marks.flatMap(\.annotations)
        marks.forEach(sheet.addAnnotation)
        defer {
            marks.forEach(sheet.removeAnnotation)
            if page.box != nil { sheet.setBounds(full, for: .cropBox) }
        }
        let image = sheet.thumbnail(of: page.size, for: .cropBox), pixels = image.pixels
        Self.cache.setObject(image, forKey: Key(page), cost: Int(pixels.width * pixels.height * 4))
        return image
    }
    /// The file of a PDF can be replaced by a newer one with the same name.
    func forget(_ url: URL) {
        if open?.url == url { open = nil }
        Self.cache.removeAllObjects()
    }
}

nonisolated extension PDFMark {
    /// What is laid over the page, one for each line.
    var annotations: [PDFAnnotation] {
        rects.map { rect in
            let annotation = PDFAnnotation(bounds: rect, forType: .highlight, withProperties: nil)
            annotation.color = color.paper
            annotation.userName = id
            return annotation
        }
    }
}
