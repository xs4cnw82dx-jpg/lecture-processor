import SwiftUI
import UniformTypeIdentifiers

// MARK: Buttons

/// The main action of a screen: full width and easy to reach with a thumb. With a mouse it is as wide as its text.
struct PrimaryButtonStyle: ButtonStyle {
    var tone: Tone = .brand
    /// As wide as its text, for an empty page.
    var isCompact = false
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.app(.headline))
            .foregroundStyle(.white)
            .padding(.horizontal, isCompact || Platform.isMac ? 24 : 0)
            .frame(maxWidth: isCompact || Platform.isMac ? nil : .infinity, minHeight: Metrics.button)
            .background(tone == .danger ? Color.deleteFill : .brandFill, in: .rect(cornerRadius: Metrics.buttonRadius))
            .opacity(isEnabled ? (configuration.isPressed ? 0.8 : 1) : 0.45)
            .contentShape(.rect)
    }
}

struct SecondaryButtonStyle: ButtonStyle {
    var tone: Tone = .brand
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.app(.headline))
            .foregroundStyle(tone.ink)
            .padding(.horizontal, Platform.isMac ? 20 : 0)
            .frame(maxWidth: Platform.isMac ? nil : .infinity, minHeight: Metrics.button)
            .background(tone.soft, in: .rect(cornerRadius: Metrics.buttonRadius))
            .opacity(isEnabled ? (configuration.isPressed ? 0.7 : 1) : 0.45)
            .contentShape(.rect)
    }
}

extension ButtonStyle where Self == PrimaryButtonStyle {
    static var primary: PrimaryButtonStyle { .init() }
    static func primary(_ tone: Tone) -> PrimaryButtonStyle { .init(tone: tone) }
    static var primaryCompact: PrimaryButtonStyle { .init(isCompact: true) }
}
extension ButtonStyle where Self == SecondaryButtonStyle {
    static var secondary: SecondaryButtonStyle { .init() }
    static func secondary(_ tone: Tone) -> SecondaryButtonStyle { .init(tone: tone) }
}

/// Switches in the blue of the main buttons: a white knob does not stand out on the paler blue that texts have in dark mode.
/// The shape is left to iOS, because a switch in a menu is a check mark. There `.toggleStyle(.automatic)` keeps its icon white.
struct BrandToggleStyle: ToggleStyle {
    func makeBody(configuration: Configuration) -> some View { Toggle(configuration).toggleStyle(.automatic).tint(.brandFill) }
}

/// Closes a sheet. VoiceOver says the title: "Cancel" when changes are dropped.
struct CloseButton: View {
    private let title: LocalizedStringKey
    private let action: () -> Void
    init(_ title: LocalizedStringKey = "Close", action: @escaping () -> Void) { (self.title, self.action) = (title, action) }
    var body: some View {
        #if os(iOS)
        Button(title, systemImage: "xmark", action: action).labelStyle(.iconOnly).tint(.ink)
        #else
        Button(title, action: action).keyboardShortcut(.cancelAction)
        #endif
    }
}

/// Saves or finishes a sheet. Only a button that says more than that, such as "Import", keeps its word at the top.
struct ConfirmButton: View {
    private let title: LocalizedStringKey
    private let isBusy: Bool
    private let action: () -> Void
    init(_ title: LocalizedStringKey = "Done", isBusy: Bool = false, action: @escaping () -> Void) { (self.title, self.isBusy, self.action) = (title, isBusy, action) }
    var body: some View {
        #if os(iOS)
        if isBusy { ProgressView().accessibilityLabel("Saving…") } else { Button(title, systemImage: "checkmark", action: action).labelStyle(.iconOnly).tint(.brandFill) }
        #else
        if isBusy { ProgressView().controlSize(.small).accessibilityLabel("Saving…") } else { Button(title, action: action).keyboardShortcut(.defaultAction).tint(.brandFill) }
        #endif
    }
}

