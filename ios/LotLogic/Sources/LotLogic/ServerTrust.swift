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

/// 苹果 TN2232：用 useCredential 放行时，系统不再采用信任对象原来的评估结果。
/// 所以这里自己检查三件事，缺一就取消：
/// 证书身份是用户核对过的叶子证书 SHA-256；有效期包含现在；请求的主机在使用者可选名称里。
/// 不提供“忽略主机名”或“接受任意证书”的结果。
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
