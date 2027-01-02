import CryptoKit
import SwiftUI

/// The language in which cards and questions are shown.
nonisolated enum CardLanguage: String, CaseIterable, Sendable {
    case dutch = "nl", english = "en"
    var short: String { rawValue.uppercased() }
    var name: String { self == .dutch ? loc("Dutch") : loc("English") }
    var other: CardLanguage { self == .dutch ? .english : .dutch }
}

/// Dutch texts for cards and questions that are in English on the account. They came with a file over the cable and are only on this device,
/// because the website has one text for a card. A text belongs to the exact English words, so the order of a pack does not matter,
/// and a card that was changed shows what it says now. Progress, answers and saved places always use the words of the account.
@Observable
final class CardTranslations {
    static let shared = CardTranslations()

    private nonisolated struct File: Codable, Sendable {
        var texts: [String: [String]] = [:]
        /// Better English for a few cards: the website makes "What is Rank the systems?" of a front that begins with a word it does not know.
        var english: [String: [String]]?
    }
    private nonisolated struct Found: Sendable { var file: File; var own: [String: [String]]; var added: Int }

    var language: CardLanguage { didSet { defaults.set(language.rawValue, forKey: "CardLanguage") } }
    private var file = File()
    /// What the user wrote. A new file does not change it.
    private var own: [String: [String]] = [:]
    @ObservationIgnored private var uid = ""
    @ObservationIgnored private var reading: Task<Void, Never>?
    @ObservationIgnored private let root: URL
    @ObservationIgnored private let defaults: UserDefaults

    init(root: URL = URL.applicationSupportDirectory.appending(path: "Translations"), defaults: UserDefaults = .standard) {
        (self.root, self.defaults) = (root, defaults)
        language = defaults.string(forKey: "CardLanguage").flatMap(CardLanguage.init) ?? .dutch
    }

    private var incoming: URL { root.appending(path: "incoming.json") }
    private func savedFile(_ account: String) -> URL { root.appending(path: "\(account.fileNameSafe).json") }
    private func ownFile(_ account: String) -> URL { root.appending(path: "\(account.fileNameSafe)-own.json") }

    // MARK: Reading

    func activate() {
        let account = AuthStore.shared.isSignedIn ? AuthStore.shared.account?.uid ?? "" : ""
        // One after the other: the app can become active while the file is still being read.
        reading = Task { [before = reading] in
            await before?.value
            if let added = await load(account), added > 0 { Toasts.shared.show(loc("Dutch texts added: \(added)")) }
        }
    }

    /// Returns how many texts came with a new file, or nil when there was nothing to read.
    @discardableResult
    func load(_ account: String) async -> Int? {
        if account != uid { (uid, file, own) = (account, File(), [:]) } else if !FileManager.default.fileExists(atPath: incoming.path) { return nil }
        guard !account.isEmpty, let found = await Self.read(incoming, savedFile(account), ownFile(account)), uid == account else { return nil }
        (file, own) = (found.file, found.own)
        return found.added
    }

    /// Thousands of texts, so not on the main thread.
    @concurrent private nonisolated static func read(_ incoming: URL, _ saved: URL, _ ownFile: URL) async -> Found? {
        var file = ToolsStorage.read(File.self, from: saved) ?? File(), added = 0
        // A file that is still being copied cannot be read yet. It stays for the next time.
        if let new = ToolsStorage.read(File.self, from: incoming) {
            file.texts.merge(new.texts) { $1 }
            file.english = (file.english ?? [:]).merging(new.english ?? [:]) { $1 }
            added = new.texts.count
            guard (try? ToolsStorage.write(file, to: saved)) != nil else { return nil }
            try? FileManager.default.removeItem(at: incoming)
        }
        return Found(file: file, own: ToolsStorage.read(File.self, from: ownFile)?.texts ?? [:], added: added)
    }

    // MARK: Texts

