import PhotosUI
import SwiftUI

/// Two ways to add a run: from screenshots, or by hand.
struct RunAddSheet: View {
    @State private var items: [PhotosPickerItem] = []
    @State private var isLoading = false
    @State private var isTyping = false
    @State private var assistant = AssistantModel.shared
    @Environment(Router.self) private var router
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Screen(spacing: 20) {
                VStack(alignment: .leading, spacing: 14) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("With screenshots").font(.app(.title3).bold()).foregroundStyle(Color.ink)
                        Text(assistant.hasKey ? "\(assistant.provider.name) reads them and compares the run with your earlier training. You check it before it is saved." : "\(assistant.provider.name) reads them. You check the numbers before they are saved.").font(.app(.subheadline)).foregroundStyle(Color.muted)
                    }
                    if assistant.hasKey {
                        PhotosPicker(selection: $items, maxSelectionCount: 8, matching: .images) { Group { if isLoading { ProgressView().tint(.white) } else { Label("Choose screenshots", systemImage: "photo.on.rectangle") } }.frame(maxWidth: .infinity) }.buttonStyle(.primary).disabled(isLoading)
                    } else {
                        Button("Read with \(assistant.provider.name)", systemImage: "arrow.up.forward.app") { AssistantDesk.shared.start(.runs, router: router) { dismiss() } }.buttonStyle(.primary)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .card()
                VStack(alignment: .leading, spacing: 12) {
                    Text("Which screenshots").font(.app(.headline)).foregroundStyle(Color.ink)
                    tip("1.circle.fill", "Huawei Health, Segments", "Pace, heart rate and steps for each kilometre. The most useful one.")
                    tip("2.circle.fill", "Huawei Health, Details", "Date, distance, time, climb, VO2max and recovery time.")
                    tip("3.circle.fill", "Strava, Heart Rate Zones", "Once is enough, for your maximum heart rate.")
                    Text("Map, cadence, ground contact time and balance are not needed. With Strava only: the overview and Splits.").font(.app(.footnote)).foregroundStyle(Color.muted)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .card()
                Button("Fill in yourself", systemImage: "pencil") { isTyping = true }.buttonStyle(.secondary)
            }
            .navigationTitle("Add run")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { CloseButton { dismiss() } } }
            .navigationDestination(isPresented: $isTyping) { RunForm(run: RunLog(date: .now, km: 0, seconds: 0), isNew: true) { dismiss() } }
        }
        .onChange(of: items) { _, items in guard !items.isEmpty else { return }; Task { await read(items) } }
        .overlay { ToastOverlay() }
    }

    private func tip(_ icon: String, _ title: LocalizedStringKey, _ detail: LocalizedStringKey) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: icon).foregroundStyle(Color.brand)
            VStack(alignment: .leading, spacing: 1) { Text(title).font(.app(.subheadline).weight(.semibold)).foregroundStyle(Color.ink); Text(detail).font(.app(.footnote)).foregroundStyle(Color.muted) }
        }
        .accessibilityElement(children: .combine)
    }

    private func read(_ items: [PhotosPickerItem]) async {
        isLoading = true
        defer { isLoading = false }
        var files: [AssistantFile] = []
        for item in items { if let data = try? await item.loadTransferable(type: Data.self), let image = PlatformImage(data: data), let file = AssistantFile.image(image, number: files.count + 1) { files.append(file) } }
        guard !files.isEmpty else { self.items = []; Toasts.shared.show(loc("This file could not be opened."), error: true); return }
        assistant.reset()
        assistant.send(AssistantJob.runs.prompt, files: files, title: AssistantJob.runs.title)
        await openAssistant()
    }
    /// The assistant is a sheet of the main screen, so this one has to be gone first.
    private func openAssistant() async {
        dismiss()
        try? await Task.sleep(for: .milliseconds(600))
        router.openAssistant(from: .training)
    }
}

struct RunEditor: View {
    var run: RunLog
    init(_ run: RunLog) { self.run = run }
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            RunForm(run: run, isNew: false) { dismiss() }
        }
    }
}

