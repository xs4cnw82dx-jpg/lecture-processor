import SwiftUI

/// The days ahead: a week or month to jump with, and below it a list by day or a timeline.
struct UpcomingView: View {
    /// The raw values are stored on the device.
    enum Layout: String, CaseIterable, Identifiable {
        case agenda, day, timeline, week
        var id: String { rawValue }
        var name: LocalizedStringKey { switch self { case .agenda: "List"; case .day: "Day"; case .timeline: "3 days"; case .week: "Week" } }
        var icon: String { switch self { case .agenda: "list.bullet"; case .day: "calendar.day.timeline.left"; case .timeline: "rectangle.split.3x1"; case .week: "calendar" } }
        /// Whether today is what you look at: the first day of the list, the day itself, or one of the days next to each other.
        func showsToday(from day: Date) -> Bool {
            switch self {
            case .agenda, .day: Calendar.current.isDateInToday(day)
            case .timeline: PlannerTimeline.page(of: day, count: 3) == 0
            case .week: PlannerTimeline.page(of: day, count: 7) == 0
            }
        }
    }
    @State private var store = PlannerStore.shared
    @State private var day = Calendar.current.startOfDay(for: .now)
    @State private var showsMonth = false
    @State private var showsSettings = false
    /// Set while the list moves because a day was tapped, so the list does not answer back.
    @State private var top: Date?
    /// A window has room for a week.
    @AppStorage("plannerLayout") private var layout = Platform.isMac ? Layout.week : .agenda
    @Environment(Router.self) private var router
    @Environment(AppSession.self) private var session
    /// Today, which changes while this screen stays open.
    @State private var first = Calendar.current.startOfDay(for: .now)
    /// The earliest day in the list. A past day that was chosen stays in it, so it can be scrolled back to.
    @State private var earliest: Date?
    private var calendar: Calendar { .current }