    nonisolated static func key(_ source: [String]) -> String {
        let text = source.map(\.trimmed).joined(separator: "\u{1F}")
        if let known = keys.object(forKey: text as NSString) { return known as String }
        let digits = Array("0123456789abcdef"), key = String(SHA256.hash(data: Data(text.utf8)).prefix(8).flatMap { [digits[Int($0 >> 4)], digits[Int($0 & 15)]] })
        keys.setObject(key as NSString, forKey: text as NSString)
        return key
    }
    /// A screen asks for the same cards at every redraw.
    private nonisolated(unsafe) static let keys: NSCache<NSString, NSString> = { let cache = NSCache<NSString, NSString>(); cache.countLimit = 6000; return cache }()
    /// The Dutch for a card (front, back) or a question (question, options, explanation).
    func dutch(_ source: [String]) -> [String]? {
        guard !file.texts.isEmpty || !own.isEmpty else { return nil }
        let key = Self.key(source)
        return (own[key] ?? file.texts[key]).flatMap { $0.count == source.count ? $0 : nil }
    }
    private func text(_ source: [String], _ language: CardLanguage?) -> [String]? {
        if language ?? self.language == .dutch { return dutch(source) }
        guard let english = file.english, !english.isEmpty else { return nil }
        return english[Self.key(source)].flatMap { $0.count == source.count ? $0 : nil }
    }
    func keep(_ dutch: [String], for source: [String]) throws {
        guard !uid.isEmpty else { return }
        var next = own
        next[Self.key(source)] = dutch.map(\.trimmed)
        try ToolsStorage.write(File(texts: next), to: ownFile(uid))
        own = next
    }

    func has(_ pack: LibraryPackDetail) -> Bool { pack.cards.contains { dutch($0.source) != nil } || pack.questions.contains { dutch($0.source) != nil } }
    func has(_ packs: [SessionPack]) -> Bool { packs.contains { $0.cards.contains { dutch($0.source) != nil } || $0.questions.contains { dutch($0.source) != nil } } }

    func shown(_ card: LibraryCard, in language: CardLanguage? = nil) -> LibraryCard {
        guard let text = text(card.source, language) else { return card }
        var card = card
        (card.front, card.back) = (text[0], text[1])
        return card
    }
    func shown(_ question: LibraryQuestion, in language: CardLanguage? = nil) -> LibraryQuestion {
        guard let text = text(question.source, language), let answer = question.options.firstIndex(of: question.answer) else { return question }
        var question = question
        (question.question, question.options, question.explanation) = (text[0], Array(text[1..<text.count - 1]), text[text.count - 1])
        question.answer = question.options[answer]
        return question
    }
    func shown(_ card: SessionCard, in language: CardLanguage? = nil) -> SessionCard {
        guard let text = text(card.source, language) else { return card }
        var card = card
        (card.front, card.back) = (text[0], text[1])
        return card
    }
    func shown(_ question: SessionQuestion, in language: CardLanguage? = nil) -> SessionQuestion {
        guard let text = text(question.source, language), let answer = question.options.firstIndex(of: question.answer) else { return question }
        var question = question
        question.accountOptions = question.options
        (question.text, question.options, question.explanation) = (text[0], Array(text[1..<text.count - 1]), text[text.count - 1])
        question.answer = question.options[answer]
        return question
    }
}

nonisolated extension LibraryCard { var source: [String] { [front, back] } }
nonisolated extension LibraryQuestion { var source: [String] { [question] + options + [explanation] } }
nonisolated extension SessionCard { var source: [String] { [front, back] } }
nonisolated extension SessionQuestion {
    var source: [String] { [text] + options + [explanation] }
    /// An option of the account in the words on screen, and the other way around.
    func onScreen(_ option: String) -> String { accountOptions?.firstIndex(of: option).map { options[$0] } ?? option }
    func onAccount(_ option: String) -> String { accountOptions.flatMap { all in options.firstIndex(of: option).map { all[$0] } } ?? option }
}