extension View {
    /// Asks before a form closes with something in it that was not saved.
    func asksToDiscard(_ asks: Binding<Bool>, isChanged: Bool, leave: @escaping () -> Void) -> some View {
        interactiveDismissDisabled(isChanged)
            .alert("Discard your changes?", isPresented: asks) { Button("Discard changes", role: .destructive, action: leave); Button("Cancel", role: .cancel) {} }
    }
}

struct RunForm: View {
    @State var run: RunLog
    var isNew: Bool
    var onDone: () -> Void
    @State private var km = ""
    @State private var time = ""
    @State private var rate = ""
    @State private var original: [String]?
    @State private var asksToLeave = false
    @Environment(\.dismiss) private var dismiss

    private var filled: [String] { ["\(Int(run.date.timeIntervalSince1970 / 60))", run.kind.rawValue, run.notes, km, time, rate] }
    private var isChanged: Bool { original.map { $0 != filled } ?? false }
    private var distance: Double { WorkoutFormat.parse(km) ?? 0 }
    private var seconds: Int { RunForm.seconds(time) }
    private var isValid: Bool { distance > 0 && seconds > 0 && (120.0...1800).contains(Double(seconds) / distance) }

    /// "59:06" or "1:02:30".
    nonisolated static func seconds(_ text: String) -> Int {
        let parts = text.split(whereSeparator: { ":.,".contains($0) }).map { Int($0) ?? -1 }
        guard (2...3).contains(parts.count), parts.allSatisfy({ $0 >= 0 }), parts.dropFirst().allSatisfy({ $0 < 60 }) else { return 0 }
        return parts.reduce(0) { $0 * 60 + $1 }
    }

    var body: some View {
        Form {
            Group {
                Section {
                    DatePicker("Date", selection: $run.date, in: ...Date.now)
                    Picker("Kind of run", selection: $run.kind) { ForEach(RunKind.allCases) { Text($0.name).tag($0) } }
                }
                Section {
                    LabeledContent("Distance (km)") { TextField("10,5", text: $km).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                    LabeledContent("Time") { TextField("59:06", text: $time).keyboardType(.numbersAndPunctuation).multilineTextAlignment(.trailing) }
                    LabeledContent("Average heart rate") { TextField("Optional", text: $rate).keyboardType(.numberPad).multilineTextAlignment(.trailing) }
                } footer: { if isValid { Text("Pace \(RunFormat.pace(Double(seconds) / distance))/km") } else { Text("Write the time as minutes:seconds or hours:minutes:seconds.") } }
                Section("Notes") { TextField("How it felt, weather, shoes", text: $run.notes, axis: .vertical).lineLimit(3...8) }
            }
            .listRowBackground(Color.row)
        }
        .appBackground()
        .navigationTitle(isNew ? "New run" : "Edit run")
        .navigationBarTitleDisplayMode(.inline)
        // A new run is a page of the sheet with the screenshots, so it goes back there.
        .navigationBarBackButtonHidden(isChanged)
        .toolbar {
            if !isNew || isChanged { ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { if isChanged { asksToLeave = true } else { dismiss() } } } }
            ToolbarItem(placement: .confirmationAction) { ConfirmButton("Save") { save() }.disabled(!isValid) }
        }
        .asksToDiscard($asksToLeave, isChanged: isChanged) { dismiss() }
        .onAppear {
            guard original == nil else { return }
            if !isNew {
                km = run.km.formatted(.number.grouping(.never).precision(.fractionLength(0...2)).locale(AppLanguage.current))
                time = run.seconds > 0 ? Format.duration(Double(run.seconds)) : ""
                rate = run.heartRate.map(String.init) ?? ""
            }
            original = filled
        }
    }

    private func save() {
        // Splits belong to the old distance and time.
        if !isNew, abs(distance - run.km) > 0.05 || abs(seconds - run.seconds) > 5 { run.splits = []; run.isAsPlanned = nil }
        (run.km, run.seconds, run.heartRate) = (distance, seconds, Int(rate).flatMap { (60...230).contains($0) ? $0 : nil })
        RunStore.shared.save(run)
        onDone()
    }
}

struct RunRaceDraft: Identifiable {
    var race: RunRace
    var isNew: Bool
    var id: String { race.id }
    init() { race = RunRace(name: "", date: Calendar.current.date(byAdding: .month, value: 3, to: .now) ?? .now, km: 21.1); isNew = true }
    init(_ race: RunRace) { self.race = race; isNew = false }
}

