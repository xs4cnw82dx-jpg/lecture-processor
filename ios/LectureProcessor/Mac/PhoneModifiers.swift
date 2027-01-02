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
    @Environment(\.isInSheet) private var isInSheet
    private let content: () -> Content
    init(placement: ToolbarItemPlacement = .automatic, @ViewBuilder content: @escaping () -> Content) { (self.placement, self.content) = (placement, content) }
    var body: some ToolbarContent { SwiftUI.ToolbarItem(placement: isInSheet ? placement.inSheet : placement) { content().toolbarControls(isInSheet) } }
}
struct ToolbarItemGroup<Content: View>: ToolbarContent {
    private let placement: ToolbarItemPlacement
    @Environment(\.isInSheet) private var isInSheet
    private let content: () -> Content
    init(placement: ToolbarItemPlacement = .automatic, @ViewBuilder content: @escaping () -> Content) { (self.placement, self.content) = (placement, content) }
    var body: some ToolbarContent { SwiftUI.ToolbarItemGroup(placement: isInSheet ? placement.inSheet : placement) { content().toolbarControls(isInSheet) } }
}
private extension ToolbarItemPlacement {
    /// A sheet has no bar at the top. What would stand there, such as a clock or a choice, comes next to the buttons at the bottom.
    var inSheet: ToolbarItemPlacement {
        let name = String(describing: self)
        return ["principal", "navigation", "primaryAction"].contains(where: name.contains) ? .automatic : self
    }
}
private extension View {
    func toolbarControls(_ isInSheet: Bool) -> some View { buttonStyle(.automatic).menuStyle(.automatic).menuIndicator(.hidden) }
}

extension View {
    /// The chosen part of a picker is filled with the tint and has white letters. In the dark the brand colour for texts is too light for that.
    func pickerStyle(_ style: SegmentedPickerStyle) -> some View { styled(style).tint(.brandFill) }
    private func styled<Style: PickerStyle>(_ style: Style) -> some View { pickerStyle(style) }
}

extension ListStyle where Self == InsetListStyle {
    static var insetGrouped: InsetListStyle { .inset }
}

/// A form on a Mac puts the title of a field in front of it, where these screens already have a label of their own. So the title is
/// shown in the empty field, as on a phone.
struct TextField<Label: View>: View {
    private let field: AnyView
    /// Several lines: Return begins a new one, as on a phone, and does not press the button of the sheet.
    private var hasLines = false
    private var text: Binding<String>?
    @FocusState private var isHere: Bool
    @Environment(\.returnSends) private var send
    @Environment(\.returnIsLine) private var isLine
    var body: some View {
        if hasLines, isLine || send != nil {
            field.labelsHidden().focused($isHere).onChange(of: text?.wrappedValue) { _, value in
                // When the app empties the field while somebody is in it, macOS goes on showing what was typed.
                if isHere, let value, let editor = MacTyping.editor, editor.string != value { editor.string = value }
            }
            .onKeyPress(.return, phases: .down) { press in
                // After this key: a field that is still handling it does not show that its text was emptied.
                if let send, !press.modifiers.contains(.shift) { Task { send() } } else { MacTyping.editor?.insertNewlineIgnoringFieldEditor(nil) }
                return .handled
            }
        } else { field.labelsHidden() }
    }

    private init(_ field: some View, hasLines: Bool = false, text: Binding<String>? = nil) { (self.field, self.hasLines, self.text) = (AnyView(field), hasLines, text) }
}

enum MacTyping {
    /// Where somebody types now.
    static var editor: NSTextView? { (NSApplication.shared.currentEvent?.window ?? NSApplication.shared.keyWindow)?.firstResponder as? NSTextView }
}