/// The same for an action that takes a moment or can fail.
struct AsyncConfirmButton: View {
    private let title: LocalizedStringKey
    private let action: () async throws -> Void
    init(_ title: LocalizedStringKey, action: @escaping () async throws -> Void) { (self.title, self.action) = (title, action) }
    var body: some View {
        #if os(iOS)
        AsyncButton(action: action) { Label(title, systemImage: "checkmark") }.labelStyle(.iconOnly).tint(.brandFill)
        #else
        AsyncButton(title, action: action).keyboardShortcut(.defaultAction).tint(.brandFill)
        #endif
    }
}

/// Deletes what a form is about, or takes it out. It stands at the bottom and its title says what goes.
struct DeleteButton: View {
    private let title: LocalizedStringKey
    private let action: () -> Void
    init(_ title: LocalizedStringKey, action: @escaping () -> Void) { (self.title, self.action) = (title, action) }
    var body: some View {
        // A label in a form would put the icon far from the word.
        Button(role: .destructive, action: action) { HStack(spacing: 8) { Image(systemName: "trash").accessibilityHidden(true); Text(title) } }
            .buttonStyle(.secondary(.danger))
            // In a form it takes the place of a row.
            .listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
    }
}

/// Runs an async action, shows progress on the button and reports errors in an alert.
struct AsyncButton<Label: View>: View {
    var role: ButtonRole?
    var action: () async throws -> Void
    @ViewBuilder var label: () -> Label
    @State private var running = false
    @State private var error: APIError?

    init(role: ButtonRole? = nil, action: @escaping () async throws -> Void, @ViewBuilder label: @escaping () -> Label) {
        self.role = role
        self.action = action
        self.label = label
    }

    var body: some View {
        Button(role: role) {
            running = true
            Task {
                do { try await action() } catch {
                    if !APIError.isCancellation(error) { self.error = .from(error) }
                }
                running = false
            }
        } label: {
            label().opacity(running ? 0 : 1).overlay { if running { ProgressView().tint(nil) } }
        }
        .disabled(running)
        .errorAlert($error)
    }
}

extension AsyncButton where Label == Text {
    init(_ title: LocalizedStringKey, role: ButtonRole? = nil, action: @escaping () async throws -> Void) {
        self.init(role: role, action: action) { Text(title) }
    }
}

// MARK: Containers

/// A standard scrolling screen: app background, page margins and a readable width.
struct Screen<Content: View>: View {
    var spacing: CGFloat = Metrics.spacing
    var maxWidth: CGFloat = Metrics.readableWidth
    @ViewBuilder var content: () -> Content
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: spacing, content: content)
                .frame(maxWidth: maxWidth, alignment: .leading)
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .frame(maxWidth: .infinity)
        }
        .background(Color.canvas)
        .scrollDismissesKeyboard(.interactively)
    }
}

extension ToolbarItemPlacement {
    /// The sparkles stand alone on the left of the phone. On a Mac that is where the title begins.
    static var assistant: ToolbarItemPlacement { Platform.isMac ? .primaryAction : .topBarLeading }
}

