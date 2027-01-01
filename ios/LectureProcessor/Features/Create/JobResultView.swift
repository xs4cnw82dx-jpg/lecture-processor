import SwiftUI

/// One job: its steps while it runs, then the result or what went wrong.
struct JobResultView: View {
    var jobID: String
    @State private var loaded: RuntimeJob?
    @State private var error: APIError?
    @State private var failure: APIError?
    @State private var replacing: RuntimeJob?
    @State private var packID: String?
    @State private var center = CreateCenter.current()
    @Environment(JobCenter.self) private var jobs
    @Environment(Router.self) private var router

    private var job: RuntimeJob? { jobs.job(jobID) ?? loaded }

    var body: some View {
        Group {
            if job == nil, error?.status == 404 {
                EmptyState("This job is no longer available", message: "Finished results are in your library.", icon: "tray") {
                    Button("Open library") { router.show(.study, .library) }.buttonStyle(.primaryCompact)
                }
            } else {
                LoadState(value: job, error: error, retry: load) { job in
                    if job.isActive { JobProgress(job: job) }
                    else if job.isComplete { JobResult(job: job, packID: packID) }
                    else { JobFailure(job: job, canRetry: CreateMode(rawValue: job.mode) != nil && center.sentForm(jobID) != nil, retry: { tryAgain(job) }) }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.canvas)
        .navigationTitle(job.map { $0.title.isEmpty ? CreateJobInfo.modeName($0.mode) : $0.title } ?? loc("Processing"))
        .navigationBarTitleDisplayMode(.inline)
        .task { if job == nil { await load() } }
        .task(id: job?.status) {
            await finish()
            #if DEBUG
            if let job, !job.isActive, !job.isComplete, CreateDemo.retries { retry(job) }
            #endif
        }
        .sensoryFeedback(.success, trigger: job?.isComplete) { old, new in old == false && new == true }
        .alert("Replace what is in the form?", isPresented: Binding(get: { replacing != nil }, set: { if !$0 { replacing = nil } }), presenting: replacing) { job in
            Button("Replace", role: .destructive) { retry(job) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in Text("You are filling in the same form for something else. Its title and files are removed.") }
        .errorAlert($failure)
    }

    /// The files go back in the form, which can hold the next lecture by now.
    private func tryAgain(_ job: RuntimeJob) {
        guard let mode = CreateMode(rawValue: job.mode) else { return }
        let form = center.form(mode)
        if form.upload != nil { failure = APIError(message: loc("Another upload of this kind is still busy. Try again when it is done.")) } else if form.isEmpty { retry(job) } else { replacing = job }
    }

    /// For a job that the app no longer follows, for example after a restart.
    private func load() async {
        do {
            var job = RuntimeJob(id: jobID, mode: "", title: "")
            job.update(try await APIClient.shared.json("GET", "/status/\(jobID.pathEscaped)"))
            if job.title.isEmpty { job.title = center.sentForm(jobID)?.title ?? "" }
            if job.isActive {
                await jobs.resume()
                if jobs.job(jobID) == nil { jobs.track(id: jobID, mode: job.mode, title: job.title) }
            }
            loaded = job
            error = nil
        } catch {
            if !APIError.isCancellation(error) { self.error = .from(error) }
        }
    }

    private func finish() async {
        guard let job, job.isComplete else { return }
        center.deleteSent(jobID)
        guard packID == nil else { return }
        if !job.packID.isEmpty { packID = job.packID; return }
        // The receipt has the server's clock. It changes when a part of the price is refunded later.
        let started = min(job.payload.billing_receipt.updated_at.doubleOrNil ?? job.startedAt, job.startedAt)
        guard let pack = await PackFinder.find(title: job.title, mode: job.mode, after: started - 5, notes: job.payload.result.string) else { return }
        packID = pack.id
        if job.title.isEmpty { loaded?.title = pack.title }
    }

    private func retry(_ job: RuntimeJob) {
        guard let mode = CreateMode(rawValue: job.mode), center.restore(job: jobID, mode: mode) else { return }
        jobs.dismiss(jobID)
        router.show(.study, .create(mode))
    }
}

// MARK: Progress

private struct JobProgress: View {
    var job: RuntimeJob
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let steps = CreateJobInfo.steps(mode: job.mode, total: job.payload.total_steps.int)
        Screen(spacing: 20) {
            VStack(alignment: .leading, spacing: 6) {
                Text(verbatim: CreateJobInfo.modeName(job.mode)).font(.app(.subheadline).weight(.semibold)).foregroundStyle(CreateJobInfo.tone(job.mode).ink)
                Text("Preparing your study material").font(.app(.title2).bold()).foregroundStyle(Color.ink)
            }
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(steps.enumerated()), id: \.offset) { index, name in
                    row(index + 1, name, last: index == steps.count - 1)
                }
            }
            .card(padding: 18)
            Text("Processing continues when you leave this screen or lock your phone. The result is also saved in your library.")
                .font(.app(.footnote)).foregroundStyle(Color.muted)
        }
        .animation(reduceMotion ? nil : .smooth, value: job.step)
    }

