import Foundation

public enum ServerTrustDecision: Equatable {
    /// 指纹、有效期和请求的主机名都通过。调用方这时才可以使用这张证书。
    case usePinnedCredential
    /// 任何一项对不上。调用方必须取消认证，不能改成信任所有证书。
    case cancel
}

public struct PresentedLeaf: Equatable {
    public var sha256Hex: String
    public var notBefore: Date
    public var notAfter: Date
    public var dnsNames: [String]
    public var ipAddresses: [String]

    public init(sha256Hex: String, notBefore: Date, notAfter: Date, dnsNames: [String], ipAddresses: [String]) {
        self.sha256Hex = sha256Hex
        self.notBefore = notBefore
        self.notAfter = notAfter
        self.dnsNames = dnsNames
        self.ipAddresses = ipAddresses
    }
}

/// 只接受 64 位十六进制。冒号、空格和连字符可以有，大小写不限。
public func normalizeFingerprint(_ raw: String) -> String? {
    let hex = raw.lowercased().filter { $0 != ":" && $0 != " " && $0 != "-" }
    guard hex.count == 64, hex.allSatisfy(\.isHexDigit) else { return nil }
    return hex
}

/// 策略规格，给纯逻辑测试用。iOS 上没有公开 API 能读出这些字段，
/// 所以真机路径不靠这个函数代替系统评估。
/// 指纹、有效期、主机名缺一就取消。没有“忽略主机名”或“接受任意证书”。
public func decidePinnedTrust(
    userConfirmedFingerprint: String,
    leaf: PresentedLeaf,
    requestedHost: String,
    now: Date
) -> ServerTrustDecision {
    guard let expected = normalizeFingerprint(userConfirmedFingerprint),
          let actual = normalizeFingerprint(leaf.sha256Hex),
          expected.count == actual.count else {
        return .cancel
    }
    let left = Array(expected.utf8)
    let right = Array(actual.utf8)
    var diff: UInt8 = 0
    for index in left.indices {
        diff |= left[index] ^ right[index]
    }
    guard diff == 0 else { return .cancel }
    guard now >= leaf.notBefore, now < leaf.notAfter else { return .cancel }
    let host = requestedHost.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !host.isEmpty else { return .cancel }
    let named = leaf.dnsNames.contains { $0.lowercased() == host }
        || leaf.ipAddresses.contains { $0 == host }
    return named ? .usePinnedCredential : .cancel
}

public func leafPinMatches(userConfirmedFingerprint: String, leafSha256Hex: String) -> Bool {
    guard let expected = normalizeFingerprint(userConfirmedFingerprint),
          let actual = normalizeFingerprint(leafSha256Hex),
          expected.count == actual.count else {
        return false
    }
    let left = Array(expected.utf8)
    let right = Array(actual.utf8)
    var diff: UInt8 = 0
    for index in left.indices {
        diff |= left[index] ^ right[index]
    }
    return diff == 0
}

/// 只有指纹和系统信任评估都通过，才允许 useCredential。
/// 系统评估负责有效期和 SecPolicyCreateSSL 的主机名；这里不再单独放行。
public func credentialAfterSystemTrust(pinMatches: Bool, systemEvaluationSucceeded: Bool) -> ServerTrustDecision {
    pinMatches && systemEvaluationSucceeded ? .usePinnedCredential : .cancel
}
