import SwiftUI

/// The three kinds of work that credits pay for.
enum AdminCreditKind: String, CaseIterable, Identifiable {
    case lecture, slides, interview
    var id: String { rawValue }
    var name: String {
        switch self {
        case .lecture: loc("Lecture notes")
        case .slides: loc("Text extraction")
        case .interview: loc("Interview transcription")
        }
    }
}

struct AdminUserSearchView: View {
    @State private var email = ""
    @State private var opened: String?
    @AppStorage("adminRecentUsers") private var recentUsers = ""
    private var recent: [String] { recentUsers.split(separator: "\n").map(String.init) }

    var body: some View {
        List {
            Group {
                Section {
                    TextField("Email address", text: $email, prompt: Text(verbatim: "user@example.com"))
                        .keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled().submitLabel(.search).onSubmit(search)
                    Button("Find user", action: search).disabled(!email.contains("@"))
                } footer: { Text("Enter the complete address of an existing account.") }
                if !recent.isEmpty {
                    Section("Recent") {
                        ForEach(recent, id: \.self) { address in Button(address) { opened = address }.foregroundStyle(Color.ink).macMenu { Button("Remove", systemImage: "trash", role: .destructive) { recentUsers = recent.filter { $0 != address }.joined(separator: "\n") } } }
                            .onDelete { offsets in var list = recent; list.remove(atOffsets: offsets); recentUsers = list.joined(separator: "\n") }
                    }
                }
            }
            .listRowBackground(Color.row)
        }
        .appBackground()
        .navigationTitle("Find a user")
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(item: $opened) { address in
            AdminUserView(email: address) { recentUsers = ([address] + recent.filter { $0 != address }).prefix(8).joined(separator: "\n") }
        }
    }

    private func search() {
        let address = email.trimmed.lowercased()
        if address.contains("@") { opened = address }
    }
}

/// One account: its balance, granting credits and unlimited access.
struct AdminUserView: View {
    var email: String
    var onFound: () -> Void = {}
    @State private var user: JSONValue?
    @State private var grants: [JSONValue] = []
    @State private var error: APIError?

    var body: some View {
        Group {
            if error?.status == 404 { EmptyState("No user found", message: "There is no account with this email address.", icon: "person.slash") } else {
                LoadState(value: user, error: error, retry: load) { user in
                    List {
                        Group {
                            account(user)
                            AdminGrantSection(user: user, onChange: apply)
                            AdminUnlimitedSection(user: user, onChange: apply).id(user.unlimited)
                            Section("Changes to this account") {
                                if grants.isEmpty { Text("No changes yet").foregroundStyle(Color.muted) }
                                ForEach(grants.indices, id: \.self) { AdminGrantRow(grant: grants[$0], showsUser: false) }
                            }
                        }
                        .listRowBackground(Color.row)
                    }
                    .appBackground()
                    .reloads { await load() }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.canvas)
        .navigationTitle("User")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: email) { await load() }
    }

    private func account(_ user: JSONValue) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 6) {
                Text(verbatim: user.email.stringOrNil ?? email).font(.app(.headline)).foregroundStyle(Color.ink).textSelection(.enabled)
                HStack {
                    AdminStatusBadge(status: user.account_status.string)
                    if user.is_configured_admin.bool { Badge("Administrator", tone: .brand) }
                }
            }
            if user.credits_version.int == 2 {
                LabeledContent("Credits") { Text(verbatim: AdminFormat.integer(user.credits)).font(.app(.title3).bold().monospacedDigit()).foregroundStyle(Color.ink) }
                if let before = Self.legacy(user.legacy_credits_snapshot) { LabeledContent("Before conversion") { Text(verbatim: before).font(.app(.footnote)) } }
            } else {
                ForEach(AdminCreditKind.allCases) { kind in
                    LabeledContent(kind.name) { Text(verbatim: user.effective_unlimited[kind.rawValue].bool ? loc("Unlimited") : AdminFormat.integer(user.credits[kind.rawValue])).monospacedDigit() }
                }
            }
            AdminFieldRow(title: "Processed", value: AdminFormat.integer(user.total_processed))
            AdminFieldRow(title: "Member since", value: Format.date(user.created_at.double))
            AdminFieldRow(title: "User ID", value: user.uid.string)
        }
    }

    static func legacy(_ snapshot: JSONValue) -> String? {
        let fields = [("lecture_credits_standard", loc("Lecture notes (standard)")), ("lecture_credits_extended", loc("Lecture notes (extended)")), ("slides_credits", loc("Text extraction")),
                      ("interview_credits_short", loc("Interview (short)")), ("interview_credits_medium", loc("Interview (medium)")), ("interview_credits_long", loc("Interview (long)"))]
        let parts = fields.filter { snapshot[$0.0].int > 0 }.map { "\($0.1): \(snapshot[$0.0].int)" }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private func load() async {
        do {
            let answer = try await APIClient.shared.json("GET", "/api/admin/users/search", query: ["email": email])
            user = answer.user
            grants = answer.recent_grants.array
            error = nil
            onFound()
        } catch {
            guard !APIError.isCancellation(error) else { return }
            self.error = .from(error)
            if user != nil { Toasts.shared.show(error) }
        }
    }

    private func apply(_ answer: JSONValue) {
        user = answer.user
        grants.insert(answer.grant, at: 0)
    }
}

