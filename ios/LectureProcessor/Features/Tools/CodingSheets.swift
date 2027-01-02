import SwiftUI

/// Codes and comment of one passage: a new selection or an existing quotation.
struct CodingQuoteSheet: View {
    var model: CodingModel
    private var quote: CodingQuote?
    private var selection: CodingSelection
    private var show: (() -> Void)?
    private var onSave: () -> Void
    @State private var chosen: [String]
    @State private var comment: String
    @State private var search = ""
    @State private var saving = false
    @State private var creating = false
    @State private var error: APIError?
    @State private var confirmDiscard = false
    @Environment(\.dismiss) private var dismiss

    init(model: CodingModel, selection: CodingSelection, onSave: @escaping () -> Void) {
        self.model = model
        self.selection = selection
        self.onSave = onSave
        // The same passage may already be coded.
        let known = model.quotes.first { $0.start == selection.start && $0.end == selection.end }
        quote = known
        _chosen = State(initialValue: known?.codeIDs ?? [model.filterID].compactMap(\.self))
        _comment = State(initialValue: known?.comment ?? "")
    }

    init(model: CodingModel, quote: CodingQuote, show: @escaping () -> Void) {
        self.model = model
        self.quote = quote
        self.show = show
        onSave = {}
        selection = CodingSelection(start: quote.start, end: quote.end, text: quote.text)
        _chosen = State(initialValue: quote.codeIDs)
        _comment = State(initialValue: quote.comment)
    }

    private var hasChanges: Bool { quote.map { Set($0.codeIDs) != Set(chosen) || $0.comment != comment.trimmed } ?? !comment.trimmed.isEmpty }
    private var codes: [(code: CodingCode, depth: Int)] {
        guard !search.trimmed.isEmpty else { return model.tree }
        return model.tree.filter { [$0.code.name, $0.code.description].haveWords(of: search) }.map { ($0.code, 0) }
    }
    private var canCreate: Bool { !search.trimmed.isEmpty && !model.codes.contains { $0.name.caseInsensitiveCompare(search.trimmed) == .orderedSame } }

