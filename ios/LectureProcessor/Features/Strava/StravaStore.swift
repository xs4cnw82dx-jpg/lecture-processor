import Foundation
import Observation

/// Sends finished workouts to the Strava account of the user, over Strava's API (V3).
/// The app talks to Strava itself. The website is not in between, and the keys stay in the keychain of this device.
@Observable
final class StravaStore {
    static let shared = StravaStore()

    /// The app that the user made at Strava, with the access that Strava gave it.
    nonisolated struct Account: Codable, Equatable {
        var clientID: String
        var clientSecret: String
        var accessToken: String
        var refreshToken: String
        var expiresAt: Date
        var name: String
        /// Strava may show what is there already. The user can leave that out.
        var canRead: Bool
        /// Strava no longer accepts the keys, so the user has to connect again.
        var isRefused: Bool?
    }
    /// What became of one workout.
    nonisolated struct Post: Codable, Equatable {
        enum State: String, Codable {
            case waiting
            /// Strava has the file and is reading it.
            case processing
            case done
            /// There is another strength activity at the same time, for example from a watch.
            case other
            case failed
        }
        var state = State.waiting
        /// Only as long as it still has to be sent.
        var session: WorkoutSession?
        var uploadID: String?
        var activityID: String?
        /// What Strava said last.
        var message: String?
        /// The user wants it next to the one that is there already.
        var isWanted: Bool?
        /// How often it was sent as a new one. Strava gives the old answer to what it has seen before.
        var attempt: Int?
        /// When Strava got the file. Reading it takes seconds, so after a few minutes something is wrong.
        var since: Date?
        func isLate(at date: Date = .now) -> Bool { state == .processing && date.timeIntervalSince(since ?? .distantPast) > 120 }
    }
    private nonisolated struct Saved: Codable { var settings = StravaSettings(); var posts: [String: Post] = [:] }

    private(set) var account: Account?
    private var saved = Saved()
    private(set) var isSending = false
    var settings: StravaSettings { get { saved.settings } set { if newValue != saved.settings { saved.settings = newValue; save() } } }
    var isConnected: Bool { account != nil }
    var needsConnection: Bool { account?.isRefused == true }
    func post(_ session: WorkoutSession) -> Post? { saved.posts[session.id] }
    /// Still on their way, or refused.
    var open: [(id: String, post: Post)] { saved.posts.filter { $0.value.state != .done && $0.value.session != nil }.sorted { ($0.value.session?.startedAt ?? "") < ($1.value.session?.startedAt ?? "") }.map { ($0.key, $0.value) } }

    // Replaced in tests.
    @ObservationIgnored var request: (URLRequest) async throws -> (Data, URLResponse) = { try await URLSession(configuration: .ephemeral).data(for: $0) }
    @ObservationIgnored var signIn: (_ url: URL, _ scheme: String) async throws -> URL = { try await WebSignIn.open($0, scheme: $1) }
    @ObservationIgnored var pause: (Double) async -> Void = { try? await Task.sleep(for: .seconds($0)) }
    @ObservationIgnored var countsWarmups: () -> Bool = { WorkoutStore.shared.settings.warmupsInStatistics }

    @ObservationIgnored private let folder: URL
    @ObservationIgnored private let look: (String) -> Keychain.Found
    @ObservationIgnored private let write: (Data?, String) -> Void
    @ObservationIgnored private var uid = ""
    @ObservationIgnored private var isRead = false
    @ObservationIgnored private var work: Task<Void, Never>?
    @ObservationIgnored private var again = false
    @ObservationIgnored private var retry: Task<Void, Never>?

    init(folder: URL = URL.applicationSupportDirectory.appending(path: "Strava"), look: @escaping (String) -> Keychain.Found = { Keychain.look($0) }, write: @escaping (Data?, String) -> Void = { Keychain.write($0, for: $1) }) {
        (self.folder, self.look, self.write) = (folder, look, write)
    }

    // MARK: Opening

