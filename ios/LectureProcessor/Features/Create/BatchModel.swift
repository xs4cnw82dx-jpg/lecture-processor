import Foundation
import Observation

/// Is on disk. A new property has to be optional, or a draft of before an update cannot be read.
nonisolated struct BatchDraft: Codable, Hashable, Sendable {
    nonisolated struct Row: Codable, Hashable, Sendable {
        var id: String
        var slides: CreateFile?
        var audio: CreateAudio?
        var address = ""
        var slideText: CreateFile?
        var transcript: CreateFile?
        var tools: CreateStudyTools?
        var extras: [String] = []
        var guessed = false
    }
    var title = ""
    var instant = false
    var rows: [Row] = []
    var tools = CreateStudyTools()
    var language: CreateLanguage?
    var combinedDocument = false
    /// Stays the same when a submission is repeated, so the server never starts it twice.
    var submissionID: String?
}

@Observable
final class BatchRow: Identifiable {
    enum Field: Hashable { case slides, slideText, transcript }

    let id: String
    let audio: CreateAudioSlot
    fileprivate(set) var files: [Field: CreateFile] = [:]
    fileprivate(set) var adding: Set<Field> = []
    /// Nil uses the settings of the batch.
    var tools: CreateStudyTools? { didSet { if tools != oldValue { onChange() } } }
    var extras: Set<CreateInterviewExtra> = [] { didSet { if extras != oldValue { onChange() } } }
    /// The files were paired by order, because their names say nothing about each other.
    var guessed = false { didSet { if guessed != oldValue { onLook() } } }
    var problem: String?
    @ObservationIgnored fileprivate var onChange: () -> Void = {} { didSet { audio.onChange = onChange } }
    /// Something changed that is saved but not sent, so the batch stays the same submission.
    @ObservationIgnored fileprivate var onLook: () -> Void = {}

    fileprivate init(id: String = UUID().uuidString, storage: CreateStorage) {
        self.id = id
        audio = CreateAudioSlot(id: "batch-\(id)", storage: storage)
    }

    var isEmpty: Bool { files.isEmpty && audio.audio == nil && audio.address.isEmpty && !audio.isBusy }
    var name: String? {
        let name = (files[.slides] ?? files[.slideText] ?? files[.transcript])?.name ?? audio.audio?.name
        return name.map { ($0 as NSString).deletingPathExtension }
    }
    var bytes: Int64 { files.values.reduce(0) { $0 + $1.size } + (audio.audio?.file?.size ?? 0) }

    fileprivate var draft: BatchDraft.Row {
        BatchDraft.Row(id: id, slides: files[.slides], audio: audio.audio, address: audio.address, slideText: files[.slideText],
                       transcript: files[.transcript], tools: tools, extras: extras.map(\.rawValue).sorted(), guessed: guessed)
    }
}

/// The form for a batch: shared settings and one row per lecture.
@Observable
final class BatchModel {
    let mode: BatchMode
    @ObservationIgnored let center: CreateCenter
    var title = "" { didSet { if title != oldValue { changed() } } }
    var instant = false { didSet { if instant != oldValue { changed() } } }
    private(set) var rows: [BatchRow] = []
    var tools = CreateStudyTools() { didSet { if tools != oldValue { changed() } } }
    var language: CreateLanguage? { didSet { if language != oldValue { changed() } } }
    var combinedDocument = false { didSet { if combinedDocument != oldValue { changed() } } }

    /// "3 of 8" while picked files are copied.
    private(set) var adding: String?
    private(set) var upload: CreateUpload?
    var problem: APIError?
    private(set) var startedBatch: String?
    /// Set while it is unknown whether the server accepted the last submission.
    private(set) var submissionID: String?
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var saving: Task<Void, Never>?
    @ObservationIgnored private var applying = false

    init(mode: BatchMode, center: CreateCenter) {
        self.mode = mode
        self.center = center
        apply(center.storage.read(key) ?? BatchDraft(tools: center.rememberedTools))
    }