extension View {
    /// A white (or dark) panel, as the website's `.shell-panel`.
    func card(padding: CGFloat = 16) -> some View {
        self.padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.surface, in: .rect(cornerRadius: Metrics.radius))
            .overlay(RoundedRectangle(cornerRadius: Metrics.radius).strokeBorder(Color(light: 0xE3E3E7, dark: 0x282829), lineWidth: 1))
    }

    func errorAlert(_ error: Binding<APIError?>) -> some View {
        alert("Something went wrong", isPresented: Binding(get: { error.wrappedValue != nil }, set: { if !$0 { error.wrappedValue = nil } }),
              presenting: error.wrappedValue) { _ in Button("OK", role: .cancel) {} } message: { Text($0.message) }
    }

    /// Runs when the app comes back after it was away. Do not look for `.background` in `scenePhase` instead: `.inactive` comes in between.
    func onReturn(perform action: @escaping () async -> Void) -> some View {
        onReceive(NotificationCenter.default.publisher(for: Platform.willEnterForeground)) { _ in Task { await action() } }
    }

    /// Runs when somebody leaves the app for another one, and when they come back.
    func onLeaving(_ leave: @escaping () -> Void, back: @escaping () -> Void) -> some View { modifier(LeavingApp(leave: leave, back: back)) }

    /// Screens that use the whole height, such as a study session.
    func hidesTabBar(_ isHidden: Bool = true) -> some View {
        #if os(iOS)
        toolbar(isHidden ? .hidden : .automatic, for: .tabBar)
        #else
        self
        #endif
    }

    /// What a row can do: swiping on a phone, and the right mouse button on a Mac. Not for a row with a context menu of its own.
    func rowActions<Leading: View, Trailing: View>(@ViewBuilder leading: () -> Leading = { EmptyView() }, @ViewBuilder trailing: () -> Trailing) -> some View {
        #if os(iOS)
        swipeActions(edge: .trailing, content: trailing).swipeActions(edge: .leading, content: leading)
        #else
        contextMenu { leading(); trailing() }
        #endif
    }
    /// A menu for the right mouse button where a phone uses something else, such as swiping to delete.
    func macMenu<Items: View>(@ViewBuilder _ items: () -> Items) -> some View {
        #if os(iOS)
        self
        #else
        contextMenu(menuItems: items)
        #endif
    }

    /// Files can be dragged onto this from the Finder, next to the button that chooses them.
    func takesFiles(_ types: [UTType], _ take: @escaping ([URL]) -> Void) -> some View {
        #if os(iOS)
        self
        #else
        modifier(MacFileDrop(types: types, take: take))
        #endif
    }

    /// Handles for changing the order, and circles for selecting. A list on a Mac has both without a mode.
    func reorders(_ mode: Binding<EditMode>) -> some View {
        #if os(iOS)
        environment(\.editMode, mode)
        #else
        self
        #endif
    }

    /// A menu in which several things can be chosen one after the other.
    func staysOpen() -> some View {
        #if os(iOS)
        menuActionDismissBehavior(.disabled)
        #else
        self
        #endif
    }

    /// The bar at the top has the colour of the page.
    func plainBar() -> some View {
        #if os(iOS)
        toolbarBackground(Color.canvas, for: .navigationBar)
        #else
        self
        #endif
    }

    /// A key that does the same as this button, for who studies with a keyboard. Only on a Mac; the key stands in its tooltip.
    func key(_ key: KeyEquivalent, _ name: String) -> some View {
        #if os(iOS)
        self
        #else
        keyboardShortcut(key, modifiers: []).help(name)
        #endif
    }

    /// A row or card that opens something lights up under the mouse.
    func lightsUp(_ radius: CGFloat = 0) -> some View {
        #if os(iOS)
        self
        #else
        modifier(MacHover(radius: radius))
        #endif
    }

    /// For a part that folds open on a page: a click anywhere on its row does it, as on a phone. Not in a form, where every line inside is a row.
    func foldsOnClick() -> some View { disclosureGroupStyle(FoldStyle()) }

    /// A shortcut with the command key for a button on the page. Only on a Mac.
    func command(_ key: KeyEquivalent, _ modifiers: EventModifiers = .command) -> some View {
        #if os(iOS)
        self
        #else
        keyboardShortcut(key, modifiers: modifiers)
        #endif
    }

    /// What is open, below the title. A Mac has a place for that in the bar of the window.
    func subtitle(_ text: String) -> some View {
        #if os(iOS)
        self
        #else
        navigationSubtitle(Text(verbatim: text))
        #endif
    }

    /// A page that fills a window without the sidebar, such as signing in.
    func windowPage() -> some View {
        #if os(iOS)
        self
        #else
        contentControls()
        #endif
    }

    /// For a sheet without a navigation stack around it. A sheet on a Mac takes the size of its contents.
    func standsAlone(width: CGFloat = 540, height: CGFloat? = nil) -> some View {
        #if os(iOS)
        self
        #else
        contentControls().frame(width: width, height: height)
        #endif
    }

    /// For a name or an address that only wraps because it is long: Return does not begin a new line, but finishes the sheet.
    func wrapsOnly() -> some View {
        #if os(iOS)
        self
        #else
        environment(\.returnIsLine, false)
        #endif
    }

    /// For a field in which a message is written: Return sends it. On a phone its own button does that.
    func returnSends(_ send: @escaping () -> Void) -> some View {
        #if os(iOS)
        self
        #else
        environment(\.returnSends, send)
        #endif
    }

    /// Gets the page again: pull down on an iPhone, ⌘R on a Mac.
    func reloads(_ action: @escaping @Sendable () async -> Void) -> some View {
        #if os(iOS)
        refreshable(action: action)
        #else
        modifier(MacReloads(action: ReloadAction(run: action)))
        #endif
    }

    /// List and form screens on the app background.
    func appBackground() -> some View {
        #if os(iOS)
        scrollContentBackground(.hidden).background(Color.canvas)
        #else
        modifier(MacColumn())
        #endif
    }
}