    private func row(_ number: Int, _ name: String, last: Bool) -> some View {
        let done = number < job.step, current = number == max(1, job.step)
        return HStack(alignment: .top, spacing: 14) {
            VStack(spacing: 0) {
                ZStack {
                    Circle().fill(done ? Color.brandFill : current ? Color.brandSoft : .surfaceSoft)
                    if done { Image(systemName: "checkmark").font(.app(.footnote).bold()).foregroundStyle(.white) }
                    else if current { ProgressView().controlSize(.small).tint(.brand) }
                    else { Text(verbatim: "\(number)").font(.app(.footnote).weight(.semibold)).foregroundStyle(Color.muted) }
                }
                .frame(width: 32, height: 32)
                if !last { Rectangle().fill(done ? Color.brand : .line).frame(width: 2).frame(minHeight: 26, maxHeight: .infinity) }
            }
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: name).font(.app(.headline)).foregroundStyle(done || current ? Color.ink : .muted)
                if current { Text(verbatim: job.stepDescription.isEmpty ? loc("Starting…") : job.stepDescription).font(.app(.subheadline)).foregroundStyle(Color.muted) }
            }
            .padding(.top, 5)
            .padding(.bottom, last ? 0 : 16)
            Spacer(minLength: 0)
        }
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
        .accessibilityValue(done ? Text("Done") : current ? Text("In progress") : Text("Not started"))
    }
}

// MARK: Failure

private struct JobFailure: View {
    var job: RuntimeJob
    var canRetry: Bool
    var retry: () -> Void
    @Environment(Router.self) private var router

    var body: some View {
        Screen(spacing: 20) {
            VStack(alignment: .leading, spacing: 12) {
                IconTile(icon: "exclamationmark.triangle.fill", tone: .danger, size: 48)
                Text("Processing stopped").font(.app(.title2).bold()).foregroundStyle(Color.ink)
                Text(verbatim: job.error.isEmpty ? loc("This job did not finish.") : job.error).foregroundStyle(Color.inkSoft)
                if job.payload.credit_refunded.bool, CreateReceipt.text(job.payload.billing_receipt.refunded) == nil { Badge("Credits refunded", tone: .success, icon: "arrow.uturn.backward") }
            }
            .card()
            CreateReceipt(receipt: job.payload.billing_receipt)
            if canRetry {
                Text("Your files and settings were kept on this phone.").font(.app(.subheadline)).foregroundStyle(Color.muted)
                Button("Try again", action: retry).buttonStyle(.primary)
            } else if let mode = CreateMode(rawValue: job.mode) {
                Button("Start again") { router.show(.study, .create(mode)) }.buttonStyle(.primary)
            }
        }
    }
}

/// What a job cost and what came back.
struct CreateReceipt: View {
    var receipt: JSONValue

    var body: some View {
        let charged = Self.text(receipt.charged), refunded = Self.text(receipt.refunded)
        if charged != nil || refunded != nil {
            VStack(alignment: .leading, spacing: 8) {
                if let charged { LabeledContent("Charged") { Text(verbatim: charged) } }
                if let refunded { LabeledContent("Refunded") { Text(verbatim: refunded).foregroundStyle(Tone.success.ink) } }
            }
            .font(.app(.subheadline))
            .foregroundStyle(Color.ink)
            .card(padding: 14)
        }
    }

    static func text(_ ledger: JSONValue) -> String? {
        let parts = ledger.object.filter { $0.value.int > 0 }.sorted { $0.key < $1.key }.map { key, value in
            let count = value.int
            return switch key {
            case "credits": loc("\(count) credits")
            case "lecture_credits_standard", "lecture_credits_extended": loc("\(count) lecture credits")
            case "slides_credits": loc("\(count) text extraction credits")
            default: loc("\(count) interview credits")
            }
        }
        return parts.isEmpty ? nil : parts.joined(separator: " + ")
    }
}

