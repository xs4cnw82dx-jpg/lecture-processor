import Foundation
import Observation
import SwiftUI

/// The three credit categories that an account can have for free.
nonisolated enum CreditCategory: String, Sendable { case lecture, slides, interview }

struct ActionCost: Hashable {
    var category: CreditCategory
    var instant: Int
    var overnight: Int?
}

/// The signed-in account: credits, preferences and permissions from /api/auth/user.
@Observable
final class AppSession {
    static let shared = AppSession()

    private(set) var loaded = false
    private(set) var loadError: APIError?
    private(set) var email = ""
    private(set) var isAdmin = false
    private(set) var hasCreatedStudyPack = false
    private(set) var totalProcessed = 0
    /// Balance under the unified scheme, or the sum of the older categories.
    private(set) var credits = 0
    private(set) var creditsByCategory: [CreditCategory: Int] = [:]
    private(set) var usesUnifiedCredits = true
    private(set) var unlimited: Set<CreditCategory> = []
    private(set) var costs: [String: ActionCost] = [:]
    private(set) var outputLanguage = "english"
    private(set) var outputLanguageCustom = ""
    private(set) var onboardingCompleted = true
    private(set) var favoriteTools: [String] = []
    private(set) var language = AppLanguage.saved
    private(set) var theme = UserDefaults.standard.string(forKey: "theme") ?? "system"

    var colorScheme: ColorScheme? { theme == "dark" ? .dark : theme == "light" ? .light : nil }

    /// The last profile, so the app still knows the account without a connection.
    private static let cacheKey = "profileCache"

    /// Reads the last profile. Called before the first screen, because the tabs depend on it.
    func restore() {
        guard !loaded, let data = UserDefaults.standard.data(forKey: Self.cacheKey), let saved = try? JSONDecoder().decode(JSONValue.self, from: data), saved.uid.string == AuthStore.shared.account?.uid else { return }
        apply(saved)
        loaded = true
    }

    func refresh() async {
        restore()
        do {
            let user = try await APIClient.shared.json("GET", "/api/auth/user")
            guard user.uid.string == AuthStore.shared.account?.uid else { return }
            apply(user)
            UserDefaults.standard.set(try? JSONEncoder().encode(user), forKey: Self.cacheKey)
            loadError = nil
            loaded = true
        } catch {
            let error = APIError.from(error)
            if error.code != "cancelled" { loadError = error }
        }
    }

    func reset() {
        UserDefaults.standard.removeObject(forKey: Self.cacheKey)
        loaded = false
        loadError = nil
        email = ""
        isAdmin = false
        credits = 0
        creditsByCategory = [:]
        unlimited = []
        favoriteTools = []
    }

    /// Saves preferences on the account. Keys are those of PUT /api/user-preferences.
    func save(_ changes: JSONValue) async throws {
        let answer = try await APIClient.shared.json("PUT", "/api/user-preferences", body: changes)
        apply(preferences: answer.preferences)
    }

    /// The website has a light and a dark theme; "system" exists only in the app and stays on this device.
    func setTheme(_ value: String) async throws {
        theme = value
        UserDefaults.standard.set(value, forKey: "theme")
        if value != "system" { try await save(["theme": .string(value)]) }
    }

    func setLanguage(_ value: AppLanguage) async throws {
        value.activate()
        language = value
        try await save(["interface_language": .string(value.rawValue)])
    }

    private func apply(_ user: JSONValue) {
        email = user.email.string
        isAdmin = user.is_admin.bool
        hasCreatedStudyPack = user.has_created_study_pack.bool
        totalProcessed = user.total_processed.int
        unlimited = Set([CreditCategory.lecture, .slides, .interview].filter { user.unlimited_credits[$0.rawValue].bool })
        usesUnifiedCredits = user.credits_version.int == 2
        if usesUnifiedCredits {
            credits = user.credits.int
            creditsByCategory = [:]
        } else {
            let value = user.credits
            creditsByCategory = [
                .lecture: value.lecture_standard.int + value.lecture_extended.int,
                .slides: value.slides.int,
                .interview: value.interview_short.int + value.interview_medium.int + value.interview_long.int,
            ]
            credits = creditsByCategory.values.reduce(0, +)
        }
        costs = user.credit_costs.object.compactMapValues { cost in
            CreditCategory(rawValue: cost.category.string).map { ActionCost(category: $0, instant: cost.instant.int, overnight: cost.overnight.intOrNil) }
        }
        apply(preferences: user.preferences)
    }

    private func apply(preferences value: JSONValue) {
        guard !value.isNull else { return }
        outputLanguage = value.output_language.stringOrNil ?? "english"
        outputLanguageCustom = value.output_language_custom.string
        onboardingCompleted = value.onboarding_completed.bool
        favoriteTools = value.favorite_tools.strings
        if let next = AppLanguage(rawValue: value.interface_language.string), next != language {
            next.activate()
            language = next
        }
    }

    // MARK: Credits

    /// Total cost of the actions, or nil when it is unknown. Categories with free use cost nothing.
    func cost(of actions: [String], overnight: Bool = false) -> Int? {
        var total = 0
        for action in actions {
            guard let cost = costs[action], let price = overnight ? cost.overnight : cost.instant else { return nil }
            if !unlimited.contains(cost.category) { total += price }
        }
        return total
    }

    /// False only when the balance is certainly too low. The server decides in every other case.
    func canAfford(_ actions: [String], overnight: Bool = false) -> Bool {
        guard loaded, usesUnifiedCredits, let cost = cost(of: actions, overnight: overnight) else { return true }
        return cost <= credits
    }
}

/// Languages the server can write notes in. `other` takes a free text name.
nonisolated enum OutputLanguage {
    static let options: [(key: String, name: String)] = [
        ("dutch", "Nederlands"), ("english", "English"), ("spanish", "Español"), ("french", "Français"),
        ("german", "Deutsch"), ("chinese", "中文"), ("other", "Other"),
    ]
}
