import Foundation

/// A plan that the user makes: which routines on which days, for how many weeks.
nonisolated struct WorkoutPlan: Codable, Hashable {
    struct Day: Codable, Hashable, Identifiable {
        var id = UUID()
        /// 1 is Monday.
        var weekday: Int
        var routineID: String
        var optional = false
        init(weekday: Int, routineID: String, optional: Bool = false) { self.weekday = weekday; self.routineID = routineID; self.optional = optional }
    }

    var name = ""
    var weeks = 10
    /// In the order of the week. Two workouts on one day keep their own order.
    private(set) var days: [Day] = []
    private(set) var deloadWeeks: [Int] = []

    init(name: String = "", weeks: Int = 10, days: [Day] = [], deloadWeeks: [Int] = []) {
        self.name = name
        self.weeks = weeks
        self.days = days
        self.deloadWeeks = deloadWeeks
        sort()
    }
    init(_ value: JSONValue) {
        self.init(name: value.name.string, weeks: min(max(value.weeks.intOrNil ?? 10, WorkoutLimits.weeks.lowerBound), WorkoutLimits.weeks.upperBound),
                  days: value.days.array.map { Day(weekday: min(max($0.weekday.int, 1), 7), routineID: $0.routine_id.string, optional: $0.optional.bool) },
                  deloadWeeks: value.deload_weeks.array.map(\.int))
    }
    var json: JSONValue {
        ["name": .string(name.trimmed), "weeks": JSONValue(weeks), "deload_weeks": .array(deloadWeeks.map { JSONValue($0) }),
         "days": .array(days.map { ["weekday": JSONValue($0.weekday), "routine_id": .string($0.routineID), "optional": .bool($0.optional)] })]
    }
    /// The same plan, whatever ids the days have on this device.
    func matches(_ other: WorkoutPlan) -> Bool { json == other.json }

    // MARK: Days

    var isFull: Bool { days.count >= WorkoutLimits.days }
    func days(on weekday: Int) -> [Day] { days.filter { $0.weekday == weekday } }

    mutating func add(_ routineID: String, on weekday: Int) {
        guard !isFull else { return }
        days.append(Day(weekday: weekday, routineID: routineID))
        sort()
    }
    mutating func remove(_ id: UUID) { days.removeAll { $0.id == id } }
    mutating func move(_ id: UUID, to weekday: Int) {
        guard let index = days.firstIndex(where: { $0.id == id }) else { return }
        var day = days.remove(at: index)
        day.weekday = weekday
        days.append(day)
        sort()
    }
    mutating func duplicate(_ id: UUID, to weekday: Int) {
        guard !isFull, let day = days.first(where: { $0.id == id }) else { return }
        days.append(Day(weekday: weekday, routineID: day.routineID, optional: day.optional))
        sort()
    }
    mutating func change(_ id: UUID, routineID: String? = nil, optional: Bool? = nil) {
        guard let index = days.firstIndex(where: { $0.id == id }) else { return }
        if let routineID { days[index].routineID = routineID }
        if let optional { days[index].optional = optional }
    }
    private mutating func sort() { days = days.enumerated().sorted { ($0.element.weekday, $0.offset) < ($1.element.weekday, $1.offset) }.map(\.element) }

    // MARK: Weeks

    enum Deload: Hashable {
        case none, every(Int), chosen
        static let choices: [Deload] = [.none, .every(4), .every(5), .every(6), .chosen]
    }
    /// Which rule the deload weeks follow.
    var deload: Deload {
        if deloadWeeks.isEmpty { return .none }
        return [4, 5, 6].first { deloadWeeks == Self.weeks(every: $0, of: weeks) }.map(Deload.every) ?? .chosen
    }
    static func weeks(every step: Int, of weeks: Int) -> [Int] { step > 0 && step <= weeks ? Array(stride(from: step, through: weeks, by: step)) : [] }
    mutating func setDeload(_ rule: Deload) {
        switch rule {
        case .none: deloadWeeks = []
        case .every(let step): deloadWeeks = Self.weeks(every: step, of: weeks)
        case .chosen: break
        }
    }
    mutating func toggleDeload(_ week: Int) {
        if let index = deloadWeeks.firstIndex(of: week) { deloadWeeks.remove(at: index) } else if (1...weeks).contains(week) { deloadWeeks = (deloadWeeks + [week]).sorted() }
    }
    mutating func setWeeks(_ count: Int, rule: Deload) {
        weeks = min(max(count, WorkoutLimits.weeks.lowerBound), WorkoutLimits.weeks.upperBound)
        if case .every = rule { setDeload(rule) } else { deloadWeeks.removeAll { $0 > weeks } }
    }

    // MARK: Checks

    /// Days whose routine was deleted.
    func missing(_ routines: [WorkoutRoutine]) -> [Day] { days.filter { day in !routines.contains { $0.id == day.routineID } } }
    /// What still has to be filled in, or nil when the plan can be saved.
    func problem(_ routines: [WorkoutRoutine]) -> String? {
        if name.trimmed.isEmpty { return loc("Give the plan a name.") }
        if days.isEmpty { return loc("Add a routine to at least one day.") }
        if let day = missing(routines).first { return loc("The routine on \(WorkoutMath.weekday(day.weekday, inSentence: true)) was deleted. Choose another one.") }
        return nil
    }

    struct MuscleSets: Identifiable, Hashable { var name: String; var sets: Int; var optional: Int; var id: String { name }; var all: Int { sets + optional } }
    /// Sets of one week for each muscle group, most sets first.
    func muscles(_ routines: [WorkoutRoutine], _ exercises: [WorkoutExercise]) -> [MuscleSets] {
        let routines = Dictionary(routines.map { ($0.id, $0) }, uniquingKeysWith: { $1 }), exercises = Dictionary(exercises.map { ($0.id, $0) }, uniquingKeysWith: { $1 })
        var found: [String: MuscleSets] = [:]
        for day in days {
            for item in routines[day.routineID]?.exercises ?? [] {
                let name = [exercises[item.exerciseID]?.muscle ?? "", item.muscle].first { !$0.isEmpty } ?? loc("Other")
                var sets = found[name] ?? MuscleSets(name: name, sets: 0, optional: 0)
                if day.optional { sets.optional += item.sets } else { sets.sets += item.sets }
                found[name] = sets
            }
        }
        return found.values.sorted { ($1.all, $0.name) < ($0.all, $1.name) }
    }

    // MARK: Templates

    /// The four workouts of the first weeks of the built-in plan, on the days of the profile.
    static func builtIn(_ routines: [WorkoutRoutine], days: [String: Int]) -> WorkoutPlan {
        let weekdays = ["A": 1, "B": 3, "C": 5, "D": 6].merging(days) { $1 }
        let first = routines.filter { $0.seeded && $0.block == 1 }.sorted { $0.day < $1.day }
        return WorkoutPlan(name: loc("Full body"), weeks: 10, days: first.map { Day(weekday: weekdays[$0.day] ?? 1, routineID: $0.id, optional: $0.optional) }, deloadWeeks: [5])
    }

    /// What a running built-in plan looks like as a plan of your own: the workouts of this week with the routines behind them.
    static func current(_ cycle: WorkoutCycle, _ occurrences: [WorkoutOccurrence], week: Int) -> WorkoutPlan {
        if let plan = cycle.plan { return plan }
        let days = occurrences.filter { $0.week == week }.compactMap { item -> Day? in
            guard let date = Format.day(item.date) else { return nil }
            var calendar = Calendar(identifier: .iso8601)
            calendar.timeZone = .current
            return Day(weekday: (calendar.component(.weekday, from: date) + 5) % 7 + 1, routineID: item.sourceID, optional: item.optional)
        }
        let deload = Set(occurrences.filter { $0.phase == "Semi-deload" }.map(\.week)).sorted()
        return WorkoutPlan(name: loc("Full body"), weeks: cycle.weekCount, days: days, deloadWeeks: deload)
    }
}

