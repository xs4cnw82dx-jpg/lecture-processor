import SwiftUI

/// Flashcards and practice questions, each with an amount.
struct CreateStudyToolsEditor: View {
    @Binding var tools: CreateStudyTools
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            tool("Flashcards", isOn: $tools.flashcards, amount: $tools.flashcardAmount, options: CreateStudyTools.flashcardAmounts)
            Divider()
            tool("Practice questions", isOn: $tools.questions, amount: $tools.questionAmount, options: CreateStudyTools.questionAmounts)
            if tools.features == "none" { Text("Only notes are made.").font(.app(.footnote)).foregroundStyle(Color.muted) }
        }
        .animation(.snappy, value: tools)
    }

    private func tool(_ title: LocalizedStringKey, isOn: Binding<Bool>, amount: Binding<String>, options: [String]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Toggle(title, isOn: isOn).font(.app(.subheadline).weight(.semibold)).tint(.brandFill).frame(minHeight: 44)
            if isOn.wrappedValue {
                Picker(title, selection: amount) {
                    ForEach(options, id: \.self) { value in if value == "auto" { Text("Auto").tag(value) } else { Text(verbatim: value).tag(value) } }
                }
                .pickerStyle(.segmented).labelsHidden()
            }
        }
    }
}

struct CreateExtrasEditor: View {
    @Binding var extras: Set<CreateInterviewExtra>
    var overnight = false
    @Environment(AppSession.self) private var session

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(CreateInterviewExtra.allCases) { extra in
                if extra != CreateInterviewExtra.allCases.first { Divider() }
                Toggle(isOn: Binding(get: { extras.contains(extra) }, set: { if $0 { extras.insert(extra) } else { extras.remove(extra) } })) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(extra.title).font(.app(.subheadline).weight(.semibold))
                        Text(extra.detail).font(.app(.caption)).foregroundStyle(Color.muted)
                    }
                }
                .tint(.brandFill)
                .frame(minHeight: 44)
            }
            if let price = session.cost(of: ["interview_extra"], overnight: overnight), price > 0 {
                Text("\(price) credits for each option").font(.app(.footnote)).foregroundStyle(Color.muted)
            }
        }
    }
}

struct CreateLanguageEditor: View {
    @Binding var language: CreateLanguage?
    /// The single forms save the choice as the account's preference, as the website does.
    var remembers = false
    @Environment(AppSession.self) private var session

    private var current: CreateLanguage { language ?? CreateLanguage(key: session.outputLanguage, custom: session.outputLanguageCustom) }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Output language").font(.app(.subheadline).weight(.semibold))
                Spacer()
                Picker("Output language", selection: Binding(get: { current.key }, set: { language = CreateLanguage(key: $0, custom: $0 == "other" ? session.outputLanguageCustom : "") })) {
                    ForEach(OutputLanguage.options, id: \.key) { option in
                        if option.key == "other" { Text("Other").tag(option.key) } else { Text(verbatim: option.name).tag(option.key) }
                    }
                }
                .labelsHidden()
            }
            .frame(minHeight: 44)
            if current.key == "other" {
                TextField("For example: Italian", text: Binding(get: { current.custom }, set: { language = CreateLanguage(key: "other", custom: String($0.prefix(40))) }))
                    .textInputAutocapitalization(.words)
                    .padding(12)
                    .background(Color.surfaceSoft, in: .rect(cornerRadius: Metrics.smallRadius))
                    .accessibilityLabel("Custom output language")
            }
        }
        .task(id: language) {
            guard remembers, let language, language.isComplete,
                  language.key != session.outputLanguage || (language.key == "other" && language.custom.trimmed != session.outputLanguageCustom) else { return }
            try? await Task.sleep(for: .milliseconds(700))
            guard !Task.isCancelled else { return }
            try? await session.save(["output_language": .string(language.key), "output_language_custom": .string(language.custom.trimmed)])
        }
    }
}

/// A titled group of a form.
struct CreateSection<Content: View>: View {
    var title: LocalizedStringKey
    var icon: String?
    var hint: LocalizedStringKey?
    @ViewBuilder var content: () -> Content
    init(_ title: LocalizedStringKey, icon: String? = nil, hint: LocalizedStringKey? = nil, @ViewBuilder content: @escaping () -> Content) {
        self.title = title; self.icon = icon; self.hint = hint; self.content = content
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.app(.headline)).foregroundStyle(Color.ink).accessibilityAddTraits(.isHeader)
                if let hint { Text(hint).font(.app(.footnote)).foregroundStyle(Color.muted) }
            }
            content()
        }
        .card()
    }
}

/// What the action costs for this account, for the unified and the older credits.
struct CreateCostLine: View {
    var actions: [String]
    var overnight = false
    @Environment(AppSession.self) private var session

