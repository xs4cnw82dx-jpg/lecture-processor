import Foundation
import Testing
@testable import LectureProcessor

/// Every answer and every saved file goes through this, so it has to give exactly what the decoder of the system gives.
struct JSONReaderTests {
    private func system(_ text: String) -> JSONValue? { try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)) }

    @Test(arguments: [
        #"{}"#, #"[]"#, #" { "a" : [ 1 , 2.5 , "x" , true , false , null ] } "#, #""only text""#, "12", "-0", "0.1", "-12.75e-3", "1E5", "123456789012345678901234567890", "9007199254740993", "0.30000000000000004", "1.7976931348623157e308",
        #"{"text":"line\nnext\ttab \"quoted\" back\\slash \/ \b\f\r"}"#, #"{"é":"één 😀","u":"\u00e9\u20AC\uD83D\uDE00"}"#, "{\"nested\":{\"a\":{\"b\":[[[{\"c\":\"\"}]]]}}}", "\u{FEFF}{\"bom\":1}", "[1,\n2,\r\n\t3]", #"{"a":1,"a":2}"#,
    ]) func readsLikeTheSystem(_ text: String) {
        let value = JSONValue(json: Data(text.utf8))
        #expect(value != nil && value == system(text))
    }

    @Test(arguments: ["", " ", "{", "[1,]", "{\"a\"}", "{\"a\":}", "{a:1}", "[1 2]", "01", "1.", ".5", "+1", "1e", "--1", "nul", "True", "\"open", "\"bad \\x\"", "\"\\uD83D\"", "\"\\u12\"", "\"tab\tinside\"", "{} extra", "<html>", "1e999", "'a'"])
    func refusesWhatIsNotJSON(_ text: String) {
        #expect(JSONValue(json: Data(text.utf8)) == system(text))
    }
    @Test func refusesBrokenText() { #expect(JSONValue(json: Data([0x22, 0xFF, 0xC3, 0x22])) == nil) }

    /// Thousands of made-up values, written and read by the system and read by this.
    @Test func madeUpValuesStayTheSame() throws {
        var random = Random(seed: 20_270_101)
        func text() -> String {
            let parts = ["a", "Ω", "é", "😀", "\"", "\\", "\n", "\t", "/", " ", "\u{7}", "0", "zz", "\u{2028}", "👩‍🔬"]
            return (0..<Int.random(in: 0...8, using: &random)).map { _ in parts.randomElement(using: &random)! }.joined()
        }
        func make(_ depth: Int) -> JSONValue {
            switch Int.random(in: 0...(depth > 4 ? 5 : 7), using: &random) {
            case 0: return .null
            case 1: return .bool(Bool.random(using: &random))
            case 2: return .number(Double(Int.random(in: -1_000_000...1_000_000, using: &random)))
            case 3: return .number(Double.random(in: -1000...1000, using: &random))
            case 4: return .number(Double(bitPattern: UInt64.random(in: 0...0x7FE0_0000_0000_0000, using: &random)))
            case 5: return .string(text())
            case 6: return .array((0..<Int.random(in: 0...5, using: &random)).map { _ in make(depth + 1) })
            default: return .object(Dictionary((0..<Int.random(in: 0...5, using: &random)).map { _ in (text(), make(depth + 1)) }, uniquingKeysWith: { $1 }))
            }
        }
        for _ in 0..<3000 {
            let value = make(0), data = try JSONEncoder().encode(value), read = JSONValue(json: data)
            #expect(read == (try? JSONDecoder().decode(JSONValue.self, from: data)))
            #expect(read == value)
        }
    }

    private struct Random: RandomNumberGenerator {
        var state: UInt64
        init(seed: UInt64) { state = seed }
        mutating func next() -> UInt64 { state &+= 0x9E37_79B9_7F4A_7C15; var z = state; z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9; z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB; return z ^ (z >> 31) }
    }
}
