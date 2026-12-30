#if DEBUG
import SwiftUI

/// Puts screens in a state that a script cannot reach, because it has no file picker and cannot tap.
/// Only on the preview server:
/// - `-LPCreateFiles <folder>` with PDF, M4A and TXT files
/// - `-LPCreateDemo fill|submit|link|row`, `send` for the saved form as it is, `retry` on a failed job or batch
/// - `-LPCreateSheet link|recordings|record`, `-LPCreatePart flashcards|questions|…`, `-LPCreateBottom YES`
enum CreateDemo {
    private static var filled = false, sheetShown = false

    private static func value(_ key: String) -> String? { AppConfig.usesPreviewServer ? UserDefaults.standard.string(forKey: key) : nil }
    static var opensRow: Bool { value("LPCreateDemo") == "row" }
    static var retries: Bool {
        guard value("LPCreateDemo") == "retry", !filled else { return false }
        filled = true
        return true
    }
    static var part: String? { value("LPCreatePart") }
    static var startsAtBottom: Bool { value("LPCreateBottom") != nil }
    static var sheet: CreateAudioAction? {
        guard !sheetShown, let sheet = value("LPCreateSheet").flatMap(CreateAudioAction.init) else { return nil }
        sheetShown = true
        return sheet
    }

    private static func files(_ suffixes: String...) -> [URL] {
        let folder = URL(filePath: value("LPCreateFiles") ?? "")
        return ((try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? [])
            .filter { suffixes.contains($0.pathExtension) }.sorted { $0.lastPathComponent < $1.lastPathComponent }
    }

    static func run(_ form: CreateModel) async {
        guard let action = value("LPCreateDemo"), !filled else { return }
        filled = true
        if action == "send" { return await start { form.missing == nil } then: { form.start() } }
        form.reset()
        form.title = "Pain week 1"
        if form.mode.needsSlides, let slides = files("pdf").first { form.chooseSlides(slides) }
        if form.mode.needsAudio {
            if action == "link" { form.audio.address = "https://lecture.test/week-1/index.m3u8"; form.audio.importLink() }
            else if let audio = files("m4a").first { form.audio.choose(audio) }
        }
        if form.mode == .interview { form.extras = [.summary, .sections] }
        if action == "submit" { await start { form.missing == nil } then: { form.start() } }
    }

    static func run(_ batch: BatchModel) async {
        guard let action = value("LPCreateDemo"), !filled else { return }
        filled = true
        if action == "send" { return await start { batch.missing == nil } then: { batch.start() } }
        batch.reset()
        batch.title = "Pain sciences"
        await batch.add(batch.mode.needsText ? files("txt") : files("pdf", "m4a").filter { url in batch.pickedTypes.contains { $0.accepts(url) } })
        if batch.mode == .interview { batch.rows.first?.extras = [.summary] }
        if batch.mode.hasStudyTools { batch.rows.last?.tools = CreateStudyTools(features: "flashcards") }
        if action == "submit" { await start { batch.missing == nil } then: { batch.start() } }
    }

    private static func start(_ ready: () -> Bool, then begin: () -> Void) async {
        for _ in 0..<40 where !(ready() && AppSession.shared.loaded) { try? await Task.sleep(for: .milliseconds(250)) }
        begin()
    }
}

struct CreateDemoScroll: ViewModifier {
    func body(content: Content) -> some View { content.defaultScrollAnchor(CreateDemo.startsAtBottom ? .bottom : nil) }
}
#endif