struct RunRaceEditor: View {
    @State var draft: RunRaceDraft
    @State private var km = ""
    @State private var goal = ""
    @State private var showsPlan = false
    @State private var asksToDelete = false
    @State private var original: [String]?
    @State private var asksToLeave = false
    @Environment(\.dismiss) private var dismiss

    init(draft: RunRaceDraft) { _draft = State(initialValue: draft) }
    private var filled: [String] { [draft.race.name, Format.dayKey(draft.race.date), draft.race.notes, km, goal] }
    private var isChanged: Bool { original.map { $0 != filled } ?? false }
    private var distance: Double { WorkoutFormat.parse(km) ?? 0 }
    private var goalSeconds: Int? { Self.goal(goal, km: distance) }
    private var isValid: Bool { !draft.race.name.trimmed.isEmpty && distance >= 0.4 && (goal.trimmed.isEmpty || goalSeconds != nil) }
    /// "3:55" for a marathon is hours and minutes, and for five kilometres it is nothing.
    nonisolated static func goal(_ text: String, km: Double) -> Int? {
        let seconds = RunForm.seconds(text), isShort = text.split(whereSeparator: { ":.,".contains($0) }).count == 2
        return [seconds, isShort ? seconds * 60 : 0].first { km > 0 && (120.0...1800).contains(Double($0) / km) }
    }

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    Section {
                        TextField("Name of the race", text: $draft.race.name)
                        DatePicker("Date", selection: $draft.race.date, in: Date.now..., displayedComponents: .date)
                    }
                    Section {
                        LabeledContent("Distance (km)") { TextField("21,1", text: $km).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                        LabeledContent("Goal time") { TextField("Just finish", text: $goal).keyboardType(.numbersAndPunctuation).multilineTextAlignment(.trailing) }
                    } footer: { if let goalSeconds { Text("Pace \(RunFormat.pace(Double(goalSeconds) / distance))/km") } else { Text("Write the time as hours:minutes:seconds, or leave it empty.") } }
                    Section("Notes") { TextField("Course, hills, plans", text: $draft.race.notes, axis: .vertical).lineLimit(2...6) }
                    if !draft.isNew {
                        Section { Button("Make a running plan", systemImage: "calendar.badge.plus") { if isValid { save() }; showsPlan = true } }
                        Section { DeleteButton("Delete race") { asksToDelete = true } }
                    }
                }
                .listRowBackground(Color.row)
            }
            .appBackground()
            .sheet(isPresented: $showsPlan) { RunPlanSetup(race: draft.race) }
            .alert("Delete this race?", isPresented: $asksToDelete) {
                Button("Delete race", role: .destructive) { RunStore.shared.delete(draft.race); dismiss() }
                if hasPlan { Button("Delete race and running plan", role: .destructive) { RunStore.shared.delete(draft.race, withPlan: true); dismiss() } }
                Button("Cancel", role: .cancel) {}
            } message: { if hasPlan { Text("Your running plan works towards this race. The training in it stays, unless you delete that too.") } else { Text("Your running plan stays as it is.") } }
            .navigationTitle(draft.isNew ? "New race" : "Race")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { CloseButton("Cancel") { if isChanged { asksToLeave = true } else { dismiss() } } }
                ToolbarItem(placement: .confirmationAction) { ConfirmButton("Save") { save(); dismiss() }.disabled(!isValid) }
            }
            .asksToDiscard($asksToLeave, isChanged: isChanged) { dismiss() }
            .onAppear {
                guard original == nil else { return }
                km = draft.race.km.formatted(.number.grouping(.never).precision(.fractionLength(0...2)).locale(AppLanguage.current))
                goal = draft.race.goalSeconds.map { Format.duration(Double($0)) } ?? ""
                original = filled
            }
        }
    }

    private var hasPlan: Bool { RunStore.shared.planRace?.id == draft.race.id && !RunStore.shared.coming.isEmpty }

    private func save() {
        draft.race.km = distance
        draft.race.goalSeconds = goalSeconds
        RunStore.shared.save(draft.race)
        original = filled
    }
}