    var body: some View {
        VStack(spacing: 0) {
            header
            if store.hasAnyAccess {
                if layout != .agenda, store.taskAccess != .granted || store.eventAccess != .granted { PlannerAccessCard(isCompact: true).padding(.horizontal, 16).padding(.vertical, 8) }
                switch layout {
                case .agenda: agenda
                case .day: PlannerTimeline(day: $day, count: 1).id(pages)
                case .timeline: PlannerTimeline(day: $day, count: 3, onOpen: open).id(pages)
                case .week: PlannerTimeline(day: $day, count: 7, onOpen: open).id(pages)
                }
            } else {
                ScrollView { PlannerAccessCard().padding(16) }
            }
        }
        .background(Color.canvas)
        .navigationTitle("Planning")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            #if os(macOS)
            ToolbarItemGroup(placement: .navigation) {
                Button("Earlier days", systemImage: "chevron.left") { step(-1) }.keyboardShortcut(isCovered ? nil : KeyboardShortcut(.leftArrow))
                Button("Today") { go(first) }.keyboardShortcut("t", modifiers: [.command, .shift])
                Button("Later days", systemImage: "chevron.right") { step(1) }.keyboardShortcut(isCovered ? nil : KeyboardShortcut(.rightArrow))
            }
            ToolbarItem(placement: .principal) { Picker("Layout", selection: $layout) { ForEach(Layout.allCases) { Text($0.name).tag($0) } }.pickerStyle(.segmented) }
            PlannerAddItems(day: day)
            ToolbarItem(placement: .assistant) { Button("Assistant", systemImage: "sparkles") { router.openAssistant(from: .upcoming) } }
            #else
            // The same place as on Today. On other days the way back to today stands here.
            ToolbarItem(placement: .topBarLeading) {
                if layout.showsToday(from: day) { Button("Assistant", systemImage: "sparkles") { router.openAssistant(from: .upcoming) }.tint(.brand) } else { Button("Today") { go(first) }.fontWeight(.semibold).tint(.ink) }
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu { Picker("Layout", selection: Binding(get: { layout }, set: { value in withAnimation(.smooth(duration: 0.25)) { layout = value; showsMonth = false } })) { ForEach(Layout.allCases) { Label($0.name, systemImage: $0.icon).tag($0) } } } label: { Label("Layout", systemImage: layout.icon) }.tint(.ink)
            }
            #endif
            ToolbarItem(placement: .topBarTrailing) { Menu("More", systemImage: "ellipsis") {
                Button("Recently added", systemImage: "clock.arrow.circlepath") { PlannerSheets.shared.sheet = .recent }
                Button { PlannerSheets.shared.sheet = .undated } label: { Label("Without a date", systemImage: "tray"); if !store.undated.isEmpty { Text("\(store.undated.count) tasks") } }
                Divider()
                Button("Calendars and lists", systemImage: "slider.horizontal.3") { showsSettings = true }
            }.tint(.ink) }
        }
        .overlay(alignment: .bottomTrailing) { if store.hasAnyAccess, !Platform.isMac { PlannerAddButtons(day: day) } }
        #if os(macOS)
        .reloads { await store.load() }
        #endif
        .sheet(isPresented: $showsSettings) { PlannerSettingsView() }
        .onChange(of: store.asked, initial: true) { _, asked in
            // A day that was chosen on another screen.
            guard let asked else { return }
            store.asked = nil
            day = Calendar.current.startOfDay(for: asked)
            top = day
        }
        .task { await store.open(); await PlanStore.shared.open() }
        .onChange(of: day, initial: true) { _, value in
            show(value)
            if value < min(first, earliest ?? first) { earliest = value }
        }
        .onReturn { followToday() }
        .onReceive(NotificationCenter.default.publisher(for: .NSCalendarDayChanged).receive(on: RunLoop.main)) { _ in followToday() }
        .sensoryFeedback(.selection, trigger: day)
    }

    /// While something is added or changed, ⌘ with an arrow belongs to its text.
    private var isCovered: Bool { PlannerSheets.shared.sheet != nil || showsSettings || router.isShowingAssistant || AssistantDesk.shared.job != nil || RunSheetCenter.shared.editing != nil || SpokenMomentStore.shared.prompt != nil }

    /// Pages are counted from today, so another day needs new ones.
    private var pages: String { "\(layout.rawValue) \(first.timeIntervalSinceReferenceDate)" }
    /// The next morning this screen still stands on yesterday. A day that was chosen stays.
    private func followToday() {
        let today = calendar.startOfDay(for: .now), wasToday = day == first
        guard today != first else { return }
        first = today
        if wasToday { (top, earliest, day) = (nil, nil, today); return }
        // In another time zone midnight is another moment. The middle of the day is still on the same date.
        func here(_ date: Date) -> Date { calendar.startOfDay(for: date.addingTimeInterval(43_200)) }
        (day, top, earliest) = (here(day), top.map(here), earliest.map(here))
    }
    private func show(_ day: Date) { store.show(DateInterval(start: calendar.date(byAdding: .day, value: -21, to: day) ?? day, end: calendar.date(byAdding: .day, value: 45, to: day) ?? day)) }
    private func open(_ date: Date) { withAnimation(.smooth(duration: 0.25)) { day = calendar.startOfDay(for: date); layout = .day } }
    /// To the next or previous day, three days or week.
    private func step(_ count: Int) {
        let days = switch layout { case .agenda, .day: 1; case .timeline: 3; case .week: 7 }
        go(calendar.date(byAdding: .day, value: count * days, to: day) ?? day)
    }
    private func go(_ date: Date) {
        withAnimation(.smooth(duration: 0.35)) {
            if date == first { earliest = nil }
            (day, top) = (date, date)
        }
    }

    // MARK: Week and month

    private var header: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button { withAnimation(.smooth(duration: 0.3)) { showsMonth.toggle() } } label: {
                HStack(spacing: 6) {
                    Text(verbatim: day.formatted(.dateTime.month(.wide).year().locale(AppLanguage.current)).capitalizedFirst).font(.app(.headline)).contentTransition(.numericText())
                    Image(systemName: "chevron.right").font(.app(.footnote).weight(.bold)).rotationEffect(.degrees(showsMonth ? 90 : 0))
                }
                .foregroundStyle(showsMonth ? Color.brand : .ink).frame(minHeight: 44).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .padding(.horizontal, 18)
            .accessibilityHint(showsMonth ? "Shows one week" : "Shows the whole month")
            // A week has its own days on top.
            if layout != .week || showsMonth { PlannerCalendarStrip(day: day, isMonth: showsMonth) { go($0) }.id(first) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.bottom, layout == .week && !showsMonth ? 0 : 8)
        .background(Color.canvas)
        .overlay(alignment: .bottom) { if layout != .week || showsMonth { Rectangle().fill(Color.line).frame(height: 0.5) } }
        .contentShape(.rect)
        .gesture(DragGesture(minimumDistance: 18).onEnded { value in
            guard abs(value.translation.height) > abs(value.translation.width) else { return }
            withAnimation(.smooth(duration: 0.3)) { showsMonth = value.translation.height > 0 }
        })
    }

    // MARK: List

    /// Late tasks are on Today; here the past stays out of sight unless a past day is chosen.
    private var days: [Date] {
        let start = min(first, earliest ?? first, top ?? first, day)
        // As far as four months after the chosen day, also when that is next summer.
        let count = (calendar.dateComponents([.day], from: start, to: max(day, top ?? day)).day ?? 0) + 120
        return (0..<count).compactMap { calendar.date(byAdding: .day, value: $0, to: start) }
    }

    private var agenda: some View {
        ScrollView {
            if store.taskAccess != .granted || store.eventAccess != .granted { PlannerAccessCard().padding(16) }
            if !store.undated.isEmpty, day <= first {
                Button { PlannerSheets.shared.sheet = .undated } label: {
                    HStack(spacing: 10) { Image(systemName: "tray").foregroundStyle(Color.brand); Text(store.undated.count == 1 ? "1 task without a date" : "\(store.undated.count) tasks without a date").foregroundStyle(Color.ink); Spacer(); RowChevron() }
                        .font(.app(.subheadline).weight(.medium)).padding(.horizontal, 18).frame(minHeight: 48).contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
            LazyVStack(alignment: .leading, spacing: 0, pinnedViews: []) {
                ForEach(days, id: \.self) { date in PlannerDaySection(day: date, isAdmin: session.isAdmin).id(date) }
            }
            .scrollTargetLayout()
            .padding(.bottom, 110)
        }
        .scrollPosition(id: $top, anchor: .top)
        .onChange(of: top) { _, value in if let value, value != day { day = value } }
        .reloads { await store.load() }
    }
}

/// One day in the list, with a button to add something to it.
struct PlannerDaySection: View {
    var day: Date
    var isAdmin: Bool
    @Environment(Router.self) private var router
    private var store: PlannerStore { .shared }

    var body: some View {
        let items = store.listed(on: day), key = Format.dayKey(day)
        let sessions = PlanStore.shared.sessions(on: key).filter { $0.status == .planned && !$0.packID.isEmpty }, training = isAdmin ? WorkoutStore.shared.occurrences.filter { $0.date == key && $0.status == .planned && !TrainingCalendar.shared.isListed("gym-" + $0.id) } : []
        // A run that is in the calendar already stands above.
        let runs = isAdmin ? RunStore.shared.planned(on: day).filter { $0.runID == nil && !store.isListed($0.itemID, on: day) } : []
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(verbatim: title).font(.app(.subheadline).weight(.semibold)).foregroundStyle(Calendar.current.isDateInToday(day) ? Color.brand : .inkSoft).accessibilityAddTraits(.isHeader)
                Spacer()
                Button("Add to this day", systemImage: "plus") { PlannerSheets.shared.add(on: day) }.labelStyle(.iconOnly).foregroundStyle(Color.muted).buttonStyle(AreaButtonStyle(width: 48, height: 44)).buttonStyle(.plain)
            }
            .padding(.leading, 18).padding(.trailing, 6)
            ForEach(items) { item in
                PlannerRow(item: item).padding(.leading, 8).padding(.trailing, 16).padding(.vertical, 9)
                if item.id != items.last?.id || !sessions.isEmpty || !training.isEmpty || !runs.isEmpty { Divider().padding(.leading, 54) }
            }
            ForEach(sessions) { item in
                PlannerExtraRow(icon: "graduationcap.fill", tone: .brand, title: item.title, detail: "\(item.time) · \(StudyText.work(item))") { router.show(.study, .study(PlanStore.request(item))) }.padding(.leading, 8).padding(.trailing, 16).padding(.vertical, 8)
            }
            ForEach(training) { item in
                PlannerExtraRow(icon: "figure.strengthtraining.traditional", tone: .success, title: item.focus.isEmpty ? item.name : item.focus, detail: [TrainingReminders.shared.gymTime(on: day) ?? "", loc("\(item.exercises.count) exercises")].filter { !$0.isEmpty }.joined(separator: " · ")) { router.show(.training) }.padding(.leading, 8).padding(.trailing, 16).padding(.vertical, 8)
            }
            ForEach(runs) { item in
                PlannerExtraRow(icon: "figure.run", tone: .success, title: item.title, detail: [TrainingReminders.shared.runTime(item) ?? "", item.hint, item.detail].filter { !$0.isEmpty }.joined(separator: " · ")) { router.show(.training, .runs) }.padding(.leading, 8).padding(.trailing, 16).padding(.vertical, 8)
            }
            Rectangle().fill(Color.line).frame(height: 0.5).padding(.top, items.isEmpty && sessions.isEmpty && training.isEmpty && runs.isEmpty ? 2 : 6)
        }
    }

    private var title: String {
        let calendar = Calendar.current, date = day.formatted(.dateTime.day().month(.abbreviated).locale(AppLanguage.current)), weekday = day.formatted(.dateTime.weekday(.wide).locale(AppLanguage.current)).capitalizedFirst
        if calendar.isDateInToday(day) { return "\(date) · \(loc("Today")) · \(weekday)" }
        if calendar.isDateInTomorrow(day) { return "\(date) · \(loc("Tomorrow")) · \(weekday)" }
        return "\(date) · \(weekday)"
    }
}

