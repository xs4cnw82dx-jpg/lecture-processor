import SwiftUI

/// The coding of one interview. Codes belong to the account and are shared by all interviews.
@Observable
final class CodingModel {
    let packID: String
    private(set) var title = ""
    private(set) var transcript = ""
    private(set) var layout = TranscriptLayout(transcript: "", segments: [])
    private(set) var codes: [CodingCode] = []
    private(set) var quotes: [CodingQuote] = []
    private(set) var run: CodingRun?
    private(set) var loaded: Bool?
    private(set) var loadError: APIError?
    /// What the AI run costs this account, in credits.
    private(set) var cost = 0
    private(set) var isUnified = true
    private(set) var isWorking = false
    var canUndo: Bool { !undoStack.isEmpty }

    var selection: CodingSelection?
    /// Increases when the text on screen has to drop its selection.
    private(set) var clearedSelections = 0
    /// Shows only this code in the transcript and the list of quotations.
    var filterID: String?
    /// A passage the transcript should scroll to.
    var focus: Focus?
    struct Focus: Equatable {
        var quoteID: String
        var id = UUID()
    }

    private var undoStack: [() async throws -> Void] = []
    /// A quotation that undo brought back has a new id. Earlier steps still know the old one.
    private var newIDs: [String: String] = [:]
    private func currentID(_ quote: CodingQuote) -> String {
        var id = quote.id
        while let next = newIDs[id] { id = next }
        return id
    }
    private var polling: Task<Void, Never>?
    private var sequence = 0
    private let api = APIClient.shared

    init(packID: String) { self.packID = packID }

    private var path: String { "/api/interview-coding/packs/\(packID.pathEscaped)" }

    // MARK: Reading

    func code(_ id: String) -> CodingCode? { codes.first { $0.id == id } }
    var filter: CodingCode? { filterID.flatMap(code) }
    var shownQuotes: [CodingQuote] { filterID.map { id in quotes.filter { $0.codeIDs.contains(id) } } ?? quotes }
    var counts: [String: Int] { quotes.reduce(into: [:]) { result, quote in quote.codeIDs.forEach { result[$0, default: 0] += 1 } } }