    private var key: String { "batch-\(mode.rawValue)" }
    var cleanTitle: String { String(title.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(120)).trimmed }
    var isEmpty: Bool { cleanTitle.isEmpty && filledRows.isEmpty }
    var filledRows: [BatchRow] { rows.filter { !$0.isEmpty } }
    var totalBytes: Int64 { rows.reduce(0) { $0 + $1.bytes } }

    func actions(_ row: BatchRow) -> [String] {
        [mode.creditAction] + (mode == .interview ? Array(repeating: "interview_extra", count: row.extras.count) : [])
    }
    /// Rows without files count too: the user sees the price of what is on the screen.
    var actions: [String] { rows.flatMap(actions) }

    var draft: BatchDraft {
        BatchDraft(title: title, instant: instant, rows: rows.map(\.draft), tools: tools, language: language,
                   combinedDocument: combinedDocument, submissionID: submissionID)
    }

    // MARK: Editing

    func apply(_ draft: BatchDraft) {
        applying = true
        defer { applying = false }
        title = draft.title
        instant = draft.instant
        tools = draft.tools
        language = draft.language
        combinedDocument = draft.combinedDocument
        submissionID = draft.submissionID
        let recordings = AudioRecorder.folder
        func existing(_ file: CreateFile?) -> CreateFile? {
            file.flatMap { FileManager.default.fileExists(atPath: center.storage.url($0, recordings: recordings).path) ? $0 : nil }
        }
        rows = draft.rows.map { saved in
            let row = newRow(id: saved.id)
            row.files[.slides] = existing(saved.slides)
            row.files[.slideText] = existing(saved.slideText)
            row.files[.transcript] = existing(saved.transcript)
            var audio = saved.audio
            if let file = audio?.file, existing(file) == nil { audio = nil }
            row.audio.restore(audio, address: saved.address)
            row.tools = saved.tools
            row.extras = Set(saved.extras.compactMap(CreateInterviewExtra.init))
            row.guessed = saved.guessed
            return row
        }
        fillUp()
    }

    func reset() {
        rows.forEach { $0.audio.remove() }
        apply(BatchDraft(instant: instant, tools: center.rememberedTools))
        problem = nil
        save()
    }

    private func newRow(id: String = UUID().uuidString) -> BatchRow {
        let row = BatchRow(id: id, storage: center.storage)
        row.onChange = { [weak self] in self?.changed() }
        row.onLook = { [weak self] in self?.saveSoon() }
        return row
    }
    private func fillUp() { while rows.count < BatchMode.minRows { rows.append(newRow()) } }

    func addRow() { rows.append(newRow()); changed() }

    func remove(_ row: BatchRow) {
        row.audio.remove()
        rows.removeAll { $0.id == row.id }
        fillUp()
        changed()
    }

    func removeFile(_ field: BatchRow.Field, from row: BatchRow) {
        row.files[field] = nil
        row.guessed = false
        changed()
    }

    func choose(_ url: URL, _ field: BatchRow.Field, for row: BatchRow) {
        row.adding.insert(field)
        row.problem = nil
        Task {
            do {
                row.files[field] = try await center.storage.add(url, as: field == .slides ? .slides : .text)
                row.guessed = false
                changed()
            } catch { row.problem = APIError.from(error).message }
            row.adding.remove(field)
        }
    }

    /// Swaps the recordings of two rows, to correct a pair.
    func swapAudio(_ row: BatchRow, _ other: BatchRow) {
        let first = row.audio.audio, second = other.audio.audio
        row.audio.adopt(second)
        other.audio.adopt(first)
        row.guessed = false
        other.guessed = false
        changed()
    }

    // MARK: Many files at once

    var pickedTypes: [CreateFileKind] { (mode.needsSlides ? [.slides] : []) + (mode.needsAudio ? [.audio] : []) + (mode.needsText ? [.text] : []) }

