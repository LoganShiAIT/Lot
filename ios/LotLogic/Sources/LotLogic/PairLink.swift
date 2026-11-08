import Foundation

public struct PairPayload: Equatable {
    public var host: String
    public var port: Int
    public var fingerprint: String
    public var code: String

    public init(host: String, port: Int, fingerprint: String, code: String) {
        self.host = host
        self.port = port
        self.fingerprint = fingerprint
        self.code = code
    }
}

private let pairFields = ["v", "host", "port", "fp", "code"]

/// 只拆字段。不会打开网址，也不会发起配对。
public func parsePairLink(_ raw: String) -> Result<PairPayload, String> {
    let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if text.isEmpty || text.count > 512 {
        return .failure("链接无法识别。请用电脑上刚生成的配对链接。")
    }
    let lower = text.lowercased()
    if lower.contains("http://") || lower.contains("https://") || lower.contains("javascript:") || text.contains("@") || text.contains("\\") {
        return .failure("这个链接不是 Lot 的配对链接。明文地址和普通网址都不会打开。")
    }
    guard let components = URLComponents(string: text),
          components.scheme?.lowercased() == "lot",
          components.host?.lowercased() == "pair",
          components.user == nil,
          components.password == nil,
          components.fragment == nil,
          components.path.isEmpty || components.path == "/" else {
        return .failure("这个链接不是 Lot 的配对链接。")
    }
    let items = components.queryItems ?? []
    let names = items.map(\.name)
    guard names.count == pairFields.count, Set(names).count == names.count, pairFields.allSatisfy(names.contains) else {
        return .failure("链接里的字段不对。请重新从电脑上生成，不要自行加参数。")
    }
    func value(_ name: String) -> String {
        items.first { $0.name == name }?.value ?? ""
    }
    guard value("v") == "1" else { return .failure("这是旧格式的配对链接。请在电脑上重新生成。") }
    guard let host = canonicalPairIPv4(value("host")) else {
        return .failure("链接里的地址不能用。需要电脑上的局域网 IPv4，不能是网址、127.0.0.1 或带前导零的写法。")
    }
    let portText = value("port")
    guard let port = Int(portText), portText == String(port), (1...65535).contains(port), !portText.hasPrefix("0") else {
        return .failure("链接里的端口无法识别。")
    }
    guard let fingerprint = normalizeFingerprint(value("fp")) else {
        return .failure("链接里的证书指纹不是 64 位。请重新生成，不要改其中一段。")
    }
    let code = value("code")
    guard code.count == 8, code.allSatisfy(\.isNumber) else {
        return .failure("链接里的配对码不是 8 位数字。过期以后要在电脑上重新生成。")
    }
    return .success(PairPayload(host: host, port: port, fingerprint: fingerprint, code: code))
}

private func canonicalPairIPv4(_ value: String) -> String? {
    let parts = value.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count == 4 else { return nil }
    var numbers: [String] = []
    for part in parts {
        guard let n = Int(part), (0...255).contains(n), String(n) == part || (part == "0" && n == 0) else { return nil }
        if part.count > 1 && part.hasPrefix("0") { return nil }
        numbers.append(String(n))
    }
    let host = numbers.joined(separator: ".")
    guard let first = Int(numbers[0]), (1...223).contains(first), first != 127 else { return nil }
    return host
}
