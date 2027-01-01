import Foundation

/// A JSON value for payloads whose shape is open, such as admin reports.
/// Reads never fail: a missing key gives `.null`.
@dynamicMemberLookup
nonisolated enum JSONValue: Codable, Hashable, Sendable, ExpressibleByStringLiteral, ExpressibleByBooleanLiteral,
    ExpressibleByIntegerLiteral, ExpressibleByFloatLiteral, ExpressibleByArrayLiteral, ExpressibleByDictionaryLiteral, ExpressibleByNilLiteral {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    /// For a value inside another type. A wrong guess costs a hundred times more than a right one, so what there is most of goes first.
    /// Read a whole file or answer with `init(json:)`, which does not have to guess.
    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() { self = .null }
        else if let value = try? container.decode(String.self) { self = .string(value) }
        else if let value = try? container.decode(Double.self) { self = .number(value) }
        else if let value = try? container.decode([String: JSONValue].self) { self = .object(value) }
        else if let value = try? container.decode([JSONValue].self) { self = .array(value) }
        else { self = .bool(try container.decode(Bool.self)) }
    }

    /// Reads a file or an answer. Nil when it is not JSON.
    init?(json data: Data) {
        guard let value = JSONReader.read(data) else { return nil }
        self = value
    }

    /// Reads an answer away from the main thread, because a full study history or training log is large.
    @concurrent
    static func read(_ data: Data) async -> JSONValue { JSONValue(json: data) ?? .null }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null: try container.encodeNil()
        case .bool(let value): try container.encode(value)
        case .number(let value):
            if value.rounded() == value, abs(value) < 9e15 { try container.encode(Int64(value)) } else { try container.encode(value) }
        case .string(let value): try container.encode(value)
        case .array(let value): try container.encode(value)
        case .object(let value): try container.encode(value)
        }
    }

    init(stringLiteral value: String) { self = .string(value) }
    init(booleanLiteral value: Bool) { self = .bool(value) }
    init(integerLiteral value: Int) { self = .number(Double(value)) }
    init(floatLiteral value: Double) { self = .number(value) }
    init(arrayLiteral elements: JSONValue...) { self = .array(elements) }
    init(dictionaryLiteral elements: (String, JSONValue)...) { self = .object(Dictionary(elements, uniquingKeysWith: { $1 })) }
    init(nilLiteral: ()) { self = .null }

    init(_ value: String) { self = .string(value) }
    init(_ value: Int) { self = .number(Double(value)) }
    init(_ value: Double) { self = .number(value) }
    init(_ value: Bool) { self = .bool(value) }
    init(_ value: [String]) { self = .array(value.map(JSONValue.string)) }

    subscript(dynamicMember key: String) -> JSONValue { self[key] }
    subscript(key: String) -> JSONValue {
        get { if case .object(let value) = self { value[key] ?? .null } else { .null } }
        set {
            var object: [String: JSONValue] = if case .object(let value) = self { value } else { [:] }
            object[key] = newValue
            self = .object(object)
        }
    }
    subscript(index: Int) -> JSONValue {
        if case .array(let value) = self, value.indices.contains(index) { value[index] } else { .null }
    }

    var isNull: Bool { self == .null }
    var string: String {
        switch self {
        case .string(let value): value
        case .number(let value): value.rounded() == value && abs(value) < 9e15 ? String(Int64(value)) : String(value)
        case .bool(let value): value ? "true" : "false"
        default: ""
        }
    }
    var stringOrNil: String? { let value = string; return value.isEmpty ? nil : value }
    var double: Double {
        switch self {
        case .number(let value): value
        case .string(let value): Double(value) ?? 0
        case .bool(let value): value ? 1 : 0
        default: 0
        }
    }
    var doubleOrNil: Double? {
        switch self {
        case .number(let value): value
        case .string(let value): Double(value)
        default: nil
        }
    }
    var int: Int { let value = double; return value.isFinite && abs(value) < 9e15 ? Int(value) : 0 }
    var intOrNil: Int? { doubleOrNil.flatMap { $0.isFinite && abs($0) < 9e15 ? Int($0) : nil } }
    var bool: Bool {
        switch self {
        case .bool(let value): value
        case .number(let value): value != 0
        case .string(let value): ["true", "1", "yes"].contains(value.lowercased())
        default: false
        }
    }
    var array: [JSONValue] { if case .array(let value) = self { value } else { [] } }
    var object: [String: JSONValue] { if case .object(let value) = self { value } else { [:] } }
    var strings: [String] { array.map(\.string) }
    /// Seconds since 1970, as every timestamp in the API.
    var date: Date? { double > 0 ? Date(timeIntervalSince1970: double) : nil }
}