    /// When the app opens or comes back. What waits goes out.
    func activate() {
        guard let uid = AuthStore.shared.account?.uid else { return close() }
        open(uid: uid)
        run()
    }
    func open(uid: String) {
        if uid != self.uid {
            close()
            self.uid = uid
            saved = (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode(Saved.self, from: $0) } ?? Saved()
        }
        // Right after a restart the keychain can still be locked. Then it is read the next time.
        guard !isRead else { return }
        switch look(key) {
        case .value(let data): account = try? JSONDecoder().decode(Account.self, from: data); isRead = true
        case .nothing: account = nil; isRead = true
        case .locked: break
        }
    }
    private func close() {
        work?.cancel(); retry?.cancel()
        (uid, account, saved, isRead, isSending, work, again) = ("", nil, Saved(), false, false, nil, false)
    }
    private var key: String { "strava-" + uid }
    private var file: URL { folder.appending(path: uid.fileNameSafe + ".json") }
    private func save() {
        guard !uid.isEmpty else { return }
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? JSONEncoder().encode(saved).write(to: file, options: .atomic)
    }
    private func keep(_ account: Account?) {
        self.account = account
        write(account.flatMap { try? JSONEncoder().encode($0) }, key)
    }

    // MARK: Connecting

    nonisolated static let scheme = "lectureprocessor"
    /// Strava sends the answer to an address in the domain that was filled in there. It always accepts localhost.
    nonisolated static let callbackDomain = "localhost"
    nonisolated static let apiPage = URL(string: "https://www.strava.com/settings/api")!
    nonisolated static func page(of activityID: String) -> URL { URL(string: "https://www.strava.com/activities/\(activityID)")! }
    /// A test build never reaches Strava itself. From 4 January 2027 Strava also has the API at api-v3.strava.com.
    private nonisolated static var site: URL { AppConfig.usesPreviewServer ? AppConfig.baseURL.appending(path: "strava") : URL(string: "https://www.strava.com")! }

    func connect(clientID: String, secret: String) async throws {
        let owner = uid, clientID = clientID.filter { !$0.isWhitespace }, secret = secret.filter { !$0.isWhitespace }, state = UUID().uuidString, redirect = "\(Self.scheme)://\(Self.callbackDomain)/strava"
        guard !owner.isEmpty else { return }
        guard !clientID.isEmpty, clientID.allSatisfy(\.isNumber) else { throw APIError(message: loc("The Client ID is a number. Copy it from your page at Strava.")) }
        let page = Self.site.appending(path: Platform.isMac ? "oauth/authorize" : "oauth/mobile/authorize").appending(queryItems: [
            .init(name: "client_id", value: clientID), .init(name: "redirect_uri", value: redirect), .init(name: "response_type", value: "code"),
            .init(name: "approval_prompt", value: "auto"), .init(name: "scope", value: "activity:write,activity:read"), .init(name: "state", value: state),
        ])
        let items = URLComponents(url: try await signIn(page, Self.scheme), resolvingAgainstBaseURL: false)?.queryItems ?? []
        func value(_ name: String) -> String? { items.first { $0.name == name }?.value }
        if value("error") == "access_denied" { throw APIError(message: loc("You did not give this app access at Strava.")) }
        guard value("state") == state, let code = value("code") else { throw APIError(message: loc("Connecting to Strava did not finish. Please try again.")) }
        let answer = try await token(["client_id": clientID, "client_secret": secret, "code": code, "grant_type": "authorization_code"])
        let scopes = (answer.scope.stringOrNil ?? value("scope") ?? "").split { $0 == "," || $0 == " " }.map(String.init)
        guard scopes.contains("activity:write") else { throw APIError(message: loc("Strava does not let this app add workouts yet. Connect again and leave every box checked.")) }
        guard owner == uid else { return }
        keep(Account(clientID: clientID, clientSecret: secret, accessToken: answer.access_token.string, refreshToken: answer.refresh_token.string, expiresAt: Self.end(answer),
                     name: [answer.athlete.firstname.string, answer.athlete.lastname.string].filter { !$0.isEmpty }.joined(separator: " "), canRead: scopes.contains { $0.hasPrefix("activity:read") }))
        run()
    }

    /// Strava forgets the access of this app. What is there stays there.
    func disconnect() async {
        guard let account else { return }
        retry?.cancel()
        keep(nil)
        saved.posts = saved.posts.filter { $0.value.state == .done }
        save()
        var request = URLRequest(url: Self.site.appending(path: "oauth/revoke"))
        request.httpMethod = "POST"
        request.setValue("Basic " + Data("\(account.clientID):\(account.clientSecret)".utf8).base64EncodedString(), forHTTPHeaderField: "Authorization")
        Self.fill(&request, ["token": account.refreshToken])
        _ = try? await self.request(request)
    }