    var body: some View {
        if session.loaded, session.usesUnifiedCredits, session.cost(of: actions, overnight: overnight) != nil {
            CreditCostView(actions: actions, overnight: overnight)
        } else if session.loaded, !session.usesUnifiedCredits {
            Text(verbatim: CreateCredits.legacyCost(actions, session: session)).font(.app(.footnote)).foregroundStyle(Color.muted)
        } else if session.loadError != nil || session.loaded {
            HStack {
                Text("Your credits could not be loaded.").font(.app(.footnote)).foregroundStyle(Color.muted)
                Spacer()
                AsyncButton("Try again") { await session.refresh() }.font(.app(.footnote).weight(.semibold))
            }
        } else {
            Label { Text("Checking your credits…") } icon: { ProgressView().controlSize(.small) }.font(.app(.footnote)).foregroundStyle(Color.muted)
        }
    }
}

enum CreateCredits {
    /// Older accounts pay one credit of a category for each item, instead of a price.
    private static func legacyUnits(_ actions: [String]) -> [CreditCategory: Int] {
        actions.reduce(into: [:]) { result, action in
            let category: CreditCategory = switch action {
            case "lecture_notes", "text_combine": .lecture
            case "slides_extraction", "interview_extra": .slides
            default: .interview
            }
            result[category, default: 0] += 1
        }
    }

    static func legacyCost(_ actions: [String], session: AppSession) -> String {
        let parts = legacyUnits(actions).sorted { $0.key.rawValue < $1.key.rawValue }.compactMap { category, count -> String? in
            if session.unlimited.contains(category) { return nil }
            let left = session.creditsByCategory[category] ?? 0
            return switch category {
            case .lecture: loc("\(count) lecture credits (you have \(left))")
            case .slides: loc("\(count) text extraction credits (you have \(left))")
            case .interview: loc("\(count) interview credits (you have \(left))")
            }
        }
        return parts.isEmpty ? loc("Included in your account") : loc("Uses \(parts.joined(separator: " + "))")
    }

    /// The price has to be known and affordable before anything is sent.
    static func allow(_ actions: [String], overnight: Bool, session: AppSession) -> Bool {
        guard session.loaded else { return false }
        if session.usesUnifiedCredits { return session.cost(of: actions, overnight: overnight) != nil && session.canAfford(actions, overnight: overnight) }
        return legacyUnits(actions).allSatisfy { session.unlimited.contains($0.key) || (session.creditsByCategory[$0.key] ?? 0) >= $0.value }
    }
}

/// The price and the main button of a form, always in reach of the thumb.
struct CreateStartBar: View {
    var label: String
    var actions: [String]
    var overnight = false
    var missing: String?
    var upload: CreateUpload?
    var blockedUntil: Date?
    var start: () -> Void
    var cancel: () -> Void
    @Environment(AppSession.self) private var session

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let upload {
                HStack {
                    Text(verbatim: upload.status).font(.app(.subheadline).weight(.medium)).monospacedDigit().foregroundStyle(Color.ink)
                    Spacer()
                    if !upload.isSent { Button("Cancel", action: cancel).font(.app(.subheadline).weight(.semibold)).frame(minHeight: 44) }
                }
                if upload.activity == nil, upload.progress > 0, !upload.isSent { ProgressView(value: upload.progress) } else { ProgressView().progressViewStyle(.linear) }
            } else {
                CreateCostLine(actions: actions, overnight: overnight)
                if let blockedUntil, blockedUntil > .now {
                    TimelineView(.periodic(from: .now, by: 1)) { context in startButton(wait: Int(blockedUntil.timeIntervalSince(context.date).rounded(.up))) }
                } else { startButton(wait: 0) }
            }
        }
        .modifier(CreateStartPlace())
        .animation(.snappy, value: upload == nil)
    }

    private func startButton(wait: Int) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if let missing, wait <= 0 { Text(verbatim: missing).font(.app(.footnote)).foregroundStyle(Color.muted).frame(maxWidth: .infinity, alignment: .leading) }
            Button(action: start) { if wait > 0 { Text("Try again in \(Format.duration(Double(wait)))") } else { Text(verbatim: label) } }
                .buttonStyle(.primary)
                .disabled(wait > 0 || missing != nil || !CreateCredits.allow(actions, overnight: overnight, session: session))
        }
    }
}

/// A bar at the bottom of a phone, and a card in the second column of a window.
private struct CreateStartPlace: ViewModifier {
    func body(content: Content) -> some View {
        #if os(iOS)
        content
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, 8)
            .frame(maxWidth: Metrics.readableWidth)
            .frame(maxWidth: .infinity)
            .background(.bar)
            .overlay(alignment: .top) { Divider() }
        #else
        content.frame(maxWidth: .infinity, alignment: .leading).card()
        #endif
    }
}

/// Runs work again and again while the screen is visible and the app is open.
struct CreatePolling: ViewModifier {
    var seconds: Double
    var active: Bool
    var work: () async -> Void
    @Environment(\.scenePhase) private var phase
    func body(content: Content) -> some View {
        content.task(id: phase == .active && active) {
            guard phase == .active, active else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(seconds))
                if !Task.isCancelled { await work() }
            }
        }
    }
}
