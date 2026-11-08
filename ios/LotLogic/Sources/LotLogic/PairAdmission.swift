import Foundation

public enum PairAdmission: Equatable {
    /// 只打开确认页。replacesTrusted 为真时，普通“确认配对”不能发送。
    case showConfirm(PairPayload, replacesTrusted: Bool)
    /// 同一个链接已经在确认页里。不重置计时，也不发送。
    case alreadyPending
    case reject(String)
}

public enum PairSend: Equatable {
    case send
    case refuse(String)
}

public let pairConfirmTTL: TimeInterval = 5 * 60

public func admitPairLink(
    raw: String,
    modeIsDemo: Bool,
    hasTrustedDevice: Bool,
    trustedFingerprint: String?,
    pending: PairPayload?,
    usedCodes: Set<String>,
    now: Date
) -> PairAdmission {
    _ = modeIsDemo
    _ = now
    switch parsePairLink(raw) {
    case .failure(let message):
        return .reject(message)
    case .success(let payload):
        if pending == payload {
            return .alreadyPending
        }
        if usedCodes.contains(payload.code) {
            return .reject("这个配对码已经用过。请在电脑上重新生成，旧链接不会再发送。")
        }
        _ = trustedFingerprint
        return .showConfirm(payload, replacesTrusted: hasTrustedDevice)
    }
}

public func maySendPairing(
    modeIsDemo: Bool,
    replacesTrusted: Bool,
    confirmedReplacement: Bool,
    stagedAt: Date,
    now: Date,
    code: String,
    usedCodes: Set<String>
) -> PairSend {
    if modeIsDemo {
        return .refuse("演示模式不会发送配对，也不会连接电脑。")
    }
    if usedCodes.contains(code) {
        return .refuse("这个配对码已经用过。请在电脑上重新生成。")
    }
    if now.timeIntervalSince(stagedAt) >= pairConfirmTTL {
        return .refuse("这个确认已经超过 5 分钟。请在电脑上重新生成配对码，这一步不会发送。")
    }
    if replacesTrusted && !confirmedReplacement {
        return .refuse("已经配对的手机不会被这个链接换掉。要换电脑，请点“替换当前配对”。")
    }
    return .send
}