    private func token(_ form: [String: String]) async throws -> JSONValue {
        var request = URLRequest(url: Self.site.appending(path: "oauth/token"))
        request.httpMethod = "POST"
        request.timeoutInterval = 30
        Self.fill(&request, form)
        let (answer, status) = try await answer(request)
        if status == 400 || status == 401 { throw APIError(status: status, code: "strava_refused", message: loc("Strava did not accept the Client ID and the Client Secret. Copy both again.")) }
        guard (200..<300).contains(status), !answer.access_token.string.isEmpty else { throw Self.error(answer, status) }
        return answer
    }
    private static func end(_ answer: JSONValue) -> Date { answer.expires_at.date ?? .now.addingTimeInterval(max(60, answer.expires_in.double)) }

    // MARK: Sending

    /// A workout that was just saved. Called once for each, on the device where it was finished.
    func add(_ session: WorkoutSession) {
        guard settings.isAutomatic, isConnected, saved.posts[session.id] == nil, session.hasLoggedSets else { return }
        send(session)
    }
    /// The user asks for it, also for an older workout or one that failed.
    func send(_ session: WorkoutSession, isWanted: Bool = false) {
        guard isConnected, !session.id.isEmpty else { return }
        let old = saved.posts[session.id]
        // Strava keeps its answer to a file that went wrong. For one that arrived it says itself whether the activity is still there.
        let attempt = old?.state == .processing || old?.state == .failed && old?.uploadID != nil ? (old?.attempt ?? 0) + 1 : old?.attempt
        saved.posts[session.id] = Post(session: session, isWanted: isWanted ? true : nil, attempt: attempt)
        save()
        run()
    }
    /// The workout was deleted here. What is at Strava can only be deleted there.
    func forget(_ session: WorkoutSession) {
        guard let post = saved.posts[session.id], post.state != .done else { return }
        saved.posts[session.id] = nil
        save()
    }

    func run() {
        guard !uid.isEmpty, isConnected, !needsConnection else { return }
        if work != nil { again = true; return }
        guard saved.posts.values.contains(where: { $0.state == .waiting || $0.state == .processing }) else { return }
        retry?.cancel()
        isSending = true
        let owner = uid
        work = Task {
            let time = BackgroundTime("strava")
            defer { time.end() }
            repeat { again = false; await sendAll() } while again && owner == uid && !needsConnection
            if owner == uid { (work, isSending) = (nil, false) }
        }
    }
    /// For tests: everything that can be sent now is sent.
    func finish() async { while let work { await work.value } }

    private func sendAll() async {
        let owner = uid
        for (id, post) in open where post.state == .waiting || post.state == .processing {
            do { try await send(id) } catch {
                guard owner == uid else { return }
                let error = APIError.from(error)
                // The next one would run into the same.
                guard !needsConnection, error.code != "cancelled" else { return }
                if Self.isTemporary(error) { return retryLater(after: error.status == 429 ? 900 : 60) }
                change(id) { $0.state = .failed; $0.message = error.message }
            }
            guard owner == uid, isConnected else { return }
        }
    }
    private static func isTemporary(_ error: APIError) -> Bool { error.status == 0 || error.status == 429 || error.status >= 500 }
    private func retryLater(after seconds: Double) {
        retry?.cancel()
        retry = Task {
            try? await Task.sleep(for: .seconds(seconds))
            if !Task.isCancelled { run() }
        }
    }
    private func change(_ id: String, _ change: (inout Post) -> Void) {
        guard var post = saved.posts[id] else { return }
        change(&post)
        if post.state == .done { (post.session, post.message, post.uploadID, post.since) = (nil, nil, nil, nil) }
        saved.posts[id] = post
        save()
    }

