#if os(iOS)
import SafariServices
#endif
import SwiftUI

private struct CreditBundle: Identifiable, Hashable {
    var id: String
    var name: String
    var description: String
    var badge: String
    var credits: Int
    var cents: Int
    var currency: String
}

struct CreditsView: View {
    @Environment(AppSession.self) private var session
    @State private var bundles: [CreditBundle]?
    @State private var costs: [String: ActionCost] = [:]
    @State private var error: APIError?
    @State private var checkout: SharedFile?
    @State private var checkoutSession: String?

    var body: some View {
        Screen(maxWidth: Platform.isMac ? 960 : Metrics.readableWidth) {
            if Platform.isMac {
                Columns(side: 400) {
                    Group { balance; offers }.column(spacing: 16)
                    Group { if !costs.isEmpty { costGuide }; history }.column(spacing: 16)
                }
            } else {
                balance
                offers
                if !costs.isEmpty { costGuide }
                history
            }
        }
        .navigationTitle("Credits")
        .navigationBarTitleDisplayMode(.inline)
        .task { if bundles == nil { await load() } }
        .reloads { await load(); await session.refresh() }
        .sheet(item: $checkout, onDismiss: { Task { await finishCheckout() } }) { CheckoutPage(url: $0.url) }
    }

    private var balance: some View {
            VStack(alignment: .leading, spacing: 6) {
                Text("Your balance").font(.app(.subheadline)).foregroundStyle(Color.muted)
                Text(verbatim: "\(session.credits)").font(.system(size: 46, weight: .bold).monospacedDigit()).foregroundStyle(Color.ink).contentTransition(.numericText())
                Text(session.unlimited.count == 3 ? "All tools are included in your account." : "One balance for all your study tools.").font(.app(.subheadline)).foregroundStyle(Color.muted)
            }
            .card()
    }
    @ViewBuilder private var offers: some View {
            SectionTitle("Buy credits")
            LoadState(value: bundles, error: error, retry: load) { bundles in
                VStack(spacing: 10) { ForEach(bundles) { bundleRow($0) } }
            }
            Text("Payment is handled by Stripe in a secure browser window.").font(.app(.footnote)).foregroundStyle(Color.muted)
    }
    private var history: some View {
            NavigationLink(value: Route.purchaseHistory) {
                HStack { Label("Purchase history", systemImage: "clock.arrow.circlepath"); Spacer(); RowChevron() }.foregroundStyle(Color.ink).card().contentShape(.rect)
            }
    }

    private func bundleRow(_ bundle: CreditBundle) -> some View {
        AsyncButton { try await buy(bundle) } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: bundle.name).font(.app(.headline)).foregroundStyle(Color.ink)
                    if bundle.badge.isEmpty { Text(verbatim: bundle.description).font(.app(.caption)).foregroundStyle(Color.muted) } else { Badge(verbatim: bundle.badge, tone: .brand) }
                }
                Spacer()
                Text(verbatim: Format.money(cents: bundle.cents, currency: bundle.currency)).font(.app(.headline)).foregroundStyle(Color.brand)
            }
            .multilineTextAlignment(.leading)
            .card()
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    private static let guide: [(action: String, name: LocalizedStringKey)] = [
        ("lecture_notes", "Lecture notes"), ("slides_extraction", "Slides extraction"), ("interview_transcription", "Interview transcription"),
        ("interview_extra", "Each interview extra"), ("audio_transcription", "Batch audio transcription"), ("text_combine", "Batch text combine"),
        ("tools_extraction", "Document, image and URL readers"), ("tools_transcription", "General transcriber"), ("voice_note", "Voice note"),
        ("regenerate_study_tools", "New flashcards and test questions"), ("interview_coding", "AI interview coding"),
    ]

    private var costGuide: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle("What it costs")
            Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 10) {
                GridRow {
                    Text("Tool").gridColumnAlignment(.leading)
                    Text("Now").gridColumnAlignment(.trailing)
                    Text("Overnight").gridColumnAlignment(.trailing)
                }
                .font(.app(.caption).weight(.semibold)).foregroundStyle(Color.muted)
                ForEach(Self.guide.filter { costs[$0.action] != nil }, id: \.action) { item in
                    Divider()
                    GridRow {
                        Text(item.name).frame(maxWidth: .infinity, alignment: .leading)
                        Text(verbatim: "\(costs[item.action]!.instant)").monospacedDigit()
                        Text(verbatim: costs[item.action]!.overnight.map(String.init) ?? "–").monospacedDigit()
                    }
                    .font(.app(.subheadline))
                }
            }
            .foregroundStyle(Color.ink)
            .card()
        }
    }

    private func load() async {
        do {
            let config = try await APIClient.shared.json("GET", "/api/config")
            bundles = config.bundles.object.map { id, value in
                CreditBundle(id: id, name: AppLanguage.server(value.name.string), description: AppLanguage.server(value.description.string), badge: AppLanguage.server(value.badge_label.string),
                             credits: value.credits.int, cents: value.price_cents.int, currency: value.currency.stringOrNil ?? "eur")
            }.sorted { $0.cents < $1.cents }
            costs = config.action_costs.object.compactMapValues { value in
                CreditCategory(rawValue: value.category.string).map { ActionCost(category: $0, instant: value.instant.int, overnight: value.overnight.intOrNil) }
            }
            error = nil
        } catch {
            self.error = .from(error)
            // The old list stays, so this is the only sign.
            if bundles != nil { Toasts.shared.show(error) }
        }
    }

    private func buy(_ bundle: CreditBundle) async throws {
        let answer = try await APIClient.shared.json("POST", "/api/create-checkout-session", body: ["bundle_id": .string(bundle.id)])
        guard let url = URL(string: answer.checkout_url.string), url.scheme == "https" else { throw APIError(message: loc("Checkout is temporarily unavailable. Please try again later.")) }
        checkoutSession = Self.sessionID(in: url)
        checkout = SharedFile(url: url)
    }

    /// The website confirms on its return page. The app does it when the browser closes; the server
    /// grants credits only for a paid session, and only once.
    private func finishCheckout() async {
        if let id = checkoutSession, (try? await APIClient.shared.json("GET", "/api/confirm-checkout-session", query: ["session_id": id]))?.ok.bool == true {
            Toasts.shared.show(loc("Payment received"))
        }
        checkoutSession = nil
        await session.refresh()
    }
}

