import MapKit
import SwiftUI

/// Everything about one task or appointment.
struct PlannerEditor: View {
    /// Without a save action the changes go back to the caller, for items that are not saved yet.
    var onChange: ((PlannerDraft) -> Void)?
    var onRemove: (() -> Void)?
    @State private var draft: PlannerDraft
    @State private var panel: Panel?
    @State private var asksSeries = false
    @State private var asksDelete = false
    @State private var error: APIError?
    @FocusState private var focusesTitle: Bool
    @Environment(\.dismiss) private var dismiss
    @Environment(Router.self) private var router
    private var store: PlannerStore { .shared }
    private let first: PlannerDraft
    private enum Panel: Identifiable { case date, place; var id: Self { self } }

    init(_ draft: PlannerDraft, onChange: ((PlannerDraft) -> Void)? = nil, onRemove: (() -> Void)? = nil) {
        first = draft
        _draft = State(initialValue: draft)
        self.onChange = onChange
        self.onRemove = onRemove
    }

    private var isLocked: Bool { draft.original.map { !$0.list.isWritable } ?? false }
    private var list: PlannerList? { store.target(of: draft) }
    /// Which answers fit what was changed.
    private var question: PlannerSeries.Question { PlannerSeries.question(draft) }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if isLocked { Banner("This calendar is read-only. Change this appointment where it was made.", tone: .neutral, icon: "lock.fill") }
                    header
                    moments.disabled(isLocked)
                    sorting.disabled(isLocked)
                    actions
                }
                .padding(16)
                .frame(maxWidth: Metrics.readableWidth)
                .frame(maxWidth: .infinity)
            }
            .background(Color.canvas)
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle(draft.kind == .task ? "Task" : "Appointment")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CloseButton { dismiss() } }
                if !isLocked { ToolbarItem(placement: .confirmationAction) { ConfirmButton("Save") { finish() }.disabled(draft.title.trimmed.isEmpty) } }
            }
            .sheet(item: $panel) { panel in
                switch panel {
                case .date: PlannerDateSheet(draft: $draft)
                case .place: PlannerPlaceSheet(place: $draft.place)
                }
            }
            .errorAlert($error)
            .alert(question == .losesRule ? "Change a repeating task" : "Change a repeating appointment", isPresented: $asksSeries) {
                switch question {
                case .losesRule: Button("Make appointment", role: .destructive) { save(wholeSeries: true) }
                case .laterOnly where draft.repeats == nil: Button("Delete all later ones", role: .destructive) { save(wholeSeries: true) }
                case .laterOnly: Button("This and all later ones") { save(wholeSeries: true) }
                case .oneOnly: Button("Only this one") { save(wholeSeries: false) }
                case .oneOrLater, .none:
                    Button("Only this one") { save(wholeSeries: false) }
                    Button("This and all later ones") { save(wholeSeries: true) }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                switch question {
                case .losesRule: Text("An appointment cannot repeat like this here. It becomes one appointment, and the task with all its repeats is deleted.")
                case .laterOnly: Text(draft.repeats == nil ? "This one stays. All later ones are deleted." : "Another repeat counts for all later ones too.")
                case .oneOnly: Text("A task cannot repeat like this here, so the later ones stay in Calendar.")
                case .oneOrLater, .none: EmptyView()
                }
            }
            .alert(draft.kind == .task ? "Delete this task?" : "Delete this appointment?", isPresented: $asksDelete) {
                if let original = draft.original {
                    if original.kind == .event, original.isRepeating {
                        Button("Only this one", role: .destructive) { dismiss(); PlannerActions.delete(original) }
                        Button("This and all later ones", role: .destructive) { dismiss(); PlannerActions.delete(original, wholeSeries: true) }
                    } else { Button("Delete", role: .destructive) { dismiss(); PlannerActions.delete(original) } }
                }
                Button("Cancel", role: .cancel) {}
            } message: { if draft.original?.kind == .task, draft.original?.isRepeating == true { Text("The task and all its repeats are deleted.") } }
        }
        .interactiveDismissDisabled(draft != first)
        .presentationDragIndicator(.visible)
    }

    private var moments: some View {
        VStack(spacing: 0) {
            row("Date", "calendar", value: PlannerText.when(draft.start, draft.end, hasTime: draft.hasTime), color: draft.start.map { PlannerText.color($0, hasTime: draft.hasTime) } ?? .muted) { panel = .date }
            if let rule = draft.repeats { divider; value("Repeat", "repeat", rule.name) } else if draft.original?.hasOtherRepeat == true { divider; value("Repeat", "repeat", loc("Set in Calendar")) }
            divider
            row("Place", "mappin.and.ellipse", value: draft.place?.name ?? loc("None"), color: draft.place == nil ? .muted : .inkSoft) { panel = .place }
            if draft.start != nil { divider; alertRow }
        }
        .card(padding: 0)
    }
    private var sorting: some View {
        VStack(spacing: 0) {
            if draft.kind == .task { priorityRow; divider }
            listRow
        }
        .card(padding: 0)
    }
    @ViewBuilder private var actions: some View {
        if let original = draft.original, original.kind == .task, onChange == nil {
            Button("Focus on this", systemImage: "timer") { FocusStore.shared.focus(on: draft.title.trimmed); dismiss(); PlannerSheets.shared.sheet = nil; router.openFocus() }.buttonStyle(.secondary)
        }
        if draft.original != nil && !isLocked || onRemove != nil {
            DeleteButton(draft.kind == .task ? "Delete task" : "Delete appointment") { if let onRemove { onRemove(); dismiss() } else { asksDelete = true } }
        }
        // A timetable only has the words, and those are enough when they are an address.
        if let place = draft.place, draft.original != nil, place.latitude != nil || Self.found(.address, in: place.name) != nil {
            Button("Directions", systemImage: "arrow.triangle.turn.up.right.diamond") { openMap(place) }.font(.app(.subheadline).weight(.medium)).foregroundStyle(Color.brand).buttonStyle(AreaButtonStyle(width: 44, height: 44, isWide: true))
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 12) {
            if isLocked {
                // A field that is off cannot be scrolled, copied from or tapped.
                Text(verbatim: draft.title).font(.app(.title2).bold()).foregroundStyle(Color.ink).textSelection(.enabled)
                if !draft.notes.trimmed.isEmpty { Text(Self.linked(draft.notes.trimmed)).font(.app(.body)).foregroundStyle(Color.inkSoft).tint(.brand).textSelection(.enabled) }
            } else {
                TextField("Title", text: $draft.title, axis: .vertical).wrapsOnly().font(.app(.title2).bold()).foregroundStyle(Color.ink).focused($focusesTitle)
                TextField("Notes", text: $draft.notes, axis: .vertical).font(.app(.body)).foregroundStyle(Color.inkSoft).lineLimit(1...12)
                Picker("Kind", selection: Binding(get: { draft.kind }, set: setKind)) {
                    Text("Task").tag(PlannerItem.Kind.task)
                    Text("Appointment").tag(PlannerItem.Kind.event)
                }
                .pickerStyle(.segmented).labelsHidden()
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
    }

    private static func found(_ type: NSTextCheckingResult.CheckingType, in text: String) -> [NSTextCheckingResult]? {
        let found = (try? NSDataDetector(types: type.rawValue))?.matches(in: text, range: NSRange(text.startIndex..., in: text)) ?? []
        return found.isEmpty ? nil : found
    }
    /// The notes of a timetable often have the link of an online lecture.
    private static func linked(_ text: String) -> AttributedString {
        var result = AttributedString(text)
        for match in found(.link, in: text) ?? [] {
            if let url = match.url, ["http", "https", "mailto"].contains(url.scheme?.lowercased() ?? ""), let range = Range(match.range, in: result) { result[range].link = url }
        }
        return result
    }

    private func setKind(_ kind: PlannerItem.Kind) { if kind != draft.kind { draft = draft.chosen(kind) } }

    private var divider: some View { Divider().padding(.leading, 52) }

    private func label(_ title: LocalizedStringKey, _ icon: String) -> some View {
        HStack(spacing: 14) { Image(systemName: icon).foregroundStyle(Color.muted).frame(width: 24); Text(title).foregroundStyle(Color.ink) }
    }
    private func value(_ title: LocalizedStringKey, _ icon: String, _ text: String) -> some View {
        HStack { label(title, icon); Spacer(minLength: 12); Text(verbatim: text).foregroundStyle(Color.muted).multilineTextAlignment(.trailing) }.padding(.horizontal, 14).frame(minHeight: 52)
    }
    private func row(_ title: LocalizedStringKey, _ icon: String, value: String, color: Color, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                label(title, icon)
                Spacer(minLength: 12)
                Text(verbatim: value).foregroundStyle(color).multilineTextAlignment(.trailing).lineLimit(2)
                RowChevron()
            }
            .padding(.horizontal, 14).padding(.vertical, 8).frame(minHeight: 52).contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
    private func menu<Content: View>(_ title: LocalizedStringKey, _ icon: String, value: String, dot: Color? = nil, @ViewBuilder content: () -> Content) -> some View {
        Menu(content: content) {
            HStack(spacing: 8) {
                label(title, icon)
                Spacer(minLength: 12)
                if let dot { Circle().fill(dot).frame(width: 10, height: 10) }
                Text(verbatim: value).foregroundStyle(Color.inkSoft).lineLimit(1)
                Image(systemName: "chevron.up.chevron.down").font(.app(.caption).weight(.semibold)).foregroundStyle(Color.muted.opacity(0.7))
            }
            .padding(.horizontal, 14).frame(minHeight: 52).contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    private var alertRow: some View {
        let current = PlannerStore.alerts(draft), days: [PlannerAlert] = [.atTime, .day, PlannerAlert(rawValue: 2880), PlannerAlert(rawValue: 10_080)]
        // One that was said, such as 45 minutes, is in the list too.
        let options = Set((draft.hasTime ? PlannerAlert.allCases.filter { $0 != .none } : days) + current).sorted { $0.rawValue < $1.rawValue }
        func name(_ alert: PlannerAlert) -> String { draft.hasTime ? alert.name : alert == .atTime ? loc("That day at 9:00") : alert == .day ? loc("The day before at 9:00") : alert.name }
        return menu("Alert", "bell", value: draft.hasTime || current.count != 1 ? PlannerAlert.names(current, isShort: true) : name(current[0])) {
            Button { draft.alerts = [] } label: { if current.isEmpty { Label("None", systemImage: "checkmark") } else { Text("None") } }
            // The menu stays open, so several can be chosen.
            Section("Choose one or more") {
                ForEach(options) { alert in
                    Toggle(isOn: Binding(get: { current.contains(alert) }, set: { isOn in draft.alerts = PlannerAlert.sorted(isOn ? current + [alert] : current.filter { $0 != alert }) })) { Text(verbatim: name(alert)) }
                }
            }
            .staysOpen()
        }
    }
    private var priorityRow: some View {
        menu("Priority", draft.priority == .none ? "flag" : "flag.fill", value: draft.priority.name, dot: draft.priority == .none ? nil : draft.priority.color) {
            Picker("Priority", selection: $draft.priority) { ForEach(PlannerPriority.allCases) { Label($0.name, systemImage: $0 == .none ? "flag" : "flag.fill").tag($0) } }
        }
    }
    private var listRow: some View {
        menu(draft.kind == .task ? "List" : "Calendar", draft.kind == .task ? "tray" : "calendar", value: list?.name ?? loc("Default"), dot: list?.color) {
            Picker("List", selection: Binding(get: { list?.id ?? "" }, set: { draft.listID = $0; draft.listName = nil })) {
                ForEach((draft.kind == .task ? store.lists : store.calendars).filter(\.isWritable)) { Text(verbatim: $0.name).tag($0.id) }
            }
        }
    }

    // MARK: Saving

    private func finish() {
        guard draft != first || draft.original == nil else { dismiss(); return }
        if let onChange { onChange(draft); dismiss(); return }
        if question == .none { save(wholeSeries: draft.original?.isRepeating == true) } else { asksSeries = true }
    }
    private func save(wholeSeries: Bool) {
        do {
            try store.save(draft, wholeSeries: wholeSeries)
            dismiss()
        } catch { self.error = .from(error) }
    }

    private func openMap(_ place: PlannerPlace) {
        var parts = URLComponents(string: "https://maps.apple.com/")!
        parts.queryItems = [URLQueryItem(name: "daddr", value: place.latitude.map { "\($0),\(place.longitude ?? 0)" } ?? place.name.replacingOccurrences(of: "\n", with: ", "))]
        if let url = parts.url { Task { await Platform.open(url) } }
    }
}

/// Day, time, length and repeat. The usual choices take one tap.
struct PlannerDateSheet: View {
    @Binding var draft: PlannerDraft
    @State private var text = ""
    @State private var copy: PlannerDraft
    /// What it was before typing began. Every letter is read from here, because halfway the text can say something else.
    @State private var base: PlannerDraft?
    @Environment(\.dismiss) private var dismiss

    init(draft: Binding<PlannerDraft>) {
        _draft = draft
        _copy = State(initialValue: draft.wrappedValue)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    TextField("Type a date: Friday 3 pm", text: $text).padding(.horizontal, 14).frame(minHeight: 46).background(Color.surfaceSoft, in: .rect(cornerRadius: 12)).submitLabel(.done).onSubmit(finish)
                        .onChange(of: text) { old, value in if old.isEmpty { base = copy }; read(value) }
                    VStack(spacing: 0) {
                        let days = PlannerDay.shortcuts()
                        ForEach(days, id: \.name) { day in
                            choice(day.name, day.icon, day.color, detail: day.date.formatted(.dateTime.weekday(.abbreviated).locale(AppLanguage.current))) { copy.setDay(day.date); finish() }
                            if day.name != days.last?.name || copy.kind == .task { Divider().padding(.leading, 52) }
                        }
                        if copy.kind == .task { choice(loc("No date"), "circle.slash", .muted, detail: "") { copy.move(to: nil, hasTime: false); finish() } }
                    }
                    .card(padding: 0)
                    #if os(iOS)
                    DatePicker("Date", selection: Binding(get: { copy.start ?? .now }, set: { copy.setDay($0) }), displayedComponents: .date).datePickerStyle(.graphical).tint(.brandFill).card(padding: 8)
                    #else
                    MacMonth(day: copy.start) { copy.setDay($0) }.card(padding: 10)
                    #endif
                    VStack(spacing: 0) {
                        ControlRow("Time", icon: "clock") { Toggle(isOn: Binding(get: { copy.hasTime }, set: setTime)) { Label("Time", systemImage: "clock") } }.padding(.horizontal, 14).frame(minHeight: 52)
                        if copy.hasTime, let start = copy.start {
                            Divider().padding(.leading, 52)
                            ControlRow("Starts") { DatePicker("Starts", selection: Binding(get: { start }, set: { copy.move(to: $0, hasTime: true) }), displayedComponents: .hourAndMinute) }.padding(.horizontal, 14).frame(minHeight: 52)
                            if copy.kind == .event {
                                Divider().padding(.leading, 52)
                                ControlRow("Ends") { DatePicker("Ends", selection: Binding(get: { copy.end ?? start.addingTimeInterval(3600) }, set: { copy.end = $0 > start ? $0 : start.addingTimeInterval(900) }), in: start..., displayedComponents: [.date, .hourAndMinute]) }.padding(.horizontal, 14).frame(minHeight: 52)
                            }
                        }
                        if copy.kind == .event, !copy.hasTime, let start = copy.start {
                            Divider().padding(.leading, 52)
                            // A holiday can take more days.
                            ControlRow("Last day", icon: "calendar") { DatePicker(selection: Binding(get: { max(copy.end ?? start, start) }, set: { copy.end = Calendar.current.isDate($0, inSameDayAs: start) ? nil : Calendar.current.startOfDay(for: $0) }), in: start..., displayedComponents: .date) { Label("Last day", systemImage: "calendar") } }.padding(.horizontal, 14).frame(minHeight: 52)
                        }
                        if copy.start != nil {
                            Divider().padding(.leading, 52)
                            Menu {
                                Picker("Repeat", selection: $copy.repeats) {
                                    // A rule that this app cannot show stays as it is, until another one is chosen.
                                    Text(hasOtherRepeat ? "Set in Calendar" : "Never").tag(PlannerRepeat?.none)
                                    ForEach(options, id: \.self) { Text(verbatim: $0.name).tag(PlannerRepeat?.some($0)) }
                                }
                            } label: {
                                HStack { Label("Repeat", systemImage: "repeat").foregroundStyle(Color.ink); Spacer(); Text(verbatim: copy.repeats?.name ?? (hasOtherRepeat ? loc("Set in Calendar") : loc("Never"))).foregroundStyle(Color.muted); Image(systemName: "chevron.up.chevron.down").font(.app(.caption)).foregroundStyle(Color.muted) }
                                    .padding(.horizontal, 14).frame(minHeight: 52).contentShape(.rect)
                            }
                            .buttonStyle(.plain)
                            if let rule = copy.repeats, rule.frequency == .weekly { weekdays(rule) }
                        }
                    }
                    .card(padding: 0)
                }
                .padding(16)
            }
            .background(Color.canvas)
            .scrollDismissesKeyboard(.immediately)
            .navigationTitle("Date")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { ConfirmButton(action: finish) }
            }
        }
        .presentationDragIndicator(.visible)
    }

    private var hasOtherRepeat: Bool { copy.original?.hasOtherRepeat == true }
    private var options: [PlannerRepeat] {
        var all: [PlannerRepeat] = [.init(frequency: .daily), .init(frequency: .weekdays), .init(frequency: .weekly), .init(frequency: .weekly, interval: 2), .init(frequency: .monthly), .init(frequency: .yearly)]
        if let own = copy.repeats, !all.contains(own) { all.append(own) }
        return all
    }

    /// Several days of the week, such as Monday and Wednesday.
    private func weekdays(_ rule: PlannerRepeat) -> some View {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = AppLanguage.current
        let first = copy.start.map { (calendar.component(.weekday, from: $0) + 5) % 7 + 1 } ?? 1, chosen = rule.days.isEmpty ? [first] : rule.days
        return HStack(spacing: 4) {
            ForEach(1...7, id: \.self) { day in
                let isOn = chosen.contains(day)
                Button { choose(isOn ? chosen.filter { $0 != day } : chosen + [day]) } label: {
                    Text(verbatim: calendar.veryShortStandaloneWeekdaySymbols[day % 7]).font(.app(.subheadline).weight(.semibold)).foregroundStyle(isOn ? .white : Color.inkSoft).frame(maxWidth: .infinity, minHeight: 44).background(isOn ? Color.brandFill : .surfaceSoft, in: .rect(cornerRadius: 11)).contentShape(.rect)
                }
                .buttonStyle(.plain).accessibilityLabel(Text(verbatim: calendar.standaloneWeekdaySymbols[day % 7])).accessibilityAddTraits(isOn ? .isSelected : [])
            }
        }
        .padding(.horizontal, 12).padding(.bottom, 12)
    }
    private func choose(_ days: [Int]) {
        guard !days.isEmpty else { return }
        copy.repeats?.days = days.count > 1 ? days.sorted() : []
        // The first time has to be on one of the days.
        let calendar = Calendar.current, start = calendar.startOfDay(for: copy.start ?? .now)
        if let next = (0..<7).compactMap({ calendar.date(byAdding: .day, value: $0, to: start) }).first(where: { days.contains((calendar.component(.weekday, from: $0) + 5) % 7 + 1) }) { copy.setDay(next) }
    }

    private func choice(_ name: String, _ icon: String, _ color: Color, detail: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 14) {
                Image(systemName: icon).foregroundStyle(color).frame(width: 24)
                Text(verbatim: name).foregroundStyle(Color.ink)
                Spacer()
                Text(verbatim: detail).foregroundStyle(Color.muted)
            }
            .padding(.horizontal, 14).frame(minHeight: 50).contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    private func setTime(_ isOn: Bool) {
        let day = copy.start ?? Calendar.current.startOfDay(for: .now)
        // The next full hour today, nine in the morning on another day.
        let hour = Calendar.current.isDateInToday(day) ? min(23, Calendar.current.component(.hour, from: .now) + 1) : 9
        withAnimation(.snappy) { copy.move(to: isOn ? Calendar.current.date(bySettingHour: hour, minute: 0, second: 0, of: day) : day, hasTime: isOn) }
    }
    private func read(_ value: String) {
        guard let base else { return }
        let found = PlannerReader().single(from: value, on: base.start)
        copy = base
        guard let start = found.start else { return }
        // Another day keeps the time, and another time keeps the length.
        if found.hasTime { copy.move(to: start, hasTime: true) } else if found.end != nil { copy.move(to: start, hasTime: false) } else { copy.setDay(start) }
        if let end = found.end { copy.end = end; copy.keepsOneDay() }
        if let rule = found.repeats { copy.repeats = rule }
    }
    private func finish() { draft = copy; dismiss() }
}

