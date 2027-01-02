import Foundation
import Observation
import SwiftUI
import UserNotifications

/// The focus timer and its history. The website has no focus timer, so this stays on the
/// device: one file per account, kept when the user signs out.
@Observable
final class FocusStore {
    static let shared = FocusStore()
    /// Shorter attempts are not worth a line in the history.
    static let minimum = 60.0

    private nonisolated struct Saved: Codable {
        var settings = FocusSettings()
        var labels: [FocusLabel] = []
        var records: [FocusRecord] = []
        var run: FocusRun?
        var cycle = FocusCycle()
        var mode = FocusMode.pomodoro
        var labelID = FocusLabel.general.id
        /// The task that is being worked on.
        var subject: String?
        /// The appointment that the timer follows, and one the user does not want to follow.
        var link: FocusLink?
        var ignored: String?
    }

    private var saved = Saved()
    /// Goes up when a round or break ends, for haptics.
    private(set) var finishedCount = 0
    @ObservationIgnored private var uid = ""
    @ObservationIgnored private var waiting: Task<Void, Never>?
    @ObservationIgnored private let files = DispatchQueue(label: "focus-files", qos: .utility)

    var run: FocusRun? { saved.run }
    var records: [FocusRecord] { saved.records }
    var nextPhase: FocusPhase { saved.mode == .stopwatch ? .focus : saved.cycle.next }
    /// Rounds done and rounds until the long break.
    var rounds: (done: Int, of: Int) { (saved.cycle.rounds, saved.settings.roundsBeforeLongBreak) }
    var mode: FocusMode {
        get { saved.run?.mode ?? saved.mode }
        set { guard saved.run == nil else { return }; saved.mode = newValue; save() }
    }
    var settings: FocusSettings {
        get { saved.settings }
        set { saved.settings = newValue; save(); updateScreen() }
    }
    var labels: [FocusLabel] { [.general] + saved.labels.filter { !$0.isArchived } }
    var label: FocusLabel { label(saved.labelID) }
    var subject: String { saved.link?.title ?? saved.subject ?? "" }
    var link: FocusLink? { saved.link }
    /// What the time goes to: the appointment or task, or else the label.
    var title: String { subject.isEmpty ? FocusText.name(label) : subject }
    /// Uses the timer for one task. Its name is kept with the time.
    func focus(on subject: String) {
        if let link = saved.link { saved.ignored = link.itemID }
        saved.link = nil
        saved.subject = subject.isEmpty ? nil : subject
        save()
    }
    func follow(_ link: FocusLink) {
        (saved.link, saved.subject, saved.ignored) = (link, nil, nil)
        saved.link?.isChosen = true
        save()
    }
    /// The usual length instead of the time of the appointment.
    func dropLinkTime() { guard saved.link?.end != nil, saved.link?.usesUsualLength != true else { return }; saved.link?.usesUsualLength = true; save() }
    /// Takes over what the calendar says now. What was chosen by hand stays, and a running timer is left alone.
    func followCalendar(_ items: [PlannerItem], now: Date = .now) {
        guard saved.run == nil else { return }
        if let link = saved.link, link.end ?? .distantFuture <= now || !saved.settings.followsCalendar && link.isChosen != true { saved.link = nil; save() }
        guard saved.settings.followsCalendar, saved.subject == nil, saved.link?.isChosen != true, let found = FocusLink.current(items, now: now), found.itemID != saved.ignored, found.itemID != saved.link?.itemID else { return }
        saved.link = found
        save()
    }
    /// The length of what starts next.
    func nextSeconds(at now: Date = .now) -> Double {
        guard saved.mode == .pomodoro else { return 0 }
        return nextPhase == .focus ? saved.link?.seconds(at: now) ?? saved.settings.seconds(.focus) : saved.settings.seconds(nextPhase)
    }
    func label(_ id: String) -> FocusLabel { saved.labels.first { $0.id == id } ?? .general }

    // MARK: Account

    func activate() {
        let account = AuthStore.shared.isSignedIn ? AuthStore.shared.account?.uid ?? "" : ""
        guard account != uid else { settle(); return }
        waiting?.cancel()
        uid = account
        saved = Saved()
        if !uid.isEmpty, let data = try? Data(contentsOf: file) {
            if let value = try? JSONDecoder().decode(Saved.self, from: data) { saved = value } else {
                // Keep a file that cannot be read instead of writing over someone's history.
                try? FileManager.default.moveItem(at: file, to: file.deletingPathExtension().appendingPathExtension("unreadable-\(Int(Date.now.timeIntervalSince1970)).json"))
            }
        }
        settle()
        schedule()
        updateScreen()
    }

    private var file: URL {
        let folder = URL.applicationSupportDirectory.appending(path: "Focus")
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appending(path: "\(uid.fileNameSafe).json")
    }

    private func save() {
        guard !uid.isEmpty else { return }
        let copy = saved, target = file
        files.async { try? JSONEncoder().encode(copy).write(to: target, options: .atomic) }
    }

    // MARK: Timer

