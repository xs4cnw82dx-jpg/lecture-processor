import Foundation
import Testing
import SwiftUI
@testable import LectureProcessor

struct MarkdownTests {
    @Test func headingsParagraphsAndRules() {
        let blocks = Markdown.parse("# Title\n\nFirst line\nsecond line\n\n---\n\n## Next ##")
        #expect(blocks.map(\.kind) == [.heading(level: 1, text: "Title"), .paragraph("First line second line"), .rule, .heading(level: 2, text: "Next")])
    }

    @Test func nestedNumberedAndTaskLists() {
        let blocks = Markdown.parse("- one\n  - two\n- three\n\n1. first\n2) second\n\ntext\n\n- [x] done\n- [ ] open")
        guard blocks.count == 3, case .list(let items) = blocks[0].kind, case .list(let tasks) = blocks[2].kind else {
            Issue.record("Unexpected blocks: \(blocks.map(\.kind))")
            return
        }
        #expect(items.map(\.depth) == [0, 1, 0, 0, 0])
        #expect(items.map(\.number) == [nil, nil, nil, "1.", "2."])
        #expect(tasks.map(\.checked) == [true, false])
    }

    @Test func tablesKeepEscapedPipesAndFillMissingCells() {
        let blocks = Markdown.parse("| A | B |\n| --- | :-: |\n| a\\|b | c |\n| only |")
        #expect(blocks.map(\.kind) == [.table(header: ["A", "B"], rows: [["a|b", "c"], ["only", ""]])])
    }

    @Test func codeAndQuotes() {
        let blocks = Markdown.parse("```swift\nlet a = 1\n# not a heading\n```\n> quoted\n> text")
        #expect(blocks[0].kind == .code("let a = 1\n# not a heading", language: "swift"))
        #expect(blocks[1].kind == .quote([MarkdownBlock(id: 0, kind: .paragraph("quoted text"))]))
    }

    @Test func boldLineIsNotARule() {
        #expect(Markdown.parse("**bold** text").map(\.kind) == [.paragraph("**bold** text")])
        #expect(Markdown.parse("***").map(\.kind) == [.rule])
    }

    @Test func unsafeLinksAreInactive() {
        let text = Markdown.inline("[a](javascript:alert(1)) [b](https://example.com)")
        #expect(text.runs.compactMap(\.link) == [URL(string: "https://example.com")!])
    }
}

