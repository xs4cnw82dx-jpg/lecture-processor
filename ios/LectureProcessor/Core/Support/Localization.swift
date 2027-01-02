import Foundation

/// The interface language is an account preference on the website, so the app
/// follows it instead of only the language of the phone.
enum AppLanguage: String, CaseIterable, Identifiable {
    case english = "en", dutch = "nl"
    var id: String { rawValue }
    var name: String { self == .english ? "English" : "Nederlands" }
    var locale: Locale { Locale(identifier: self == .english ? "en_GB" : "nl_NL") }

    nonisolated(unsafe) private static var bundle: Bundle = .main
    nonisolated(unsafe) private static var activeLocale: Locale = .current
    static let storageKey = "interfaceLanguage"
    /// The language the app was started in. macOS makes the menus and the titles of windows once, in that language.
    private(set) static var atStart: AppLanguage?

    static var saved: AppLanguage {
        if let value = UserDefaults.standard.string(forKey: storageKey), let language = AppLanguage(rawValue: value) { return language }
        return Locale.preferredLanguages.first?.hasPrefix("nl") == true ? .dutch : .english
    }

    func activate() {
        if Self.atStart == nil { Self.atStart = self }
        UserDefaults.standard.set(rawValue, forKey: Self.storageKey)
        // System dialogs follow this from the next launch.
        UserDefaults.standard.set([rawValue], forKey: "AppleLanguages")
        Self.activeLocale = locale
        Self.bundle = Bundle.main.path(forResource: rawValue, ofType: "lproj").flatMap(Bundle.init(path:)) ?? .main
    }

    nonisolated static func text(_ value: String.LocalizationValue) -> String {
        String(localized: value, bundle: bundle, locale: activeLocale)
    }
    /// The server answers in English. Its known messages are in Server.xcstrings; others stay as they are. A number is `#` there.
    nonisolated static func server(_ message: String) -> String {
        func known(_ key: String) -> String? { let text = bundle.localizedString(forKey: key, value: "\u{0}", table: "Server"); return text == "\u{0}" ? nil : text }
        if let text = known(message) { return text }
        let numbers = message.matches(of: /\d+/).map { String($0.output) }
        guard !numbers.isEmpty, let text = known(message.replacing(/\d+/, with: "#")) else { return message }
        let parts = text.components(separatedBy: "#")
        guard parts.count == numbers.count + 1 else { return message }
        return zip(parts, numbers + [""]).map { $0 + $1 }.joined()
    }
    nonisolated static var current: Locale { activeLocale }
}

/// Localized text for places that need a `String`. SwiftUI literals such as
/// `Text("Save")` are localized without this.
nonisolated func loc(_ value: String.LocalizationValue) -> String { AppLanguage.text(value) }