    private func send(_ id: String) async throws {
        guard let post = saved.posts[id], let session = post.session else { return }
        if post.state == .waiting {
            guard let start = StravaWorkout.start(session), let file = StravaWorkout.file(session, settings: settings, warmups: countsWarmups(), attempt: post.attempt ?? 0) else {
                throw APIError(status: 400, message: loc("There is nothing to send: no set has a check mark."))
            }
            // An earlier try can have arrived without an answer, and a watch can have sent the same workout.
            if let known = try await known(at: start, seconds: session.elapsedSeconds, name: StravaWorkout.externalID(session)) {
                if known.isOurs { return change(id) { ($0.state, $0.activityID) = (.done, known.id) } }
                if post.isWanted != true { return change(id) { ($0.state, $0.activityID) = (.other, known.id) } }
            }
            // Deleted in the meantime.
            guard saved.posts[id]?.state == .waiting else { return }
            try await upload(file, session, id, attempt: post.attempt ?? 0)
        }
        // Reading a file takes Strava about two seconds.
        for _ in 0..<15 {
            guard saved.posts[id]?.state == .processing, let upload = saved.posts[id]?.uploadID else { break }
            await pause(1.5)
            take(try await call("GET", "uploads/" + upload), for: id)
        }
        switch saved.posts[id]?.state {
        // The activity was deleted at Strava, so it goes again as a new one.
        case .waiting: try await send(id)
        case .processing: retryLater(after: 60)
        default: break
        }
    }

    private func upload(_ file: JSONValue, _ session: WorkoutSession, _ id: String, attempt: Int) async throws {
        let url = FileManager.default.temporaryDirectory.appending(path: "strava-\(UUID().uuidString).json")
        try JSONEncoder().encode(file).write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        let name = StravaWorkout.externalID(session, attempt: attempt)
        var fields = [("sport_type", "WeightTraining"), ("name", session.title), ("data_type", "json"), ("external_id", name)]
        if settings.describes, let text = StravaWorkout.text(session, warmups: countsWarmups()).nonEmpty { fields.append(("description", text)) }
        if settings.visibility != .usual { fields.append(("visibility", settings.visibility.rawValue)) }
        let form = try await MultipartBody.write(fields: fields, files: [UploadFile(field: "file", url: url, fileName: name + ".json", mimeType: "application/json")])
        defer { try? FileManager.default.removeItem(at: form.url) }
        take(try await call("POST", "uploads", form: (Data(contentsOf: form.url), form.boundary)), for: id)
    }

    /// The state of an upload.
    private func take(_ answer: JSONValue, for id: String) {
        let text = Self.plain(answer.error.string), status = answer.status.string
        if let activity = answer.activity_id.stringOrNil { change(id) { ($0.state, $0.activityID) = (.done, activity) } }
        // It was there already, so an earlier try did arrive.
        else if text.localizedCaseInsensitiveContains("duplicate"), let activity = answer.error.string.firstMatch(of: /activit(?:y|ies)[\/ ]+(\d+)/)?.1 { change(id) { ($0.state, $0.activityID) = (.done, String(activity)) } }
        else if !text.isEmpty { change(id) { ($0.state, $0.message) = (.failed, loc("Strava could not read this workout: \(text)")) } }
        // "The created activity has been deleted.": this is the answer to an earlier upload of the same workout.
        else if status.localizedCaseInsensitiveContains("deleted") {
            change(id) {
                let attempt = ($0.attempt ?? 0) + 1
                ($0.attempt, $0.uploadID, $0.since, $0.message) = (attempt, nil, nil, status)
                $0.state = attempt > 3 ? .failed : .waiting
            }
        }
        else if status.localizedCaseInsensitiveContains("error") { change(id) { ($0.state, $0.message) = (.failed, loc("Strava could not read this workout: \(Self.plain(status))")) } }
        else if let upload = answer.id_str.stringOrNil ?? answer.id.stringOrNil { change(id) { ($0.state, $0.since, $0.uploadID, $0.message) = (.processing, $0.uploadID == upload ? $0.since : .now, upload, Self.plain(status)) } }
    }

    /// A strength activity at Strava during this workout.
    private func known(at start: Date, seconds: Int, name: String) async throws -> (id: String, isOurs: Bool)? {
        guard account?.canRead == true else { return nil }
        let day = 86_400.0, end = start.addingTimeInterval(Double(max(seconds, 60)))
        let list = try await call("GET", "athlete/activities", query: ["after": "\(Int(start.timeIntervalSince1970 - day))", "before": "\(Int(end.timeIntervalSince1970 + day))", "per_page": "100"]).array
        if let ours = list.first(where: { $0.external_id.string == name || $0.external_id.string.hasPrefix(name + ".") || $0.external_id.string.hasPrefix(name + "-again-") }) { return (ours.id.string, true) }
        let other = list.first { activity in
            guard StravaWorkout.sports.contains(activity.sport_type.string), let from = try? Date(activity.start_date.string, strategy: .iso8601) else { return false }
            return from < end && from.addingTimeInterval(max(60, activity.elapsed_time.double)) > start
        }
        return other.map { ($0.id.string, false) }
    }