    /// Codes as a tree, with their depth. Codes whose parent is missing count as main codes.
    var tree: [(code: CodingCode, depth: Int)] {
        let ids = Set(codes.map(\.id))
        let children = Dictionary(grouping: codes.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }) { ids.contains($0.parentID) ? $0.parentID : "" }
        var result: [(CodingCode, Int)] = [], seen: Set<String> = []
        func add(_ parent: String, _ depth: Int) {
            for code in children[parent] ?? [] where seen.insert(code.id).inserted { result.append((code, depth)); add(code.id, depth + 1) }
        }
        add("", 0)
        return result
    }
    func descendants(of id: String) -> Set<String> {
        var result: Set<String> = [], stack = [id]
        while let next = stack.popLast() { for code in codes where code.parentID == next && result.insert(code.id).inserted { stack.append(code.id) } }
        return result
    }
    /// The colour that is used least, so new codes stay apart.
    var nextColor: String {
        let used = Dictionary(grouping: codes, by: \.color).mapValues(\.count)
        let order = ["teal", "amber", "blue", "pink", "green", "purple", "orange", "cyan", "rose", "lime", "yellow", "slate"]
        return order.min { used[$0, default: 0] < used[$1, default: 0] } ?? "teal"
    }

    // MARK: Loading

    func load() async {
        sequence += 1
        let current = sequence
        do {
            let state = try await api.json("GET", path)
            guard current == sequence else { return }
            apply(state)
        } catch {
            let error = APIError.from(error)
            if current == sequence, error.code != "cancelled" { loadError = error }
        }
    }

    private func apply(_ state: JSONValue) {
        title = state.pack_title.string
        let text = state.transcript.string
        if text != transcript || loaded == nil {
            transcript = text
            layout = TranscriptLayout(transcript: text, segments: state.segments.array.map(CodingSegment.init))
        }
        codes = state.codes.array.map(CodingCode.init)
        quotes = state.quotations.array.map(CodingQuote.init)
        run = CodingRun(state.latest_run)
        let estimate = state.ai_estimate
        isUnified = estimate.credit_scheme.int == 2
        cost = isUnified ? estimate.charged_credits.intOrNil ?? estimate.credit_cost.int : estimate.credit_cost.int
        if let filterID, code(filterID) == nil { self.filterID = nil }
        loadError = nil
        loaded = true
        if run?.isPending == true { poll() }
    }

    // MARK: Quotations

    /// Codes a passage. A passage that already has codes gets the new ones as well.
    func apply(_ codeIDs: [String], comment: String, to selection: CodingSelection) async throws {
        if let quote = quotes.first(where: { $0.start == selection.start && $0.end == selection.end }) {
            let all = quote.codeIDs + codeIDs.filter { !quote.codeIDs.contains($0) }
            try await save(quote, codeIDs: all, comment: comment.isEmpty ? quote.comment : comment)
        } else {
            let answer = try await api.json("POST", path + "/quotations", body: [
                "start_offset": .init(selection.start), "end_offset": .init(selection.end), "text": .string(selection.text),
                "code_ids": .init(codeIDs), "comment": .string(comment),
            ])
            let quote = CodingQuote(answer.quotation)
            insert(quote)
            undoStack.append { [weak self] in try await self?.delete(quote, undoable: false) }
        }
        clearSelection()
    }

    func clearSelection() {
        selection = nil
        clearedSelections += 1
    }

    func save(_ quote: CodingQuote, codeIDs: [String], comment: String, undoable: Bool = true) async throws {
        let answer = try await api.json("PATCH", path + "/quotations/\(currentID(quote).pathEscaped)", body: ["code_ids": .init(codeIDs), "comment": .string(comment)])
        insert(CodingQuote(answer.quotation))
        if undoable { undoStack.append { [weak self] in try await self?.save(quote, codeIDs: quote.codeIDs, comment: quote.comment, undoable: false) } }
    }

    func delete(_ quote: CodingQuote, undoable: Bool = true) async throws {
        let id = currentID(quote)
        do { try await api.send("DELETE", path + "/quotations/\(id.pathEscaped)") } catch {
            guard APIError.from(error).status == 404 else { throw error }
        }
        quotes.removeAll { $0.id == id }
        if undoable {
            undoStack.append { [weak self] in
                try await self?.apply(quote.codeIDs, comment: quote.comment, to: CodingSelection(start: quote.start, end: quote.end, text: quote.text))
                self?.undoStack.removeLast()
                if let back = self?.quotes.first(where: { $0.start == quote.start && $0.end == quote.end }), back.id != id { self?.newIDs[id] = back.id }
            }
        }
    }

    func undo() async throws {
        guard let action = undoStack.popLast() else { return }
        do { try await action() } catch {
            await load()
            throw error
        }
    }

    private func insert(_ quote: CodingQuote) {
        quotes.removeAll { $0.id == quote.id }
        quotes.append(quote)
        quotes.sort { ($0.start, $0.end) < ($1.start, $1.end) }
    }

    /// Jumps to the next or previous passage with the chosen code.
    func step(_ direction: Int) {
        let list = shownQuotes
        guard !list.isEmpty else { return }
        let index = list.firstIndex { $0.id == focus?.quoteID }
        let next = index.map { ($0 + direction + list.count) % list.count } ?? (direction > 0 ? 0 : list.count - 1)
        focus = Focus(quoteID: list[next].id)
    }

    // MARK: Codes

    @discardableResult
    func saveCode(_ id: String?, name: String, description: String = "", color: String, parentID: String = "") async throws -> CodingCode {
        let body: JSONValue = ["name": .string(name), "description": .string(description), "color": .string(color), "parent_code_id": .string(parentID)]
        let answer = try await api.json(id == nil ? "POST" : "PATCH", path + "/codes" + (id.map { "/" + $0.pathEscaped } ?? ""), body: body)
        let code = CodingCode(answer.code)
        codes.removeAll { $0.id == code.id }
        codes.append(code)
        return code
    }

    /// Makes a code named after the selected words and applies it.
    func applyInVivo(_ selection: CodingSelection) async throws {
        let name = String(selection.text.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(70))
        var code = codes.first { $0.name.caseInsensitiveCompare(name) == .orderedSame }
        if code == nil { code = try await saveCode(nil, name: name, color: nextColor) }
        if let code { try await apply([code.id], comment: "", to: selection) }
    }

    func deleteCode(_ id: String) async throws {
        try await api.send("DELETE", path + "/codes/\(id.pathEscaped)")
        if filterID == id { filterID = nil }
        undoStack = []
        await load()
    }

    func merge(_ source: String, into target: String) async throws {
        try await api.send("POST", path + "/codes/\(source.pathEscaped)/merge", body: ["target_code_id": .string(target)])
        if filterID == source { filterID = target }
        undoStack = []
        await load()
    }

    // MARK: AI draft

    func startRun() async throws {
        do {
            let answer = try await api.json("POST", path + "/ai-runs", body: [:])
            run = CodingRun(answer.run)
            poll()
        } catch {
            let error = APIError.from(error)
            // Without an answer it is unknown whether the run started, so the server decides.
            guard !(400..<500).contains(error.status) else { throw error }
            await load()
            if run?.isPending != true { throw error }
        }
        await AppSession.shared.refresh()
    }

    private func poll() {
        guard polling == nil, let id = run?.id else { return }
        polling = Task { [weak self] in
            var failures = 0
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(min(15, 1.5 + Double(failures) * 2)))
                guard let self, !Task.isCancelled else { return }
                guard let answer = try? await api.json("GET", path + "/ai-runs/\(id.pathEscaped)"), let next = CodingRun(answer.run) else { failures += 1; continue }
                failures = 0
                run = next
                guard !next.isPending else { continue }
                polling = nil
                if next.isDraft { Toasts.shared.show(loc("AI draft is ready to review")) }
                if !next.isDraft, next.status != "failed" { await load() }
                await AppSession.shared.refresh()
                return
            }
        }
    }

    func stopPolling() { polling?.cancel(); polling = nil }
    func resumePolling() { if run?.isPending == true { poll() } }

    func acceptDraft() async throws {
        guard let run, run.isDraft || run.isAccepting else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            let answer = try await api.json("POST", path + "/ai-runs/\(run.id.pathEscaped)/accept", body: [:], timeout: 180)
            sequence += 1
            apply(answer.state)
            undoStack = []
        } catch {
            await load()
            throw error
        }
    }

    func rejectDraft() async throws {
        guard let run, run.isDraft else { return }
        try await api.send("POST", path + "/ai-runs/\(run.id.pathEscaped)/reject", body: [:])
        await load()
    }

    /// Removes all quotations of this interview and the open draft. The code book stays.
    func reset() async throws {
        isWorking = true
        defer { isWorking = false }
        do {
            for quote in quotes { try await delete(quote, undoable: false) }
            if run?.isDraft == true { try await rejectDraft() }
        } catch {
            await load()
            throw error
        }
        undoStack = []
        await load()
    }

    func exportPDF() async throws -> URL { try await api.download(path + "/export-pdf") }
}