private struct LeavingApp: ViewModifier {
    var leave: () -> Void
    var back: () -> Void
    #if os(iOS)
    @Environment(\.scenePhase) private var phase
    func body(content: Content) -> some View { content.onChange(of: phase) { _, phase in if phase == .active { back() } else if phase == .background { leave() } } }
    #else
    // A window on a Mac is never in the background; another app comes in front of it.
    func body(content: Content) -> some View {
        content
            .onReceive(NotificationCenter.default.publisher(for: Platform.willResignActive)) { _ in leave() }
            .onReceive(NotificationCenter.default.publisher(for: Platform.didBecomeActive)) { _ in back() }
    }
    #endif
}

/// The buttons under a page: below each other for a thumb, and next to each other for a mouse.
struct ActionStack<Content: View>: View {
    @ViewBuilder var content: () -> Content
    var body: some View {
        #if os(iOS)
        VStack(spacing: 10, content: content)
        #else
        FlowLayout(spacing: 10) { content() }.frame(maxWidth: .infinity, alignment: .leading)
        #endif
    }
}

/// A control with its name in front. On a phone they stand at the two sides by themselves; on a Mac only in a form.
struct ControlRow<Control: View>: View {
    private let title: LocalizedStringKey
    private let icon: String?
    private let control: () -> Control
    init(_ title: LocalizedStringKey, icon: String? = nil, @ViewBuilder control: @escaping () -> Control) { (self.title, self.icon, self.control) = (title, icon, control) }
    var body: some View {
        #if os(iOS)
        control()
        #else
        HStack {
            if let icon { Label(title, systemImage: icon) } else { Text(title) }
            Spacer(minLength: 12)
            control().labelsHidden().toggleStyle(.switch)
        }
        .foregroundStyle(Color.ink)
        #endif
    }
}

/// One step up or down in a list that can be sorted, for the menu of a row.
struct MoveButtons: View {
    var index: Int
    var count: Int
    /// The place to take it from, and the place to put it, as in `move(fromOffsets:toOffset:)`.
    var move: (IndexSet, Int) -> Void
    var body: some View {
        if index > 0 { Button("Move up", systemImage: "arrow.up") { withAnimation { move([index], index - 1) } } }
        if index + 1 < count { Button("Move down", systemImage: "arrow.down") { withAnimation { move([index], index + 2) } } }
    }
}

/// The key that does the same as a button, for who studies with a keyboard. Nothing on a phone.
struct KeyHint: View {
    var key: String
    var isOnFill = false
    init(_ key: String, isOnFill: Bool = false) { (self.key, self.isOnFill) = (key, isOnFill) }
    var body: some View {
        if Platform.isMac {
            Text(verbatim: key).font(.app(.caption).weight(.semibold)).foregroundStyle(isOnFill ? Color.white.opacity(0.85) : Color.muted)
                .padding(.horizontal, 6).frame(minWidth: 20, minHeight: 18)
                .background((isOnFill ? Color.white : Color.primary).opacity(isOnFill ? 0.18 : 0.07), in: .rect(cornerRadius: 5))
                .accessibilityHidden(true)
        }
    }
}

