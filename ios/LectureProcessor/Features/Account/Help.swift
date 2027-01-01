import SwiftUI

struct HelpView: View {
    var body: some View {
        Screen(spacing: 12) {
            VStack(spacing: 0) {
                topic("Getting started", icon: "sparkles", lines: [
                    "Open Study, tap the plus and choose Lecture notes when you have slides and a recording of the same lecture.",
                    "Choose Slides extraction when you only have slides, or Interview when you only have a recording.",
                    "The finished study pack appears in your Library. You can leave the app while it is being made.",
                ])
                Divider().padding(.leading, 60)
                topic("Files", icon: "doc.fill", lines: [
                    "Slides: PDF or PPTX, up to 50 MB.",
                    "Audio: MP3, M4A, WAV, AAC, OGG or FLAC, up to 500 MB.",
                    "Recordings you make in the app stay in Files, in the folder Management, until you delete them.",
                ])
                Divider().padding(.leading, 60)
                topic("Import a lecture recording", icon: "link", lines: [
                    "Play the recording on your learning platform in a desktop browser.",
                    "Open the developer tools, choose Network and search for index.m3u8.",
                    "Copy that address and paste it in the app. Links can expire, so copy a new one if the import fails.",
                ]) { Link("Watch the Brightspace walkthrough", destination: URL(string: "https://youtu.be/Sz3W9l8J1q0")!) }
                Divider().padding(.leading, 60)
                topic("Credits", icon: "circle.hexagongrid.fill", lines: [
                    "One balance covers all tools. Every screen shows the cost before you start.",
                    "An overnight batch costs half the normal price. Allow up to 24 hours for results.",
                    "Credits return to your balance when processing fails because of an error on our side.",
                ]) { NavigationLink("Open credits", value: Route.credits) }
                Divider().padding(.leading, 60)
                topic("Studying and planning", icon: "calendar", lines: [
                    "Organise packs in folders in your Library.",
                    "Open Study and then Study plan, choose your packs, set an exam date and tell when you can study.",
                    "Your progress is shared with the website. What you study offline is sent when you are back online.",
                ])
                Divider().padding(.leading, 60)
                #if os(macOS)
                topic("Keyboard and mouse", icon: "keyboard", lines: [
                    "Studying: Space shows the answer, 1 to 4 rate a card or choose an answer, the arrows go to another card and Return goes on.",
                    "⌘N adds a task or appointment, ⇧⌘N does that by voice, and ⌘1 to ⌘8 go to the places in the sidebar. The menus have the rest.",
                    "In the library and in Voice notes the arrow keys go to another row, and a click with ⌘ or ⇧ chooses several packs to move or delete together. ⌘F searches the open page and ⌥⌘F the list.",
                    "In the planning you can drag an appointment to another time or day. Drag its lower edge to make it longer, and double-click an empty hour to add something.",
                    "Click with the right mouse button for what you can do with a row, and drag files from the Finder to where you choose them.",
                ])
                Divider().padding(.leading, 60)
                #endif
                topic("Something does not work", icon: "wrench.and.screwdriver.fill", lines: [
                    "Pull down on a list to refresh it.",
                    "Check your balance under Credits if a button to start is not available.",
                    "Contact support through the help center on the website.",
                ]) { Link("Open the help center", destination: AppConfig.productionURL.appending(path: "helpcenter")) }
            }
            .card(padding: 0)
            VStack(spacing: 0) {
                link("Frequently asked questions", .faq)
                Divider()
                link("Privacy policy", .privacy)
                Divider()
                link("Terms", .terms)
            }
            .card(padding: 4)
        }
        .navigationTitle("Help")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func topic<Extra: View>(_ title: LocalizedStringKey, icon: String, lines: [LocalizedStringKey], @ViewBuilder extra: @escaping () -> Extra = { EmptyView() }) -> some View {
        DisclosureGroup {
            VStack(alignment: .leading, spacing: 10) {
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                    HStack(alignment: .firstTextBaseline, spacing: 8) { Text(verbatim: "•").foregroundStyle(Color.brand); Text(line) }
                }
                extra().fontWeight(.semibold)
            }
            .font(.app(.subheadline))
            .foregroundStyle(Color.inkSoft)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, 10)
        } label: {
            HStack(spacing: 12) { IconTile(icon: icon, size: 34); Text(title).font(.app(.headline)).foregroundStyle(Color.ink) }
        }
        .padding(14)
    }

    private func link(_ title: LocalizedStringKey, _ page: InfoPage) -> some View {
        NavigationLink(value: Route.page(page)) {
            HStack { Text(title); Spacer(); Image(systemName: "chevron.right").font(.app(.footnote).bold()).foregroundStyle(Color.muted) }.foregroundStyle(Color.ink).padding(12).contentShape(.rect)
        }
    }
}

/// Legal pages and the FAQ come from the website, so the app never shows an outdated version.
struct InfoPageView: View {
    var page: InfoPage
    private var url: URL {
        AppConfig.productionURL.appending(path: page == .faq ? "FAQ" : page.rawValue)
    }
    var body: some View {
        #if os(iOS)
        SafariView(url: url).ignoresSafeArea(edges: .bottom).toolbarVisibility(.hidden, for: .navigationBar)
        #else
        WebPage(url: url).navigationTitle(page == .faq ? "Frequently asked questions" : page == .privacy ? "Privacy policy" : page == .terms ? "Terms" : "Help")
        #endif
    }
}
