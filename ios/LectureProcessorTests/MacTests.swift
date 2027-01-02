#if os(macOS)
import SwiftUI
import Testing
@testable import LectureProcessor

@Suite(.serialized) struct MacNotesTests {
    /// Shows a text in a window that stays out of sight and gives its text view.
    private func show(_ source: String, marks: NotesMarks, picker: NotesPicker, paint: @escaping (Range<Int>, NotesHighlightColor?) -> Void = { _, _ in }) async throws -> (MacTextView, NSWindow) {
        let document = NotesDocument(source)
        let host = NSHostingView(rootView: ScrollView { NotesParts(document: document, marks: marks, picker: picker, paint: paint, region: { NotesHighlights.region(marks.highlights, at: $0, in: document.text) }) }.frame(width: 500, height: 400))
        let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 500, height: 400), styleMask: .borderless, backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        for _ in 0..<40 {
            host.layoutSubtreeIfNeeded()
            if let view = find(in: host) { return (view, window) }
            try await Task.sleep(for: .milliseconds(50))
        }
        throw APIError(message: "No text view")
    }
    private func find(in view: NSView) -> MacTextView? { view as? MacTextView ?? view.subviews.lazy.compactMap(find).first }

    /// Nothing is marked before a colour is chosen, and half words are completed.
    @Test func aSelectionWaitsForAColour() async throws {
        var painted = 0
        let picker = NotesPicker(), (view, window) = try await show("Alpha **beta** gamma\n\n- one\n- two", marks: NotesMarks(highlights: [NotesHighlight(start: 0, end: 5, color: .blue)]), picker: picker) { _, _ in painted += 1 }
        defer { window.close() }
        #expect(view.string == "Alpha beta gamma\n•\tone\n•\ttwo" && view.frame.height > 40)
        #expect(view.textStorage?.attribute(.backgroundColor, at: 2, effectiveRange: nil) != nil && view.textStorage?.attribute(.backgroundColor, at: 7, effectiveRange: nil) == nil)
        view.setSelectedRange(NSRange(location: 7, length: 6))
        try await Task.sleep(for: .milliseconds(100))
        #expect(painted == 0 && picker.pick == NotesPick(range: 6..<16))
        // The bullets on screen are not part of the website's text.
        view.setSelectedRange(NSRange(location: 12, length: 9))
        try await Task.sleep(for: .milliseconds(100))
        #expect(picker.pick == NotesPick(range: 11..<20))
        picker.clear()
        #expect(picker.pick == nil && view.selectedRange().length == 0)
    }

    @Test func clickingAHighlightOpensIt() async throws {
        let picker = NotesPicker(), (view, window) = try await show("Alpha beta gamma", marks: NotesMarks(highlights: [NotesHighlight(start: 6, end: 10, color: .green)]), picker: picker)
        defer { window.close() }
        view.onClick?(1)
        try await Task.sleep(for: .milliseconds(100))
        #expect(picker.pick == nil)
        view.onClick?(7)
        try await Task.sleep(for: .milliseconds(100))
        #expect(picker.pick?.region == 6..<10 && view.selectedRange() == NSRange(location: 6, length: 4))
    }

    /// With the marker the mouse paints whole words, and the eraser takes a highlight out with one click.
    @Test func theMarkerPaints() async throws {
        var painted: [String] = []
        var marks = NotesMarks(highlights: [NotesHighlight(start: 0, end: 5, color: .blue)])
        marks.marker = .color(.pink)
        let (view, window) = try await show("Alpha beta gamma", marks: marks, picker: NotesPicker()) { painted.append("\($0) \($1?.rawValue ?? "-")") }
        defer { window.close() }
        let paint = try #require(view.onPaint)
        paint(7, .began); paint(9, .moved); paint(12, .moved); paint(12, .ended)
        #expect(painted == ["6..<16 pink"])
        marks.marker = .eraser
        let (other, second) = try await show("Alpha beta gamma", marks: marks, picker: NotesPicker()) { painted.append("\($0) \($1?.rawValue ?? "-")") }
        defer { second.close() }
        let erase = try #require(other.onPaint)
        erase(2, .began); erase(2, .ended)
        #expect(painted.last == "0..<5 -")
    }

    /// Return in a list starts the next item, and undo takes one change back at a time.
    @Test func writingKeepsListsGoing() async throws {
        let typing = NotesTyping()
        final class Box { var text = "- one" }
        let box = Box(), field = NotesTextField(text: Binding(get: { box.text }, set: { box.text = $0 }), typing: typing, cursor: 5)
        let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 400, height: 300), styleMask: .titled, backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        window.contentView = NSHostingView(rootView: field.frame(width: 400, height: 300))
        func text(_ view: NSView) -> NSTextView? { view as? NSTextView ?? view.subviews.lazy.compactMap(text).first }
        var found: NSTextView?
        for _ in 0..<40 where found == nil { window.contentView?.layoutSubtreeIfNeeded(); found = window.contentView.flatMap(text); try await Task.sleep(for: .milliseconds(50)) }
        let view = try #require(found)
        view.setSelectedRange(NSRange(location: 5, length: 0))
        view.insertText("\n", replacementRange: view.selectedRange())
        #expect(view.string == "- one\n- " && box.text == view.string)
        view.insertText("two", replacementRange: view.selectedRange())
        typing.format { NotesEdit.wrap("**", in: $0, $1) }
        #expect(box.text.hasPrefix("- one\n- two") && box.text.contains("**"))
    }
}

