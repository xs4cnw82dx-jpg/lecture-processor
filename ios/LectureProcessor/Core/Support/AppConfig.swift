import Foundation

/// Where the app talks to. The Firebase web key is public by design: it only
/// identifies the project, and every request still needs a signed-in user.
enum AppConfig {
    nonisolated static let productionURL = URL(string: "https://lectureprocessor.com")!
    static let firebaseAPIKey = "AIzaSyBAAeEUCPNvP5qnqpP3M6HnFZ6vaaijUvM"

    nonisolated static let baseURL: URL = {
        #if DEBUG
        // Test builds can point at ios/Tools/preview_server.py.
        if let value = UserDefaults.standard.string(forKey: "LPBaseURL"), let url = URL(string: value) { return url }
        #endif
        return productionURL
    }()

    nonisolated static var usesPreviewServer: Bool { baseURL != productionURL }

    static var identityURL: URL {
        usesPreviewServer ? baseURL.appending(path: "identitytoolkit.googleapis.com") : URL(string: "https://identitytoolkit.googleapis.com")!
    }

    static var secureTokenURL: URL {
        usesPreviewServer ? baseURL.appending(path: "securetoken.googleapis.com") : URL(string: "https://securetoken.googleapis.com")!
    }

    static var googleClientID: String? {
        let value = (Bundle.main.object(forInfoDictionaryKey: "GoogleIOSClientID") as? String ?? "").trimmingCharacters(in: .whitespaces)
        return value.hasSuffix(".apps.googleusercontent.com") ? value : nil
    }

    static func webURL(_ path: String) -> URL {
        URL(string: path, relativeTo: baseURL)?.absoluteURL ?? baseURL
    }
}