    var body: some View {
        NavigationStack {
            List { Group {
                Section {
                    Text(verbatim: selection.text).foregroundStyle(Color.ink).lineLimit(8)
                        .padding(.leading, 12).overlay(alignment: .leading) { Capsule().fill(Color.brand).frame(width: 3) }
                } header: { if let quote { Text(verbatim: [quote.speaker, quote.timestamp].filter { !$0.isEmpty }.joined(separator: " · ")) } }
                Section("Codes") {
                    HStack {
                        Image(systemName: "magnifyingglass").foregroundStyle(Color.muted)
                        TextField(model.codes.isEmpty ? "Name of a new code" : "Search or name a new code", text: $search).submitLabel(canCreate ? .done : .search)
                            .onChange(of: search) { _, value in if value.count > 80 { search = String(value.prefix(80)) } }
                            .onSubmit { if canCreate { create() } }
                        if !search.isEmpty { Button("Clear", systemImage: "xmark.circle.fill") { search = "" }.labelStyle(.iconOnly).foregroundStyle(Color.muted).buttonStyle(.plain) }
                    }
                    if canCreate {
                        Button(action: create) {
                            HStack { Label("New code “\(search.trimmed)”", systemImage: "plus.circle.fill"); Spacer(); if creating { ProgressView() } }
                        }
                        .disabled(creating)
                    }
                    ForEach(codes, id: \.code.id) { item in
                        let selected = chosen.contains(item.code.id)
                        Button { if selected { chosen.removeAll { $0 == item.code.id } } else { chosen.append(item.code.id) } } label: {
                            HStack(spacing: 12) {
                                RoundedRectangle(cornerRadius: 5).fill(CodingColor.named(item.code.color).dot).frame(width: 18, height: 18)
                                Text(verbatim: item.code.name).foregroundStyle(Color.ink)
                                Spacer(minLength: 0)
                                Image(systemName: selected ? "checkmark.circle.fill" : "circle").font(.app(.title3)).foregroundStyle(selected ? Color.brand : .line)
                            }
                            .padding(.leading, CGFloat(min(item.depth, 6)) * 20)
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(selected ? .isSelected : [])
                    }
                }
                Section("Comment") {
                    TextField("Add a comment (optional)", text: $comment, axis: .vertical).lineLimit(2...8)
                        .onChange(of: comment) { _, value in if value.count > 1000 { comment = String(value.prefix(1000)) } }
                }
                if let quote, let show {
                    Section { Button("Show in transcript", systemImage: "text.viewfinder") { dismiss(); show() } }
                    Section { DeleteButton("Delete quotation") { delete(quote) } }
                }
            }.listRowBackground(Color.row) }
            .scrollDismissesKeyboard(.interactively)
            .appBackground()
            .navigationTitle(show == nil ? "Code passage" : "Quotation")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { if hasChanges { confirmDiscard = true } else { dismiss() } } }
                ToolbarItem(placement: .confirmationAction) {
                    ConfirmButton(show == nil ? "Apply" : "Save", isBusy: saving, action: save).disabled(chosen.isEmpty || (quote != nil && !hasChanges))
                }
            }
            .alert("Discard your changes?", isPresented: $confirmDiscard) { Button("Discard changes", role: .destructive) { dismiss() }; Button("Cancel", role: .cancel) {} }
            .errorAlert($error)
        }
        .interactiveDismissDisabled(hasChanges)
        .sensoryFeedback(.selection, trigger: chosen)
    }

    private func create() {
        guard canCreate, !creating else { return }
        creating = true
        Task {
            do {
                let code = try await model.saveCode(nil, name: search.trimmed, color: model.nextColor)
                chosen.append(code.id)
                search = ""
            } catch { self.error = .from(error) }
            creating = false
        }
    }

    private func save() {
        saving = true
        Task {
            do {
                if let quote { try await model.save(quote, codeIDs: chosen, comment: comment.trimmed); model.clearSelection() }
                else { try await model.apply(chosen, comment: comment.trimmed, to: selection) }
                onSave()
                dismiss()
            } catch { self.error = .from(error) }
            saving = false
        }
    }

    private func delete(_ quote: CodingQuote) {
        Task {
            do {
                try await model.delete(quote)
                Toasts.shared.show(loc("Quotation deleted"))
                dismiss()
            } catch { self.error = .from(error) }
        }
    }
}

/// Name, description, colour and parent of a code, and merging or deleting it.
struct CodingCodeSheet: View {
    var model: CodingModel
    var code: CodingCode?
    @State private var name: String
    @State private var description: String
    @State private var color: String
    @State private var parentID: String
    private let startParent: String
    @State private var saving = false
    @State private var error: APIError?
    @State private var confirmDiscard = false
    @State private var confirmDelete = false
    @State private var mergeTarget: CodingCode?
    @Environment(\.dismiss) private var dismiss

    init(model: CodingModel, code: CodingCode?, parentID: String) {
        self.model = model
        self.code = code
        startParent = model.code(parentID) == nil ? "" : parentID
        _name = State(initialValue: code?.name ?? "")
        _description = State(initialValue: code?.description ?? "")
        _color = State(initialValue: code?.color ?? model.nextColor)
        _parentID = State(initialValue: model.code(parentID) == nil ? "" : parentID)
    }

    private var hasChanges: Bool {
        guard let code else { return !name.trimmed.isEmpty || !description.trimmed.isEmpty }
        return name.trimmed != code.name || description.trimmed != code.description || color != code.color || parentID != startParent
    }
    /// A code cannot move into itself or its own subcodes.
    private var parents: [(code: CodingCode, depth: Int)] {
        guard let code else { return model.tree }
        let blocked = model.descendants(of: code.id).union([code.id])
        return model.tree.filter { !blocked.contains($0.code.id) }
    }
    private var count: Int { code.map { model.counts[$0.id, default: 0] } ?? 0 }

