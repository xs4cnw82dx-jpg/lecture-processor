import Foundation
import PDFKit
import Testing
import SwiftUI
@testable import LectureProcessor

private extension PlatformImage {
    var pngData: Data? {
        #if os(iOS)
        pngData()
        #else
        tiffRepresentation
        #endif
    }
}

@Suite(.serialized) struct PDFTests {
    /// A PDF with these texts, one for each page, on A4 with wide margins.
    private func make(_ pages: [String]) throws -> URL {
        let url = URL.temporaryDirectory.appending(path: UUID().uuidString + ".pdf"), paper = CGRect(x: 0, y: 0, width: 595, height: 842)
        var box = paper
        let context = try #require(CGContext(url as CFURL, mediaBox: &box, nil))
        for text in pages {
            context.beginPDFPage(nil)
            let frame = CTFramesetterCreateFrame(CTFramesetterCreateWithAttributedString(NSAttributedString(string: text, attributes: [.font: PlatformFont.systemFont(ofSize: 14)])), CFRange(), CGPath(rect: CGRect(x: 100, y: 122, width: 300, height: 600), transform: nil), nil)
            CTFrameDraw(frame, context)
            context.endPDFPage()
        }
        context.closePDF()
        return url
    }
    private func shelf() -> (PDFShelf, URL) {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString), shelf = PDFShelf(root: root)
        return (shelf, root)
    }

    @Test func findsWordsWithoutCapitalsAndAccents() {
        let text = PDFFinder.flat("De Arteriële\nbloeddruk is hoog.\nArteriele druk")
        #expect(text.utf16.count == "De Arteriële\nbloeddruk is hoog.\nArteriele druk".utf16.count)
        #expect(PDFFinder.ranges(of: "arteriele", in: text).count == 2)
        // Also when the words stand on two lines.
        let split = PDFFinder.ranges(of: "arteriële bloeddruk", in: text)
        #expect(split.count == 1 && text[split[0]] == "Arteriële bloeddruk")
        #expect(PDFFinder.ranges(of: "  ", in: text).isEmpty)
    }
    @Test func tellsWhereAndHowOften() throws {
        let pages = ["Het hart is een spier.", "De longen. Het hart klopt en het hart rust.", "De slagader voert bloed weg"].map(PDFFinder.flat)
        let hit = try #require(PDFFinder.hit("hart", in: pages, fileID: "x"))
        #expect(hit.page == 0 && hit.count == 3 && hit.snippet.match == "hart" && hit.snippet.before == "Het " && hit.snippet.after == " is een spier.")
        // Words that never stand together, but are on one page.
        let apart = try #require(PDFFinder.hit("bloed slagader", in: pages, fileID: "x"))
        #expect(apart.page == 2 && apart.count == 0)
        #expect(PDFFinder.hit("lever", in: pages, fileID: "x") == nil && PDFFinder.hit("longen slagader", in: pages, fileID: "x") == nil)
        let long = PDFSnippet(String(repeating: "woord ", count: 40) + "DOEL" + String(repeating: " einde", count: 40), try #require((String(repeating: "woord ", count: 40) + "DOEL" + String(repeating: " einde", count: 40)).range(of: "DOEL")))
        #expect(long.before.hasPrefix("…woord") && long.before.hasSuffix(" ") && long.after.hasSuffix("einde…") && long.match == "DOEL")
    }

    /// The margins go, the text keeps one size on all pages, and nothing of the text is cut off.
    @Test func cutsOffWhiteMargins() throws {
        let url = try make(["Een korte regel", String(repeating: "Een lange tekst die over veel regels gaat. ", count: 30), ""])
        let boxes = PDFMargins.boxes(of: url)
        #expect(boxes.count == 3 && Set(boxes.map(\.width)).count == 1)
        #expect(boxes[0].width < 340 && boxes[0].minX > 80 && boxes[0].minX < 100 && boxes[0].maxX > 395)
        #expect(boxes[0].height < 80 && boxes[1].height > 150 && boxes[2].height == 842)
        let document = try #require(PDFDocument(url: url)), page = try #require(document.page(at: 1)), text = try #require(page.selection(for: page.bounds(for: .mediaBox)))
        #expect(boxes[1].contains(text.bounds(for: page)))
    }

    /// Drawn outside the main thread, but the same as the page in the reader: with the margins cut off and with what is marked.
    @Test func picturesOfPagesShowWhatTheReaderShows() async throws {
        let url = try make(["Een regel op een verder lege pagina", "Twee"]), boxes = PDFMargins.boxes(of: url)
        defer { try? FileManager.default.removeItem(at: url) }
        func pixels(_ page: PDFPictures.Page) async throws -> Data { try #require(await PDFPictures.shared.picture(page)?.pngData) }
        let plain = PDFPictures.Page(url: url, index: 0), cut = PDFPictures.Page(url: url, index: 0, box: boxes[0])
        let marked = PDFPictures.Page(url: url, index: 0, marks: [PDFMark(page: 0, rects: [CGRect(x: 100, y: 690, width: 200, height: 20)], text: "regel")])
        let first = try await pixels(plain)
        #expect(try await pixels(cut) != first)
        #expect(try await pixels(marked) != first)
        // Neither the cut nor the mark stays behind on the page.
        await PDFPictures.shared.forget(url)
        _ = try await (pixels(cut), pixels(marked))
        #expect(try await pixels(plain) == first)
        #expect(await PDFPictures.shared.picture(PDFPictures.Page(url: url, index: 7)) == nil)
    }

    @Test func keepsPDFsWithTheirPack() async throws {
        let (shelf, root) = shelf()
        defer { try? FileManager.default.removeItem(at: root) }
        // Belongs to nobody without an account.
        shelf.load("someone")
        let source = shelf.incoming
        try FileManager.default.createDirectory(at: source.appending(path: "files"), withIntermediateDirectories: true)
        try FileManager.default.copyItem(at: try make(["Het hart", "De klep"]), to: source.appending(path: "files/1.pdf"))
        let rows: JSONValue = ["files": [["id": "one", "pack_id": "p1", "title": "Het hart", "file": "1.pdf"], ["id": "two", "pack_id": "p2", "title": "De longen", "file": "2.pdf"]]]
        try JSONEncoder().encode(rows).write(to: source.appending(path: "manifest.json"))
        // The second one did not arrive yet.
        #expect(await shelf.takeIncoming() == 0 && shelf.files.isEmpty)
        try FileManager.default.copyItem(at: try make(["De longen en het hart, het hart en de klep"]), to: source.appending(path: "files/2.pdf"))
        #expect(await shelf.takeIncoming() == 2 && !FileManager.default.fileExists(atPath: source.path))
        #expect(shelf.files(of: "p1").map(\.title) == ["Het hart"] && shelf.file("one")?.pages == 2)

        // The one with the word in its title comes first, and one folder can be searched alone.
        #expect(await shelf.search("HART").map(\.fileID) == ["one", "two"])
        #expect(await shelf.search("klep").map { [$0.fileID, "\($0.page)"] }.sorted { $0[0] < $1[0] } == [["one", "1"], ["two", "0"]])
        #expect(await shelf.search("klep", in: ["p2"]).map(\.fileID) == ["two"])
        #expect(await shelf.search("k").isEmpty)

        // A better version keeps the marks and the place, and everything is there after a restart.
        shelf.update("one") { $0.page = 1; $0.bookmarks = [1]; $0.marks = [PDFMark(page: 0, rects: [CGRect(x: 1, y: 2, width: 3, height: 4)], text: "hart")] }
        try FileManager.default.createDirectory(at: source.appending(path: "files"), withIntermediateDirectories: true)
        try FileManager.default.copyItem(at: try make(["Het hart", "De klep", "Nieuw"]), to: source.appending(path: "files/1.pdf"))
        try JSONEncoder().encode(["files": [["id": "one", "pack_id": "p1", "title": "Het hart 2", "file": "1.pdf"]]] as JSONValue).write(to: source.appending(path: "manifest.json"))
        #expect(await shelf.takeIncoming() == 1)
        let again = PDFShelf(root: root)
        again.load("someone")
        let file = try #require(again.file("one"))
        #expect(again.files.count == 2 && file.title == "Het hart 2" && file.pages == 3 && file.page == 1 && file.bookmarks == [1] && file.marks.map(\.text) == ["hart"] && file.version == 1)
        again.removeAll(of: "p1")
        #expect(again.files(of: "p1").isEmpty && !FileManager.default.fileExists(atPath: again.url("one").path) && FileManager.default.fileExists(atPath: again.url("two").path))
        again.load("other")
        #expect(again.files.isEmpty)
    }
    /// Reading the text of a book takes a while, and reading goes on meanwhile.
    @Test func marksMadeWhileANewVersionArrivesStay() async throws {
        let (shelf, root) = shelf()
        defer { try? FileManager.default.removeItem(at: root) }
        shelf.load("someone")
        try await shelf.add(try make(["Het hart", "De klep"]), packID: "p", id: "one")
        let newer = try make(["Het hart", "De klep", "Nieuw"]), adding = Task { try await shelf.add(newer, packID: "p", title: "Hart", id: "one") }
        await Task.yield()
        shelf.update("one") { $0.marks = [PDFMark(page: 1, rects: [], text: "klep")]; $0.bookmarks = [1]; $0.page = 1 }
        let file = try await adding.value
        #expect(file == shelf.file("one") && file.pages == 3 && file.page == 1 && file.bookmarks == [1] && file.marks.map(\.text) == ["klep"])
        // A list from before there were versions is still read.
        #expect(try JSONDecoder().decode(PackPDF.self, from: Data(#"{"id":"a","packID":"p","title":"T","pages":2,"addedAt":1,"page":0,"bookmarks":[],"marks":[]}"#.utf8)).version == nil)
    }
    @Test func refusesWhatIsNoPDF() async throws {
        let (shelf, root) = shelf()
        defer { try? FileManager.default.removeItem(at: root) }
        shelf.load("someone")
        let url = URL.temporaryDirectory.appending(path: UUID().uuidString + ".pdf")
        try Data("geen pdf".utf8).write(to: url)
        await #expect(throws: APIError.self) { try await shelf.add(url, packID: "p") }
        #expect(shelf.files.isEmpty)
    }

    /// The version that is there stays until the new one turns out to be good.
    @Test func aBrokenNewVersionLeavesTheOldOne() async throws {
        let (shelf, root) = shelf(), broken = URL.temporaryDirectory.appending(path: UUID().uuidString + ".pdf")
        defer { try? FileManager.default.removeItem(at: root) }
        shelf.load("someone")
        try Data("geen pdf".utf8).write(to: broken)
        let file = try await shelf.add(try make(["Het hart"]), packID: "p", title: "Hart", id: "one")
        shelf.update(file.id) { $0.bookmarks = [0] }
        await #expect(throws: APIError.self) { try await shelf.add(broken, packID: "p", id: "one") }
        #expect(shelf.file("one")?.bookmarks == [0] && PDFDocument(url: shelf.url("one"))?.pageCount == 1)
        #expect(await shelf.search("hart").map(\.fileID) == ["one"])
    }
    /// Marks and bookmarks are nowhere else, so a list that cannot be read is put aside.
    @Test func aDamagedListIsKept() async throws {
        let (shelf, root) = shelf()
        defer { try? FileManager.default.removeItem(at: root) }
        shelf.load("someone")
        _ = try await shelf.add(try make(["Het hart"]), packID: "p", id: "one")
        let list = try #require(FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil)?.compactMap { $0 as? URL }.first { $0.lastPathComponent == "list.json" })
        try Data("{".utf8).write(to: list)
        let again = PDFShelf(root: root)
        again.load("someone")
        #expect(again.files.isEmpty)
        let names = try FileManager.default.contentsOfDirectory(atPath: list.deletingLastPathComponent().path)
        #expect(names.contains { $0.hasPrefix("list-unreadable-") } && names.contains { $0.hasPrefix("one") || $0 == "files" })
    }

    /// Opens a real PDF in the viewer: search, going to a result, marking and coming back to the same page.
    @Test func readsSearchesAndRemembers() async throws {
        let shelf = PDFShelf.shared
        shelf.load("pdf-test")
        defer { shelf.files.map(\.id).forEach(shelf.remove); shelf.load("") }
        let file = try await shelf.add(try make(["Het hart is een spier", "De longen", "Een klep in het hart en nog een hart"]), packID: "p")
        let model = PDFReaderModel(fileID: file.id), size = CGRect(x: 0, y: 0, width: 390, height: 700)
        #if os(iOS)
        let window = UIWindow(frame: size), page = window
        window.isHidden = false
        #else
        let window = NSWindow(contentRect: size, styleMask: .borderless, backing: .buffered, defer: false), page = try #require(window.contentView)
        #endif
        page.addSubview(model.view)
        model.view.frame = size
        await open(model)
        #expect(model.isOpen && model.pageCount == 3 && model.canTrim)
        model.search("hart")
        for _ in 0..<40 where model.searched.isEmpty { try await Task.sleep(for: .milliseconds(50)) }
        #expect(model.matches.map(\.page) == [0, 2, 2] && model.index == 0)
        #expect(model.matches.allSatisfy { $0.selection.string?.lowercased() == "hart" })
        model.step(1)
        #expect(model.index == 1 && model.page == 2)
        model.step(-2)
        #expect(model.index == 2)
        // Marks text and finds it again on the page.
        model.view.setCurrentSelection(model.matches[0].selection, animate: false)
        model.mark(.green)
        let mark = try #require(shelf.file(file.id)?.marks.first)
        #expect(mark.page == 0 && mark.text == "hart" && mark.color == .green && model.view.document?.page(at: 0)?.annotations.contains { $0.userName == mark.id } == true)
        model.recolor(mark, .pink)
        #expect(shelf.file(file.id)?.marks.first?.color == .pink)
        model.endSearch()
        #expect(model.matches.isEmpty && model.view.highlightedSelections == nil)
        model.go(to: 2)
        model.toggleBookmark()
        #expect(model.isBookmarked)
        model.remember()
        #expect(shelf.file(file.id)?.page == 2 && shelf.file(file.id)?.openedAt != nil)
        let again = PDFReaderModel(fileID: file.id)
        again.view.frame = size
        page.addSubview(again.view)
        await open(again)
        #expect(again.page == 2 && again.view.document?.page(at: 0)?.annotations.count == 1)
        model.remove(try #require(shelf.file(file.id)?.marks.first))
        #expect(shelf.file(file.id)?.marks.isEmpty == true)
    }
    #if os(macOS)
    /// The contents open next to the page, and then the page has less room. A size that somebody chose stays.
    @Test func aPageFollowsTheWidthOfTheWindow() async throws {
        let shelf = PDFShelf.shared
        shelf.load("pdf-width-test")
        defer { shelf.files.map(\.id).forEach(shelf.remove); shelf.load("") }
        let file = try await shelf.add(try make(["One", "Two"]), packID: "p"), model = PDFReaderModel(fileID: file.id)
        let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 1000, height: 700), styleMask: .borderless, backing: .buffered, defer: false)
        try #require(window.contentView).addSubview(model.view)
        model.view.frame = CGRect(x: 0, y: 0, width: 1000, height: 700)
        await model.open(at: nil, trims: false, isPaged: false, activates: false)
        #expect(abs(model.view.scaleFactor - 1.45) < 0.01)
        model.view.setFrameSize(NSSize(width: 600, height: 700))
        try await Task.sleep(for: .milliseconds(200))
        #expect(model.view.scaleFactor < 1.02 && model.view.scaleFactor > 0.9)
        model.view.scaleFactor = 2
        model.view.setFrameSize(NSSize(width: 700, height: 700))
        try await Task.sleep(for: .milliseconds(200))
        #expect(model.view.scaleFactor == 2)
    }
    #endif
    /// The shelf follows the account that is signed in, which is another one in a test.
    private func open(_ model: PDFReaderModel) async { await model.open(at: nil, trims: true, isPaged: false, activates: false) }
}