    /// What every Start button does, also in the menu bar: it takes the appointment of this moment, and then starts.
    func startNow(_ items: [PlannerItem] = PlannerStore.shared.items(on: .now), at date: Date = .now) {
        followCalendar(items, now: date)
        start(at: date)
    }
    func start(at date: Date = .now) {
        guard saved.run == nil else { return }
        begin(nextPhase, at: date)
        askForNotifications()
    }
    func pause(at date: Date = .now) {
        settle(at: date)
        saved.run?.pause(at: date)
        changed()
    }
    func resume(at date: Date = .now) {
        saved.run?.resume(at: date)
        changed()
    }

    /// Stops before the end. Focus time is saved unless `keep` is false or it is too short.
    @discardableResult
    func stop(keep: Bool = true, at date: Date = .now) -> Bool {
        settle(at: date)
        guard let run = saved.run else { return false }
        let seconds = run.elapsed(at: date)
        let keeps = keep && run.phase == .focus && seconds >= Self.minimum
        if keeps { add(run, seconds: seconds, end: run.lastMoment(at: date), isComplete: false) }
        if run.phase.isBreak { saved.cycle.finish(run.phase, roundsBeforeLongBreak: saved.settings.roundsBeforeLongBreak) }
        saved.run = nil
        changed()
        return keeps
    }

    func skipBreak() {
        if saved.run != nil { stop() } else if saved.cycle.next.isBreak {
            saved.cycle.finish(saved.cycle.next, roundsBeforeLongBreak: saved.settings.roundsBeforeLongBreak)
            save()
        }
    }

    /// Closes what has reached its end, also when that happened while the app was not running.
    func settle(at date: Date = .now) {
        var didFinish = false
        while let run = saved.run, let end = run.endsAt, end <= date {
            didFinish = true
            saved.run = nil
            if run.phase == .focus { add(run, seconds: run.planned, end: end, isComplete: true) }
            saved.cycle.finish(run.phase, roundsBeforeLongBreak: saved.settings.roundsBeforeLongBreak)
            if run.phase == .focus, saved.settings.startsBreaks { begin(saved.cycle.next, at: end) }
            // Only when someone is there: time that nobody spent must not end up in the history.
            else if run.phase.isBreak, saved.settings.startsFocus, date.timeIntervalSince(end) < 5 { begin(.focus, at: end) }
        }
        freshen(at: date)
        guard didFinish else { return }
        finishedCount += 1
        changed()
    }
    /// The rounds of yesterday are over in the morning, and a break that nobody took is not still to come.
    private func freshen(at date: Date) {
        guard saved.run == nil, saved.cycle != FocusCycle() else { return }
        guard let last = saved.records.map(\.end).max(), Calendar.current.isDate(last, inSameDayAs: date) || date.timeIntervalSince(last) < 4 * 3600 else { saved.cycle = FocusCycle(); save(); return }
        let next = saved.cycle.next
        guard next.isBreak, date.timeIntervalSince(last) > saved.settings.seconds(next) + 1800 else { return }
        saved.cycle.finish(next, roundsBeforeLongBreak: saved.settings.roundsBeforeLongBreak)
        save()
    }

    private func begin(_ phase: FocusPhase, at date: Date) {
        // A round that starts by itself can come after the appointment. The time then belongs to nothing or to the next one.
        if phase == .focus, let end = saved.link?.end, end <= date { saved.link = nil }
        saved.run = FocusRun(mode: saved.mode, phase: phase, planned: saved.mode == .stopwatch ? 0 : phase == .focus ? saved.link?.seconds(at: date) ?? saved.settings.seconds(phase) : saved.settings.seconds(phase), at: date)
        changed()
    }

    private func add(_ run: FocusRun, seconds: Double, end: Date, isComplete: Bool) {
        saved.records.append(FocusRecord(start: run.startedAt, end: end, seconds: seconds, source: run.mode == .stopwatch ? .stopwatch : .pomodoro, labelID: saved.labelID, note: subject, isComplete: isComplete))
    }

    private func changed() {
        save()
        schedule()
        updateScreen()
    }

    private func updateScreen() { ScreenAwake.set("focus", saved.settings.keepsScreenOn && saved.run?.isPaused == false) }

