import SwiftUI

/// Everything that is not about the day, studying or training. Each tool is listed once.
struct MoreView: View {
    @Environment(AppSession.self) private var session
    @Environment(AuthStore.self) private var auth
    @Environment(Router.self) private var router
    @State private var confirmSignOut = false

    var body: some View {
        List { Group {
            Section {
                NavigationLink(value: Route.settings) {
                    HStack(spacing: 14) {
                        Text(verbatim: String(session.email.first ?? "?").uppercased()).font(.app(.title2).bold()).foregroundStyle(.white).frame(width: 52, height: 52).background(Color.brandFill.gradient, in: .circle).accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(verbatim: session.email.isEmpty ? auth.account?.email ?? "" : session.email).font(.app(.headline)).foregroundStyle(Color.ink).lineLimit(1).truncationMode(.middle)
                            Text("Account and settings").font(.app(.subheadline)).foregroundStyle(Color.muted)
                        }
                    }
                    .padding(.vertical, 4)
                }
                NavigationLink(value: Route.credits) {
                    LabeledContent { if session.loaded { Text(verbatim: "\(session.credits)").fontWeight(.semibold).monospacedDigit() } } label: { Label("Credits", systemImage: "circle.hexagongrid.fill") }
                }
            }
            Section("Record and focus") {
                NavigationLink(value: Route.voiceNotes) { row("Voice notes", "Longer thoughts as text", "waveform", .warning) }
                Button { router.openFocus() } label: { row("Focus timer", "Pomodoro, stopwatch and statistics", "timer", .danger) }
            }
            Section("Tools") {
                NavigationLink(value: Route.reader(.document)) { row("Document Reader", "Ask questions about a PDF, PowerPoint, or Word document.", "doc.text.magnifyingglass", .success) }
                NavigationLink(value: Route.reader(.image)) { row("Image Reader", "Extract text from up to five images at once.", "text.viewfinder", .success) }
                NavigationLink(value: Route.reader(.url)) { row("URL Reader", "Understand articles and simplify complex findings.", "link", .success) }
                NavigationLink(value: Route.transcriber) { row("General Transcriber", "Create a clean transcript from an audio recording.", "text.bubble.fill", .violet) }
                NavigationLink(value: Route.lectureDownloader) { row("Lecture Downloader", "Save a supported lecture link as video, audio, or both.", "arrow.down.circle.fill", .brand) }
            }
            if session.isAdmin {
                Section("Owner") {
                    NavigationLink(value: Route.admin) { Label("Admin", systemImage: "chart.bar.xaxis") }
                }
            }
            Section {
                NavigationLink(value: Route.help) { Label("Help", systemImage: "questionmark.circle.fill") }
                Button("Sign out", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) { confirmSignOut = true }
            }
        }.listRowBackground(Color.row) }
        .appBackground()
        .navigationTitle("More")
        .reloads { await session.refresh(); if let error = session.loadError { Toasts.shared.show(error) } }
        .alert("Sign out of this device?", isPresented: $confirmSignOut) {
            Button("Sign out", role: .destructive) { auth.signOut() }
            Button("Cancel", role: .cancel) {}
        }
    }

    private func row(_ title: LocalizedStringKey, _ detail: LocalizedStringKey, _ icon: String, _ tone: Tone) -> some View {
        HStack(spacing: 12) {
            IconTile(icon: icon, tone: tone, size: 38)
            VStack(alignment: .leading, spacing: 2) { Text(title).font(.app(.body).weight(.medium)).foregroundStyle(Color.ink); Text(detail).font(.app(.caption)).foregroundStyle(Color.muted).lineLimit(2) }
        }
        .padding(.vertical, 2)
    }
}
