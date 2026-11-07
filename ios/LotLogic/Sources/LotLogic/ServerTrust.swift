import Foundation

public enum ServerTrustDecision: Equatable {
    /// 用户在电脑屏幕核对过的指纹，和这次连接里叶子证书的 SHA-256 一致。
    case usePinnedCredential
    /// 指纹缺失、格式不对，或和叶子证书不一致。调用方必须取消这次认证。
    case cancel
}

/// 只接受 64 位十六进制。冒号和空格可以有，大小写不限。
public func normalizeFingerprint(_ raw: String) -> String? {
    let hex = raw.lowercased().filter { $0 != ":" && $0 != " " && $0 != "-" }
    guard hex.count == 64, hex.allSatisfy(\.isHexDigit) else { return nil }
    return hex
}

public func decideServerTrust(userConfirmedFingerprint: String, leafSha256Hex: String) -> ServerTrustDecision {
    guard let expected = normalizeFingerprint(userConfirmedFingerprint),
          let actual = normalizeFingerprint(leafSha256Hex),
          expected.count == actual.count else {
        return .cancel
    }
    let left = Array(expected.utf8)
    let right = Array(actual.utf8)
    var diff: UInt8 = 0
    for index in left.indices {
        diff |= left[index] ^ right[index]
    }
    return diff == 0 ? .usePinnedCredential : .cancel
}
