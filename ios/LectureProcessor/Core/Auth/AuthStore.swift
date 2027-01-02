import Foundation
import Observation

/// Firebase sign-in over its REST API, with the same accounts as the website.
@Observable
final class AuthStore {
    struct Account: Codable, Equatable {
        var uid: String
        var email: String
        var refreshToken: String
    }
    enum State: Equatable { case signedOut, unverified(Account), signedIn(Account) }

    static let shared = AuthStore()

    /// Where the sign-in is kept: the Keychain, or something else in a test.
    struct Keeper {
        var look: () -> Keychain.Found = { Keychain.look("account") }
        var write: (Data?) -> Void = { Keychain.write($0, for: "account") }
    }

    private(set) var state: State = .signedOut
    /// The iPhone was not unlocked since it started, so nobody knows yet whether somebody is signed in.
    private(set) var isLocked = false
    private var idToken = ""
    private var expiresAt = Date.distantPast
    private var refreshTask: Task<String, Error>?
    @ObservationIgnored private let keeper: Keeper
    @ObservationIgnored private let client: APIClient
    @ObservationIgnored private let network: URLSession

    var account: Account? {
        switch state {
        case .signedOut: nil
        case .unverified(let account), .signedIn(let account): account
        }
    }
    var isSignedIn: Bool { if case .signedIn = state { true } else { false } }

