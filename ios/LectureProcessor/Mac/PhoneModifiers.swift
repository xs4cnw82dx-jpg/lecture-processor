#if os(macOS)
import SwiftUI

// Parts of SwiftUI that only exist on iPhone and iPad. Shared screens use them, and here they do what fits a Mac, or nothing.

enum PhoneKeyboard { case numberPad, decimalPad, numbersAndPunctuation, emailAddress, URL }
enum PhoneCapitals { case never, words, sentences, characters }
enum PhoneTitle { case inline, large, automatic }

extension View {
    func keyboardType(_ type: PhoneKeyboard) -> some View { self }
    func textInputAutocapitalization(_ type: PhoneCapitals?) -> some View { self }
    /// A window has one title, in its bar.
    func navigationBarTitleDisplayMode(_ mode: PhoneTitle) -> some View { self }
    func statusBarHidden(_ isHidden: Bool) -> some View { self }
    func listSectionSpacing(_ spacing: CGFloat) -> some View { self }

    /// A Mac has no screens that cover everything, so these become sheets.
    func fullScreenCover<Content: View>(isPresented: Binding<Bool>, onDismiss: (() -> Void)? = nil, @ViewBuilder content: @escaping () -> Content) -> some View {
        sheet(isPresented: isPresented, onDismiss: onDismiss) { content().environment(\.sheetSize, CGSize(width: 900, height: 700)).frame(minWidth: 800, idealWidth: 900, minHeight: 480, idealHeight: 700) }
    }
    func fullScreenCover<Item: Identifiable, Content: View>(item: Binding<Item?>, onDismiss: (() -> Void)? = nil, @ViewBuilder content: @escaping (Item) -> Content) -> some View {
        sheet(item: item, onDismiss: onDismiss) { content($0).environment(\.sheetSize, CGSize(width: 900, height: 700)).frame(minWidth: 800, idealWidth: 900, minHeight: 480, idealHeight: 700) }
    }
}

extension ToolbarItemPlacement {
    static var topBarTrailing: ToolbarItemPlacement { .primaryAction }
    static var topBarLeading: ToolbarItemPlacement { .navigation }
    static var bottomBar: ToolbarItemPlacement { .automatic }
}

/// Buttons in a toolbar look as macOS wants them, not as the buttons on the page below.
struct ToolbarItem<Content: View>: ToolbarContent {
    private let placement: ToolbarItemPlacement
    private let content: () -> Content
    init(placement: ToolbarItemPlacement = .automatic, @ViewBuilder content: @escaping () -> Content) { (self.placement, self.content) = (placement, content) }
    var body: some ToolbarContent { SwiftUI.ToolbarItem(placement: placement) { content().toolbarControls() } }
}
struct ToolbarItemGroup<Content: View>: ToolbarContent {
    private let placement: ToolbarItemPlacement
    private let content: () -> Content
    init(placement: ToolbarItemPlacement = .automatic, @ViewBuilder content: @escaping () -> Content) { (self.placement, self.content) = (placement, content) }
    var body: some ToolbarContent { SwiftUI.ToolbarItemGroup(placement: placement) { content().toolbarControls() } }
}
private extension View {
    func toolbarControls() -> some View { buttonStyle(.automatic).menuStyle(.automatic).menuIndicator(.hidden) }
}

extension ListStyle where Self == InsetListStyle {
    static var insetGrouped: InsetListStyle { .inset }
}

/// A form on a Mac puts the title of a field in front of it, where these screens already have a label of their own. So the title is
/// shown in the empty field, as on a phone.
struct TextField<Label: View>: View {
    private let field: AnyView
    var body: some View { field.labelsHidden() }

    private init(_ field: some View) { self.field = AnyView(field) }
}
extension TextField where Label == Text {
    init(_ title: LocalizedStringKey, text: Binding<String>, prompt: Text? = nil) { self.init(SwiftUI.TextField(title, text: text, prompt: prompt ?? Text(title))) }
    init(_ title: LocalizedStringKey, text: Binding<String>, axis: Axis) { self.init(SwiftUI.TextField(title, text: text, prompt: Text(title), axis: axis)) }
    @_disfavoredOverload init(_ title: String, text: Binding<String>, prompt: Text? = nil) { self.init(SwiftUI.TextField(title, text: text, prompt: prompt ?? Text(verbatim: title))) }
    @_disfavoredOverload init(_ title: String, text: Binding<String>, axis: Axis) { self.init(SwiftUI.TextField(title, text: text, prompt: Text(verbatim: title), axis: axis)) }
    init<F: ParseableFormatStyle>(_ title: LocalizedStringKey, value: Binding<F.FormatInput?>, format: F, prompt: Text? = nil) where F.FormatOutput == String { self.init(SwiftUI.TextField(title, value: value, format: format, prompt: prompt ?? Text(title))) }
    init<F: ParseableFormatStyle>(_ title: LocalizedStringKey, value: Binding<F.FormatInput>, format: F, prompt: Text? = nil) where F.FormatOutput == String { self.init(SwiftUI.TextField(title, value: value, format: format, prompt: prompt ?? Text(title))) }
    @_disfavoredOverload init<F: ParseableFormatStyle>(_ title: String, value: Binding<F.FormatInput?>, format: F, prompt: Text? = nil) where F.FormatOutput == String { self.init(SwiftUI.TextField(title, value: value, format: format, prompt: prompt ?? Text(verbatim: title))) }
    @_disfavoredOverload init<F: ParseableFormatStyle>(_ title: String, value: Binding<F.FormatInput>, format: F, prompt: Text? = nil) where F.FormatOutput == String { self.init(SwiftUI.TextField(title, value: value, format: format, prompt: prompt ?? Text(verbatim: title))) }
    init(text: Binding<String>, @ViewBuilder label: () -> Text) { let title = label(); self.init(SwiftUI.TextField(text: text, prompt: title) { title }) }
}

enum PhoneDrawer { case always, automatic }
extension SearchFieldPlacement {
    /// In the bar of the window.
    static func navigationBarDrawer(displayMode: PhoneDrawer) -> SearchFieldPlacement { .toolbar }
}

/// Rows can always be dragged on a Mac.
struct EditButton: View { var body: some View { EmptyView() } }

/// Selecting several rows is a mode on the phone, with circles in front of them.
enum EditMode { case inactive, active; var isEditing: Bool { self == .active } }

/// Sheets on a Mac take the size of what is in them, and a list or form has none. So every stack in a sheet gets one.
struct NavigationStack<Content: View>: View {
    private let content: () -> Content
    private let path: Binding<[Route]>?
    @Environment(\.isPresented) private var isPresented
    @Environment(\.sheetSize) private var size

    init(@ViewBuilder root: @escaping () -> Content) { (content, path) = (root, nil) }
    init(path: Binding<[Route]>, @ViewBuilder root: @escaping () -> Content) { (content, self.path) = (root, path) }

    var body: some View {
        if let path { SwiftUI.NavigationStack(path: path, root: content) }
        else if isPresented { SwiftUI.NavigationStack(root: content).contentControls().frame(minWidth: size.width * 0.85, idealWidth: size.width, minHeight: size.height * 0.7, idealHeight: size.height) }
        else { SwiftUI.NavigationStack(root: content) }
    }
}

extension EnvironmentValues {
    @Entry var sheetSize = CGSize(width: 540, height: 620)
}
#endif