/// Grants credits after a confirmation. Every grant is recorded with a price of zero.
private struct AdminGrantSection: View {
    var user: JSONValue
    var onChange: (JSONValue) -> Void
    @State private var amounts: [String: Int] = [:]
    @State private var note = ""
    @State private var confirms = false
    @State private var busy = false
    @State private var error: APIError?
    /// The same reference for the same request, so a retry after a lost answer cannot grant twice.
    @State private var pending: (content: JSONValue, ref: String)?
    private static let maximum = 10_000

    private var unified: Bool { user.credits_version.int == 2 }
    private var credits: JSONValue { unified ? JSONValue(amounts["all"] ?? 0) : .object(Dictionary(uniqueKeysWithValues: AdminCreditKind.allCases.map { ($0.rawValue, JSONValue(amounts[$0.rawValue] ?? 0)) })) }
    private var isValid: Bool { amounts.values.allSatisfy { (0...Self.maximum).contains($0) } && amounts.values.contains { $0 > 0 } }
    private var description: String {
        if unified { return loc("\(amounts["all"] ?? 0) credits") }
        return AdminCreditKind.allCases.filter { (amounts[$0.rawValue] ?? 0) > 0 }.map { "\($0.name): \(amounts[$0.rawValue] ?? 0)" }.joined(separator: ", ")
    }

    var body: some View {
        Section {
            if unified { field(loc("Credits"), "all") } else { ForEach(AdminCreditKind.allCases) { field($0.name, $0.rawValue) } }
            TextField("Reason (optional)", text: $note).onChange(of: note) { _, value in if value.count > 300 { note = String(value.prefix(300)) } }
            Button { confirms = true } label: { Text("Grant credits").opacity(busy ? 0 : 1).overlay { if busy { ProgressView() } } }
                .disabled(!isValid || busy)
                .alert("Grant credits?", isPresented: $confirms) { Button("Grant \(description)") { grant() }; Button("Cancel", role: .cancel) {} } message: { Text("\(description) for \(user.email.string)") }
        } header: { Text("Grant credits") } footer: { Text("At most \(AdminFormat.integer(Self.maximum)) per grant. The grant is recorded with your account.") }
        .errorAlert($error)
        #if DEBUG
        .task { if AdminPreview.parts.contains("grant"), pending == nil { amounts["all"] = 25; note = "Preview"; grant() } }
        #endif
    }

    private func field(_ title: String, _ key: String) -> some View {
        LabeledContent(title) {
            TextField(title, value: Binding(get: { amounts[key] ?? 0 == 0 ? nil : amounts[key] }, set: { amounts[key] = $0 ?? 0 }), format: .number.grouping(.never), prompt: Text(verbatim: "0"))
                .keyboardType(.numberPad).multilineTextAlignment(.trailing).monospacedDigit()
        }
    }

    private func grant() {
        busy = true
        let content: JSONValue = ["uid": user.uid, "credits": credits, "note": .string(note)]
        let ref = pending?.content == content ? pending?.ref ?? UUID().uuidString : UUID().uuidString
        pending = (content, ref)
        Task {
            defer { busy = false }
            do {
                let answer = try await APIClient.shared.json("POST", "/api/admin/users/\(user.uid.string.pathEscaped)/credits/grant", body: ["credits": credits, "note": .string(note), "ref": .string(ref)])
                pending = nil
                amounts = [:]
                note = ""
                onChange(answer)
                Toasts.shared.show(loc("Credits granted"))
            } catch { self.error = .from(error) }
        }
    }
}

private struct AdminUnlimitedSection: View {
    var user: JSONValue
    var onChange: (JSONValue) -> Void
    @State private var access: [String: Bool]
    @State private var note = ""
    @State private var confirms = false
    @State private var busy = false
    @State private var error: APIError?

    init(user: JSONValue, onChange: @escaping (JSONValue) -> Void) {
        self.user = user
        self.onChange = onChange
        _access = State(initialValue: Dictionary(uniqueKeysWithValues: AdminCreditKind.allCases.map { ($0.rawValue, user.unlimited[$0.rawValue].bool || user.is_configured_admin.bool) }))
    }