/// Seven days, or a month, that can be swiped. Dots show where something is planned.
struct PlannerCalendarStrip: View {
    var day: Date
    var isMonth: Bool
    var choose: (Date) -> Void
    @State private var page = 0
    private let calendar: Calendar = { var calendar = Calendar.current; calendar.firstWeekday = 2; return calendar }()
    private var store: PlannerStore { .shared }

    /// The page is known before the first layout. Set afterwards, a busy phone can stop at another week.
    init(day: Date, isMonth: Bool, choose: @escaping (Date) -> Void) {
        (self.day, self.isMonth, self.choose) = (day, isMonth, choose)
        _page = State(initialValue: page(of: day))
    }

    private static let row: CGFloat = Platform.isMac ? 36 : 46
    private var origin: Date { isMonth ? calendar.dateInterval(of: .month, for: .now)!.start : calendar.dateInterval(of: .weekOfYear, for: .now)!.start }
    private func start(_ page: Int) -> Date { calendar.date(byAdding: isMonth ? .month : .weekOfYear, value: page, to: origin) ?? origin }
    private func page(of date: Date) -> Int {
        let to = isMonth ? calendar.dateInterval(of: .month, for: date)!.start : calendar.dateInterval(of: .weekOfYear, for: date)!.start
        return calendar.dateComponents([isMonth ? .month : .weekOfYear], from: origin, to: to).value(for: isMonth ? .month : .weekOfYear) ?? 0
    }

