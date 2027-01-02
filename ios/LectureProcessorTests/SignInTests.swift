import Foundation
import Testing
@testable import LectureProcessor

/// Answers requests without a network. One suite at a time may use it.
nonisolated final class WebStub: URLProtocol, @unchecked Sendable {
    struct Call: Sendable { var path: String; var token: String?; var body: JSONValue }
    nonisolated(unsafe) static var answer: @MainActor (Call) async throws -> (Int, JSONValue) = { _ in throw URLError(.notConnectedToInternet) }

    static var configuration: URLSessionConfiguration {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [WebStub.self]
        return configuration
    }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        var data = Data()
        if let stream = request.httpBodyStream {
            stream.open()
            var buffer = [UInt8](repeating: 0, count: 4096)
            while case let count = stream.read(&buffer, maxLength: buffer.count), count > 0 { data.append(buffer, count: count) }
            stream.close()
        }
        // On the preview server the addresses of Google stand behind its own.
        let path = (request.url?.path ?? "").replacing(/^\/(identitytoolkit|securetoken)\.googleapis\.com/, with: "")
        let call = Call(path: path, token: request.value(forHTTPHeaderField: "Authorization"), body: JSONValue(json: data) ?? .null)
        Task {
            do {
                let (status, value) = try await Self.answer(call)
                client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
                client?.urlProtocol(self, didLoad: try JSONEncoder().encode(value))
                client?.urlProtocolDidFinishLoading(self)
            } catch { client?.urlProtocol(self, didFailWithError: error) }
        }
    }
}