/// Dutch or English cards, with one tap.
struct CardLanguageSwitch: View {
    var changed: () -> Void = {}
    private var translations: CardTranslations { .shared }
    var body: some View {
        Button {
            withAnimation(.snappy(duration: 0.2)) { translations.language = translations.language.other }
            changed()
        } label: {
            HStack(spacing: 0) {
                ForEach(CardLanguage.allCases, id: \.self) { language in
                    let isOn = language == translations.language
                    Text(verbatim: language.short).font(.app(.caption).weight(.bold)).foregroundStyle(isOn ? .white : Color.inkSoft)
                        .frame(width: 32, height: 26)
                        .background(isOn ? Color.brandFill : .clear, in: .capsule)
                }
            }
            .padding(2)
            .background(Color.surfaceSoft, in: .capsule)
            .frame(minHeight: 44)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
        .sensoryFeedback(.selection, trigger: translations.language)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Language of the cards")
        .accessibilityValue(Text(verbatim: translations.language.name))
        .accessibilityAddTraits(.isButton)
    }
}

/// A card or question whose Dutch text is being changed.
struct CardTranslationDraft: Identifiable {
    let id = UUID()
    var source: [String]
    var texts: [String]
    private let first: [String]
    /// The place of the right option.
    var answer: Int?

    @MainActor init(_ card: LibraryCard) { (source, texts) = (card.source, CardTranslations.shared.shown(card, in: .dutch).source); first = texts }
    @MainActor init(_ question: LibraryQuestion) {
        (source, texts, answer) = (question.source, CardTranslations.shared.shown(question, in: .dutch).source, question.options.firstIndex(of: question.answer))
        first = texts
    }
    var isQuestion: Bool { source.count > 2 }
    var isChanged: Bool { texts != first }
    /// Why a text cannot stay like this. Everything but the explanation is needed, and two options may not be the same.
    func problem(_ index: Int) -> String? {
        let text = texts[index].trimmed.lowercased(), isLast = index == texts.count - 1
        if text.isEmpty { return isQuestion && isLast ? nil : loc("This text is needed.") }
        return isQuestion && !isLast && index > 1 && texts[1..<index].contains { $0.trimmed.lowercased() == text } ? loc("This option is there already.") : nil
    }
    var isComplete: Bool { texts.indices.allSatisfy { problem($0) == nil } }
}

/// Changes the Dutch text of one card or question, with the English under each part. The English stays as it is.
struct CardTranslationEditor: View {
    @State var draft: CardTranslationDraft
    @State private var error: APIError?
    @State private var confirmsDiscard = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                ForEach(draft.texts.indices, id: \.self) { index in
                    Section { TextField("Text", text: $draft.texts[index], axis: .vertical).lineLimit(1...14) } header: { Text(label(index)) } footer: {
                        VStack(alignment: .leading, spacing: 4) {
                            if let problem = draft.problem(index) { Text(verbatim: problem).foregroundStyle(Tone.danger.ink) }
                            Text(Markdown.card(draft.source[index]))
                        }
                    }
                }
                .listRowBackground(Color.row)
            }
            .appBackground()
            .navigationTitle("Dutch text")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CloseButton { if draft.isChanged { confirmsDiscard = true } else { dismiss() } } }
                ToolbarItem(placement: .confirmationAction) { ConfirmButton(action: save).disabled(!draft.isComplete) }
            }
            .errorAlert($error)
            .alert("Discard your changes?", isPresented: $confirmsDiscard) { Button("Discard changes", role: .destructive) { dismiss() }; Button("Cancel", role: .cancel) {} }
        }
        .interactiveDismissDisabled(draft.isChanged)
    }
    private func label(_ index: Int) -> LocalizedStringKey {
        guard draft.isQuestion else { return index == 0 ? "Front" : "Back" }
        if index == 0 { return "Question" }
        if index == draft.texts.count - 1 { return "Explanation" }
        return index - 1 == draft.answer ? "Correct answer" : "Option \(["A", "B", "C", "D", "E", "F"][min(index - 1, 5)])"
    }
    private func save() {
        do { try CardTranslations.shared.keep(draft.texts, for: draft.source); dismiss() } catch { self.error = .from(error) }
    }
}