    /// Copies the files and spreads them over the rows. Slides and recordings with matching names end up together.
    func add(_ urls: [URL]) async {
        // Dropped on the window during an upload they would be gone with the form, and the batch would count as another one.
        guard upload == nil, adding == nil else { return Toasts.shared.show(loc("Wait until the files before these are ready."), error: true) }
        problem = nil
        var slides: [CreateFile] = [], audio: [CreateFile] = [], texts: [CreateFile] = [], failures: [String] = []
        for (index, url) in urls.enumerated() {
            adding = loc("Adding file \(index + 1) of \(urls.count)…")
            guard let kind = pickedTypes.first(where: { $0.accepts(url) }) else {
                failures.append(loc("“\(url.lastPathComponent)” is not a file that this batch can use."))
                continue
            }
            do {
                let file = try await center.storage.add(url, as: kind)
                switch kind {
                case .slides: slides.append(file)
                case .audio: audio.append(file)
                case .text: texts.append(file)
                }
            } catch { failures.append(APIError.from(error).message) }
        }
        adding = nil
        place(slides: slides, audio: audio, texts: texts)
        if !failures.isEmpty { problem = APIError(message: failures.joined(separator: "\n")) }
    }

    func place(slides: [CreateFile], audio: [CreateFile], texts: [CreateFile]) {
        switch mode {
        case .lectureNotes:
            pair(slides, audio, existingLeft: { $0.files[.slides]?.name }, existingRight: { $0.audio.audio?.name ?? ($0.audio.address.isEmpty ? nil : $0.audio.address) },
                 setLeft: { $0.files[.slides] = $1 }, setRight: { $0.audio.use($1) })
        case .textCombine:
            var slideTexts: [CreateFile] = [], transcripts: [CreateFile] = [], unknown: [CreateFile] = []
            for file in texts {
                switch BatchMatching.isTranscript(file.name) {
                case true?: transcripts.append(file)
                case false?: slideTexts.append(file)
                case nil: unknown.append(file)
                }
            }
            // Without a hint in the name, a text completes the smaller side.
            for file in unknown { if slideTexts.count <= transcripts.count { slideTexts.append(file) } else { transcripts.append(file) } }
            pair(slideTexts, transcripts, existingLeft: { $0.files[.slideText]?.name }, existingRight: { $0.files[.transcript]?.name },
                 setLeft: { $0.files[.slideText] = $1 }, setRight: { $0.files[.transcript] = $1 })
        case .slidesOnly: fill(slides) { $0.files[.slides] = $1 }
        case .interview, .audioTranscription: fill(audio) { $0.audio.use($1) }
        }
        fillUp()
        changed()
    }

    private func fill(_ files: [CreateFile], set: (BatchRow, CreateFile) -> Void) {
        for file in files.sorted(by: { $0.name.localizedStandardCompare($1.name) == .orderedAscending }) { set(emptyRow(), file) }
    }

    private func emptyRow() -> BatchRow {
        if let row = rows.first(where: \.isEmpty) { return row }
        let row = newRow()
        rows.append(row)
        return row
    }

    private func pair(_ newLeft: [CreateFile], _ newRight: [CreateFile], existingLeft: (BatchRow) -> String?, existingRight: (BatchRow) -> String?,
                      setLeft: (BatchRow, CreateFile) -> Void, setRight: (BatchRow, CreateFile) -> Void) {
        let current = rows
        let left = newLeft.map { BatchMatching.Half(name: $0.name) }
            + current.indices.compactMap { index in existingRight(current[index]) == nil ? existingLeft(current[index]).map { BatchMatching.Half(name: $0, row: index) } : nil }
        let right = newRight.map { BatchMatching.Half(name: $0.name) }
            + current.indices.compactMap { index in existingLeft(current[index]) == nil ? existingRight(current[index]).map { BatchMatching.Half(name: $0, row: index) } : nil }
        for pair in BatchMatching.pair(left, right) {
            let row = (pair.left.flatMap { left[$0].row } ?? pair.right.flatMap { right[$0].row }).map { current[$0] } ?? emptyRow()
            if let index = pair.left, left[index].row == nil { setLeft(row, newLeft[index]) }
            if let index = pair.right, right[index].row == nil { setRight(row, newRight[index]) }
            if pair.left != nil, pair.right != nil { row.guessed = !pair.certain }
        }
    }