/// Signing in, and what happens with a request when that changes on the way. None of this touches the Keychain or the account of the app.
@Suite(.serialized) struct SignInTests {
    /// What would be in the Keychain.
    final class Box { var found = Keychain.Found.nothing; var writes = 0 }
    /// As the first versions of the app wrote it. Who is signed in now has to stay signed in.
    private static let saved = Data(#"{"uid":"me","email":"me@example.edu","refreshToken":"long-1"}"#.utf8)

    private func make(_ found: Keychain.Found = .value(saved)) -> (auth: AuthStore, api: APIClient, box: Box) {
        let box = Box(), api = APIClient(WebStub.configuration)
        box.found = found
        return (AuthStore(keeper: .init(look: { box.found }, write: { box.found = $0.map(Keychain.Found.value) ?? .nothing; box.writes += 1 }), client: api, network: URLSession(configuration: WebStub.configuration)), api, box)
    }
    private static func refreshed(_ token: String) -> (Int, JSONValue) { (200, ["id_token": .string(token), "refresh_token": "long-1", "expires_in": "3600"]) }
    private static let ended: (Int, JSONValue) = (400, ["error": ["message": "TOKEN_EXPIRED"]])
    private static func signedIn(_ uid: String, _ number: String) -> (Int, JSONValue) { (200, ["localId": .string(uid), "email": .string("\(uid)@example.edu"), "idToken": .string("short-" + number), "refreshToken": .string("long-" + number), "expiresIn": "3600"]) }
    private static let confirmed: (Int, JSONValue) = (200, ["users": [["emailVerified": true]]])
    private func wait(_ isDone: () -> Bool) async throws { for _ in 0..<200 where !isDone() { try await Task.sleep(for: .milliseconds(10)) }; #expect(isDone()) }

    @Test func whoWasSignedInStaysSignedIn() {
        let (auth, _, box) = make()
        #expect(auth.isSignedIn && auth.account == .init(uid: "me", email: "me@example.edu", refreshToken: "long-1") && box.writes == 0)
        #expect(!make(.nothing).auth.isSignedIn)
    }

    /// The server says no to an old token once, and the request goes out again with a new one.
    @Test func aSecondTryUsesANewToken() async throws {
        let (auth, api, box) = make()
        var refreshes = 0, tokens: [String?] = []
        WebStub.answer = { call in
            if call.path == "/v1/token" { refreshes += 1; return Self.refreshed("short-\(refreshes)") }
            tokens.append(call.token)
            return call.token == "Bearer short-2" ? (200, ["ok": true]) : (401, [:])
        }
        #expect(try await api.json("PUT", "/api/thing", body: ["a": 1]).ok.bool)
        #expect(tokens == ["Bearer short-1", "Bearer short-2"] && auth.isSignedIn && box.found == .value(Self.saved))
    }

    /// An upload of one account must not arrive in the account of who signed in meanwhile.
    @Test func aRequestIsNotSentAgainForSomebodyElse() async throws {
        let (auth, api, _) = make()
        var tokens: [String?] = []
        WebStub.answer = { call in
            switch call.path {
            case "/v1/token": return Self.refreshed("short-1")
            case "/v1/accounts:signInWithPassword": return Self.signedIn("you", "9")
            case "/v1/accounts:lookup": return Self.confirmed
            default:
                tokens.append(call.token)
                auth.signOut()
                try await auth.signIn(email: "you@example.edu", password: "secret")
                return (401, [:])
            }
        }
        let error = await #expect(throws: APIError.self) { try await api.json("POST", "/api/recording") }
        #expect(error?.code == "cancelled" && tokens == ["Bearer short-1"] && auth.account?.uid == "you")
    }

    @Test func anEndedSignInSignsOut() async throws {
        let (auth, api, box) = make()
        WebStub.answer = { _ in Self.ended }
        let error = await #expect(throws: APIError.self) { try await api.json("GET", "/api/thing") }
        #expect(error?.status == 401 && !auth.isSignedIn && box.found == .nothing)
    }

    /// Without a connection, or when Google has a problem, nobody is signed out.
    @Test func aProblemOnTheWayKeepsTheSignIn() async throws {
        let (auth, api, box) = make()
        for answer in [{ throw URLError(.notConnectedToInternet) }, { (503, [:]) }, { (400, ["error": ["message": "SOMETHING_NEW"]]) }] as [@MainActor () throws -> (Int, JSONValue)] {
            WebStub.answer = { _ in try answer() }
            await #expect(throws: APIError.self) { try await api.json("GET", "/api/thing") }
        }
        #expect(auth.isSignedIn && box.found == .value(Self.saved))
    }

    /// The password was changed on the website and is confirmed here. The answer about the old sign-in comes after that, in both ways.
    @Test(arguments: [true, false]) func anOldAnswerLeavesANewSignInAlone(_ hasEnded: Bool) async throws {
        let (auth, _, box) = make()
        var isAsked = false, mayAnswer = false
        WebStub.answer = { call in
            switch call.path {
            case "/v1/accounts:signInWithPassword": return Self.signedIn("me", "2")
            case "/v1/accounts:lookup": return Self.confirmed
            default:
                isAsked = true
                while !mayAnswer { try await Task.sleep(for: .milliseconds(5)) }
                return hasEnded ? Self.ended : Self.refreshed("old")
            }
        }
        let waiting = Task { try await auth.token() }
        try await wait { isAsked }
        try await auth.reauthenticate(password: "new one")
        mayAnswer = true
        #expect(try await waiting.value == "short-2")
        #expect(auth.isSignedIn && auth.account?.refreshToken == "long-2")
        #expect(try await auth.token() == "short-2")
        guard case .value(let data) = box.found else { Issue.record("The sign-in is gone"); return }
        #expect(JSONValue(json: data)?.refreshToken.string == "long-2")
    }

    /// After a restart of the phone the Keychain opens with the first unlock. Until then nobody knows who is signed in.
    @Test func aLockedPhoneIsNotSignedOut() {
        let (auth, _, box) = make(.locked)
        #expect(!auth.isSignedIn && auth.isLocked)
        auth.readAgain()
        #expect(auth.isLocked)
        box.found = .value(Self.saved)
        auth.readAgain()
        #expect(auth.isSignedIn && !auth.isLocked && box.writes == 0)
        #expect(Keychain.found(errSecInteractionNotAllowed, nil) == .locked && Keychain.found(errSecItemNotFound, nil) == .nothing && Keychain.found(errSecSuccess, Self.saved) == .value(Self.saved))
    }

    /// Nothing is signed in before the address is confirmed.
    @Test func aNewAccountWaitsForItsAddress() async throws {
        let (auth, _, box) = make(.nothing)
        var isConfirmed = false
        WebStub.answer = { call in
            switch call.path {
            case "/v1/accounts:signInWithPassword": Self.signedIn("new", "1")
            case "/v1/accounts:lookup": (200, ["users": [["emailVerified": .bool(isConfirmed)]]])
            default: Self.refreshed("short-2")
            }
        }
        try await auth.signIn(email: "new@example.edu", password: "secret")
        #expect(!auth.isSignedIn && auth.account?.uid == "new" && box.found == .nothing)
        #expect(try await !auth.checkVerification())
        isConfirmed = true
        #expect(try await auth.checkVerification())
        #expect(auth.isSignedIn && box.found != .nothing)
    }
}

struct AppSessionTests {
    private static let user: JSONValue = ["uid": "me", "credits_version": 2, "credits": 12, "unlimited_credits": ["slides": true],
                                          "credit_costs": ["lecture_notes": ["category": "lecture", "instant": 10, "overnight": 5], "tools_extraction": ["category": "slides", "instant": 2], "voice_note": ["category": "interview", "instant": 10]]]

    @Test func costsFollowTheAccount() {
        let session = AppSession()
        // Before the account is known the server decides.
        #expect(session.cost(of: ["lecture_notes"]) == nil && session.canAfford(["lecture_notes"]))
        session.take(Self.user)
        #expect(session.cost(of: ["lecture_notes"]) == 10 && session.cost(of: ["lecture_notes"], overnight: true) == 5)
        // Free with unlimited access, unknown without a price.
        #expect(session.cost(of: ["lecture_notes", "tools_extraction"]) == 10 && session.cost(of: ["tools_extraction"], overnight: true) == nil && session.cost(of: ["something_new"]) == nil)
        #expect(session.canAfford(["lecture_notes"]) && !session.canAfford(["lecture_notes", "voice_note"]) && session.canAfford(["something_new"]))
    }

    /// The last profile is only for who is signed in now.
    @Test func aProfileOfSomebodyElseIsNotUsed() throws {
        let data = try JSONEncoder().encode(Self.user)
        #expect(AppSession.profile(data, of: "me")?.credits.int == 12)
        #expect(AppSession.profile(data, of: "you") == nil && AppSession.profile(data, of: nil) == nil && AppSession.profile(nil, of: "me") == nil && AppSession.profile(Data("x".utf8), of: "") == nil)
    }
}
