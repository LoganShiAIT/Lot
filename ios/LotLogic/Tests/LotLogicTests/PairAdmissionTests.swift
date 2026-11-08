import XCTest
@testable import LotLogic

final class PairAdmissionTests: XCTestCase {
    private let fingerprint = String(repeating: "ab", count: 32)
    private let code = "12345678"
    private var link: String { "lot://pair?v=1&host=192.168.1.20&port=47321&fp=\(fingerprint)&code=\(code)" }

    func testConfirmDoesNotSendUntilAskedAndRepeatDoesNotResetTheClock() {
        let first = admitPairLink(raw: link, modeIsDemo: false, hasTrustedDevice: false, trustedFingerprint: nil, pending: nil, usedCodes: [], now: Date(timeIntervalSince1970: 0))
        guard case .showConfirm(let payload, replacesTrusted: let replaces) = first else { return XCTFail("expected confirm") }
        XCTAssertFalse(replaces)
        let staged = Date(timeIntervalSince1970: 10)
        let again = admitPairLink(raw: link, modeIsDemo: false, hasTrustedDevice: false, trustedFingerprint: nil, pending: payload, usedCodes: [], now: staged.addingTimeInterval(pairConfirmTTL))
        XCTAssertEqual(again, .alreadyPending)
        let expired = maySendPairing(modeIsDemo: false, replacesTrusted: false, confirmedReplacement: false, stagedAt: staged, now: staged.addingTimeInterval(pairConfirmTTL), code: code, usedCodes: [])
        XCTAssertEqual(expired, .refuse("这个确认已经超过 5 分钟。请在电脑上重新生成配对码，这一步不会发送。"))
    }

    func testTrustedDeviceAndDemoDoNotSendByAccident() {
        let trusted = admitPairLink(raw: link, modeIsDemo: false, hasTrustedDevice: true, trustedFingerprint: fingerprint, pending: nil, usedCodes: [], now: Date())
        guard case .showConfirm(_, replacesTrusted: let replaces) = trusted else { return XCTFail("expected confirm") }
        XCTAssertTrue(replaces)
        let ordinary = maySendPairing(modeIsDemo: false, replacesTrusted: true, confirmedReplacement: false, stagedAt: Date(), now: Date(), code: code, usedCodes: [])
        XCTAssertEqual(ordinary, .refuse("已经配对的手机不会被这个链接换掉。要换电脑，请点“替换当前配对”。"))
        let demo = maySendPairing(modeIsDemo: true, replacesTrusted: false, confirmedReplacement: true, stagedAt: Date(), now: Date(), code: code, usedCodes: [])
        XCTAssertEqual(demo, .refuse("演示模式不会发送配对，也不会连接电脑。"))
        let used = admitPairLink(raw: link, modeIsDemo: false, hasTrustedDevice: false, trustedFingerprint: nil, pending: nil, usedCodes: [code], now: Date())
        XCTAssertEqual(used, .reject("这个配对码已经用过。请在电脑上重新生成，旧链接不会再发送。"))
        XCTAssertEqual(admitPairLink(raw: "http://192.168.1.20", modeIsDemo: false, hasTrustedDevice: false, trustedFingerprint: nil, pending: nil, usedCodes: [], now: Date()).isReject, true)
    }
}

private extension PairAdmission {
    var isReject: Bool {
        if case .reject = self { return true }
        return false
    }
}