    // MARK: Requests

    private func call(_ method: String, _ path: String, query: [String: String] = [:], form: (data: Data, boundary: String)? = nil) async throws -> JSONValue {
        for isSecond in [false, true] {
            var request = URLRequest(url: Self.site.appending(path: "api/v3/" + path).appending(queryItems: query.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) }))
            request.httpMethod = method
            request.timeoutInterval = 60
            request.setValue("Bearer " + (try await access(isNew: isSecond)), forHTTPHeaderField: "Authorization")
            if let form {
                request.httpBody = form.data
                request.setValue("multipart/form-data; boundary=\(form.boundary)", forHTTPHeaderField: "Content-Type")
            }
            let (answer, status) = try await answer(request)
            if status == 401, !isSecond { continue }
            if status == 401 { refuse() }
            guard (200..<300).contains(status) else { throw Self.error(answer, status) }
            return answer
        }
        return .null
    }

    /// Access lasts six hours. Strava gives a new key for the next time with every answer, and then the old one no longer works.
    private func access(isNew: Bool) async throws -> String {
        guard let old = account else { throw CancellationError() }
        if !isNew, old.expiresAt > .now.addingTimeInterval(300) { return old.accessToken }
        let answer: JSONValue
        do { answer = try await token(["client_id": old.clientID, "client_secret": old.clientSecret, "grant_type": "refresh_token", "refresh_token": old.refreshToken]) } catch {
            if APIError.from(error).code == "strava_refused", account == old { refuse() }
            throw error
        }
        // Disconnected, or another account signed in.
        guard account == old else { throw CancellationError() }
        var new = old
        (new.accessToken, new.refreshToken, new.expiresAt) = (answer.access_token.string, answer.refresh_token.stringOrNil ?? old.refreshToken, Self.end(answer))
        keep(new)
        return new.accessToken
    }
    private func refuse() {
        guard var account else { return }
        account.isRefused = true
        keep(account)
    }

    private func answer(_ request: URLRequest) async throws -> (JSONValue, Int) {
        do {
            let (data, response) = try await self.request(request)
            return (JSONValue(json: data) ?? .null, (response as? HTTPURLResponse)?.statusCode ?? 0)
        } catch let error as URLError where error.code != .cancelled {
            throw [.notConnectedToInternet, .networkConnectionLost, .dataNotAllowed].contains(error.code) ? .offline : APIError(code: "network", message: loc("Could not reach Strava. Please try again."))
        }
    }
    private static func fill(_ request: inout URLRequest, _ form: [String: String]) {
        var body = URLComponents()
        body.queryItems = form.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) }
        request.httpBody = Data((body.percentEncodedQuery ?? "").replacingOccurrences(of: "+", with: "%2B").utf8)
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
    }
    private static func error(_ answer: JSONValue, _ status: Int) -> APIError {
        let detail = plain(answer.error.stringOrNil ?? answer.status.string).nonEmpty ?? answer.errors.array.first.map { [$0.resource.string, $0.field.string, $0.code.string].filter { !$0.isEmpty }.joined(separator: " ") } ?? answer.message.string
        switch status {
        case 401, 403: return APIError(status: status, message: loc("Strava does not let this app add workouts. Connect again and leave every box checked."))
        case 429: return APIError(status: status, message: loc("Strava asks to wait a moment."))
        case 500...: return APIError(status: status, message: loc("Strava does not work right now."))
        default: return APIError(status: max(status, 400), message: detail.isEmpty ? loc("Strava did not accept this workout.") : loc("Strava did not accept this workout: \(detail)"))
        }
    }
    /// Strava can put HTML in a message.
    private static func plain(_ text: String) -> String { text.replacing(/<[^>]*>/, with: "").trimmed }
}

private extension String { var nonEmpty: String? { isEmpty ? nil : self } }