    private var isAdmin: Bool { user.is_configured_admin.bool }
    private var changes: [AdminCreditKind] { isAdmin ? [] : AdminCreditKind.allCases.filter { access[$0.rawValue] != user.unlimited[$0.rawValue].bool } }
    private var description: String { changes.map { access[$0.rawValue] == true ? loc("\($0.name) on") : loc("\($0.name) off") }.joined(separator: ", ") }

    var body: some View {
        Section {
            ForEach(AdminCreditKind.allCases) { kind in Toggle(kind.name, isOn: Binding(get: { access[kind.rawValue] ?? false }, set: { access[kind.rawValue] = $0 })) }.disabled(isAdmin || busy)
            if !changes.isEmpty {
                TextField("Reason (optional)", text: $note).onChange(of: note) { _, value in if value.count > 300 { note = String(value.prefix(300)) } }
                Button { confirms = true } label: { Text("Save unlimited access").opacity(busy ? 0 : 1).overlay { if busy { ProgressView() } } }
                    .disabled(busy)
                    .alert("Change unlimited access?", isPresented: $confirms) { Button("Save") { save() }; Button("Cancel", role: .cancel) {} } message: { Text("\(description) for \(user.email.string)") }
            }
        } header: { Text("Unlimited access") } footer: { Text(isAdmin ? "Administrators always have unlimited access through the server settings." : "These kinds of work no longer use credits.") }
        .errorAlert($error)
        #if DEBUG
        .task { if AdminPreview.parts.contains("unlimited"), access["slides"] == false { access["slides"] = true; note = "Preview"; save() } }
        #endif
    }

    private func save() {
        busy = true
        Task {
            defer { busy = false }
            do {
                let answer = try await APIClient.shared.json("PATCH", "/api/admin/users/\(user.uid.string.pathEscaped)/credits/unlimited", body: ["unlimited": .object(access.mapValues { JSONValue($0) }), "note": .string(note)])
                onChange(answer)
                Toasts.shared.show(loc("Unlimited access changed"))
            } catch { self.error = .from(error) }
        }
    }
}

struct AdminGrantRow: View {
    var grant: JSONValue
    var showsUser = true
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if showsUser { Text(verbatim: grant.email.stringOrNil ?? grant.uid.string).font(.app(.body).weight(.medium)).foregroundStyle(Color.ink) }
            Text(verbatim: change).font(showsUser ? .app(.subheadline) : .app(.body).weight(.medium)).foregroundStyle(showsUser ? Color.inkSoft : Color.ink)
            if let note = grant.note.stringOrNil { Text(verbatim: note).font(.app(.footnote)).foregroundStyle(Color.inkSoft) }
            Text(verbatim: [Format.dateTime(grant.created_at.double), grant.admin_email.string].filter { !$0.isEmpty }.joined(separator: " · ")).font(.app(.footnote)).foregroundStyle(Color.muted)
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }

    private var change: String {
        if grant.action.string == "grant_credits" {
            if grant.credit_scheme.int == 2 { return loc("+\(grant.credits.int) credits") }
            return AdminCreditKind.allCases.filter { grant.credit_categories[$0.rawValue].int > 0 }.map { "\($0.name) +\(grant.credit_categories[$0.rawValue].int)" }.joined(separator: " · ")
        }
        let parts = AdminCreditKind.allCases.filter { grant.unlimited_before[$0.rawValue].bool != grant.unlimited_after[$0.rawValue].bool }
            .map { grant.unlimited_after[$0.rawValue].bool ? loc("\($0.name) unlimited on") : loc("\($0.name) unlimited off") }
        return parts.isEmpty ? loc("Unlimited access unchanged") : parts.joined(separator: " · ")
    }
}

struct AdminGrantsView: View {
    @State private var grants: [JSONValue]?
    @State private var error: APIError?
    @State private var search = ""

    var body: some View {
        LoadState(value: grants, error: error, retry: load) { grants in
            let shown = grants.filter { [$0.email.string, $0.note.string].haveWords(of: search) }
            List { ForEach(shown.indices, id: \.self) { AdminGrantRow(grant: shown[$0]) }.listRowBackground(Color.row) }
                .appBackground()
                .overlay {
                    if grants.isEmpty { EmptyState("No changes yet", message: "Granted credits and changes to unlimited access appear here.", icon: "clock.arrow.circlepath") } else if shown.isEmpty { ContentUnavailableView.search(text: search) }
                }
                .searchable(text: $search, prompt: "Email or reason")
                .reloads { await load() }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.canvas)
        .navigationTitle("Grant history")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
    }

    private func load() async {
        do {
            grants = try await APIClient.shared.json("GET", "/api/admin/credit-grants", query: ["limit": "100"]).grants.array
            error = nil
        } catch {
            guard !APIError.isCancellation(error) else { return }
            self.error = .from(error)
            if grants != nil { Toasts.shared.show(error) }
        }
    }
}
