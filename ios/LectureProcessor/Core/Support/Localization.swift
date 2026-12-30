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

    static var saved: AppLanguage {
        if let value = UserDefaults.standard.string(forKey: storageKey), let language = AppLanguage(rawValue: value) { return language }
        return Locale.preferredLanguages.first?.hasPrefix("nl") == true ? .dutch : .english
    }

    func activate() {
        UserDefaults.standard.set(rawValue, forKey: Self.storageKey)
        // System dialogs follow this from the next launch.
        UserDefaults.standard.set([rawValue], forKey: "AppleLanguages")
        Self.activeLocale = locale
        Self.bundle = Bundle.main.path(forResource: rawValue, ofType: "lproj").flatMap(Bundle.init(path:)) ?? .main
    }

    nonisolated static func text(_ value: String.LocalizationValue) -> String {
        String(localized: value, bundle: bundle, locale: activeLocale)
    }
    /// The server answers in English. Its known messages are in Server.xcstrings; others stay as they are.
    nonisolated static func server(_ message: String) -> String { bundle.localizedString(forKey: message, value: message, table: "Server") }
    nonisolated static var current: Locale { activeLocale }
}

/// Localized text for places that need a `String`. SwiftUI literals such as
/// `Text("Save")` are localized without this.
nonisolated func loc(_ value: String.LocalizationValue) -> String { AppLanguage.text(value) }
