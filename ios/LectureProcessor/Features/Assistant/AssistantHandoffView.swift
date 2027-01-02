import SwiftUI

/// A job that was taken to the Claude or ChatGPT app and whose answer has not come back yet.
nonisolated struct AssistantWaiting: Codable, Equatable {
    var title: String
    var provider: String
    var date: Date
    /// After half a day nobody is still working on it.
    func isCurrent(at now: Date = .now) -> Bool { (0..<43_200).contains(now.timeIntervalSince(date)) }
}

/// Brings jobs to the Claude or ChatGPT app and back, from every screen.
@Observable
final class AssistantDesk {
    static let shared = AssistantDesk()
    private static let key = "assistantWaiting"
    /// The job on screen, ready to copy.
    var job: AssistantJob?
    private(set) var waiting: AssistantWaiting? = UserDefaults.standard.data(forKey: AssistantDesk.key).flatMap { try? JSONDecoder().decode(AssistantWaiting.self, from: $0) }

    var current: AssistantWaiting? { waiting.flatMap { $0.isCurrent() ? $0 : nil } }

    /// Starts a job: in the app itself with an API key, otherwise in the Claude or ChatGPT app.
    /// - Parameter closing: Closes the sheet this is called from, because only one can be open.
    func start(_ job: AssistantJob, files: [AssistantFile] = [], router: Router, closing: (() -> Void)? = nil) {
        let model = AssistantModel.shared
        closing?()
        Task {
            if closing != nil { try? await Task.sleep(for: .milliseconds(600)) }
            guard model.hasKey else { self.job = job; return }
            model.reset()
            model.send(job.prompt, files: files, title: job.title)
            router.openAssistant(from: job.isTraining ? .training : .today)
        }
    }

    /// Copies the job and opens the app. The planning stays out of the address; it only travels through the clipboard.
    func hand(_ job: AssistantJob, words: String, to provider: AssistantProvider) async {
        Platform.copy(await AssistantHandoff.text(job.prompt + words.trimmed, with: job.handoff))
        // Without an answer to read, a card that waits for one would only be in the way.
        if AssistantHandoff.expectsAnswer(job.handoff) { set(AssistantWaiting(title: job.title, provider: provider.name, date: .now)) }
        await Platform.open(provider.app)
    }
    /// After signing out nothing of the account stays here. The short names of items do: they belong to Reminders and Calendar, and an
    /// older answer that is pasted later must never mean something else with "t1".
    func forget() {
        job = nil
        set(nil)
        AssistantModel.shared.reset()
    }
    func set(_ value: AssistantWaiting?) { waiting = value; UserDefaults.standard.set(value.flatMap { try? JSONEncoder().encode($0) }, forKey: Self.key) }
}

/// One job on its way out: what to add, and one button that copies it and opens the app.
struct AssistantHandoffSheet: View {
    var job: AssistantJob
    @State private var words = ""
    @State private var isBusy = false
    @State private var model = AssistantModel.shared
    @FocusState private var isTyping: Bool
    @Environment(\.dismiss) private var dismiss

    private var asks: String? { if case .words(let text) = job.needs { text } else { nil } }

    var body: some View {
        NavigationStack {
            Screen(spacing: 20) {
                HStack(spacing: 14) {
                    IconTile(icon: job.icon, tone: job.tone, size: 48)
                    VStack(alignment: .leading, spacing: 2) { Text(verbatim: job.title).font(.app(.title3).bold()).foregroundStyle(Color.ink); Text(verbatim: job.detail).font(.app(.subheadline)).foregroundStyle(Color.muted) }
                }
                if let asks { TextField(asks.trimmed, text: $words, axis: .vertical).lineLimit(2...6).focused($isTyping).padding(14).background(Color.surface, in: .rect(cornerRadius: 14)).overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Color.line)) }
                VStack(alignment: .leading, spacing: 14) {
                    step(1, "The app copies the job with what it needs from your planning, studying or training.")
                    if job.needs == .screenshots { step(2, "Paste it in \(model.provider.name) and add your screenshots.") } else if case .file = job.needs { step(2, "Paste it in \(model.provider.name) and add your photo or PDF.") } else { step(2, "Paste it in \(model.provider.name) and send it.") }
                    step(3, "Copy the answer and come back here. You see every change before it happens.")
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .card()
                Picker("App", selection: $model.provider) { ForEach(AssistantProvider.allCases) { Text(verbatim: $0.name).tag($0) } }.pickerStyle(.segmented).labelsHidden()
                Button { go() } label: { Group { if isBusy { ProgressView().tint(.white) } else { Label("Copy and open \(model.provider.name)", systemImage: "arrow.up.forward.app") } }.frame(maxWidth: .infinity) }
                    .buttonStyle(.primary).disabled(isBusy || asks != nil && words.trimmed.isEmpty)
            }
            .navigationTitle("Claude or ChatGPT")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { CloseButton { dismiss() } } }
        }
        .onAppear { isTyping = asks != nil }
    }

    private func step(_ number: Int, _ text: LocalizedStringKey) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(verbatim: "\(number)").font(.app(.subheadline).bold().monospacedDigit()).foregroundStyle(Color.brand)
            Text(text).font(.app(.subheadline)).foregroundStyle(Color.inkSoft).fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }
    private func go() {
        isBusy = true
        Task { await AssistantDesk.shared.hand(job, words: words, to: model.provider); isBusy = false; dismiss() }
    }
}

/// Shows that an answer is still expected, with the button that brings it in.
struct AssistantWaitingCard: View {
    var waiting: AssistantWaiting
    var onPaste: () -> Void = {}
    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "sparkles").font(.app(.title3)).foregroundStyle(Color.brand)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: waiting.title).font(.app(.body).weight(.semibold)).foregroundStyle(Color.ink)
                Text("Copy the answer in \(waiting.provider) and paste it here.").font(.app(.footnote)).foregroundStyle(Color.muted)
            }
            Spacer(minLength: 0)
            PasteButton(payloadType: String.self) { texts in
                guard let text = texts.first else { return }
                Task { @MainActor in await AssistantModel.shared.paste(text); onPaste() }
            }
            .labelStyle(.titleOnly).buttonBorderShape(.capsule).tint(.brandFill)
        }
        .padding(16)
        .background(Color.brandSoft, in: .rect(cornerRadius: Metrics.radius))
        .contextMenu { Button("Stop waiting", systemImage: "xmark") { AssistantDesk.shared.set(nil) } }
        .accessibilityAction(named: Text("Stop waiting")) { AssistantDesk.shared.set(nil) }
    }
}