    init(keeper: Keeper = Keeper(), client: APIClient = .shared, network: URLSession = .shared) {
        (self.keeper, self.client, self.network) = (keeper, client, network)
        read()
        client.tokenProvider = { [unowned self] force in try await self.token(forceRefresh: force) }
        client.accountID = { [unowned self] in self.account?.uid }
        guard isLocked else { return }
        // iOS started the app for something in the background, before the first unlock.
        for name in [Platform.willEnterForeground, Platform.didBecomeActive] {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in MainActor.assumeIsolated { self?.readAgain() } }
        }
    }
    private func read() {
        let found = keeper.look()
        isLocked = found == .locked
        if case .value(let data) = found, let account = try? JSONDecoder().decode(Account.self, from: data) { state = .signedIn(account) }
    }
    func readAgain() { if isLocked, state == .signedOut { read() } }

    // MARK: Tokens

    func token(forceRefresh: Bool = false) async throws -> String? {
        guard let account else { return nil }
        if !forceRefresh, !idToken.isEmpty, expiresAt.timeIntervalSinceNow > 60 { return idToken }
        if let refreshTask { return try await refreshTask.value }
        let task = Task { try await refresh(account) }
        refreshTask = task
        defer { refreshTask = nil }
        return try await task.value
    }

    private func refresh(_ account: Account) async throws -> String {
        do {
            let answer = try await call(AppConfig.secureTokenURL.appending(path: "v1/token"),
                                        ["grant_type": "refresh_token", "refresh_token": .string(account.refreshToken)])
            guard self.account?.refreshToken == account.refreshToken else { return try newer(than: account) }
            idToken = answer.id_token.string
            expiresAt = Date.now.addingTimeInterval(max(60, answer.expires_in.double))
            if let next = answer.refresh_token.stringOrNil, next != account.refreshToken {
                var updated = account
                updated.refreshToken = next
                store(updated)
                if case .signedIn = state { state = .signedIn(updated) } else { state = .unverified(updated) }
            }
            return idToken
        } catch let error as APIError where ["TOKEN_EXPIRED", "USER_DISABLED", "USER_NOT_FOUND", "INVALID_REFRESH_TOKEN"].contains(error.code) {
            guard self.account?.refreshToken == account.refreshToken else { return try newer(than: account) }
            signOut()
            throw APIError(status: 401, message: loc("Your session has ended. Please sign in again."))
        }
    }
    /// An answer about a sign-in that was replaced meanwhile. After confirming the password there is a newer token; for somebody else there is none.
    private func newer(than account: Account) throws -> String {
        guard self.account?.uid == account.uid, !idToken.isEmpty else { throw CancellationError() }
        return idToken
    }

    // MARK: Signing in

    func signIn(email: String, password: String) async throws {
        try await finish(identity("signInWithPassword", ["email": .string(email), "password": .string(password), "returnSecureToken": true]))
    }

    func signUp(email: String, password: String) async throws {
        let check = try await client.json("POST", "/api/verify-email", body: ["email": .string(email)])
        guard check.allowed.bool else {
            throw APIError(message: check.message.stringOrNil ?? loc("Please use your university email or a major email provider."))
        }
        try await finish(identity("signUp", ["email": .string(email), "password": .string(password), "returnSecureToken": true]))
        if case .unverified = state { try? await sendVerification() }
    }

    func signInWithGoogle() async throws { try await signInWithGoogle(token: GoogleSignIn.idToken()) }
    /// Confirms that it is still the same person, for exporting or deleting the account. Another Google account is refused here,
    /// because signing in with it would switch the app to that account, or even make a new one.
    func reauthenticateWithGoogle() async throws {
        guard let email = account?.email else { return }
        let token = try await GoogleSignIn.idToken(for: email)
        guard GoogleSignIn.email(in: token)?.lowercased() == email.lowercased() else { throw APIError(message: loc("That is another Google account. Choose \(email).")) }
        try await signInWithGoogle(token: token)
    }
    private func signInWithGoogle(token: String) async throws {
        try await finish(identity("signInWithIdp", ["postBody": .string("id_token=\(token)&providerId=google.com"),
                                                    "requestUri": "http://localhost", "returnIdpCredential": true, "returnSecureToken": true]))
    }

    /// Confirms the password again, for exporting or deleting the account.
    func reauthenticate(password: String) async throws {
        guard let email = account?.email else { return }
        try await signIn(email: email, password: password)
    }

    func sendPasswordReset(email: String) async throws {
        _ = try await identity("sendOobCode", ["requestType": "PASSWORD_RESET", "email": .string(email)])
    }

    func sendVerification() async throws {
        guard let token = try await token() else { return }
        _ = try await identity("sendOobCode", ["requestType": "VERIFY_EMAIL", "idToken": .string(token)])
    }

    /// Call after the user opened the link in the verification email.
    func checkVerification() async throws -> Bool {
        guard case .unverified(let account) = state, let token = try await token(forceRefresh: true) else { return isSignedIn }
        let users = try await identity("lookup", ["idToken": .string(token)])
        guard users.users[0].emailVerified.bool else { return false }
        _ = try await self.token(forceRefresh: true)
        state = .signedIn(self.account ?? account)
        store(self.account)
        return true
    }

    func signOut() {
        state = .signedOut
        idToken = ""
        expiresAt = .distantPast
        store(nil)
        HTTPCookieStorage.shared.cookies(for: AppConfig.baseURL)?.forEach(HTTPCookieStorage.shared.deleteCookie)
    }

    private func finish(_ answer: JSONValue) async throws {
        let account = Account(uid: answer.localId.string, email: answer.email.string, refreshToken: answer.refreshToken.string)
        guard !account.uid.isEmpty, !account.refreshToken.isEmpty else { throw APIError(message: loc("Could not sign in. Please try again.")) }
        let token = answer.idToken.string, end = Date.now.addingTimeInterval(max(60, answer.expiresIn.double))
        let users = try await identity("lookup", ["idToken": .string(token)])
        // Together with the account, so an older refresh cannot come in between.
        (idToken, expiresAt) = (token, end)
        if users.users[0].emailVerified.bool {
            store(account)
            state = .signedIn(account)
        } else {
            state = .unverified(account)
        }
    }

    private func store(_ account: Account?) { keeper.write(account.flatMap { try? JSONEncoder().encode($0) }) }

    // MARK: Firebase requests

    private func identity(_ action: String, _ body: JSONValue) async throws -> JSONValue {
        try await call(AppConfig.identityURL.appending(path: "v1/accounts:\(action)"), body)
    }

    private func call(_ url: URL, _ body: JSONValue) async throws -> JSONValue {
        var request = URLRequest(url: url.appending(queryItems: [URLQueryItem(name: "key", value: AppConfig.firebaseAPIKey)]))
        request.httpMethod = "POST"
        request.timeoutInterval = 30
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)
        do {
            let (data, response) = try await network.data(for: request)
            let payload = JSONValue(json: data) ?? .null
            guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw Self.error(payload.error.message.string) }
            return payload
        } catch { throw APIError.from(error) }
    }

    private static func error(_ raw: String) -> APIError {
        let code = raw.split(separator: " ").first.map(String.init) ?? ""
        let message = switch code {
        case "INVALID_LOGIN_CREDENTIALS", "INVALID_PASSWORD", "EMAIL_NOT_FOUND": loc("The email address or password is incorrect.")
        case "EMAIL_EXISTS": loc("An account with this email address already exists.")
        case "WEAK_PASSWORD": loc("Use at least 6 characters for your password.")
        case "INVALID_EMAIL", "MISSING_EMAIL": loc("Enter a valid email address.")
        case "USER_DISABLED": loc("This account has been disabled.")
        case "TOO_MANY_ATTEMPTS_TRY_LATER": loc("Too many attempts. Please wait a few minutes.")
        default: loc("Could not sign in. Please try again.")
        }
        return APIError(code: code, message: message)
    }
}
