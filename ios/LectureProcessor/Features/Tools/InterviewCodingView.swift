import SwiftUI

/// Qualitative coding of an interview: select passages, give them codes, and review AI drafts.
struct InterviewCodingView: View {
    var packID: String
    private enum Pane: String, CaseIterable { case transcript, codes, quotes }
    private enum Sheet: Identifiable {
        case selection(CodingSelection), quote(CodingQuote), code(CodingCode?, parentID: String), draft
        var id: String {
            switch self {
            case .selection(let value): "selection-\(value.start)-\(value.end)"
            case .quote(let quote): "quote-\(quote.id)"
            case .code(let code, let parent): "code-\(code?.id ?? "new")-\(parent)"
            case .draft: "draft"
            }
        }
    }

    @State private var model: CodingModel
    @State private var pane = Pane.transcript
    @State private var sheet: Sheet?
    @State private var error: APIError?
    @State private var confirmRun = false
    @State private var confirmReset = false
    @State private var deletingCode: CodingCode?
    @State private var exporting = false
    @State private var exported: SharedFile?
    @State private var applied = 0
    @Environment(\.horizontalSizeClass) private var sizeClass

    init(packID: String) {
        self.packID = packID
        _model = State(initialValue: CodingModel(packID: packID))
    }

    var body: some View {
        LoadState(value: model.loaded, error: model.loadError, retry: model.load) { _ in
            if sizeClass == .regular { wide } else { narrow }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.canvas)
        .navigationTitle(Text(verbatim: model.title.isEmpty ? loc("Interview coding") : model.title))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { if model.loaded == true { toolbar } }
        .task { await model.load(); openForPreview() }
        .onAppear { model.resumePolling() }
        .onDisappear { model.stopPolling() }
        .sheet(item: $sheet, content: content)
        .sheet(item: $exported) { ShareSheet(items: [$0.url]).presentationDetents([.medium, .large]) }
        .alert("Run AI coding?", isPresented: $confirmRun) {
            Button("Run AI coding") { perform { try await model.startRun() } }
            Button("Cancel", role: .cancel) {}
        } message: { Text(costText) }
        .alert("Reset the coding of this interview?", isPresented: $confirmReset) {
            Button("Reset coding", role: .destructive) { perform(loc("Interview coding reset")) { try await model.reset() } }
            Button("Cancel", role: .cancel) {}
        } message: { Text("All quotations (\(model.quotes.count)) and any open AI draft are removed. Your code book stays.") }
        .alert("Delete this code?", isPresented: Binding(get: { deletingCode != nil }, set: { if !$0 { deletingCode = nil } }), presenting: deletingCode) { code in
            Button("Delete “\(code.name)”", role: .destructive) { perform(loc("Code deleted")) { try await model.deleteCode(code.id) } }
            Button("Cancel", role: .cancel) {}
        } message: { code in Text("Quotations in this interview that lose this code: \(model.counts[code.id, default: 0]). The code also disappears from your other interviews.") }
        .errorAlert($error)
        .sensoryFeedback(.success, trigger: applied)
    }

    private var costText: LocalizedStringKey {
        if model.cost == 0 { return "This is included in your account. It makes a draft that you review before anything is applied." }
        return model.isUnified ? "This uses \(model.cost) credits. It makes a draft that you review before anything is applied."
            : "This uses \(model.cost) text extraction credits. It makes a draft that you review before anything is applied."
    }

    // MARK: Layout

    private var narrow: some View {
        VStack(spacing: 0) {
            Picker("Part", selection: $pane) {
                Text("Transcript").tag(Pane.transcript)
                Text("Codes (\(model.codes.count))").tag(Pane.codes)
                Text("Quotations (\(model.quotes.count))").tag(Pane.quotes)
            }
            .pickerStyle(.segmented).labelsHidden()
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
            banner
            switch pane {
            case .transcript: transcript
            case .codes: codes
            case .quotes: quotes
            }
        }
    }