    var body: some View {
        VStack(spacing: 4) {
            HStack(spacing: 0) {
                ForEach(0..<7, id: \.self) { index in
                    Text(verbatim: calendar.date(byAdding: .day, value: index, to: calendar.dateInterval(of: .weekOfYear, for: .now)!.start)!.formatted(.dateTime.weekday(.narrow).locale(AppLanguage.current))).font(.app(.caption).weight(.semibold)).foregroundStyle(Color.muted).frame(maxWidth: .infinity)
                }
            }
            .padding(.horizontal, 10)
            .accessibilityHidden(true)
            PageTurner(page: $page) { number in grid(start(number)).padding(.horizontal, 10) }
                .frame(height: isMonth ? Self.row * 6 : 48)
                .id(isMonth)
        }
        .onChange(of: isMonth) { page = page(of: day) }
        // The dots of another month need its appointments.
        .onChange(of: page) { _, page in let from = start(page); store.show(DateInterval(start: from, end: calendar.date(byAdding: .day, value: 45, to: from) ?? from)) }
        .onChange(of: day) { _, value in let next = page(of: value); if next != page { page = next } }
    }

    private func grid(_ start: Date) -> some View {
        let from = isMonth ? calendar.dateInterval(of: .weekOfYear, for: start)!.start : start
        return LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: 7), spacing: 0) {
            ForEach(0..<(isMonth ? 42 : 7), id: \.self) { index in cell(calendar.date(byAdding: .day, value: index, to: from) ?? from, month: isMonth ? start : nil) }
        }
    }

    private func cell(_ date: Date, month: Date?) -> some View {
        let isChosen = calendar.isDate(date, inSameDayAs: day), isToday = calendar.isDateInToday(date), isOutside = month.map { !calendar.isDate(date, equalTo: $0, toGranularity: .month) } ?? false
        let items = store.listed(on: date)
        return Button { choose(calendar.startOfDay(for: date)) } label: {
            VStack(spacing: 3) {
                Text(verbatim: "\(calendar.component(.day, from: date))").font(.app(.body).weight(isToday || isChosen ? .bold : .regular).monospacedDigit())
                    .foregroundStyle(isChosen ? .white : isToday ? Color.brand : isOutside || date < calendar.startOfDay(for: .now) ? Color.muted.opacity(isOutside ? 0.5 : 1) : .ink)
                    .frame(width: Platform.isMac ? 26 : 36, height: Platform.isMac ? 26 : 36).background { if isChosen { Circle().fill(Color.brandFill) } }
                HStack(spacing: 3) { ForEach(Array(items.prefix(3).enumerated()), id: \.offset) { Circle().fill($0.element.kind == .task && $0.element.priority != .none ? $0.element.priority.color : $0.element.list.color).frame(width: 4.5, height: 4.5) } }.frame(height: 5).opacity(isOutside ? 0.4 : 1)
            }
            .frame(maxWidth: .infinity, minHeight: Self.row)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: date.formatted(.dateTime.weekday(.wide).day().month(.wide).locale(AppLanguage.current))))
        .accessibilityValue(items.isEmpty ? Text(verbatim: "") : items.count == 1 ? Text("1 item") : Text("\(items.count) items"))
        .accessibilityAddTraits(isChosen ? .isSelected : [])
    }
}