/// Gives a button with only a picture a size in which every point reacts. Use it instead of a frame around the button.
struct AreaButtonStyle: ButtonStyle {
    var width: CGFloat = 44
    var height: CGFloat = 44
    var isWide = false
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.frame(minWidth: width, maxWidth: isWide ? .infinity : nil, minHeight: height).contentShape(.rect).opacity(configuration.isPressed ? 0.6 : isEnabled ? 1 : 0.45).scaleEffect(configuration.isPressed ? 0.94 : 1).animation(.snappy(duration: 0.15), value: configuration.isPressed)
    }
}

/// A button with only a picture. The whole area reacts, because the frame is part of the label; a frame around
/// the button would leave only the small picture to hit.
struct IconButton: View {
    var title: LocalizedStringKey
    var icon: String
    var width: CGFloat
    var height: CGFloat
    var action: () -> Void
    init(_ title: LocalizedStringKey, _ icon: String, width: CGFloat = 44, height: CGFloat = 44, action: @escaping () -> Void) { self.title = title; self.icon = icon; self.width = width; self.height = height; self.action = action }
    var body: some View { Button(action: action) { Image(systemName: icon).frame(width: width, height: height).contentShape(.rect) }.buttonStyle(.plain).accessibilityLabel(title) }
}

extension View {
    /// What stands under the rows of a list. A Mac cuts a footer of a `List` off after one line, so a text that can be longer is a last row there.
    func asListNote() -> some View { font(.app(.footnote)).foregroundStyle(Color.muted).fixedSize(horizontal: false, vertical: true).listRowSeparator(.hidden) }
}

/// A part that folds open, with the same arrow as other rows. macOS itself only reacts to the small triangle.
struct FoldStyle: DisclosureGroupStyle {
    func makeBody(configuration: Configuration) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { withAnimation(.smooth(duration: 0.2)) { configuration.isExpanded.toggle() } } label: {
                HStack(spacing: 8) {
                    configuration.label
                    Spacer(minLength: 8)
                    RowChevron().rotationEffect(.degrees(configuration.isExpanded ? 90 : 0))
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain).accessibilityValue(configuration.isExpanded ? "Expanded" : "Collapsed")
            if configuration.isExpanded { configuration.content }
        }
    }
}

/// At the end of a row that opens something. VoiceOver already says that it is a button.
struct RowChevron: View {
    var body: some View { Image(systemName: "chevron.right").font(.app(.footnote).weight(.semibold)).foregroundStyle(Color.muted.opacity(0.6)).accessibilityHidden(true) }
}

struct SectionTitle<Trailing: View>: View {
    var title: LocalizedStringKey
    var trailing: Trailing
    init(_ title: LocalizedStringKey, @ViewBuilder trailing: () -> Trailing = { EmptyView() }) {
        self.title = title
        self.trailing = trailing()
    }
    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(title).font(.app(.title3).bold()).foregroundStyle(Color.ink).accessibilityAddTraits(.isHeader)
            Spacer()
            trailing.font(.app(.subheadline).weight(.medium))
        }
    }
}

// MARK: Small pieces

struct Badge: View {
    var text: Text
    var tone: Tone
    var icon: String?
    init(_ text: LocalizedStringKey, tone: Tone = .neutral, icon: String? = nil) { self.init(Text(text), tone: tone, icon: icon) }
    init(verbatim text: String, tone: Tone = .neutral, icon: String? = nil) { self.init(Text(verbatim: text), tone: tone, icon: icon) }
    private init(_ text: Text, tone: Tone, icon: String?) { self.text = text; self.tone = tone; self.icon = icon }
    var body: some View {
        HStack(spacing: 4) {
            if let icon { Image(systemName: icon).imageScale(.small) }
            text
        }
        .font(.app(.caption).weight(.semibold))
        .lineLimit(1)
        .foregroundStyle(tone == .neutral ? Color.inkSoft : tone.ink)
        .padding(.horizontal, 9)
        .padding(.vertical, 4)
        .background(tone.soft, in: .capsule)
    }
}