/// A place in your own words, or one that Apple Maps knows.
struct PlannerPlaceSheet: View {
    @Binding var place: PlannerPlace?
    @State private var search = PlaceSearch()
    @State private var text: String
    @FocusState private var isFocused: Bool
    @Environment(\.dismiss) private var dismiss

    init(place: Binding<PlannerPlace?>) {
        _place = place
        _text = State(initialValue: place.wrappedValue?.name.components(separatedBy: "\n").first ?? "")
    }

    var body: some View {
        NavigationStack {
            List {
                Group {
                    if !text.trimmed.isEmpty { Button { choose(PlannerPlace(name: text.trimmed)) } label: { Label { Text("Use “\(text.trimmed)”").foregroundStyle(Color.ink) } icon: { Image(systemName: "text.cursor") } } }
                    if place != nil { Button("Remove place", systemImage: "xmark.circle", role: .destructive) { choose(nil) } }
                    ForEach(search.results, id: \.self) { result in
                        Button { Task { choose(await search.place(result)) } } label: {
                            Label { VStack(alignment: .leading, spacing: 2) { Text(verbatim: result.title).foregroundStyle(Color.ink); if !result.subtitle.isEmpty { Text(verbatim: result.subtitle).font(.app(.footnote)).foregroundStyle(Color.muted) } } } icon: { Image(systemName: "mappin.circle.fill") }
                        }
                    }
                }
                .listRowBackground(Color.row)
            }
            .appBackground()
            .searchable(text: $text, placement: .navigationBarDrawer(displayMode: .always), prompt: "Address, building or name")
            .searchFocused($isFocused)
            .onChange(of: text, initial: true) { _, value in search.query = value }
            .onSubmit(of: .search) { if !text.trimmed.isEmpty { choose(PlannerPlace(name: text.trimmed)) } }
            .navigationTitle("Place")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { dismiss() } } }
            .onAppear { isFocused = true }
        }
    }
    private func choose(_ value: PlannerPlace?) { place = value; dismiss() }
}

@Observable
final class PlaceSearch: NSObject, MKLocalSearchCompleterDelegate {
    private(set) var results: [MKLocalSearchCompletion] = []
    @ObservationIgnored private let completer = MKLocalSearchCompleter()
    var query = "" { didSet { if query.trimmed.isEmpty { results = [] } else { completer.queryFragment = query } } }

    override init() {
        super.init()
        completer.delegate = self
        completer.resultTypes = [.address, .pointOfInterest]
    }
    nonisolated func completerDidUpdateResults(_ completer: MKLocalSearchCompleter) { MainActor.assumeIsolated { results = Array(completer.results.prefix(12)) } }
    nonisolated func completer(_ completer: MKLocalSearchCompleter, didFailWithError error: Error) {}

    func place(_ result: MKLocalSearchCompletion) async -> PlannerPlace {
        let name = result.subtitle.isEmpty ? result.title : "\(result.title)\n\(result.subtitle)"
        guard let item = try? await MKLocalSearch(request: MKLocalSearch.Request(completion: result)).start().mapItems.first else { return PlannerPlace(name: name) }
        let point = item.placemark.coordinate
        return PlannerPlace(name: name, latitude: point.latitude, longitude: point.longitude)
    }
}