extension WorkoutOccurrence {
    /// The routine that this planned workout comes from. The built-in plan only has a block and a day.
    nonisolated var sourceID: String { routineID ?? WorkoutFlow.builtInID(day: day, week: week, block: block) }
}
extension WorkoutSession {
    /// The routine that this workout was started from, also when it was started from the plan. Empty for an empty workout.
    nonisolated var sourceID: String { !routineID.isEmpty ? routineID : occurrenceID.isEmpty || day.isEmpty ? "" : WorkoutFlow.builtInID(day: day, week: week, block: nil) }
}

nonisolated extension WorkoutFlow {
    /// The website's id of a built-in routine (occurrence_routine_id).
    static func builtInID(day: String, week: Int, block: Int?) -> String { "baseline-b\(block.flatMap { $0 > 0 ? $0 : nil } ?? (week <= 5 ? 1 : 2))-\(day.lowercased())" }

    // MARK: Finishing

    enum Finish: Equatable { case save, tooShort, noSets, noSetsAndShort }
    /// What the main button at the end does.
    static func finish(sets done: Int, minutes: Int) -> Finish {
        let isShort = minutes < WorkoutLimits.minutes
        return done == 0 ? (isShort ? .noSetsAndShort : .noSets) : isShort ? .tooShort : .save
    }
}

extension WorkoutCycle {
    enum Phase { case upcoming, running, finished }
    nonisolated func phase(on date: Date = .now) -> Phase { let today = Format.dayKey(date); return today < startMonday ? .upcoming : today > endDate && !endDate.isEmpty ? .finished : .running }
    /// "Week 3 of 12", or when it starts.
    func progress(on date: Date = .now) -> String {
        switch phase(on: date) {
        case .upcoming: loc("Starts \(WorkoutFormat.date(startMonday))")
        case .running: loc("Week \(WorkoutMath.week(of: startMonday, weeks: weekCount, on: date)) of \(weekCount)")
        case .finished: loc("Finished on \(WorkoutFormat.planDate(endDate))")
        }
    }
}
