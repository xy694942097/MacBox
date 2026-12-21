import Foundation

/// A loose JSON tree used for tolerant decoding of real-world TVBox configs and
/// Apple CMS responses, where the same logical field can be a number, string,
/// boolean, null, array, or object depending on the provider.
public enum JSONValue: Equatable, Sendable, Codable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
            return
        }
        if let value = try? container.decode(Bool.self) {
            self = .bool(value)
            return
        }
        if let value = try? container.decode(Double.self) {
            self = .number(value)
            return
        }
        if let value = try? container.decode(String.self) {
            self = .string(value)
            return
        }
        if let value = try? container.decode([JSONValue].self) {
            self = .array(value)
            return
        }
        if let value = try? container.decode([String: JSONValue].self) {
            self = .object(value)
            return
        }
        throw DecodingError.dataCorruptedError(
            in: container,
            debugDescription: "不支持的 JSON 值类型"
        )
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null:
            try container.encodeNil()
        case .bool(let value):
            try container.encode(value)
        case .number(let value):
            if value.rounded() == value && value >= Double(Int.min) && value <= Double(Int.max) {
                try container.encode(Int(value))
            } else {
                try container.encode(value)
            }
        case .string(let value):
            try container.encode(value)
        case .array(let value):
            try container.encode(value)
        case .object(let value):
            try container.encode(value)
        }
    }
}

public extension JSONValue {
    var objectValue: [String: JSONValue]? {
        if case .object(let value) = self { return value }
        return nil
    }

    var arrayValue: [JSONValue]? {
        if case .array(let value) = self { return value }
        return nil
    }

    var stringValue: String? {
        if case .string(let value) = self { return value }
        return nil
    }

    var numberValue: Double? {
        switch self {
        case .number(let value): return value
        case .string(let value): return Double(value.trimmingCharacters(in: .whitespacesAndNewlines))
        default: return nil
        }
    }

    var intValue: Int? {
        switch self {
        case .number(let value):
            guard value.isFinite else { return nil }
            return Int(value)
        case .string(let value):
            let text = value.trimmingCharacters(in: .whitespacesAndNewlines)
            if let intValue = Int(text) { return intValue }
            if let doubleValue = Double(text), doubleValue.isFinite { return Int(doubleValue) }
            return nil
        default:
            return nil
        }
    }

    var boolValue: Bool? {
        switch self {
        case .bool(let value):
            return value
        case .number(let value):
            return value != 0
        case .string(let value):
            switch value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
            case "1", "true", "yes", "on", "是": return true
            case "0", "false", "no", "off", "否", "": return false
            default: return nil
            }
        default:
            return nil
        }
    }

    /// A string representation that tolerates numeric values (for example an
    /// integer `type`, `vod_id`, or stringified boolean).
    var looseString: String? {
        switch self {
        case .string(let value):
            return value
        case .number(let value):
            if value.rounded() == value && value >= Double(Int.min) && value <= Double(Int.max) {
                return String(Int(value))
            }
            return String(value)
        case .bool(let value):
            return value ? "1" : "0"
        default:
            return nil
        }
    }

    subscript(key: String) -> JSONValue? {
        objectValue?[key]
    }

    func string(_ key: String) -> String? {
        self[key]?.looseString
    }

    func nonEmptyString(_ key: String) -> String? {
        guard let value = self[key]?.looseString else { return nil }
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    func int(_ key: String) -> Int? {
        self[key]?.intValue
    }

    func bool(_ key: String) -> Bool? {
        self[key]?.boolValue
    }

    func array(_ key: String) -> [JSONValue]? {
        self[key]?.arrayValue
    }

    func object(_ key: String) -> [String: JSONValue]? {
        self[key]?.objectValue
    }
}

public extension Dictionary where Key == String, Value == JSONValue {
    func string(_ key: String) -> String? {
        self[key]?.looseString
    }

    func nonEmptyString(_ key: String) -> String? {
        guard let value = self[key]?.looseString else { return nil }
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    func int(_ key: String) -> Int? {
        self[key]?.intValue
    }

    func bool(_ key: String) -> Bool? {
        self[key]?.boolValue
    }

    func array(_ key: String) -> [JSONValue]? {
        self[key]?.arrayValue
    }
}