/// An icon in a tinted square, for rows and tiles.
struct IconTile: View {
    var icon: String
    var tone: Tone = .brand
    var size: CGFloat = 40
    var body: some View {
        Image(systemName: icon)
            .font(.system(size: size * 0.44, weight: .semibold))
            .foregroundStyle(tone.ink)
            .frame(width: size, height: size)
            .background(tone.soft, in: .rect(cornerRadius: size * 0.28))
            .accessibilityHidden(true)
    }
}

struct StatTile: View {
    var title: LocalizedStringKey
    var value: String
    var icon: String
    var tone: Tone = .brand
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Image(systemName: icon).font(.app(.subheadline).weight(.semibold)).foregroundStyle(tone.ink)
            Text(value).font(.app(.title2).bold().monospacedDigit()).foregroundStyle(Color.ink).contentTransition(.numericText())
            Text(title).font(.app(.caption)).foregroundStyle(Color.muted).lineLimit(2)
        }
        .card(padding: 14)
        .accessibilityElement(children: .combine)
    }
}

/// A message inside a page, for a warning, an error or a hint.
struct Banner<Actions: View>: View {
    var text: Text
    var tone: Tone
    var icon: String
    var actions: Actions
    init(_ text: LocalizedStringKey, tone: Tone = .brand, icon: String = "info.circle.fill", @ViewBuilder actions: () -> Actions = { EmptyView() }) {
        self.text = Text(text); self.tone = tone; self.icon = icon; self.actions = actions()
    }
    init(verbatim text: String, tone: Tone = .brand, icon: String = "info.circle.fill", @ViewBuilder actions: () -> Actions = { EmptyView() }) {
        self.text = Text(verbatim: text); self.tone = tone; self.icon = icon; self.actions = actions()
    }
    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: icon).foregroundStyle(tone.ink)
            VStack(alignment: .leading, spacing: 8) {
                text.font(.app(.subheadline)).foregroundStyle(Color.ink)
                actions.font(.app(.subheadline).weight(.semibold))
            }
            Spacer(minLength: 0)
        }
        .padding(14)
        .background(tone.soft, in: .rect(cornerRadius: Metrics.smallRadius))
    }
}

struct EmptyState<Actions: View>: View {
    var title: LocalizedStringKey
    var message: LocalizedStringKey
    var icon: String
    var actions: Actions
    init(_ title: LocalizedStringKey, message: LocalizedStringKey, icon: String, @ViewBuilder actions: () -> Actions = { EmptyView() }) {
        self.title = title; self.message = message; self.icon = icon; self.actions = actions()
    }
    var body: some View {
        ContentUnavailableView { Label(title, systemImage: icon) } description: { Text(message) } actions: { VStack(spacing: 14) { actions }.padding(.top, 8) }
            .frame(maxWidth: .infinity)
    }
}

/// Loading, error with retry, or content. Keeps old content visible while it reloads.
struct LoadState<Value, Content: View>: View {
    var value: Value?
    var error: APIError?
    var retry: () async -> Void
    @ViewBuilder var content: (Value) -> Content
    var body: some View {
        if let value { content(value) } else if let error {
            ContentUnavailableView {
                Label(error.isOffline ? "You are offline" : "Could not load this", systemImage: error.isOffline ? "wifi.slash" : "exclamationmark.triangle")
            } description: { Text(error.message) } actions: {
                AsyncButton("Try again") { await retry() }.buttonStyle(.primaryCompact)
            }
        } else {
            ProgressView().controlSize(.large).frame(maxWidth: .infinity, minHeight: 240).accessibilityLabel("Loading")
        }
    }
}

