import QuickLook
import SwiftUI

struct LectureDownloaderView: View {
    @State private var model = LectureDownloads.current
    @State private var showHelp = false
    @State private var preview: URL?
    @State private var deleting: LectureDownloads.Item?

    var body: some View {
        ScrollViewReader { proxy in content.onChange(of: model.items.count) { old, new in if new > old { withAnimation { proxy.scrollTo("downloads", anchor: .top) } } } }
    }

    private var content: some View {
        Screen {
            Text("Save a recorded lecture as video, audio or both. Paste the address of its index.m3u8 playlist.").foregroundStyle(Color.muted)
            VStack(alignment: .leading, spacing: 16) {
                address
                format
            }
            .card()
            .disabled(model.isBusy)
            .opacity(model.isBusy ? 0.6 : 1)
            if case .failed(let message) = model.phase { Banner(verbatim: message, tone: .danger, icon: "exclamationmark.triangle.fill") }
            if model.isBusy { progress } else {
                Button(model.canContinue ? "Try again" : "Download") { model.run() }
                    .buttonStyle(.primary)
                    .disabled(model.address.trimmed.isEmpty)
            }
            Text("Free to use. Prepared files stay on the server for up to 30 minutes.").font(.app(.footnote)).foregroundStyle(Color.muted)
            Button("How to find the playlist address", systemImage: "questionmark.circle") { showHelp = true }.font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.brand).buttonStyle(AreaButtonStyle(width: 44, height: 44))
            if !model.items.isEmpty { downloads.id("downloads") }
        }
        .navigationTitle("Lecture downloader")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $showHelp) { LectureDownloadHelp().presentationDetents([.medium, .large]) }
        .quickLookPreview($preview)
        .alert("Delete this download?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), presenting: deleting) { item in
            Button("Delete", role: .destructive) { model.delete(item) }
            Button("Cancel", role: .cancel) {}
        } message: { Text(verbatim: $0.url.lastPathComponent) }
        .sensoryFeedback(.success, trigger: model.items.count) { $1 > $0 }
        .onAppear { model.reload() }
        #if DEBUG
        .task {
            guard let url = ToolsPreview.address, !model.isBusy else { return }
            model.address = url
            if let kind = UserDefaults.standard.string(forKey: "LPToolKind").flatMap(LectureDownloads.Kind.init) { model.kind = kind }
            if ToolsPreview.starts { model.run() }
        }
        #endif
    }

    private var address: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Playlist address").font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink)
            HStack(spacing: 8) {
                TextField("https://…/index.m3u8", text: $model.address, axis: .vertical).wrapsOnly()
                    .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled().lineLimit(1...4)
                    .toolsField()
                PasteButton(payloadType: String.self) { values in
                    guard let value = values.first?.trimmed else { return }
                    Task { @MainActor in model.address = value }
                }
                .labelStyle(.iconOnly).buttonBorderShape(.capsule).tint(.brandFill)
            }
        }
    }

    private var format: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Format").font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink)
            HStack(spacing: 8) {
                ForEach(LectureDownloads.Kind.allCases) { kind in
                    let selected = model.kind == kind
                    Button { model.kind = kind } label: {
                        VStack(spacing: 5) {
                            Image(systemName: kind == .video ? "play.rectangle.fill" : kind == .audio ? "headphones" : "square.stack.fill").font(.app(.title3))
                            Text(kind == .video ? "Video" : kind == .audio ? "Audio" : "Both").font(.app(.subheadline).weight(.semibold))
                            Text(verbatim: kind == .video ? "MP4" : kind == .audio ? "MP3" : "MP4 + MP3").font(.app(.caption)).foregroundStyle(selected ? Color.brand : .muted)
                        }
                        .foregroundStyle(selected ? Color.brand : .inkSoft)
                        .frame(maxWidth: .infinity, minHeight: 84)
                        .background(selected ? Color.brandSoft : .surfaceSoft, in: .rect(cornerRadius: Metrics.smallRadius))
                        .overlay(RoundedRectangle(cornerRadius: Metrics.smallRadius).strokeBorder(selected ? Color.brand : .clear, lineWidth: 1.5))
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
        }
        .sensoryFeedback(.selection, trigger: model.kind)
    }

    private var progress: some View {
        VStack(alignment: .leading, spacing: 12) {
            switch model.phase {
            case .downloading(let value):
                HStack {
                    Text("Downloading…").font(.app(.headline))
                    Spacer()
                    Text(value, format: .percent.precision(.fractionLength(0))).font(.app(.subheadline).monospacedDigit()).foregroundStyle(Color.muted)
                }
                ProgressView(value: value)
            case .preparing(let step):
                HStack(spacing: 12) {
                    ProgressView()
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: step).font(.app(.headline))
                        Text("The server fetches the lecture first. Long recordings take a few minutes.").font(.app(.footnote)).foregroundStyle(Color.muted)
                    }
                }
            default: HStack(spacing: 12) { ProgressView(); Text("Unpacking video and audio…").font(.app(.headline)) }
            }
            Button("Cancel") { model.cancel() }.font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.brand).buttonStyle(AreaButtonStyle(width: 44, height: 44))
        }
        .foregroundStyle(Color.ink)
        .card()
    }

    private var downloads: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle("Downloads")
            Text("iOS can remove these when the device runs low on space. Save what you want to keep.").font(.app(.footnote)).foregroundStyle(Color.muted)
            ForEach(model.items) { item in
                VStack(alignment: .leading, spacing: 12) {
                    Button { preview = item.url } label: {
                        HStack(spacing: 12) {
                            IconTile(icon: item.isVideo ? "play.fill" : item.isAudio ? "waveform" : "doc.zipper", tone: item.isAudio ? .violet : .brand)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: item.url.lastPathComponent).font(.app(.subheadline).weight(.semibold)).lineLimit(1).truncationMode(.middle)
                                Text(verbatim: "\(Format.bytes(item.bytes)) · \(Format.dateTime(item.date.timeIntervalSince1970))").font(.app(.caption)).foregroundStyle(Color.muted)
                            }
                            Spacer(minLength: 0)
                        }
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("Opens a preview")
                    HStack(spacing: 8) {
                        #if os(macOS)
                        Button("Save…", systemImage: "square.and.arrow.down") { MacFiles.save(item.url) }
                        #else
                        if item.isVideo {
                            AsyncButton {
                                try await LectureDownloads.saveToPhotos(item)
                                Toasts.shared.show(loc("Saved to Photos"))
                            } label: { Label("Save to Photos", systemImage: "photo.badge.arrow.down") }
                        }
                        #endif
                        ShareLink(item: item.url) { Label("Share", systemImage: "square.and.arrow.up") }
                        Spacer(minLength: 0)
                        Button("Delete", systemImage: "trash", role: .destructive) { deleting = item }.labelStyle(.iconOnly).tint(Tone.danger.ink)
                    }
                    .buttonStyle(.bordered)
                    .font(.app(.subheadline).weight(.medium))
                }
                .foregroundStyle(Color.ink)
                .card(padding: 14)
            }
        }
    }
}

private struct LectureDownloadHelp: View {
    @Environment(\.dismiss) private var dismiss
    private var steps: [LocalizedStringKey] {
        ["Open the lecture recording on a computer and press play.",
         "Open the developer tools: **Cmd + Option + I** on a Mac, **Ctrl + Shift + I** on Windows, or right-click the page and choose **Inspect**.",
         "Open **Network** and filter on **index.m3u8**. If nothing appears, reload the recording with Network open and press play again.",
         "Copy the address of that request, send it to your phone and paste it here."]
    }
    var body: some View {
        NavigationStack {
            Screen {
                ForEach(Array(steps.enumerated()), id: \.offset) { index, step in
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text(verbatim: "\(index + 1)").font(.app(.subheadline).bold().monospacedDigit()).foregroundStyle(Color.brand).frame(width: 28, height: 28).background(Color.brandSoft, in: .circle)
                        Text(step).foregroundStyle(Color.ink)
                    }
                }
                Text("Only recordings on supported lecture platforms, such as Kaltura and Brightspace, can be downloaded.").font(.app(.footnote)).foregroundStyle(Color.muted)
            }
            .navigationTitle("Find the playlist address")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { ConfirmButton { dismiss() } } }
        }
    }
}