@Suite(.serialized) struct MacShellTests {
    private static let places: [MacPlace] = [.today, .upcoming, .study, .library, .plan, .progress, .create, .training, .runs, .runPlan, .voiceNotes, .reader, .transcriber, .downloader, .credits, .exportData, .help, .admin]

    @Test func theSidebarFollowsTheRoutes() {
        let router = Router()
        #expect(router.place == .today && !router.canGoBack)
        for place in Self.places { router.show(place); #expect(router.place == place && router.spot.open.isEmpty && !router.canGoBack) }
        router.show(.progress)
        router.open(.planGoal(nil))
        #expect(router.place == .progress && router.stack(of: router.spot).wrappedValue == [.planGoal(nil)] && router.canGoBack)
        router.goBack()
        #expect(router.paths[.study] == [.progress] && !router.canGoBack)
        // The reader is one place with three first pages.
        router.show(.more, .reader(.image))
        #expect(router.place == .reader && router.spot.open.isEmpty)
        // The pages of the gym have an address too, so going back works there.
        router.show(.training)
        router.open(.training(.history))
        #expect(router.place == .training && router.canGoBack && router.spot.isDeep)
    }

    /// The library keeps its list, with the open pack next to it.
    @Test func aPackStandsNextToItsList() {
        let router = Router()
        router.show(.library)
        router.openFromList(.pack("a"))
        #expect(router.spot.list == .library && router.spot.beside == .pack("a") && router.spot.over.isEmpty && !router.canGoBack)
        // Another one takes its place.
        router.openFromList(.pack("b"))
        #expect(router.paths[.study] == [.library, .pack("b")])
        // What is opened from the pack lies over both.
        router.open(.pdf("p"))
        #expect(router.spot.beside == .pack("b") && router.spot.over == [.pdf("p")] && router.canGoBack)
        router.goBack()
        #expect(router.paths[.study] == [.library, .pack("b")])
        router.openFromList(.folder("f"))
        #expect(router.spot.list == .folder("f") && router.spot.detail.isEmpty && router.place == .library)
        router.openFromList(.pack("c"))
        #expect(router.spot.list == .folder("f") && router.spot.beside == .pack("c"))
        router.openFromList(.folder("g"))
        #expect(router.paths[.study] == [.library, .folder("g")])
        // Back to the library itself, and not once more on top of it.
        router.openFromList(.library)
        #expect(router.paths[.study] == [.library])
    }

    /// A page that needs the width lies over the list at once: a PDF from the search results, or a session.
    @Test func aWidePageGoesBackToItsList() {
        let router = Router()
        router.show(.library)
        router.openFromList(.pdf("p"))
        #expect(router.spot.beside == nil && router.spot.over == [.pdf("p")] && router.spot.canGoBack())
        router.goBack()
        #expect(router.paths[.study] == [.library])
        router.show(.library)
        router.open(.study(StudyRequest(packIDs: ["q"], mode: .learn)))
        #expect(router.spot.canGoBack())
    }

    /// In a narrow window a pack takes the place of the list, so there is a way back to it.
    @Test func aNarrowWindowGoesBackToTheList() {
        let router = Router()
        router.show(.library)
        #expect(!router.spot.canGoBack(isNarrow: true))
        router.openFromList(.pack("a"))
        #expect(router.spot.canGoBack(isNarrow: true) && !router.spot.canGoBack(isNarrow: false))
        #expect(MacRoom.isNarrow(540) && !MacRoom.isNarrow(960))
        // The line between them stops where it will stay.
        #expect(MacRoom.list(320, in: 960) == 320 && MacRoom.list(900, in: 2000) == 520 && MacRoom.list(500, in: 760) == 340 && MacRoom.list(100, in: 960) == 260 && MacRoom.list(320, in: 600) == 260)
    }

    /// The topics above the questions are on the page itself.
    @Test func linksOnAPageStayThere() throws {
        func url(_ text: String) -> URL { URL(string: text)! }
        #expect(WebPage.isOnPage(url("https://example.com/FAQ#account"), url("https://example.com/FAQ")) && WebPage.isOnPage(url("https://example.com/FAQ#credits"), url("https://example.com/FAQ#account")))
        #expect(!WebPage.isOnPage(url("https://example.com/helpcenter#account"), url("https://example.com/FAQ")) && !WebPage.isOnPage(url("https://example.com/FAQ"), url("https://example.com/FAQ")) && !WebPage.isOnPage(url("https://example.com/FAQ#a"), nil))
    }

    /// From the overview or a notification. Going back leads to where it was opened.
    @Test func aPackFromElsewhereGoesBackToThere() {
        let router = Router()
        router.show(.study)
        router.open(.pack("q"))
        #expect(router.place == .library && router.spot.beside == .pack("q") && router.canGoBack)
        router.goBack()
        #expect(router.place == .study && router.paths[.study] == [])
        router.show(.study, .study(StudyRequest(packIDs: ["q"], mode: .learn)))
        #expect(router.place == .study && router.stack(of: router.spot).wrappedValue.count == 1)
        // Studying from the list: the session lies over everything, so it can close itself.
        router.show(.library)
        router.open(.study(StudyRequest(packIDs: ["q"], mode: .learn)))
        #expect(router.spot.beside == nil && router.spot.over.count == 1)
        router.detailStack(of: router.spot).wrappedValue = []
        #expect(router.paths[.study] == [.library])
    }

    /// Chooses every row as a click does. Two rows once looked right and did nothing, because a badge hid what they stood for.
    @Test func everyRowOfTheSidebarOpensSomething() async throws {
        let router = Router()
        let host = NSHostingView(rootView: MacSidebar().environment(router).environment(AppSession.shared).environment(AuthStore.shared).environment(JobCenter.shared).frame(width: 240, height: 900))
        let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 240, height: 900), styleMask: .borderless, backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        func find(_ view: NSView) -> NSOutlineView? { view as? NSOutlineView ?? view.subviews.lazy.compactMap(find).first }
        var table: NSOutlineView?
        for _ in 0..<40 where (table?.numberOfRows ?? 0) < 8 { host.layoutSubtreeIfNeeded(); table = find(host); try await Task.sleep(for: .milliseconds(50)) }
        let list = try #require(table)
        var opened: [MacPlace] = []
        for row in 0..<list.numberOfRows where list.delegate?.outlineView?(list, shouldSelectItem: list.item(atRow: row) as Any) ?? true {
            router.show(.credits)
            try await Task.sleep(for: .milliseconds(30))
            list.selectRowIndexes([row], byExtendingSelection: false)
            guard list.selectedRow == row else { continue }
            try await Task.sleep(for: .milliseconds(30))
            #expect(router.place != .credits, "Row \(row) does nothing")
            opened.append(router.place)
        }
        #expect(opened.contains(.create) && opened.contains(.library) && opened.contains(.downloader) && Set(opened).count == opened.count && opened.count >= 11)
        window.close()
    }