    var body: some View {
        NavigationStack {
            Form { Group {
                Section("Name") {
                    TextField("Code name", text: $name).onChange(of: name) { _, value in if value.count > 80 { name = String(value.prefix(80)) } }
                }
                Section("Description") {
                    TextField("When does this code apply?", text: $description, axis: .vertical).lineLimit(2...6)
                        .onChange(of: description) { _, value in if value.count > 500 { description = String(value.prefix(500)) } }
                }
                Section("Colour") {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 44), spacing: 6)], spacing: 6) {
                        ForEach(CodingColor.all) { item in
                            Button { color = item.id } label: {
                                Circle().fill(item.dot).frame(width: 32, height: 32)
                                    .overlay { if color == item.id { Image(systemName: "checkmark").font(.app(.subheadline).bold()).foregroundStyle(Color(light: 0xFFFFFF, dark: 0x101723)) } }
                                    .padding(4)
                                    .overlay { if color == item.id { Circle().strokeBorder(item.dot, lineWidth: 2) } }
                                    .frame(width: 44, height: 44)
                                    .contentShape(.rect)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(Text(verbatim: item.name))
                            .accessibilityAddTraits(color == item.id ? .isSelected : [])
                        }
                    }
                }
                Section {
                    Picker("Part of", selection: $parentID) {
                        Text("No parent").tag("")
                        ForEach(parents, id: \.code.id) { Text(verbatim: String(repeating: "   ", count: min($0.depth, 6)) + $0.code.name).tag($0.code.id) }
                    }
                }
                if let code {
                    Section {
                        if model.codes.count > 1 {
                            NavigationLink { mergeList(code) } label: { Label("Merge into another code", systemImage: "arrow.triangle.merge").foregroundStyle(Color.brand) }
                        }
                    } footer: { Text("Quotations with this code in this interview: \(count)") }
                    Section { DeleteButton("Delete code") { confirmDelete = true } }
                }
            }.listRowBackground(Color.row) }
            .appBackground()
            .navigationTitle(code == nil ? "New code" : "Edit code")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { if hasChanges { confirmDiscard = true } else { dismiss() } } }
                ToolbarItem(placement: .confirmationAction) {
                    ConfirmButton("Save", isBusy: saving) { run { try await model.saveCode(code?.id, name: name.trimmed, description: description.trimmed, color: color, parentID: parentID) } }.disabled(name.trimmed.isEmpty || !hasChanges)
                }
            }
            .alert("Discard your changes?", isPresented: $confirmDiscard) { Button("Discard changes", role: .destructive) { dismiss() }; Button("Cancel", role: .cancel) {} }
            .alert("Delete this code?", isPresented: $confirmDelete) {
                Button("Delete code", role: .destructive) { if let code { run { try await model.deleteCode(code.id) } } }
                Button("Cancel", role: .cancel) {}
            } message: { Text("Quotations in this interview that lose this code: \(count). The code also disappears from your other interviews.") }
            .errorAlert($error)
        }
        .interactiveDismissDisabled(hasChanges)
    }

    private func mergeList(_ code: CodingCode) -> some View {
        List {
            Section {
                ForEach(model.tree.filter { $0.code.id != code.id }, id: \.code.id) { item in
                    Button { mergeTarget = item.code } label: { CodingCodeRow(code: item.code, depth: item.depth, count: model.counts[item.code.id, default: 0]) }
                }
                if Platform.isMac { Text("Quotations and subcodes of “\(code.name)” move to the code you choose.").asListNote() }
            } footer: { if !Platform.isMac { Text("Quotations and subcodes of “\(code.name)” move to the code you choose.") } }
            .listRowBackground(Color.row)
        }
        .appBackground()
        .navigationTitle("Merge into")
        .navigationBarTitleDisplayMode(.inline)
        .alert("Merge codes?", isPresented: Binding(get: { mergeTarget != nil }, set: { if !$0 { mergeTarget = nil } }), presenting: mergeTarget) { target in
            Button("Merge into “\(target.name)”", role: .destructive) { run { try await model.merge(code.id, into: target.id) } }
            Button("Cancel", role: .cancel) {}
        } message: { Text("“\(code.name)” disappears. Its quotations keep “\($0.name)”.") }
    }

    private func run(_ action: @escaping () async throws -> Void) {
        saving = true
        Task {
            do { try await action(); dismiss() } catch { self.error = .from(error) }
            saving = false
        }
    }
}

