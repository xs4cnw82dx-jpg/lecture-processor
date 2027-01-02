import SwiftUI

/// All batches with their status, filters and the archive.
struct BatchListView: View {
    enum Filter: String, CaseIterable, Identifiable {
        case all, active, completed, attention, archived
        var id: String { rawValue }
        var title: LocalizedStringKey {
            switch self {
            case .all: "All"
            case .active: "Active"
            case .completed: "Completed"
            case .attention: "Needs attention"
            case .archived: "Archived"
            }
        }
        func includes(_ batch: BatchSummary) -> Bool {
            if self == .archived { return batch.archived }
            guard !batch.archived else { return false }
            return switch self {
            case .active: !batch.isDone
            case .completed: batch.status == "complete"
            case .attention: ["partial", "error"].contains(batch.status)
            default: true
            }
        }
    }

    @State private var model = BatchListModel()
    @State private var filter = Filter.all
    @State private var mode: BatchMode?
    @State private var instant: Bool?
    @State private var undo: BatchSummary?
    @State private var exporter = CreateExporter()
    @Environment(Router.self) private var router

    private var matching: [BatchSummary] {
        (model.items ?? []).filter { (mode == nil || $0.mode == mode?.rawValue) && (instant == nil || $0.instant == instant) }
    }
    private var isFiltered: Bool { mode != nil || instant != nil }