    /// What stood next to a list does the same. It asked for its path again while it left, and then emptied that of the next place.
    @Test func aListThatLeavesDoesNotCloseWhatOpens() {
        let router = Router()
        router.show(.study, .library)
        let library = router.spot
        router.show(.study, .job("j"))
        router.detailStack(of: library).wrappedValue = []
        #expect(router.place == .create && router.paths[.study] == [.job("j")])
        // While the library is there, going back from a page over it still works.
        router.show(.study, .library)
        router.open(.pack("p"))
        router.open(.editPack("p"))
        router.detailStack(of: router.spot).wrappedValue = []
        #expect(router.paths[.study] == [.library, .pack("p")])
    }

    /// The stack of the screen that closes empties its path after the next one has opened.
    @Test func aClosingStackLeavesTheNextOneAlone() {
        let router = Router()
        router.show(.study)
        let old = router.stack(of: router.spot)
        router.show(.progress)
        old.wrappedValue = []
        #expect(router.place == .progress && router.paths[.study] == [.progress])
    }

    @Test func draggingKeepsTheClockAndTheLength() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Europe/Amsterdam")!
        func at(_ month: Int, _ day: Int, _ hour: Int, _ minute: Int = 0) -> Date { calendar.date(from: DateComponents(year: 2027, month: month, day: day, hour: hour, minute: minute))! }
        let list = PlannerList(id: "l", name: "Work", account: "", hex: 0, isWritable: true)
        let item = PlannerItem(id: "a", sourceID: "a", kind: .event, title: "A", start: at(3, 27, 9), end: at(3, 27, 10), hasTime: true, list: list)
        // The clock goes forward on 28 March 2027.
        let moved = MacTimelineDrag.target(of: item, days: 2, minutes: 45, longer: 0, calendar: calendar)
        #expect(moved.start == at(3, 29, 9, 45) && moved.end == at(3, 29, 10, 45))
        let longer = MacTimelineDrag.target(of: item, days: 0, minutes: 0, longer: 30, calendar: calendar), shorter = MacTimelineDrag.target(of: item, days: 0, minutes: 0, longer: -120, calendar: calendar)
        #expect(longer.start == at(3, 27, 9) && longer.end == at(3, 27, 10, 30) && shorter.end == at(3, 27, 9, 15))
        let task = PlannerItem(id: "t", sourceID: "t", kind: .task, title: "T", start: at(3, 1, 9), hasTime: true, list: list)
        #expect(MacTimelineDrag.target(of: task, days: 0, minutes: -15, longer: 0, calendar: calendar).end == nil)
    }

    @Test func theInboxKeepsWhatIsThere() throws {
        let files = FileManager.default, root = URL.temporaryDirectory.appending(path: UUID().uuidString), from = root.appending(path: "from"), to = root.appending(path: "to")
        defer { try? files.removeItem(at: root) }
        func write(_ base: URL, _ path: String, _ text: String) throws {
            let url = base.appending(path: path)
            try files.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data(text.utf8).write(to: url)
        }
        func read(_ path: String) -> String? { (try? Data(contentsOf: to.appending(path: path))).flatMap { String(data: $0, encoding: .utf8) } }
        #expect(MacInbox.take(from: from, to: to) == 0)
        try write(to, "Runs/me.json", "mine"); try write(to, "Runs/incoming.json", "old")
        try write(from, "Runs/me.json", "phone"); try write(from, "Runs/incoming.json", "new"); try write(from, "PDF/me/files/a.pdf", "a"); try write(from, "PDF/me/list.json", "list")
        // While the app is open only new files for it are read.
        #expect(MacInbox.take(from: from, to: to, onlyNew: true) == 1 && read("Runs/incoming.json") == "new" && read("PDF/me/list.json") == nil)
        #expect(MacInbox.take(from: from, to: to) == 2)
        #expect(read("Runs/me.json") == "mine" && read("PDF/me/files/a.pdf") == "a" && read("PDF/me/list.json") == "list")
    }

    @Test func picturesKeepTheirPixels() throws {
        let picture = samplePicture(CGSize(width: 300, height: 200))
        #expect(picture.pixels == CGSize(width: 300, height: 200))
        let data = try #require(picture.resized(to: CGSize(width: 150, height: 100), onWhite: true).jpegData(compressionQuality: 0.8)), small = try #require(NSImage(data: data))
        #expect(small.pixels == CGSize(width: 150, height: 100))
    }

    @Test func coloursSurviveTheWayThroughAppKit() {
        #expect(Color(hex: "#4C7DF0")?.hexString == "#4c7df0" && Color.ink.hexString.count == 7)
    }
}
#endif