// MARK: Result

private struct JobResult: View {
    enum Part: String, Identifiable { case notes, flashcards, questions, slides, transcript, summary, sections; var id: String { rawValue } }

    var job: RuntimeJob
    var packID: String?
    @State private var part = JobResult.firstPart
    @State private var exporter = CreateExporter()
    @Environment(Router.self) private var router

    private static var firstPart: Part {
        #if DEBUG
        if let part = CreateDemo.part.flatMap(Part.init) { return part }
        #endif
        return .notes
    }

    private var payload: JSONValue { job.payload }
    private var isInterview: Bool { job.mode == "interview" }

    private var parts: [Part] {
        var parts: [Part] = []
        if isInterview {
            if !payload.interview_summary.string.isEmpty { parts.append(.summary) }
            if !payload.interview_sections.string.isEmpty { parts.append(.sections) }
            parts.append(.transcript)
        } else if job.mode == "voice-note" {
            parts = [.transcript]
        } else {
            parts = [.notes]
            if !payload.flashcards.array.isEmpty { parts.append(.flashcards) }
            if !payload.test_questions.array.isEmpty { parts.append(.questions) }
            if !payload.slide_text.string.isEmpty { parts.append(.slides) }
            if !payload.transcript.string.isEmpty { parts.append(.transcript) }
        }
        return parts
    }