    var body: some View {
        LoadState(value: model.items, error: model.error, retry: model.load) { items in
            if Platform.isMac { page(items) } else {
                VStack(spacing: 0) {
                    chips.padding(.vertical, 6)
                    list(items)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(Color.canvas)
        .navigationTitle("Batch status")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { filterMenu; newBatchMenu }
        .task { await model.load() }
        .modifier(CreatePolling(seconds: 20, active: true) { await model.load() })
        .modifier(CreateExports(exporter: exporter))
        .safeAreaInset(edge: .bottom) { if let undo { undoBar(undo) } }
        .overlay { if exporter.isBusy { ProgressView("Downloading…").padding(20).background(.regularMaterial, in: .rect(cornerRadius: Metrics.radius)) } }
    }

    private var chips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(Filter.allCases) { item in
                    let selected = item == filter
                    Button { withAnimation(.snappy) { filter = item } } label: { CountChip(title: Text(item.title), count: matching.count(where: item.includes), selected: selected) }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
            .padding(.horizontal, Platform.isMac ? 0 : 16)
        }
    }

    private var visible: [BatchSummary] {
        matching.filter(filter.includes).sorted { ($0.isDone ? 1 : 0, -$0.payload.created_at.double) < ($1.isDone ? 1 : 0, -$1.payload.created_at.double) }
    }

    /// In a window the chips and the batches stand below each other in the same column, as on the page of one batch.
    private func page(_ items: [BatchSummary]) -> some View {
        let visible = visible
        return Screen {
            chips
            if let error = model.error { Banner(verbatim: error.message, tone: .warning, icon: "wifi.exclamationmark") }
            if visible.isEmpty { empty(items).padding(.top, 60) } else {
                VStack(spacing: 0) {
                    ForEach(visible) { batch in
                        if batch.id != visible.first?.id { Divider().padding(.leading, 14) }
                        NavigationLink(value: Route.batchDetail(batch.id, instant: batch.instant)) { row(batch).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 14).padding(.vertical, 4).contentShape(.rect).lightsUp() }
                            .buttonStyle(.plain)
                            .contextMenu { actions(batch) }
                    }
                }
                .card(padding: 0)
            }
            if items.count >= 200 { Text("Only the latest 200 batches are shown.").font(.app(.footnote)).foregroundStyle(Color.muted) }
        }
        .reloads { await model.load() }
    }

    @ViewBuilder private func actions(_ batch: BatchSummary) -> some View {
        if batch.canDownload { Button("Download ZIP", systemImage: "square.and.arrow.down") { exporter.run { try await APIClient.shared.download(batch.apiPath + "/download.zip") } } }
        if let folder = batch.payload.folder_id.stringOrNil, batch.completed > 0 { Button("Open in library", systemImage: "folder") { router.show(.study, .folder(folder)) } }
        if batch.isDone { archiveButton(batch) }
    }

    private func list(_ items: [BatchSummary]) -> some View {
        let visible = visible
        return List {
            if let error = model.error {
                Banner(verbatim: error.message, tone: .warning, icon: "wifi.exclamationmark").listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
            }
            Section {
                ForEach(visible) { batch in
                    NavigationLink(value: Route.batchDetail(batch.id, instant: batch.instant)) { row(batch) }
                        .listRowBackground(Color.row)
                        .swipeActions { if batch.isDone { archiveButton(batch).tint(.archiveFill) } }
                        .contextMenu { actions(batch) }
                }
            } footer: {
                if items.count >= 200 { Text("Only the latest 200 batches are shown.") }
            }
        }
        .listStyle(.insetGrouped)
        .appBackground()
        .contentMargins(.top, 6, for: .scrollContent)
        .reloads { await model.load() }
        .overlay { if visible.isEmpty { empty(items) } }
    }

    private func row(_ batch: BatchSummary) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 12) {
                IconTile(icon: CreateJobInfo.icon(batch.mode), tone: CreateJobInfo.tone(batch.mode), size: 36)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: batch.title).font(.app(.headline)).foregroundStyle(Color.ink).lineLimit(2)
                    Text(verbatim: "\(batch.kind) · \(Format.dateTime(batch.payload.created_at.double))").font(.app(.caption)).foregroundStyle(Color.muted)
                }
            }
            if !batch.isDone { BatchProgressBar(batch: batch) }
            FlowLayout(spacing: 6) {
                BatchStatusBadge(status: batch.status)
                Text(verbatim: batch.progressText).font(.app(.caption)).foregroundStyle(Color.muted).padding(.vertical, 4)
            }
        }
        .padding(.vertical, 6)
        .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
        .accessibilityElement(children: .combine)
    }

    private func archiveButton(_ batch: BatchSummary) -> some View {
        Button(batch.archived ? "Restore" : "Archive", systemImage: batch.archived ? "tray.and.arrow.up.fill" : "archivebox.fill") { setArchived(batch, !batch.archived, offerUndo: true) }
    }

    private func setArchived(_ batch: BatchSummary, _ archived: Bool, offerUndo: Bool) {
        Task {
            do {
                try await model.setArchived(batch.id, archived)
                withAnimation { undo = offerUndo ? model.items?.first { $0.id == batch.id } : nil }
            } catch { Toasts.shared.show(error) }
        }
    }

    private func undoBar(_ batch: BatchSummary) -> some View {
        HStack {
            Text(batch.archived ? "Batch archived. The results stay available." : "Batch restored.").font(.app(.subheadline))
            Spacer()
            Button("Undo") { setArchived(batch, !batch.archived, offerUndo: false) }.font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.brand).buttonStyle(AreaButtonStyle(width: 44, height: 44))
        }
        .padding(.horizontal, 16).padding(.vertical, 4)
        .background(.regularMaterial, in: .rect(cornerRadius: Metrics.radius))
        .padding(.horizontal, 16).padding(.bottom, 8)
        .transition(.move(edge: .bottom).combined(with: .opacity))
        .task(id: batch.payload.archived) {
            try? await Task.sleep(for: .seconds(6))
            if !Task.isCancelled { withAnimation { undo = nil } }
        }
    }

    @ViewBuilder private func empty(_ items: [BatchSummary]) -> some View {
        if items.isEmpty {
            EmptyState("No batches yet", message: "Process several lectures at once and follow them here.", icon: "square.stack.3d.up") { newBatch.buttonStyle(.primaryCompact) }
        } else if isFiltered {
            EmptyState("No matches", message: "Choose another view or clear the filters.", icon: "line.3.horizontal.decrease.circle") {
                Button("Clear filters") { mode = nil; instant = nil }.buttonStyle(.primaryCompact)
            }
        } else {
            switch filter {
            case .attention: EmptyState("Nothing needs attention", message: "Batches with failed items appear here.", icon: "checkmark.circle")
            case .archived: EmptyState("No archived batches", message: "Swipe a finished batch to the left to archive it.", icon: "archivebox")
            case .active: EmptyState("No active batches", message: "Batches in the queue or in progress appear here.", icon: "clock")
            default: EmptyState("Nothing here", message: "Your other batches are archived or in another view.", icon: "tray")
            }
        }
    }

    // MARK: Toolbar

    private var filterMenu: some ToolbarContent {
        ToolbarItem(placement: Platform.isMac ? .primaryAction : .secondaryAction) {
            Menu("Filters", systemImage: isFiltered ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease") {
                Picker("Mode", selection: $mode) {
                    Text("All modes").tag(BatchMode?.none)
                    ForEach(BatchMode.allCases) { Text(verbatim: $0.title).tag(BatchMode?.some($0)) }
                }
                Picker("Processing", selection: $instant) {
                    Text("All speeds").tag(Bool?.none)
                    Text("Overnight").tag(Bool?.some(false))
                    Text("Instant").tag(Bool?.some(true))
                }
                if isFiltered { Button("Clear filters", systemImage: "xmark") { mode = nil; instant = nil } }
            }.tint(.ink)
        }
    }

    private var newBatchMenu: some ToolbarContent { ToolbarItem(placement: .primaryAction) { newBatch.tint(.ink) } }

    private var newBatch: some View {
        Menu("New batch", systemImage: "plus") {
            ForEach(BatchMode.allCases) { mode in Button(mode.title, systemImage: mode.icon) { router.open(.batch(mode, instant: false)) } }
        }
    }
}