/// Wraps chips and tags over several lines.
struct FlowLayout: Layout {
    var spacing: CGFloat = 8
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(subviews, width: proposal.width ?? .infinity)
        return CGSize(width: proposal.width ?? rows.width, height: rows.height)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (index, point) in arrange(subviews, width: bounds.width).points.enumerated() {
            subviews[index].place(at: CGPoint(x: bounds.minX + point.x, y: bounds.minY + point.y), proposal: ProposedViewSize(width: bounds.width, height: nil))
        }
    }
    private func arrange(_ subviews: Subviews, width: CGFloat) -> (points: [CGPoint], width: CGFloat, height: CGFloat) {
        var points: [CGPoint] = [], x: CGFloat = 0, y: CGFloat = 0, row: CGFloat = 0, widest: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(ProposedViewSize(width: width.isFinite ? width : nil, height: nil))
            if x > 0, x + size.width > width { x = 0; y += row + spacing; row = 0 }
            points.append(CGPoint(x: x, y: y))
            x += size.width + spacing
            widest = max(widest, x - spacing)
            row = max(row, size.height)
        }
        return (points, widest, y + row)
    }
}

/// What an action costs, or that it is included. Links to the credits page when the balance is too low.
struct CreditCostView: View {
    var actions: [String]
    var overnight = false
    /// Closes the sheet this stands in, because the page with credits opens behind it.
    var close: (() -> Void)?
    @Environment(AppSession.self) private var session
    @Environment(Router.self) private var router
    var body: some View {
        if let cost = session.cost(of: actions, overnight: overnight) {
            HStack(spacing: 8) {
                Image(systemName: "circle.hexagongrid.fill").foregroundStyle(Color.brand)
                if cost == 0 { Text("Included in your account") } else { Text("Uses \(cost) credits · you have \(session.credits)") }
                Spacer(minLength: 0)
                if !session.canAfford(actions, overnight: overnight) {
                    Button("Get credits") { close?(); router.open(.credits) }.fontWeight(.semibold)
                }
            }
            .font(.app(.footnote))
            .foregroundStyle(Color.muted)
        }
    }
}

/// Short confirmation at the bottom of the screen: `Toasts.shared.show("Saved")`.
@Observable
final class Toasts {
    static let shared = Toasts()
    private(set) var message: String?
    private(set) var isError = false
    /// A button in the message, such as "Undo".
    private(set) var action: (title: LocalizedStringKey, perform: () -> Void)?
    private var hide: Task<Void, Never>?
    func show(_ message: String, error: Bool = false, action: (title: LocalizedStringKey, perform: () -> Void)? = nil) {
        withAnimation(.snappy) { self.message = message; isError = error; self.action = action }
        AccessibilityNotification.Announcement(message).post()
        hide?.cancel()
        hide = Task {
            try? await Task.sleep(for: .seconds(action != nil ? 7 : error ? 4 : 2))
            if !Task.isCancelled { withAnimation(.snappy) { self.message = nil } }
        }
    }
    func hideNow() { hide?.cancel(); withAnimation(.snappy) { message = nil } }
    func show(_ error: Error) { if !APIError.isCancellation(error) { show(APIError.from(error).message, error: true) } }
}

struct ToastOverlay: View {
    /// What it has to stay above, such as the tab bar.
    var clearance: CGFloat = 16
    private var toasts = Toasts.shared
    var body: some View {
        VStack {
            Spacer()
            if let message = toasts.message {
                HStack(spacing: 14) {
                    Label(message, systemImage: toasts.isError ? "exclamationmark.circle.fill" : "checkmark.circle.fill")
                    if let action = toasts.action {
                        Button { action.perform(); toasts.hideNow() } label: { Text(action.title).fontWeight(.bold).foregroundStyle(Color(light: 0xA9C1FF, dark: 0xA9C1FF)).frame(minHeight: 32).contentShape(.rect) }.buttonStyle(.plain)
                    }
                }
                    .font(.app(.subheadline).weight(.medium))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 18)
                    .padding(.vertical, 12)
                    .background(Color(light: 0x1F2C47, dark: 0x48484C), in: .capsule)
                    .padding(.horizontal, 24)
                    .padding(.bottom, clearance)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .allowsHitTesting(toasts.action != nil && toasts.message != nil)
    }
}