    /// Waits for the end while the app is open and leaves a notification for when it is not.
    private func schedule() {
        waiting?.cancel()
        Self.bell.async { UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: ["focus-1", "focus-2"]) }
        guard let run = saved.run, let end = run.endsAt, end > .now else { return }
        waiting = Task { [weak self] in
            // Without a tolerance of its own a long sleep can end many seconds late, and then the next round would not start.
            // The extra second leaves the notification its moment, because `settle` takes it back.
            try? await Task.sleep(for: .seconds(max(0, end.timeIntervalSinceNow) + 1), tolerance: .zero)
            if !Task.isCancelled { self?.settle() }
        }
        notify("focus-1", at: end, phase: run.phase)
        if run.phase == .focus, saved.settings.startsBreaks {
            var cycle = saved.cycle
            cycle.finish(.focus, roundsBeforeLongBreak: saved.settings.roundsBeforeLongBreak)
            notify("focus-2", at: end.addingTimeInterval(saved.settings.seconds(cycle.next)), phase: cycle.next)
        }
    }

    private func notify(_ id: String, at date: Date, phase: FocusPhase) {
        let content = UNMutableNotificationContent()
        content.title = phase == .focus ? loc("Focus time is over") : loc("The break is over")
        content.body = phase == .focus ? loc("\(FocusText.duration(saved.run?.planned ?? saved.settings.seconds(.focus))) saved. Take a break.") : loc("Ready for the next round?")
        content.sound = saved.settings.hasSound ? .default : nil
        content.interruptionLevel = .active
        content.userInfo = ["focus": true]
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, date.timeIntervalSinceNow), repeats: false)
        nonisolated(unsafe) let request = UNNotificationRequest(identifier: id, content: content, trigger: trigger)
        Self.bell.async { UNUserNotificationCenter.current().add(request) }
    }
    /// The first word with the system about notifications takes a while. Here they stay in order: first away with the old ones, then the new.
    private static let bell = DispatchQueue(label: "com.lectureprocessor.focus-bell", qos: .userInitiated)

    private func askForNotifications() {
        #if DEBUG
        if UserDefaults.standard.bool(forKey: "LPAutoSignIn") { return }
        #endif
        guard saved.mode == .pomodoro else { return }
        Task { if await Platform.askForNotifications() { schedule() } }
    }

    // MARK: Labels and history

    func select(_ label: FocusLabel) { saved.labelID = label.id; save() }
    func put(_ label: FocusLabel) {
        guard label.id != FocusLabel.general.id else { return }
        if let index = saved.labels.firstIndex(where: { $0.id == label.id }) { saved.labels[index] = label } else { saved.labels.append(label) }
        save()
    }
    /// History keeps its label, so the label is only hidden from the list when it has been used.
    func remove(_ label: FocusLabel) {
        guard let index = saved.labels.firstIndex(where: { $0.id == label.id }) else { return }
        if saved.records.contains(where: { $0.labelID == label.id }) { saved.labels[index].isArchived = true } else { saved.labels.remove(at: index) }
        if saved.labelID == label.id { saved.labelID = FocusLabel.general.id }
        save()
    }

    func put(_ record: FocusRecord) {
        if let index = saved.records.firstIndex(where: { $0.id == record.id }) { saved.records[index] = record } else { saved.records.append(record) }
        saved.records.sort { $0.start < $1.start }
        save()
    }
    func remove(_ record: FocusRecord) { saved.records.removeAll { $0.id == record.id }; save() }

    /// The current focus round counts too, so totals move while the timer runs.
    func recordsWithRun(at date: Date) -> [FocusRecord] {
        guard let run, run.phase == .focus else { return records }
        let seconds = run.elapsed(at: date)
        return seconds < 1 ? records : records + [FocusRecord(id: "run", start: run.startedAt, end: max(run.lastMoment(at: date), run.startedAt.addingTimeInterval(1)), seconds: seconds, source: .stopwatch, labelID: saved.labelID)]
    }
    func today(at date: Date) -> Double {
        let calendar = Calendar.current
        guard let day = calendar.dateInterval(of: .day, for: date) else { return 0 }
        return FocusStatistics(calendar: calendar).seconds(recordsWithRun(at: date), in: day)
    }

    /// One line per record, for a spreadsheet.
    var spreadsheet: SpreadsheetText {
        let format = Date.ISO8601FormatStyle(timeZone: .current)
        return SpreadsheetText(header: ["Start", "End", "Minutes", "Label", "Type", "Note"], rows: records.sorted { $0.start < $1.start }.map { record in
            [record.start.formatted(format), record.end.formatted(format), String(Int((record.seconds / 60).rounded())), FocusText.name(label(record.labelID)), record.source.rawValue, record.note]
        })
    }

    #if DEBUG
    /// Fills the history for screenshots: `-LPFocus sample`.
    func fillSample() {
        guard AppConfig.usesPreviewServer, records.isEmpty else { return }
        let anatomy = FocusLabel(name: "Anatomy", color: 1), thesis = FocusLabel(name: "Thesis", color: 2)
        saved.labels = [anatomy, thesis]
        let calendar = Calendar.current, today = calendar.startOfDay(for: .now)
        for back in 0..<40 where back % 6 != 4 {
            guard let day = calendar.date(byAdding: .day, value: -back, to: today) else { continue }
            for round in 0..<(1 + back * 7 % 4) {
                let start = day.addingTimeInterval(Double(8 + round * 2) * 3600 + Double(back % 3) * 900), minutes = Double([60, 45, 25, 50][(back + round) % 4])
                guard start.addingTimeInterval(minutes * 60) < .now else { continue }
                saved.records.append(FocusRecord(start: start, end: start.addingTimeInterval(minutes * 60 + 120), seconds: minutes * 60, source: round % 3 == 2 ? .stopwatch : .pomodoro,
                                                 labelID: [FocusLabel.general.id, anatomy.id, thesis.id][(back + round) % 3], isComplete: true))
            }
        }
        saved.records.sort { $0.start < $1.start }
        save()
    }
    #endif
}
