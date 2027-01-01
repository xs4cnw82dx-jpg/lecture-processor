import Foundation

/// Reads JSON straight into `JSONValue`. `JSONDecoder` has to ask for a type, and each wrong guess makes an error with the whole path
/// to that place. For a value of any shape that is most of the work: a training log took half a second.
nonisolated struct JSONReader {
    private let bytes: UnsafeBufferPointer<UInt8>
    private var at = 0
    private static let maxDepth = 500

    /// Nil when it is not JSON. What this does not understand gets a second chance with the decoder of the system.
    static func read(_ data: Data) -> JSONValue? {
        guard !data.isEmpty else { return nil }
        let value = data.withUnsafeBytes { raw -> JSONValue? in
            var reader = JSONReader(bytes: raw.bindMemory(to: UInt8.self))
            if raw.starts(with: [0xEF, 0xBB, 0xBF]) { reader.at = 3 }
            guard let value = reader.value(0) else { return nil }
            reader.skipSpace()
            // Not with `? :`. Next to a `JSONValue`, `nil` means the value `null`.
            guard reader.at == raw.count else { return nil }
            return value
        }
        return value ?? (try? JSONDecoder().decode(JSONValue.self, from: data))
    }

    private init(bytes: UnsafeBufferPointer<UInt8>) { self.bytes = bytes }

    private var next: UInt8? { at < bytes.count ? bytes[at] : nil }
    private mutating func skipSpace() { while at < bytes.count, bytes[at] == 0x20 || bytes[at] == 0x0A || bytes[at] == 0x0D || bytes[at] == 0x09 { at += 1 } }
    private mutating func take(_ text: StaticString) -> Bool {
        let count = text.utf8CodeUnitCount
        guard at + count <= bytes.count, memcmp(bytes.baseAddress! + at, text.utf8Start, count) == 0 else { return false }
        at += count
        return true
    }

    private mutating func value(_ depth: Int) -> JSONValue? {
        skipSpace()
        guard depth < Self.maxDepth, let first = next else { return nil }
        switch first {
        case UInt8(ascii: "\""): return string().map(JSONValue.string)
        case UInt8(ascii: "{"): return object(depth)
        case UInt8(ascii: "["): return array(depth)
        case UInt8(ascii: "t"): guard take("true") else { return nil }; return JSONValue.bool(true)
        case UInt8(ascii: "f"): guard take("false") else { return nil }; return JSONValue.bool(false)
        case UInt8(ascii: "n"): guard take("null") else { return nil }; return JSONValue.null
        default: return number().map(JSONValue.number)
        }
    }

    private mutating func object(_ depth: Int) -> JSONValue? {
        at += 1
        var result: [String: JSONValue] = [:]
        skipSpace()
        if next == UInt8(ascii: "}") { at += 1; return .object(result) }
        while true {
            skipSpace()
            guard next == UInt8(ascii: "\""), let key = string() else { return nil }
            skipSpace()
            guard next == UInt8(ascii: ":") else { return nil }
            at += 1
            guard let value = value(depth + 1) else { return nil }
            // The same name twice is not something the website sends. Leave it to the system.
            guard result.updateValue(value, forKey: key) == nil else { return nil }
            skipSpace()
            guard let sign = next else { return nil }
            at += 1
            if sign == UInt8(ascii: "}") { return .object(result) }
            guard sign == UInt8(ascii: ",") else { return nil }
        }
    }

    private mutating func array(_ depth: Int) -> JSONValue? {
        at += 1
        var result: [JSONValue] = []
        skipSpace()
        if next == UInt8(ascii: "]") { at += 1; return .array(result) }
        while true {
            guard let value = value(depth + 1) else { return nil }
            result.append(value)
            skipSpace()
            guard let sign = next else { return nil }
            at += 1
            if sign == UInt8(ascii: "]") { return .array(result) }
            guard sign == UInt8(ascii: ",") else { return nil }
        }
    }

    private mutating func string() -> String? {
        at += 1
        let start = at
        while at < bytes.count {
            let byte = bytes[at]
            if byte == UInt8(ascii: "\"") {
                defer { at += 1 }
                return String(validating: UnsafeBufferPointer(rebasing: bytes[start..<at]), as: UTF8.self)
            }
            if byte == UInt8(ascii: "\\") { return escaped(from: start) }
            guard byte >= 0x20 else { return nil }
            at += 1
        }
        return nil
    }

    /// The rest of a text with `\n` and the like in it.
    private mutating func escaped(from start: Int) -> String? {
        var text = Array(bytes[start..<at])
        while at < bytes.count {
            let byte = bytes[at]
            at += 1
            switch byte {
            case UInt8(ascii: "\""): return String(validating: text, as: UTF8.self)
            case UInt8(ascii: "\\"):
                guard let sign = next else { return nil }
                at += 1
                switch sign {
                case UInt8(ascii: "n"): text.append(0x0A)
                case UInt8(ascii: "t"): text.append(0x09)
                case UInt8(ascii: "r"): text.append(0x0D)
                case UInt8(ascii: "b"): text.append(0x08)
                case UInt8(ascii: "f"): text.append(0x0C)
                case UInt8(ascii: "\""), UInt8(ascii: "\\"), UInt8(ascii: "/"): text.append(sign)
                case UInt8(ascii: "u"):
                    guard var code = hex() else { return nil }
                    if 0xD800..<0xDC00 ~= code {
                        // An emoji takes two of them.
                        guard take("\\u"), let second = hex(), 0xDC00..<0xE000 ~= second else { return nil }
                        code = 0x10000 + (code - 0xD800) << 10 + (second - 0xDC00)
                    }
                    guard let scalar = Unicode.Scalar(code) else { return nil }
                    text.append(contentsOf: UTF8.encode(scalar)!)
                default: return nil
                }
            case 0..<0x20: return nil
            default: text.append(byte)
            }
        }
        return nil
    }
    private mutating func hex() -> UInt32? {
        guard at + 4 <= bytes.count else { return nil }
        var code: UInt32 = 0
        for _ in 0..<4 {
            let byte = bytes[at]
            let digit: UInt8
            switch byte {
            case UInt8(ascii: "0")...UInt8(ascii: "9"): digit = byte - UInt8(ascii: "0")
            case UInt8(ascii: "a")...UInt8(ascii: "f"): digit = byte - UInt8(ascii: "a") + 10
            case UInt8(ascii: "A")...UInt8(ascii: "F"): digit = byte - UInt8(ascii: "A") + 10
            default: return nil
            }
            code = code << 4 | UInt32(digit)
            at += 1
        }
        return code
    }

    private mutating func number() -> Double? {
        let start = at
        let isNegative = next == UInt8(ascii: "-")
        if isNegative { at += 1 }
        var whole: Int64 = 0, digits = 0
        let first = at
        while let byte = next, byte >= UInt8(ascii: "0"), byte <= UInt8(ascii: "9") {
            if digits < 18 { whole = whole * 10 + Int64(byte - UInt8(ascii: "0")) }
            digits += 1
            at += 1
        }
        guard digits > 0, digits == 1 || bytes[first] != UInt8(ascii: "0") else { return nil }
        var isWhole = true
        if next == UInt8(ascii: ".") {
            isWhole = false
            at += 1
            let from = at
            while let byte = next, byte >= UInt8(ascii: "0"), byte <= UInt8(ascii: "9") { at += 1 }
            guard at > from else { return nil }
        }
        if next == UInt8(ascii: "e") || next == UInt8(ascii: "E") {
            isWhole = false
            at += 1
            if next == UInt8(ascii: "+") || next == UInt8(ascii: "-") { at += 1 }
            let from = at
            while let byte = next, byte >= UInt8(ascii: "0"), byte <= UInt8(ascii: "9") { at += 1 }
            guard at > from else { return nil }
        }
        // Up to 15 digits every whole number has an exact value.
        if isWhole, digits <= 15 { return isNegative ? -Double(whole) : Double(whole) }
        guard let value = Double(String(decoding: bytes[start..<at], as: UTF8.self)), value.isFinite else { return nil }
        return value
    }
}