    // MARK: Saving

    private func changed() {
        guard !applying else { return }
        // Another form is another submission.
        submissionID = nil
        saveSoon()
    }
    private func saveSoon() {
        guard !applying else { return }
        saving?.cancel()
        saving = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(400))
            if !Task.isCancelled { self?.save() }
        }
    }

    private func save() {
        saving?.cancel()
        if isEmpty, submissionID == nil { center.storage.delete(key) } else { center.storage.write(draft, key: key) }
    }

    // MARK: Starting

    func label(_ row: BatchRow) -> String { "\(mode.itemName) \((rows.firstIndex { $0.id == row.id } ?? 0) + 1)" }

    func missing(_ row: BatchRow) -> String? {
        if !row.adding.isEmpty { return loc("The files are still being added.") }
        if mode.needsSlides, row.files[.slides] == nil { return loc("Add slides.") }
        if mode.needsText, row.files[.slideText] == nil, row.files[.transcript] == nil { return loc("Add slide text, a transcript or both.") }
        if mode.needsAudio, row.audio.audio == nil, !row.audio.isBusy, row.audio.address.trimmed.isEmpty { return loc("Add a recording.") }
        return nil
    }

    var missing: String? {
        if let adding { return adding }
        if cleanTitle.isEmpty { return loc("Give the batch a title.") }
        for row in rows { if let text = missing(row) { return "\(label(row)): \(text)" } }
        let limit = BatchMode.maxRows(instant: instant)
        if rows.count > limit { return instant ? loc("An instant batch has at most \(limit) items. Remove some or switch to overnight.") : loc("A batch has at most \(limit) items.") }
        if let language, !language.isComplete { return loc("Type the output language.") }
        if totalBytes > CreateStorage.maxRequestBytes {
            return loc("The files are \(Format.bytes(totalBytes)) together. One batch can hold \(Format.bytes(CreateStorage.maxRequestBytes)).")
        }
        return nil
    }

    func start() {
        guard upload == nil, missing == nil else { return }
        problem = nil
        startedBatch = nil
        upload = CreateUpload(title: cleanTitle, bytes: totalBytes)
        task = Task { await send() }
    }

    func cancelUpload() { task?.cancel() }

    private func send() async {
        let time = BackgroundTime("Batch upload")
        defer {
            upload = nil
            task = nil
            time.end()
        }
        // Importing audio again changes the rows, but not what the user sends.
        let pending = submissionID
        do {
            for row in rows where mode.needsAudio && (row.audio.audio?.file == nil || row.audio.isBusy) {
                upload?.activity = loc("Importing audio for \(label(row))…")
                do { try await row.audio.prepare() } catch { throw APIError(message: "\(label(row)): \(APIError.from(error).message)") }
                try Task.checkCancellation()
            }
            upload?.activity = nil
            let submission = pending ?? UUID().uuidString
            saving?.cancel()
            submissionID = submission
            save()
            let draft = draft, names = Dictionary(uniqueKeysWithValues: rows.compactMap { row in row.name.map { (row.id, $0) } })
            let (fields, files) = form(submission)
            let answer = try await center.upload(instant ? "/api/instant-batch/jobs" : "/api/batch/jobs", fields: fields, files: files) { [weak self] in
                self?.upload?.progress = $0
            }
            let batch = answer.batch_id.string
            guard !batch.isEmpty else { throw APIError(message: loc("The server did not start the batch. Please try again.")) }
            guard AuthStore.shared.account?.uid == center.uid else { return }
            center.storage.write(draft, key: CreateCenter.sentKey(batch))
            center.remember(rowNames: names, batch: batch)
            if answer.deduplicated.bool { Toasts.shared.show(loc("This batch was already accepted.")) }
            rows.forEach { $0.audio.handOver() }
            apply(BatchDraft(instant: instant, tools: center.rememberedTools))
            save()
            startedBatch = batch
            Task { await AppSession.shared.refresh() }
        } catch {
            // A definite answer uses up the id: the server keeps it for the refused batch.
            // Without an answer the same id has to be sent again.
            if APIError.isCancellation(error), upload?.wasSent != true { submissionID = pending }
            else if APIError.isCancellation(error) || CreateCenter.isUncertain(error) { submissionID = submissionID ?? pending }
            else { submissionID = nil }
            save()
            guard !APIError.isCancellation(error) else { return }
            let error = APIError.from(error)
            // In the words of the server, because the message can be Dutch.
            let words = error.payload.error.string
            if words.lowercased().contains("imported audio") {
                for row in rows where words.hasPrefix("Row \((rows.firstIndex { $0.id == row.id } ?? 0) + 1):") {
                    let id = submissionID
                    row.audio.forgetImport()
                    submissionID = id
                }
            }
            center.noteFailure(error)
            problem = error
        }
    }

    /// The same fields as the website's form.
    private func form(_ submission: String) -> ([(String, String)], [UploadFile]) {
        var files: [UploadFile] = [], items: [JSONValue] = []
        for (index, row) in rows.enumerated() {
            let number = index + 1
            var item: JSONValue = ["row_id": .string(row.id), "ordinal": JSONValue(number)]
            func attach(_ file: CreateFile, _ key: String, _ field: String) {
                item[key] = .string(field)
                files.append(center.uploadFile(field, file))
            }
            if mode.needsSlides, let file = row.files[.slides] { attach(file, "slides_file_field", "row_\(number)_slides") }
            if mode.needsAudio {
                switch row.audio.audio {
                case .file(let file)?: attach(file, "audio_file_field", "row_\(number)_audio")
                case .link(let link)?: item["audio_import_token"] = .string(link.token)
                case nil: break
                }
            }
            if mode.needsText {
                if let file = row.files[.slideText] { attach(file, "slide_text_file_field", "row_\(number)_slide_text") }
                if let file = row.files[.transcript] { attach(file, "transcript_text_file_field", "row_\(number)_transcript_text") }
            }
            if mode == .interview {
                item["interview_features"] = JSONValue(CreateInterviewExtra.allCases.filter(row.extras.contains).map(\.rawValue))
            } else if mode.hasStudyTools, let tools = row.tools {
                item["study_override"] = ["study_features": .string(tools.features), "flashcard_amount": .string(tools.flashcardAmount),
                                          "question_amount": .string(tools.questionAmount)]
            }
            items.append(item)
        }
        let rowsJSON = (try? JSONEncoder().encode(JSONValue.array(items))).map { String(decoding: $0, as: UTF8.self) } ?? "[]"
        let fields = [("batch_title", cleanTitle)] + center.languageFields(language, always: true) + [
            ("study_features", mode.hasStudyTools ? tools.features : "none"), ("flashcard_amount", tools.flashcardAmount), ("question_amount", tools.questionAmount),
            ("mode", mode.rawValue), ("client_submission_id", submission), ("include_combined_docx", combinedDocument ? "1" : "0"), ("rows", rowsJSON),
        ]
        return (fields, files)
    }

    // MARK: Trying again

    /// Fills the form with rows of an earlier batch. Audio from links is imported again.
    func restore(_ sent: BatchDraft, rows ids: Set<String>) {
        rows.forEach { $0.audio.remove() }
        var draft = sent
        draft.submissionID = nil
        draft.rows = sent.rows.filter { ids.contains($0.id) }.map { row in
            var row = row
            row.id = UUID().uuidString
            if case .link(let link) = row.audio { row.audio = nil; row.address = link.source }
            return row
        }
        apply(draft)
        problem = nil
        save()
    }
}