    private var wide: some View {
        HStack(spacing: 0) {
            VStack(spacing: 0) { banner; transcript }
            Divider()
            VStack(spacing: 0) {
                Picker("Part", selection: Binding(get: { pane == .transcript ? .codes : pane }, set: { pane = $0 })) {
                    Text("Codes (\(model.codes.count))").tag(Pane.codes)
                    Text("Quotations (\(model.quotes.count))").tag(Pane.quotes)
                }
                .pickerStyle(.segmented).labelsHidden()
                .padding(12)
                if pane == .quotes { quotes } else { codes }
            }
            .frame(width: 360)
        }
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            if model.canUndo { AsyncUndoButton(model: model, error: $error).tint(.ink) }
            if exporting || model.isWorking { ProgressView() } else {
                Menu {
                    Button("Run AI coding", systemImage: "sparkles") { confirmRun = true }
                        .disabled(model.run.map { $0.isPending || $0.isAccepting || $0.isDraft } ?? false || model.transcript.trimmed.isEmpty)
                    Button("New code", systemImage: "plus") { sheet = .code(nil, parentID: "") }
                    Button("Export PDF", systemImage: "square.and.arrow.up", action: export)
                    Divider()
                    Button("Reset coding", systemImage: "arrow.counterclockwise", role: .destructive) { confirmReset = true }
                        .disabled(model.quotes.isEmpty && model.run?.isDraft != true || model.run.map { $0.isPending || $0.isAccepting } ?? false)
                } label: { Image(systemName: "ellipsis") }.tint(.ink)
                .accessibilityLabel("More")
            }
        }
    }

    // MARK: Transcript

    private var transcript: some View {
        VStack(spacing: 0) {
            if !model.quotes.isEmpty { CodingFilterBar(model: model, showsSteps: true) }
            if model.layout.pieces.isEmpty { EmptyState("No transcript", message: "This interview has no transcript to code.", icon: "text.quote") } else {
                CodingTranscriptText(
                    layout: model.layout, marks: marks, focus: model.focus, quickCode: model.filter?.name, bottomInset: model.selection == nil ? 12 : 170, cleared: model.clearedSelections,
                    onSelect: { if model.selection != $0 { model.selection = $0 } }, onAction: act, onOpen: { id in if let quote = model.quotes.first(where: { $0.id == id }) { sheet = .quote(quote) } }
                )
                .overlay(alignment: .bottom) {
                    if let selection = model.selection {
                        CodingSelectionBar(selection: selection, quickCode: model.filter, act: act).transition(.move(edge: .bottom).combined(with: .opacity))
                    } else if model.quotes.isEmpty, model.run == nil {
                        Text("Select text to code it").font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.inkSoft)
                            .padding(.horizontal, 16).padding(.vertical, 10).background(.regularMaterial, in: .capsule).padding(.bottom, 12).allowsHitTesting(false)
                    }
                }
                .animation(.snappy, value: model.selection == nil)
            }
        }
    }

    private var marks: [CodingTranscriptText.Mark] {
        model.shownQuotes.map { quote in
            let ids = model.filterID.map { id in [id] + quote.codeIDs.filter { $0 != id } } ?? quote.codeIDs
            let colors = ids.compactMap { model.code($0)?.color }
            return .init(quoteID: quote.id, ranges: model.layout.ranges(start: quote.start, end: quote.end), color: colors.first ?? "slate", second: colors.dropFirst().first)
        }
    }

    private func act(_ action: CodingTranscriptText.Action) {
        guard let selection = model.selection else { return }
        switch action {
        case .code: sheet = .selection(selection)
        case .quickCode:
            guard let code = model.filter else { return }
            perform(loc("Coded as “\(code.name)”")) { try await model.apply([code.id], comment: "", to: selection); applied += 1 }
        case .inVivo: perform(loc("In vivo code applied")) { try await model.applyInVivo(selection); applied += 1 }
        }
    }

    // MARK: Codes and quotations

    private var codes: some View {
        List {
            Section {
                Button("New code", systemImage: "plus.circle.fill") { sheet = .code(nil, parentID: "") }.fontWeight(.medium).foregroundStyle(Color.brand)
                let counts = model.counts
                ForEach(model.tree, id: \.code.id) { item in
                    Button { sheet = .code(item.code, parentID: item.code.parentID) } label: { CodingCodeRow(code: item.code, depth: item.depth, count: counts[item.code.id, default: 0]) }
                        .swipeActions {
                            Button("Delete", systemImage: "trash", role: .destructive) { deletingCode = item.code }.tint(.deleteFill)
                            Button("Quotations", systemImage: "text.quote") { show(item.code) }.tint(.brandFill)
                        }
                        .contextMenu {
                            Button("Show quotations", systemImage: "text.quote") { show(item.code) }
                            Button("Show in transcript", systemImage: "highlighter") { model.filterID = item.code.id; pane = .transcript }
                            Button("Add subcode", systemImage: "plus") { sheet = .code(nil, parentID: item.code.id) }
                            Button("Edit", systemImage: "pencil") { sheet = .code(item.code, parentID: item.code.parentID) }
                            Button("Delete", systemImage: "trash", role: .destructive) { deletingCode = item.code }
                        }
                }
            } footer: { Text(model.codes.isEmpty ? "Codes name a theme in the interview. Make one here, or select text in the transcript." : "All your interviews share this code book. The number counts quotations in this interview.") }
            .listRowBackground(Color.row)
        }
        .listStyle(.insetGrouped)
        .contentMargins(.top, 8, for: .scrollContent)
        .appBackground()
        .reloads { await model.load() }
    }

    private var quotes: some View {
        VStack(spacing: 0) {
            if !model.quotes.isEmpty { CodingFilterBar(model: model, showsSteps: false) }
            List {
                ForEach(model.shownQuotes) { quote in
                    Button { sheet = .quote(quote) } label: { CodingQuoteRow(quote: quote, model: model) }
                        .listRowBackground(Color.row)
                        .swipeActions { Button("Delete", systemImage: "trash", role: .destructive) { delete(quote) }.tint(.deleteFill) }
                        .swipeActions(edge: .leading) { Button("Show in transcript", systemImage: "text.viewfinder") { show(quote) }.tint(.brandFill) }
                        .contextMenu {
                            Button("Show in transcript", systemImage: "text.viewfinder") { show(quote) }
                            Button("Copy text", systemImage: "doc.on.doc") { Platform.copy(quote.text) }
                            Button("Delete", systemImage: "trash", role: .destructive) { delete(quote) }
                        }
                }
            }
            .listStyle(.insetGrouped)
            .contentMargins(.top, 8, for: .scrollContent)
            .appBackground()
            .reloads { await model.load() }
            .overlay { if model.shownQuotes.isEmpty { EmptyState("No quotations", message: "Select a passage in the transcript and give it a code.", icon: "text.quote") } }
        }
    }

    private func show(_ code: CodingCode) { model.filterID = code.id; pane = .quotes }
    private func show(_ quote: CodingQuote) {
        if let filter = model.filterID, !quote.codeIDs.contains(filter) { model.filterID = nil }
        pane = .transcript
        model.focus = .init(quoteID: quote.id)
    }
    /// Undo brings the quotation back, so this does not ask first.
    private func delete(_ quote: CodingQuote) { perform(loc("Quotation deleted")) { try await model.delete(quote) } }

    // MARK: AI

    @ViewBuilder private var banner: some View {
        if let run = model.run {
            Group {
                if run.isDraft {
                    Banner("The AI draft is ready, with ^[\(run.codes.count) code](inflect: true) and ^[\(run.quotes.count) quotation](inflect: true).", icon: "sparkles") { Button("Review draft") { sheet = .draft } }
                } else if run.isAccepting {
                    Banner("The AI draft was only partly applied. Finish it to keep codes and quotations complete.", tone: .warning, icon: "exclamationmark.triangle.fill") {
                        Button("Finish applying") { perform(loc("AI draft applied")) { try await model.acceptDraft() } }.disabled(model.isWorking)
                    }
                } else if run.isPending {
                    HStack(spacing: 12) {
                        ProgressView()
                        VStack(alignment: .leading, spacing: 2) {
                            Text(run.isRunning ? "AI coding is running" : "Finishing the credit refund").font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink)
                            Text(run.isRunning ? "You can keep working. The draft appears here." : "AI coding could not finish.").font(.app(.footnote)).foregroundStyle(Color.muted)
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(14)
                    .background(Color.brandSoft, in: .rect(cornerRadius: Metrics.smallRadius))
                } else if run.status == "failed" {
                    Banner(run.isRefunded ? "AI coding failed. Your credits are refunded." : "AI coding failed.", tone: .danger, icon: "exclamationmark.triangle.fill") { Button("Try again") { confirmRun = true } }
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 8)
        }
    }

    // MARK: Actions

    @ViewBuilder private func content(_ sheet: Sheet) -> some View {
        switch sheet {
        case .selection(let selection): CodingQuoteSheet(model: model, selection: selection) { applied += 1 }
        case .quote(let quote): CodingQuoteSheet(model: model, quote: quote, show: { show(quote) })
        case .code(let code, let parent): CodingCodeSheet(model: model, code: code, parentID: parent)
        case .draft: CodingDraftSheet(model: model)
        }
    }

    private func perform(_ message: String? = nil, _ action: @escaping () async throws -> Void) {
        Task {
            do {
                try await action()
                if let message { Toasts.shared.show(message) }
            } catch { if !APIError.isCancellation(error) { self.error = .from(error) } }
        }
    }

    private func export() {
        exporting = true
        perform {
            defer { exporting = false }
            exported = SharedFile(url: try await model.exportPDF())
        }
    }

    private func openForPreview() {
        #if DEBUG
        switch UserDefaults.standard.string(forKey: "LPCoding") {
        case "codes": pane = .codes
        case "quotes": pane = .quotes
        case "code": sheet = .code(model.tree.first?.code, parentID: "")
        case "quote": sheet = model.quotes.first.map(Sheet.quote)
        case "select": Task { try? await Task.sleep(for: .seconds(1)); model.selection = model.layout.selection(NSRange(location: 40, length: 60)) }
        case "selection": if let selection = model.layout.selection(NSRange(location: 40, length: 60)) { sheet = .selection(selection) }
        case "draft": sheet = .draft
        case "filter": model.filterID = model.quotes.first?.codeIDs.first; model.step(1)
        default: break
        }
        #endif
    }
}

private struct AsyncUndoButton: View {
    var model: CodingModel
    @Binding var error: APIError?
    @State private var running = false
    var body: some View {
        Button("Undo", systemImage: "arrow.uturn.backward") {
            running = true
            Task {
                do { try await model.undo(); Toasts.shared.show(loc("Undone")) } catch { self.error = .from(error) }
                running = false
            }
        }
        .disabled(running)
    }
}

/// Chips to look at one code. The chosen code is also offered for the next selection.
private struct CodingFilterBar: View {
    var model: CodingModel
    var showsSteps: Bool
    var body: some View {
        HStack(spacing: 4) {
            ScrollViewReader { proxy in ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    let counts = model.counts
                    chip(Text("All"), count: model.quotes.count, color: nil, selected: model.filterID == nil) { model.filterID = nil }
                    ForEach(model.tree.map(\.code).filter { counts[$0.id] != nil || $0.id == model.filterID }) { code in
                        chip(Text(verbatim: code.name), count: counts[code.id, default: 0], color: code.color, selected: model.filterID == code.id) {
                            model.filterID = model.filterID == code.id ? nil : code.id
                        }
                        .id(code.id)
                    }
                }
                .padding(.horizontal, 16)
            }
            .onAppear { if let id = model.filterID { proxy.scrollTo(id, anchor: .center) } }
            .onChange(of: model.filterID) { _, id in if let id { withAnimation { proxy.scrollTo(id, anchor: .center) } } } }
            if showsSteps, model.filterID != nil {
                HStack(spacing: 0) {
                    Button("Previous passage", systemImage: "chevron.up") { model.step(-1) }.frame(width: 40, height: 44)
                    Button("Next passage", systemImage: "chevron.down") { model.step(1) }.frame(width: 40, height: 44)
                }
                .labelStyle(.iconOnly)
                .fontWeight(.semibold)
                .disabled(model.shownQuotes.isEmpty)
                .padding(.trailing, 10)
            }
        }
        .padding(.vertical, 4)
        .sensoryFeedback(.selection, trigger: model.filterID)
    }

    private func chip(_ title: Text, count: Int, color: String?, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if let color { Circle().fill(CodingColor.named(color).dot).frame(width: 9, height: 9) }
                title.lineLimit(1)
                Text(verbatim: "\(count)").foregroundStyle(selected ? Color.brand : .muted).monospacedDigit()
            }
            .font(.app(.subheadline).weight(.medium))
            .foregroundStyle(selected ? Color.brand : .ink)
            .frame(maxWidth: 220)
            .fixedSize()
            .padding(.horizontal, 12)
            .frame(minHeight: 36)
            .background(selected ? Color.brandSoft : .surface, in: .capsule)
            .overlay(Capsule().strokeBorder(selected ? Color.brand : .line))
            .frame(minHeight: 44)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// What can be done with the selected words.
