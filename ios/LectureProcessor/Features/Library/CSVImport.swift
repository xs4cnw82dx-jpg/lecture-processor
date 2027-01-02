import SwiftUI
import UniformTypeIdentifiers

/// Reads the website's CSV formats for flashcards and practice tests (study-builder.js).
nonisolated struct CSVImport: Sendable {
    enum Kind: String, CaseIterable, Sendable { case cards, questions }
    var kind: Kind
    var cards: [DraftCard] = []
    var questions: [DraftQuestion] = []
    var errors: [String] = []
    var count: Int { cards.count + questions.count }

    init(_ text: String, expecting: Kind) {
        kind = expecting
        let parsed = Self.rows(text)
        guard parsed.errors.isEmpty else { errors = parsed.errors; return }
        let rows = parsed.rows
        guard let first = rows.first else { errors = [loc("The file appears to be empty.")]; return }
        guard rows.count <= LibraryLimits.importRows + 1 else { errors = [loc("CSV has too many rows. Please keep imports to 5,000 data rows or fewer.")]; return }
        let headers = first.map { $0.trimmed.lowercased().replacing(/[\s\-]+/, with: "_") }
        func column(_ name: String) -> Int? { headers.firstIndex(of: name) }
        let test = ["question", "option_a", "option_b", "option_c", "option_d", "answer"].compactMap(column)
        if test.count == 6 { kind = .questions } else if (column("front") != nil && column("back") != nil) || (column("question") != nil && column("answer") != nil) { kind = .cards }

        if kind == .cards {
            var front = column("front"), back = column("back")
            if front == nil || back == nil { front = column("question"); back = column("answer") }
            guard let front, let back else { errors = [loc("Missing required headers. Use: front, back")]; return }
            for (index, row) in rows.enumerated().dropFirst() {
                guard row.count >= headers.count else { errors.append(loc("Row \(index + 1): has fewer columns than the header row.")); continue }
                let card = DraftCard(front: row[front].trimmed, back: row[back].trimmed)
                if card.isComplete { cards.append(card) } else { errors.append(loc("Row \(index + 1): front and back are required.")) }
            }
        } else {
            guard test.count == 6 else { errors = [loc("Missing required headers. Use: question, option_a, option_b, option_c, option_d, answer (optional explanation)")]; return }
            let explanation = column("explanation")
            var asked = Set<String>()
            for (index, row) in rows.enumerated().dropFirst() {
                guard row.count >= headers.count else { errors.append(loc("Row \(index + 1): has fewer columns than the header row.")); continue }
                let question = row[test[0]].trimmed, options = test[1...4].map { row[$0].trimmed }, answer = row[test[5]].trimmed
                if question.isEmpty || options.contains("") { errors.append(loc("Row \(index + 1): question and all options are required.")); continue }
                if Set(options).count < 4 { errors.append(loc("Row \(index + 1): options must be unique.")); continue }
                guard let correct = ["A", "B", "C", "D"].firstIndex(of: answer.uppercased()) ?? options.firstIndex(of: answer) else { errors.append(loc("Row \(index + 1): answer must match one option or use A-D.")); continue }
                // The website keeps only the first one, also when the options are different.
                guard asked.insert(question.lowercased()).inserted else { errors.append(loc("Row \(index + 1): this question is in the file already.")); continue }
                questions.append(DraftQuestion(question: question, options: options, correct: correct, explanation: explanation.map { row[$0].trimmed } ?? ""))
            }
        }
    }

    static func template(_ kind: Kind) -> (name: String, rows: SpreadsheetText) {
        kind == .cards
            ? ("flashcards-template", SpreadsheetText(header: ["front", "back"], rows: [["Cell membrane", "Selective barrier surrounding the cell"], ["Mitochondria", "Organelle that produces ATP"]]))
            : ("practice-test-template", SpreadsheetText(header: ["question", "option_a", "option_b", "option_c", "option_d", "answer", "explanation"],
                                                         rows: [["Which organelle produces ATP?", "Nucleus", "Mitochondria", "Golgi apparatus", "Ribosome", "B", "Mitochondria are the powerhouse of the cell."]]))
    }
    /// What the rows look like, for in an empty field.
    static func example(_ kind: Kind) -> String {
        let rows = template(kind).rows
        return ([rows.header] + rows.rows).map { $0.joined(separator: ",") }.joined(separator: "\n")
    }

    /// Spreadsheet programs on Windows often save CSV in an older encoding than UTF-8.
    static func text(_ data: Data) -> String { String(data: data, encoding: .utf8) ?? String(data: data, encoding: .windowsCP1252) ?? String(decoding: data, as: UTF8.self) }

    static func title(fileName: String) -> String {
        let name = (fileName as NSString).deletingPathExtension.replacing(/[_\s]+/, with: " ").trimmed
        return name.isEmpty ? loc("Untitled pack") : name
    }

    // MARK: Rows

    /// Splits text into rows without empty lines. The delimiter is the one that gives the most regular columns.
    static func rows(_ text: String) -> (rows: [[String]], errors: [String]) {
        // Excel, Numbers and this app put a mark in front of the text. Left there, a quoted first column does not begin with its quote.
        let source = Array(text.replacingOccurrences(of: "\u{FEFF}", with: "").replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n").unicodeScalars)
        var best: (rows: [[String]], errors: [String])?, bestScore = Double.infinity, bestFields = 0.0
        for delimiter in [",", "\t", "|", ";"] as [Unicode.Scalar] {
            let sample = split(source, delimiter, limit: 10).rows
            guard !sample.isEmpty else { continue }
            let average = Double(sample.reduce(0) { $0 + $1.count }) / Double(sample.count)
            let score = zip(sample, sample.dropFirst()).reduce(0.0) { $0 + abs(Double($1.0.count - $1.1.count)) }
            if average > 1.99, score < bestScore || (score == bestScore && average > bestFields) { best = split(source, delimiter); bestScore = score; bestFields = average }
        }
        if let best { return best }
        // A small file with a broken row has no regular columns; its header still shows the delimiter.
        for delimiter in [",", "\t", "|", ";"] as [Unicode.Scalar] where split(source, delimiter, limit: 1).rows.first?.count ?? 0 > 1 { return split(source, delimiter) }
        let rows = split(source, ",").rows
        return rows.isEmpty ? ([], []) : (rows, [loc("No columns found. Separate the columns with commas.")])
    }

    private static func split(_ source: [Unicode.Scalar], _ delimiter: Unicode.Scalar, limit: Int = .max) -> (rows: [[String]], errors: [String]) {
        var rows: [[String]] = [], errors: [String] = [], row: [String] = [], field = String.UnicodeScalarView(), index = 0
        func endRow() {
            row.append(String(field)); field = String.UnicodeScalarView()
            if row.contains(where: { !$0.trimmed.isEmpty }) { rows.append(row) }
            row = []
        }
        while index < source.count, rows.count < limit {
            let scalar = source[index]
            if scalar == "\"", field.isEmpty {
                index += 1
                var closed = false
                while index < source.count {
                    if source[index] == "\"" {
                        if index + 1 < source.count, source[index + 1] == "\"" { field.append("\""); index += 2; continue }
                        closed = true
                        index += 1
                        break
                    }
                    field.append(source[index])
                    index += 1
                }
                if !closed { errors.append(loc("Row \(rows.count + 1): a quoted text has no closing quote.")) }
                while index < source.count, source[index] == " " { index += 1 }
                if closed, index < source.count, source[index] != delimiter, source[index] != "\n" {
                    errors.append(loc("Row \(rows.count + 1): there is text after a closing quote."))
                    while index < source.count, source[index] != delimiter, source[index] != "\n" { index += 1 }
                }
                // An empty quoted field must not look like the start of a new one.
                if index >= source.count { break }
                if source[index] == delimiter { row.append(String(field)); field = String.UnicodeScalarView() } else { endRow() }
                index += 1
                continue
            }
            if scalar == delimiter { row.append(String(field)); field = String.UnicodeScalarView() } else if scalar == "\n" { endRow() } else { field.append(scalar) }
            index += 1
        }
        if rows.count < limit, !row.isEmpty || !field.isEmpty { endRow() }
        return (rows, errors)
    }
}

/// Imports CSV files or pasted text into the open pack, or as new packs.
struct CSVImportSheet: View {
    enum Target { case draft(PackDraft), library(folderID: String) }
    var target: Target
    var created: (String) -> Void = { _ in }

    private struct Source: Identifiable { let id = UUID(); var title: String; var data: CSVImport }

    @State private var kind = CSVImport.Kind.cards
    @State private var replaces = false
    @State private var sources: [Source] = []
    @State private var problems: [String] = []
    @State private var picking = false
    @State private var pasting = false
    @State private var pasted = ""
    @State private var shared: SharedFile?
    @State private var progress: String?
    @State private var failure: APIError?
    @Environment(\.dismiss) private var dismiss

    private var draft: PackDraft? { if case .draft(let draft) = target { draft } else { nil } }
    private var total: Int { sources.reduce(0) { $0 + $1.data.count } }

    var body: some View {
        NavigationStack {
            SurfaceForm {
                Section {
                    Button("Choose CSV files", systemImage: "folder") { picking = true }
                    Button("Paste CSV text", systemImage: "doc.on.clipboard") { pasting = true }
                } footer: { Text(draft == nil ? "Every file becomes its own study pack." : "The rows are added to this pack. Save the pack to keep them.") }
                if !sources.isEmpty { results }
                if !problems.isEmpty {
                    Section("Needs attention") {
                        ForEach(Array(problems.prefix(25).enumerated()), id: \.offset) { _, problem in Label(problem, systemImage: "exclamationmark.triangle.fill").font(.app(.subheadline)).foregroundStyle(Tone.warning.ink) }
                        if problems.count > 25 { Text("And \(problems.count - 25) more. Fix these first and import again.").font(.app(.subheadline)).foregroundStyle(Color.muted) }
                    }
                }
                Section {
                    Picker("Template for", selection: $kind) { Text("Flashcards").tag(CSVImport.Kind.cards); Text("Practice test").tag(CSVImport.Kind.questions) }
                    Button("Share the CSV template", systemImage: "square.and.arrow.up", action: shareTemplate)
                } header: { Text("Template") } footer: {
                    Text("Give the template and your study material to the AI assistant you already use. Ask it to fill in the rows and keep the column names. Check the answers before you import the file here.")
                }
            }
            .navigationTitle("Import CSV")
            .navigationBarTitleDisplayMode(.inline)
            .disabled(progress != nil)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { dismiss() }.disabled(progress != nil) }
                ToolbarItem(placement: .confirmationAction) { Button("Import", action: apply).tint(.brandFill).disabled(total == 0 || progress != nil) }
            }
            .overlay { if let progress { VStack(spacing: 12) { ProgressView(); Text(verbatim: progress).font(.app(.subheadline)) }.padding(24).background(.regularMaterial, in: .rect(cornerRadius: 16)) } }
        }
        .fileImporter(isPresented: $picking, allowedContentTypes: [.commaSeparatedText, .tabSeparatedText, .plainText], allowsMultipleSelection: true, onCompletion: read)
        .takesFiles([.commaSeparatedText, .tabSeparatedText, .plainText]) { read(.success($0)) }
        .sheet(isPresented: $pasting) { pasteSheet }
        .sheet(item: $shared) { ShareSheet(items: [$0.url]).presentationDetents([.medium, .large]) }
        .errorAlert($failure)
    }

    @ViewBuilder private var results: some View {
        if draft != nil {
            Section {
                Picker("How to import", selection: $replaces) { Text("Add to existing").tag(false); Text("Replace existing").tag(true) }.pickerStyle(.segmented).labelsHidden()
            } footer: { if replaces { Text(sources.contains { $0.data.kind == .cards } ? "The flashcards in this pack are replaced." : "The questions in this pack are replaced.") } }
        }
        ForEach(sources) { source in
            Section {
                // As the server writes them, which can be different from the file.
                ForEach(source.data.cards.prefix(3)) { preview(PackContent.savedFront($0.front), $0.back) }
                ForEach(source.data.questions.prefix(3)) { preview($0.question, $0.options[$0.correct]) }
            } header: {
                HStack {
                    Text(verbatim: source.title).lineLimit(1)
                    Spacer()
                    Text(verbatim: source.data.kind == .cards ? LibraryCount.cards(source.data.count) : LibraryCount.questions(source.data.count))
                }
                .textCase(nil)
            }
        }
    }
    private func preview(_ title: String, _ detail: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: title).font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink)
            Text(verbatim: detail).font(.app(.subheadline)).foregroundStyle(Color.muted)
        }
        .lineLimit(2)
    }

    private var pasteSheet: some View {
        NavigationStack {
            TextEditor(text: $pasted).font(.app(.callout).monospaced()).scrollContentBackground(.hidden).padding(12).background(Color.canvas).autocorrectionDisabled().textInputAutocapitalization(.never)
                .overlay(alignment: .topLeading) { if pasted.isEmpty { Text(verbatim: CSVImport.example(kind)).font(.app(.callout).monospaced()).foregroundStyle(Color.muted).padding(.horizontal, 17).padding(.top, 20).allowsHitTesting(false) } }
                .navigationTitle("Paste CSV text")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { pasting = false } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Use text") {
                            problems = []
                            sources = []
                            add(title: loc("Pasted text"), CSVImport(pasted, expecting: kind))
                            pasting = false
                        }
                        .tint(.brandFill).disabled(pasted.trimmed.isEmpty)
                    }
                }
        }
    }

    private func read(_ result: Result<[URL], Error>) {
        problems = []
        sources = []
        do {
            let urls = try result.get()
            guard urls.count <= LibraryLimits.importFiles else { problems = [loc("Please import 50 CSV files or fewer at once.")]; return }
            for url in urls {
                let file = try PickedFile(importing: url)
                defer { try? FileManager.default.removeItem(at: file.url.deletingLastPathComponent()) }
                add(title: CSVImport.title(fileName: file.name), CSVImport(CSVImport.text(try Data(contentsOf: file.url)), expecting: kind), named: urls.count > 1)
            }
        } catch { if (error as? CocoaError)?.code != .userCancelled { failure = .from(error) } }
    }

    private func add(title: String, _ data: CSVImport, named: Bool = false) {
        problems += data.errors.map { named ? "\(title): \($0)" : $0 }
        if data.count > 0 { sources.append(Source(title: title, data: data)) } else if data.errors.isEmpty { problems.append(loc("\(title): no valid rows found.")) }
    }

    private func shareTemplate() {
        let template = CSVImport.template(kind)
        do { shared = SharedFile(url: try template.rows.file(named: template.name)) } catch { failure = .from(error) }
    }

    private func apply() {
        switch target {
        case .draft(let draft):
            var cards = sources.flatMap(\.data.cards), questions = sources.flatMap(\.data.questions)
            let old = draft.content
            if !replaces { cards = old.cards.filter { !$0.isBlank } + cards; questions = old.questions.filter { !$0.isBlank } + questions }
            guard cards.count <= LibraryLimits.items, questions.count <= LibraryLimits.items else {
                failure = APIError(message: loc("A pack holds up to 500 flashcards and 500 questions. Import fewer rows or make a second pack."))
                return
            }
            var next = old
            if sources.contains(where: { $0.data.kind == .cards }) { next.cards = cards }
            if sources.contains(where: { $0.data.kind == .questions }) { next.questions = questions }
            // Rows that were already in the pack keep their learning progress, also in another order.
            if replaces { next.findOrigins(in: draft.baseline) }
            draft.content = next
            Toasts.shared.show(total == 1 ? loc("Imported 1 row.") : loc("Imported \(total) rows."))
            dismiss()
        case .library(let folderID): create(folderID)
        }
    }

    private func create(_ folderID: String) {
        progress = loc("Creating study packs")
        Task {
            var ids: [String] = [], failed: [Source] = []
            problems = []
            for (index, source) in sources.enumerated() {
                progress = loc("Creating study pack \(index + 1) of \(sources.count)")
                let rows: JSONValue = .array(source.data.kind == .cards ? source.data.cards.prefix(LibraryLimits.items).map(\.json) : source.data.questions.prefix(LibraryLimits.items).map(\.json))
                do {
                    let answer = try await APIClient.shared.json("POST", "/api/study-packs", body: ["title": .string(source.title), "folder_id": .string(folderID), source.data.kind == .cards ? "flashcards" : "test_questions": rows], timeout: 120)
                    ids.append(answer.study_pack_id.string)
                    if source.data.count > LibraryLimits.items { problems.append(loc("\(source.title): only the first 500 rows were imported.")) }
                } catch {
                    failed.append(source)
                    problems.append("\(source.title): \(APIError.from(error).message)")
                }
            }
            await LibraryStore.shared.reload()
            progress = nil
            // Only what failed stays, so importing again does not create doubles.
            sources = failed
            if !ids.isEmpty { Toasts.shared.show(ids.count == 1 ? loc("Study pack imported.") : loc("\(ids.count) study packs imported.")) }
            if problems.isEmpty {
                dismiss()
                if ids.count == 1 { created(ids[0]) }
            }
        }
    }
}
