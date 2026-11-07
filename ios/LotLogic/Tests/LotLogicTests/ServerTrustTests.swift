import XCTest
@testable import LotLogic

final class ServerTrustTests: XCTestCase {
    private let pinned = "AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99"

    func testMatchingFingerprintUsesThePinnedCredential() {
        let decision = decideServerTrust(
            userConfirmedFingerprint: pinned,
            leafSha256Hex: "aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899"
        )
        XCTAssertEqual(decision, .usePinnedCredential)
    }

    func testMissingOrDifferentFingerprintCancels() {
        XCTAssertEqual(decideServerTrust(userConfirmedFingerprint: "", leafSha256Hex: pinned), .cancel)
        XCTAssertEqual(decideServerTrust(userConfirmedFingerprint: "not-a-fingerprint", leafSha256Hex: pinned), .cancel)
        XCTAssertEqual(
            decideServerTrust(userConfirmedFingerprint: pinned, leafSha256Hex: String(repeating: "ab", count: 32)),
            .cancel
        )
        XCTAssertNil(normalizeFingerprint("short"))
    }
}