    var body: some View {
        let parts = parts, shown = parts.contains(part) ? part : parts[0]
        Screen {
            header
            if let warning { Banner(verbatim: warning, tone: .warning, icon: "exclamationmark.triangle.fill") }
            CreateReceipt(receipt: payload.billing_receipt)
            if parts.count > 1 {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) { ForEach(parts) { chip($0, selected: $0 == shown) } }
                }
                .scrollClipDisabled()
            }
            switch shown {
            case .flashcards: CreateFlashcardPreview(cards: payload.flashcards.array)
            case .questions: CreateQuizPreview(questions: payload.test_questions.array)
            default: if !text(shown).isEmpty { MarkdownView(text(shown)).id(shown).card() }
            }
        }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                // The server forgets a result after half an hour. Everything is in the pack then.
                if exporter.isBusy { ProgressView() } else if !payload.isNull { downloads.tint(.ink) }
            }
        }
        .modifier(CreateExports(exporter: exporter))
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 12) {
                IconTile(icon: CreateJobInfo.icon(job.mode), tone: CreateJobInfo.tone(job.mode), size: 44)
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: job.title.isEmpty ? CreateJobInfo.modeName(job.mode) : job.title).font(.app(.title3).bold()).foregroundStyle(Color.ink)
                    Text(verbatim: summary).font(.app(.subheadline)).foregroundStyle(Color.muted)
                }
            }
            if let packID {
                if job.mode == "voice-note" {
                    Button("Open voice note") { router.open(.voiceNote(packID)) }.buttonStyle(.primary)
                } else {
                    Button("Open study pack") { router.open(.pack(packID)) }.buttonStyle(.primary)
                    if !payload.flashcards.array.isEmpty || !payload.test_questions.array.isEmpty {
                        Button("Start studying") {
                            router.open(.study(StudyRequest(packIDs: [packID], mode: payload.flashcards.array.isEmpty ? .test : .flashcards)))
                        }
                        .buttonStyle(.secondary)
                    }
                }
            }
        }
        .card()
    }

    private var summary: String {
        let cards = payload.flashcards.array.count, questions = payload.test_questions.array.count
        return [CreateJobInfo.modeName(job.mode), cards > 0 ? loc("\(cards) flashcards") : nil, questions > 0 ? loc("\(questions) questions") : nil]
            .compactMap { $0 }.joined(separator: " · ")
    }

    private var warning: String? {
        if let error = payload.study_generation_error.stringOrNil { return error }
        guard isInterview else { return nil }
        let failed = payload.interview_features.array.count - payload.interview_features_successful.array.count
        return failed > 0 ? loc("\(failed) extras could not be made. Their credits were refunded.") : nil
    }

    private func text(_ part: Part) -> String {
        switch part {
        case .slides: payload.slide_text.string
        case .transcript: payload.transcript.stringOrNil ?? payload.result.string
        case .summary: payload.interview_summary.string
        case .sections: payload.interview_sections.string
        default: payload.result.string
        }
    }

    private func label(_ part: Part) -> Text {
        switch part {
        case .notes: Text(job.mode == "slides-only" ? "Slide text" : "Notes")
        case .flashcards: Text("Flashcards")
        case .questions: Text("Practice test")
        case .slides: Text("Slide text")
        case .transcript: Text("Transcript")
        case .summary: Text("Summary")
        case .sections: Text("With headings")
        }
    }

    private func chip(_ part: Part, selected: Bool) -> some View {
        Button { withAnimation(.snappy) { self.part = part } } label: {
            label(part)
                .font(.app(.subheadline).weight(.semibold))
                .foregroundStyle(selected ? Color.white : .inkSoft)
                .padding(.horizontal, 14)
                .frame(minHeight: 44)
                .background(selected ? Color.brandFill : .surface, in: .capsule)
                .overlay(Capsule().strokeBorder(selected ? .clear : Color.line))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    // MARK: Downloads

    private var downloads: some View {
        Menu("Download", systemImage: "square.and.arrow.up") {
            Section("Word document") { ForEach(files, id: \.type) { file in Button(file.title) { word(file.type) } } }
            Section("Markdown") { ForEach(files, id: \.type) { file in Button(file.title) { exporter.run { try Self.markdown(file.text, name: file.name) } } } }
            if !payload.flashcards.array.isEmpty || !payload.test_questions.array.isEmpty {
                Section("Spreadsheet (CSV)") {
                    if !payload.flashcards.array.isEmpty { Button("Flashcards") { csv("flashcards") } }
                    if !payload.test_questions.array.isEmpty { Button("Practice test") { csv("test") } }
                }
            }
            if let packID, job.mode != "voice-note" {
                Section("PDF") {
                    Button("With answers") { pdf(packID, answers: true) }
                    Button("Without answers") { pdf(packID, answers: false) }
                }
            }
            Section { Button("Copy text", systemImage: "doc.on.doc") { Platform.copy(payload.result.string); Toasts.shared.show(loc("Copied")) } }
        }
    }

    /// The document types of /download-docx that this job has, with the website's file names.
    private var files: [(type: String, title: LocalizedStringKey, text: String, name: String)] {
        let result = payload.result.string, transcript = payload.transcript.string
        switch job.mode {
        case "lecture-notes":
            return [("result", "Lecture notes", result, "lecture-notes"), ("slides", "Slide text", payload.slide_text.string, "slide-extract"),
                    ("transcript", "Transcript", transcript, "lecture-transcript")]
        case "slides-only": return [("result", "Slide text", result, "slide-extract")]
        case "interview":
            let summary = payload.interview_summary.string, sections = payload.interview_sections.string, combined = payload.interview_combined.string
            var files: [(type: String, title: LocalizedStringKey, text: String, name: String)] = [("transcript", "Transcript", transcript, "interview-transcript")]
            if !combined.isEmpty, !summary.isEmpty, !sections.isEmpty { files.append(("combined", "Summary and structured transcript", combined, "interview-summary-structured")) }
            if !summary.isEmpty { files.append(("summary", "Summary", summary, "interview-summary")) }
            if !sections.isEmpty { files.append(("sections", "Structured transcript", sections, "interview-structured")) }
            return files
        default: return [("result", "Transcript", result, "transcript")]
        }
    }

    private func word(_ type: String) {
        exporter.run { try await APIClient.shared.download("/download-docx/\(job.id.pathEscaped)", query: ["type": type]) }
    }
    private func csv(_ type: String) {
        exporter.run { try await APIClient.shared.download("/download-flashcards-csv/\(job.id.pathEscaped)", query: ["type": type]) }
    }
    private func pdf(_ pack: String, answers: Bool) {
        exporter.run {
            try await APIClient.shared.download("/api/study-packs/\(pack.pathEscaped)/export-pdf", query: ["include_answers": answers ? "1" : "0"])
        }
    }
    private static func markdown(_ text: String, name: String) throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appending(path: "\(name).md")
        try Data(text.utf8).write(to: url)
        return url
    }
}

/// Makes a file for the share sheet. For actions in menus, which `ExportButton` does not support.
@Observable
final class CreateExporter {
    private(set) var isBusy = false
    var file: SharedFile?
    var error: APIError?

    func run(_ work: @escaping () async throws -> URL) {
        guard !isBusy else { return }
        isBusy = true
        Task {
            do { file = SharedFile(url: try await work()) } catch { if !APIError.isCancellation(error) { self.error = .from(error) } }
            isBusy = false
        }
    }
}