private struct CodingSelectionBar: View {
    var selection: CodingSelection
    var quickCode: CodingCode?
    var act: (CodingTranscriptText.Action) -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(verbatim: "“\(selection.text.replacingOccurrences(of: "\n", with: " "))”").font(.app(.subheadline)).foregroundStyle(Color.inkSoft).lineLimit(2)
            if let quickCode {
                Button { act(.quickCode) } label: {
                    HStack(spacing: 8) {
                        Circle().fill(CodingColor.named(quickCode.color).dot).frame(width: 10, height: 10)
                        Text("Code as “\(quickCode.name)”").lineLimit(1)
                    }
                }
                .buttonStyle(.primary)
                HStack(spacing: 10) {
                    Button("Other code") { act(.code) }.buttonStyle(.secondary)
                    Button("In vivo") { act(.inVivo) }.buttonStyle(.secondary)
                }
            } else {
                HStack(spacing: 10) {
                    Button("Code", systemImage: "tag.fill") { act(.code) }.buttonStyle(.primary)
                    Button("In vivo") { act(.inVivo) }.buttonStyle(.secondary).accessibilityHint("Makes a code named after the selected words")
                }
            }
        }
        .padding(14)
        .background(Color.surface, in: .rect(cornerRadius: Metrics.radius))
        .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Color.line))
        .shadow(color: .black.opacity(0.12), radius: 14, y: 4)
        .padding(12)
        .frame(maxWidth: 560)
    }
}