struct JSONValueTests {
    @Test func readsWithoutCrashing() throws {
        let value = try JSONDecoder().decode(JSONValue.self, from: Data(#"{"a":{"b":[1,2.5,"x",true,null]},"n":"12"}"#.utf8))
        #expect(value.a.b[0].int == 1)
        #expect(value.a.b[1].double == 2.5)
        #expect(value.a.b[3].bool)
        #expect(value.a.b[4].isNull)
        #expect(value.a.missing.b[9].string == "")
        #expect(value.n.int == 12)
    }

    @Test func wholeNumbersStayWhole() throws {
        let data = try JSONEncoder().encode(["a": 3, "b": 1.5] as JSONValue)
        let text = String(decoding: data, as: UTF8.self)
        #expect(text.contains(#""a":3"#) && !text.contains("3.0"))
        #expect(text.contains("1.5"))
    }
}

struct FormatTests {
    @Test func dayKeysUseTheGivenTimeZone() throws {
        let zone = try #require(TimeZone(identifier: "Europe/Amsterdam"))
        let date = Date(timeIntervalSince1970: 1_798_498_800) // 2026-12-28 23:00 UTC
        #expect(Format.dayKey(date, timeZone: zone) == "2026-12-29")
        #expect(Format.day("2026-12-29", timeZone: zone).map { Format.dayKey($0, timeZone: zone) } == "2026-12-29")
        #expect(Format.day("nonsense") == nil)
        // Day first is not the year 4, and there is no month 13.
        #expect(Format.day("04-01-2027") == nil && Format.day("2027-13-01") == nil && Format.day("2027-1-4", timeZone: zone).map { Format.dayKey($0, timeZone: zone) } == "2027-01-04")
    }

    @Test func durations() {
        #expect(Format.duration(65) == "1:05")
        #expect(Format.duration(3_725) == "1:02:05")
        #expect(Format.duration(.infinity) == "0:00")
    }

    @Test func pathsAndFileNames() {
        #expect("a/b c?".pathEscaped == "a%2Fb%20c%3F")
        #expect("Les 4: pijn/zenuw".fileNameSafe == "Les 4- pijn-zenuw")
    }
}

struct FileTests {
    /// What was picked or exported a while ago goes, and what is in use stays.
    @Test func oldTemporaryFilesGo() async throws {
        let folder = URL.temporaryDirectory.appending(path: UUID().uuidString), old = folder.appending(path: "picked-1"), new = folder.appending(path: "picked-2")
        for place in [old, new] {
            try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
            try Data("x".utf8).write(to: place.appending(path: "lecture.mp3"))
        }
        try FileManager.default.setAttributes([.modificationDate: Date.now.addingTimeInterval(-2 * 86_400)], ofItemAtPath: old.path)
        await TemporaryFiles.clean(folder)
        #expect(!FileManager.default.fileExists(atPath: old.path) && FileManager.default.fileExists(atPath: new.appending(path: "lecture.mp3").path))
    }

    @Test func answersAreReadAsTheyWere() async {
        #expect(await JSONValue.read(Data(#"{"a":[1,true,null,"x",0.1]}"#.utf8)) == ["a": [1, true, nil, "x", 0.1]])
        #expect(await JSONValue.read(Data()) == .null)
        #expect(await JSONValue.read(Data("<html>".utf8)) == .null)
    }
}

/// Slides and recordings that belong together, by their names.
struct BatchMatchingTests {
    private func pairs(_ left: [String], _ right: [String]) -> [String] {
        BatchMatching.pair(left.map { .init(name: $0) }, right.map { .init(name: $0) }).map { pair in "\(pair.left.map { left[$0] } ?? "-") + \(pair.right.map { right[$0] } ?? "-")\(pair.certain ? "" : " ?")" }
    }

    @Test func theTimeInTheNameOfARecordingSaysNothing() {
        #expect(pairs(["Week 1 Heart.pdf", "Week 2 Lungs.pdf"], ["Lungs 2026-12-31 14.02.11.aac", "Heart 2026-12-30 09.01.02.aac"]) == ["Week 1 Heart.pdf + Heart 2026-12-30 09.01.02.aac", "Week 2 Lungs.pdf + Lungs 2026-12-31 14.02.11.aac"])
    }
    @Test func theOrderOfNumbersCounts() {
        #expect(pairs(["Lecture 1.2.pdf", "Lecture 2.1.pdf"], ["Lecture 2.1.mp3", "Lecture 1.2.mp3"]) == ["Lecture 1.2.pdf + Lecture 1.2.mp3", "Lecture 2.1.pdf + Lecture 2.1.mp3"])
        #expect(!BatchMatching.score("Lecture 1.2.pdf", "Lecture 2.1.mp3").certain && BatchMatching.score("Lecture 1.2.pdf", "Lecture 1.2.mp3").certain)
    }
}

struct RouterTests {
    @Test func opensSharedLinksOnly() {
        let router = Router()
        #expect(router.open(URL(string: "https://lectureprocessor.com/shared/abc")!))
        #expect(router.tab == .study && router.paths[.study] == [.sharedStudy(token: "abc")])
        #expect(router.open(URL(string: "lectureprocessor://pack/p1")!))
        #expect(router.paths[.study] == [.pack("p1")])
        #expect(!router.open(URL(string: "https://example.com/shared/abc")!))
    }

    @Test func notificationsOpenTheirScreen() {
        let router = Router()
        router.show(notification: "plan")
        #expect(router.tab == .study && router.paths[.study] == [.plan])
        router.show(notification: "more")
        #expect(router.tab == .more)
        router.show(notification: "unknown")
        #expect(router.tab == .today)
    }

    /// A page does not change under a sheet somebody types in. It opens after that, and only the last one that was tapped.
    @Test func aNotificationWaitsForAnOpenSheet() async throws {
        var isCovered = true, opened: [String] = []
        WhenFree.run(isCovered: { isCovered }) { opened.append("first") }
        WhenFree.run(isCovered: { isCovered }) { opened.append("second") }
        try await Task.sleep(for: .milliseconds(600))
        #expect(opened.isEmpty)
        isCovered = false
        for _ in 0..<60 where opened.isEmpty { try await Task.sleep(for: .milliseconds(50)) }
        #expect(opened == ["second"])
        WhenFree.run(isCovered: { false }) { opened.append("at once") }
        #expect(opened.last == "at once")
    }

    @Test func checkoutSessionID() {
        #expect(CreditsView.sessionID(in: URL(string: "https://checkout.stripe.com/c/pay/cs_test_a1B2#fid")!) == "cs_test_a1B2")
        #expect(CreditsView.sessionID(in: URL(string: "https://checkout.stripe.com/other")!) == nil)
    }
}

struct UploadTests {
    @Test func multipartBodyMatchesTheForm() async throws {
        let file = FileManager.default.temporaryDirectory.appending(path: "a \"quoted\".pdf")
        try Data("PDF".utf8).write(to: file)
        let body = try await MultipartBody.write(fields: [("mode", "slides-only")], files: [UploadFile(field: "pdf", url: file)])
        let text = String(decoding: try Data(contentsOf: body.url), as: UTF8.self)
        #expect(text == "--\(body.boundary)\r\nContent-Disposition: form-data; name=\"mode\"\r\n\r\nslides-only\r\n--\(body.boundary)\r\nContent-Disposition: form-data; name=\"pdf\"; filename=\"a %22quoted%22.pdf\"\r\nContent-Type: application/pdf\r\n\r\nPDF\r\n--\(body.boundary)--\r\n")
    }
}

struct SearchTests {
    @Test func wordsCanStandAnywhere() {
        let title = "Muscle training: tendon signal"
        #expect(title.hasWords(of: "muscle tendon") && title.hasWords(of: "SIGNAL mus") && title.hasWords(of: "  ") && !title.hasWords(of: "muscle bone"))
        #expect("Oefening één".hasWords(of: "een oefening"))
        // One word in the title and one in the text.
        #expect(["Tendon", "How load works"].haveWords(of: "load tendon") && !["Tendon", "How load works"].haveWords(of: "load bone"))
    }

    @Test func showsWhichWordsWereFound() {
        let text = "Load a tendon, load a muscle".marking("load tend")
        #expect(String(text.characters) == "Load a tendon, load a muscle")
        #expect(text.runs.filter { $0.inlinePresentationIntent == .stronglyEmphasized }.map { String(text[$0.range].characters) } == ["Load", "tend", "load"])
    }

    /// The text of a cell never becomes a formula.
    @Test func aSpreadsheetTakesTextAsText() {
        let text = SpreadsheetText(header: ["A", "B"], rows: [["=1+1", "x\ny"]]).text(locale: Locale(identifier: "en_US"))
        #expect(text == "\u{FEFF}\"A\",\"B\"\r\n\"'=1+1\",\"x\ny\"\r\n")
        #expect(SpreadsheetText.number(1234.5, locale: Locale(identifier: "nl_NL")) == "1234,5" && SpreadsheetText.number(8, locale: Locale(identifier: "nl_NL")) == "8")
    }
}

struct CardTextTests {
    /// Cards that were made from notes have stars around the words that matter.
    @Test func starsBecomeBold() {
        let text = Markdown.card("The **quadriceps** extends the **knee joint**.")
        #expect(String(text.characters) == "The quadriceps extends the knee joint.")
        #expect(text.runs.filter { $0.inlinePresentationIntent == .stronglyEmphasized }.map { String(text[$0.range].characters) } == ["quadriceps", "knee joint"])
        #expect(Markdown.spoken("**Yes**") == "Yes")
    }

    /// The same signs in a formula or a list stay as they were typed.
    @Test(arguments: ["V = s*v*t", "2 ** 3 = 8", "a * b", "**", "**not closed", "1. One\n2. Two", "_x_ [1]", ""])
    func otherSignsStay(_ text: String) { #expect(Markdown.spoken(text) == text) }
}

@Suite(.serialized) struct ScreenAwakeTests {
    /// Notes lie under a PDF: the screen stays on until the last text is closed.
    @Test func staysOnWhileATextIsOpen() {
        ScreenAwake.beginReading()
        ScreenAwake.beginReading()
        ScreenAwake.endReading()
        #expect(ScreenAwake.isOn(for: "reading"))
        #if os(iOS)
        #expect(UIApplication.shared.isIdleTimerDisabled)
        #endif
        ScreenAwake.endReading()
        #expect(!ScreenAwake.isOn(for: "reading"))
    }

    /// Somebody fell asleep over a book.
    @Test func mayGoDarkWithoutATouch() async throws {
        let usual = ScreenAwake.readingTime
        defer { ScreenAwake.readingTime = usual; ScreenAwake.endReading() }
        ScreenAwake.readingTime = 0.2
        ScreenAwake.beginReading()
        #expect(ScreenAwake.isOn(for: "reading"))
        try await Task.sleep(for: .seconds(0.6))
        #expect(!ScreenAwake.isOn(for: "reading"))
    }
}