struct CreateExports: ViewModifier {
    @Bindable var exporter: CreateExporter
    func body(content: Content) -> some View {
        content
            .sheet(item: $exporter.file) { ShareSheet(items: [$0.url]).presentationDetents([.medium, .large]) }
            .errorAlert($exporter.error)
    }
}

// MARK: Previews of the study tools

private struct CreateFlashcardPreview: View {
    var cards: [JSONValue]
    @State private var index = 0
    @State private var flipped = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let card = cards[min(index, cards.count - 1)]
        VStack(spacing: 14) {
            Button { withAnimation(reduceMotion ? nil : .snappy) { flipped.toggle() } } label: {
                VStack(spacing: 10) {
                    Text(flipped ? "Back" : "Front").font(.app(.caption).weight(.semibold)).foregroundStyle(Color.muted)
                    Text(Markdown.inline(flipped ? card.back.string : card.front.string)).font(.app(.title3).weight(.semibold)).foregroundStyle(Color.ink).multilineTextAlignment(.center)
                    Text(flipped ? "Tap to see the front" : "Tap to see the back").font(.app(.footnote)).foregroundStyle(Color.brand)
                }
                .frame(maxWidth: .infinity, minHeight: 190)
                .contentTransition(.opacity)
                .card(padding: 20)
            }
            .buttonStyle(.plain)
            HStack {
                Button("Previous", systemImage: "chevron.left") { move(-1) }.disabled(index == 0)
                Spacer()
                Text("Card \(index + 1) of \(cards.count)").font(.app(.subheadline).monospacedDigit()).foregroundStyle(Color.muted)
                Spacer()
                Button("Next", systemImage: "chevron.right") { move(1) }.disabled(index >= cards.count - 1)
            }
            .labelStyle(.iconOnly).font(.app(.title3).weight(.semibold)).buttonStyle(CreateRoundButton())
        }
        .sensoryFeedback(.selection, trigger: flipped)
    }

    private func move(_ offset: Int) { flipped = false; index = min(max(0, index + offset), cards.count - 1) }
}

private struct CreateRoundButton: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.foregroundStyle(Color.brand).frame(width: 48, height: 48).background(Color.brandSoft, in: .circle)
            .opacity(isEnabled ? (configuration.isPressed ? 0.6 : 1) : 0.35)
    }
}

private struct CreateQuizPreview: View {
    var questions: [JSONValue]
    @State private var index = 0
    @State private var chosen: String?
    @State private var score = 0

    var body: some View {
        let question = questions[min(index, questions.count - 1)], answer = question.answer.string
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text("Question \(index + 1) of \(questions.count)")
                Spacer()
                Text("Score: \(score)")
            }
            .font(.app(.subheadline).monospacedDigit()).foregroundStyle(Color.muted)
            Text(Markdown.inline(question.question.string)).font(.app(.headline)).foregroundStyle(Color.ink)
            ForEach(question.options.strings, id: \.self) { option in
                let right = chosen != nil && option == answer, wrong = chosen == option && option != answer
                Button { chosen = option; if option == answer { score += 1 } } label: {
                    HStack {
                        Text(Markdown.inline(option)).multilineTextAlignment(.leading)
                        Spacer()
                        if right { Image(systemName: "checkmark.circle.fill") } else if wrong { Image(systemName: "xmark.circle.fill") }
                    }
                    .foregroundStyle(right ? Tone.success.ink : wrong ? Tone.danger.ink : Color.ink)
                    .padding(.horizontal, 14).padding(.vertical, 12)
                    .frame(minHeight: 48)
                    .background(right ? Tone.success.soft : wrong ? Tone.danger.soft : Color.surfaceSoft, in: .rect(cornerRadius: Metrics.smallRadius))
                }
                .buttonStyle(.plain)
                .disabled(chosen != nil)
                .accessibilityValue(right ? Text("Correct answer") : wrong ? Text("Wrong") : Text(verbatim: ""))
            }
            if chosen != nil {
                if let why = question.explanation.stringOrNil { Text(Markdown.inline(why)).font(.app(.subheadline)).foregroundStyle(Color.inkSoft) }
                if index < questions.count - 1 {
                    Button("Next question") { index += 1; chosen = nil }.buttonStyle(.primary)
                } else {
                    Button("Start over") { index = 0; chosen = nil; score = 0 }.buttonStyle(.secondary)
                }
            }
        }
        .card()
        .sensoryFeedback(trigger: chosen) { _, new in new == nil ? nil : new == answer ? .success : .error }
    }
}