// MARK: Rows

struct CodingCodeRow: View {
    var code: CodingCode
    var depth: Int
    var count: Int
    var body: some View {
        HStack(spacing: 12) {
            RoundedRectangle(cornerRadius: 5).fill(CodingColor.named(code.color).dot).frame(width: 18, height: 18)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: code.name).foregroundStyle(Color.ink)
                if !code.description.isEmpty { Text(verbatim: code.description).font(.app(.footnote)).foregroundStyle(Color.muted).lineLimit(2) }
            }
            Spacer(minLength: 0)
            Text(verbatim: "\(count)").font(.app(.subheadline).monospacedDigit()).foregroundStyle(Color.muted).accessibilityLabel(Text("^[\(count) quotation](inflect: true)"))
        }
        .padding(.leading, CGFloat(min(depth, 6)) * 20)
        .contentShape(.rect)
    }
}

struct CodingChip: View {
    var name: String
    var color: String
    var body: some View {
        Text(verbatim: name).font(.app(.caption).weight(.semibold)).foregroundStyle(Color.ink).lineLimit(1)
            .padding(.horizontal, 9).padding(.vertical, 4).background(CodingColor.named(color).background, in: .capsule)
    }
}

private struct CodingQuoteRow: View {
    var quote: CodingQuote
    var model: CodingModel
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(verbatim: [quote.speaker, quote.timestamp].filter { !$0.isEmpty }.joined(separator: " · ")).font(.app(.footnote).weight(.medium)).foregroundStyle(Color.muted)
                Spacer(minLength: 0)
                if quote.isFromAI { Badge("AI", tone: .violet, icon: "sparkles") }
            }
            Text(verbatim: quote.text).foregroundStyle(Color.ink).lineLimit(6)
            FlowLayout(spacing: 6) { ForEach(quote.codeIDs.compactMap(model.code)) { CodingChip(name: $0.name, color: $0.color) } }
            if !quote.comment.isEmpty { Label(quote.comment, systemImage: "text.bubble").font(.app(.footnote)).foregroundStyle(Color.muted).lineLimit(3) }
        }
        .padding(.vertical, 4)
        .contentShape(.rect)
    }
}