extension EnvironmentValues {
    /// What Return does in a field with several lines, when it does not begin a new one. ⇧ with Return still does that.
    @Entry var returnSends: (() -> Void)?
    @Entry var returnIsLine = true
}
extension TextField where Label == Text {
    init(_ title: LocalizedStringKey, text: Binding<String>, prompt: Text? = nil) { self.init(SwiftUI.TextField(title, text: text, prompt: prompt ?? Text(title))) }
    init(_ title: LocalizedStringKey, text: Binding<String>, axis: Axis) { self.init(SwiftUI.TextField(title, text: text, prompt: Text(title), axis: axis), hasLines: axis == .vertical, text: text) }
    @_disfavoredOverload init(_ title: String, text: Binding<String>, prompt: Text? = nil) { self.init(SwiftUI.TextField(title, text: text, prompt: prompt ?? Text(verbatim: title))) }
    @_disfavoredOverload init(_ title: String, text: Binding<String>, axis: Axis) { self.init(SwiftUI.TextField(title, text: text, prompt: Text(verbatim: title), axis: axis), hasLines: axis == .vertical, text: text) }
    init<F: ParseableFormatStyle>(_ title: LocalizedStringKey, value: Binding<F.FormatInput?>, format: F, prompt: Text? = nil) where F.FormatOutput == String { self.init(SwiftUI.TextField(title, value: value, format: format, prompt: prompt ?? Text(title))) }
    init<F: ParseableFormatStyle>(_ title: LocalizedStringKey, value: Binding<F.FormatInput>, format: F, prompt: Text? = nil) where F.FormatOutput == String { self.init(SwiftUI.TextField(title, value: value, format: format, prompt: prompt ?? Text(title))) }
    @_disfavoredOverload init<F: ParseableFormatStyle>(_ title: String, value: Binding<F.FormatInput?>, format: F, prompt: Text? = nil) where F.FormatOutput == String { self.init(SwiftUI.TextField(title, value: value, format: format, prompt: prompt ?? Text(verbatim: title))) }
    @_disfavoredOverload init<F: ParseableFormatStyle>(_ title: String, value: Binding<F.FormatInput>, format: F, prompt: Text? = nil) where F.FormatOutput == String { self.init(SwiftUI.TextField(title, value: value, format: format, prompt: prompt ?? Text(verbatim: title))) }
    init(text: Binding<String>, @ViewBuilder label: () -> Text) { let title = label(); self.init(SwiftUI.TextField(text: text, prompt: title) { title }) }
}

/// Where the search field of a phone is: under the title. A page has it in the bar of the window, and a sheet, which has no bar, above its list.
struct PhoneDrawer {
    enum Mode { case always, automatic }
    static func navigationBarDrawer(displayMode: Mode) -> PhoneDrawer { PhoneDrawer() }
}
extension View {
    func searchable(text: Binding<String>, placement: PhoneDrawer, prompt: LocalizedStringKey) -> some View { modifier(MacSearch(text: text, prompt: prompt)) }
    func searchable(text: Binding<String>, prompt: LocalizedStringKey) -> some View { modifier(MacSearch(text: text, prompt: prompt)) }
}
private struct MacSearch: ViewModifier {
    @Binding var text: String
    var prompt: LocalizedStringKey
    @Environment(\.isInSheet) private var isInSheet
    func body(content: Content) -> some View {
        if isInSheet { content.safeAreaInset(edge: .top, spacing: 0) { MacSearchField(text: $text, prompt: prompt, startsHere: true).padding(.horizontal, 16).padding(.vertical, 10) } }
        else { content.searchable(text: $text, placement: .toolbar, prompt: Text(prompt)) }
    }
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
        else if isPresented { SwiftUI.NavigationStack(root: content).environment(\.isInSheet, true).contentControls().frame(minWidth: size.width * 0.85, idealWidth: size.width, minHeight: size.height * 0.7, idealHeight: size.height) }
        else { SwiftUI.NavigationStack(root: content) }
    }
}

extension EnvironmentValues {
    @Entry var sheetSize = CGSize(width: 540, height: 620)
    @Entry var isInSheet = false
}
#endif
