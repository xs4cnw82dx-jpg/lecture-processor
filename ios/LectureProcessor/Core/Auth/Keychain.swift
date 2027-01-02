import Foundation
import Security

/// Small values that must stay private, such as the sign-in token.
nonisolated enum Keychain {
    /// On a Mac all apps share one keychain, so a test build needs a name of its own. Otherwise it asks for the item of the real app.
    private static let service = Platform.isMac ? (Bundle.main.bundleIdentifier ?? "com.lectureprocessor.mac") + ".auth" : "com.lectureprocessor.auth"
    private static func query(_ key: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: key]
    }

    /// `locked` is not the same as nothing: after a restart an iPhone keeps these values closed until it is unlocked once.
    enum Found: Equatable { case value(Data), nothing, locked }
    static func look(_ key: String) -> Found {
        var result: AnyObject?
        let status = SecItemCopyMatching(query(key).merging([kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]) { $1 } as CFDictionary, &result)
        return found(status, result as? Data)
    }
    static func found(_ status: OSStatus, _ data: Data?) -> Found { status == errSecInteractionNotAllowed ? .locked : status == errSecSuccess ? data.map(Found.value) ?? .nothing : .nothing }
    static func read(_ key: String) -> Data? { if case .value(let data) = look(key) { data } else { nil } }

    static func write(_ data: Data?, for key: String) {
        SecItemDelete(query(key) as CFDictionary)
        guard let data else { return }
        SecItemAdd(query(key).merging([kSecValueData as String: data,
                                       kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]) { $1 } as CFDictionary, nil)
    }
}