/// Everything the AI proposes. The server applies or rejects a draft as a whole.
struct CodingDraftSheet: View {
    var model: CodingModel
    @State private var confirmReject = false
    @State private var error: APIError?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Group { if let run = model.run, run.isDraft || model.isWorking { list(run) } else { EmptyState("No draft", message: "This draft was already applied or rejected.", icon: "sparkles") } }
                .navigationTitle("AI draft")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { CloseButton { dismiss() } } }
                .alert("Reject this draft?", isPresented: $confirmReject) {
                    Button("Reject draft", role: .destructive) {
                        Task { do { try await model.rejectDraft(); Toasts.shared.show(loc("AI draft rejected")); dismiss() } catch { self.error = .from(error) } }
                    }
                    Button("Cancel", role: .cancel) {}
                } message: { Text("The proposals are gone. A new run costs credits again.") }
                .errorAlert($error)
        }
        .interactiveDismissDisabled(model.isWorking)
    }

    private func list(_ run: CodingRun) -> some View {
        List { Group {
            Section {
                ForEach(run.codes) { code in
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        RoundedRectangle(cornerRadius: 5).fill(CodingColor.named(code.color).dot).frame(width: 18, height: 18).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 3 }
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: code.name).foregroundStyle(Color.ink)
                            if !code.description.isEmpty { Text(verbatim: code.description).font(.app(.footnote)).foregroundStyle(Color.muted) }
                        }
                        Spacer(minLength: 0)
                        if exists(code) { Badge("In code book") }
                    }
                }
                if Platform.isMac { Text("Nothing is applied until you accept the draft. You can change every code and quotation afterwards.").asListNote() }
            } header: { Text("Codes \(run.codes.count)") } footer: { if !Platform.isMac { Text("Nothing is applied until you accept the draft. You can change every code and quotation afterwards.") } }
            Section("Quotations \(run.quotes.count)") {
                ForEach(run.quotes) { quote in
                    VStack(alignment: .leading, spacing: 8) {
                        Text(verbatim: [quote.speaker, quote.timestamp].filter { !$0.isEmpty }.joined(separator: " · ")).font(.app(.footnote).weight(.medium)).foregroundStyle(Color.muted)
                        Text(verbatim: quote.text).foregroundStyle(Color.ink)
                        FlowLayout(spacing: 6) { ForEach(quote.refs, id: \.self) { chip($0, run) } }
                        if !quote.comment.isEmpty { Label(quote.comment, systemImage: "text.bubble").font(.app(.footnote)).foregroundStyle(Color.muted) }
                    }
                    .padding(.vertical, 4)
                }
            }
        }.listRowBackground(Color.row) }
        .appBackground()
        .safeAreaInset(edge: .bottom) {
            HStack(spacing: 10) {
                Button("Reject") { confirmReject = true }.buttonStyle(.secondary(.danger)).disabled(model.isWorking)
                AsyncButton("Accept draft") {
                    try await model.acceptDraft()
                    Toasts.shared.show(loc("AI draft applied"))
                    dismiss()
                }
                .buttonStyle(.primary)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(.bar)
        }
    }

    /// The server also reuses a code with the same name.
    private func exists(_ code: CodingRun.Code) -> Bool { !code.existingID.isEmpty || model.codes.contains { $0.name.caseInsensitiveCompare(code.name) == .orderedSame } }

    @ViewBuilder private func chip(_ ref: String, _ run: CodingRun) -> some View {
        if let code = run.codes.first(where: { $0.id == ref }) { CodingChip(name: code.name, color: code.color) }
        else if let code = model.code(ref) { CodingChip(name: code.name, color: code.color) }
    }
}
