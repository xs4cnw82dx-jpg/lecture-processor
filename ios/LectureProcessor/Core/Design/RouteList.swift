import SwiftUI

/// A list whose rows open pages. On a phone a page slides over the list. On a Mac it stands next to the list, so there the rows
/// can be walked through with the arrow keys, and several can be chosen together with ⌘ or ⇧.
struct RouteList<Content: View>: View {
    @Binding var chosen: Set<Route>
    @ViewBuilder var content: () -> Content

    #if os(iOS)
    var body: some View { List(content: content) }
    #else
    @Environment(Router.self) private var router

    var body: some View {
        List(selection: $chosen, content: content)
            .environment(\.chosenRows, chosen)
            .background(MacOwnSelection())
            .onChange(of: chosen) { _, chosen in
                // The arrow keys walk past a folder. A click or Return opens it.
                if let route = only, !(route.isList && NSApplication.shared.currentEvent?.type == .keyDown) { router.openFromList(route) }
            }
            .onChange(of: router.spot.detail.first, initial: true) { _, open in if chosen.count < 2 { chosen = open.map { [$0] } ?? [] } }
            .onKeyPress(.return) { if let route = only { router.openFromList(route); return .handled } else { return .ignored } }
    }
    /// The one row that is chosen, when it is not open yet.
    private var only: Route? { chosen.count == 1 && router.place.hasList && chosen.first != router.spot.detail.first ? chosen.first : nil }
    #endif
}

extension View {
    /// What a row of a `RouteList` opens.
    func opens(_ route: Route) -> some View {
        #if os(iOS)
        NavigationLink(value: route) { self }
        #else
        modifier(MacOpens(route: route))
        #endif
    }

    /// Round buttons above the tab bar, at the thumb of the right hand.
    func floatingButtons() -> some View {
        labelStyle(.iconOnly)
            .font(.app(.title2).weight(.semibold))
            .shadow(color: .black.opacity(0.18), radius: 10, y: 4)
            .padding(.trailing, 18)
            .padding(.bottom, 14)
    }
}

/// The round button with the sound wave. It looks the same and has the same place wherever you can talk.
struct FloatingVoiceButton: View {
    var title: LocalizedStringKey
    var action: () -> Void
    init(_ title: LocalizedStringKey, action: @escaping () -> Void) { (self.title, self.action) = (title, action) }
    var body: some View {
        Button(title, systemImage: "waveform", action: action)
            .buttonStyle(AreaButtonStyle(width: 56, height: 56)).background(Color(light: 0xFFFFFF, dark: 0x3A3A3D), in: .circle).foregroundStyle(Color.brand)
    }
}