extension CreditsView {
    /// Stripe puts the session id in the checkout address: /c/pay/cs_…
    static func sessionID(in url: URL) -> String? { url.pathComponents.first { $0.hasPrefix("cs_") } }
}

/// The payment page of Stripe.
private struct CheckoutPage: View {
    var url: URL
    var body: some View {
        #if os(iOS)
        SafariView(url: url).ignoresSafeArea()
        #else
        BrowserCheckout(url: url)
        #endif
    }
}

#if os(iOS)
/// The system browser inside the app. "Done" closes the sheet or goes back.
struct SafariView: UIViewControllerRepresentable {
    var url: URL
    @Environment(\.dismiss) private var dismiss
    func makeUIViewController(context: Context) -> SFSafariViewController {
        let controller = SFSafariViewController(url: url)
        controller.delegate = context.coordinator
        return controller
    }
    func updateUIViewController(_ controller: SFSafariViewController, context: Context) { context.coordinator.dismiss = dismiss }
    func makeCoordinator() -> Coordinator { Coordinator() }
    final class Coordinator: NSObject, SFSafariViewControllerDelegate {
        var dismiss: DismissAction?
        func safariViewControllerDidFinish(_ controller: SFSafariViewController) { dismiss?() }
    }
}
#endif

struct PurchaseHistoryView: View {
    @State private var purchases: [JSONValue]?
    @State private var error: APIError?

    var body: some View {
        Screen {
            LoadState(value: purchases, error: error, retry: load) { purchases in
                if purchases.isEmpty {
                    EmptyState("No purchases yet", message: "Credits you buy appear here.", icon: "creditcard")
                } else {
                    VStack(spacing: 10) {
                        ForEach(Array(purchases.enumerated()), id: \.offset) { _, purchase in
                            HStack {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(verbatim: AppLanguage.server(purchase.bundle_name.string)).font(.app(.headline)).foregroundStyle(Color.ink)
                                    Text(verbatim: Format.date(purchase.created_at.double > 0 ? purchase.created_at.double : purchase.fulfilled_at.double)).font(.app(.caption)).foregroundStyle(Color.muted)
                                }
                                Spacer()
                                Text(verbatim: Format.money(cents: purchase.price_cents.int, currency: purchase.currency.stringOrNil ?? "eur")).font(.app(.headline)).foregroundStyle(Color.ink)
                            }
                            .card()
                        }
                    }
                }
            }
        }
        .navigationTitle("Purchase history")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .reloads { await load() }
    }

    private func load() async {
        do { purchases = try await APIClient.shared.json("GET", "/api/purchase-history").purchases.array; error = nil } catch { self.error = .from(error); if purchases != nil { Toasts.shared.show(error) } }
    }
}
