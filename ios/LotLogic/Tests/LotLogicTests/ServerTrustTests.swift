import XCTest
@testable import LotLogic

final class ServerTrustTests: XCTestCase {
    private let fingerprint = "aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899"
    private let now = Date(timeIntervalSince1970: 1_700_000_000)

    private func leaf(
        fingerprint: String? = nil,
        notBefore: Date? = nil,
        notAfter: Date? = nil,
        ips: [String] = ["192.168.1.20", "127.0.0.1"]
    ) -> PresentedLeaf {
        PresentedLeaf(
            sha256Hex: fingerprint ?? self.fingerprint,
            notBefore: notBefore ?? now.addingTimeInterval(-60),
            notAfter: notAfter ?? now.addingTimeInterval(3600),
            dnsNames: ["lot.local"],
            ipAddresses: ips
        )
    }

    func testPinnedLeafIsAcceptedOnlyWhenHostAndDatesAlsoMatch() {
        let colon = "AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99"
        let decision = decidePinnedTrust(
            userConfirmedFingerprint: colon,
            leaf: leaf(),
            requestedHost: "192.168.1.20",
            now: now
        )
        XCTAssertEqual(decision, .usePinnedCredential)
        XCTAssertEqual(
            decidePinnedTrust(userConfirmedFingerprint: colon, leaf: leaf(), requestedHost: "lot.local", now: now),
            .usePinnedCredential
        )
    }

    func testWrongFingerprintExpiredOrUnlistedHostCancels() {
        XCTAssertEqual(decidePinnedTrust(userConfirmedFingerprint: "", leaf: leaf(), requestedHost: "192.168.1.20", now: now), .cancel)
        XCTAssertEqual(
            decidePinnedTrust(userConfirmedFingerprint: String(repeating: "ab", count: 32), leaf: leaf(), requestedHost: "192.168.1.20", now: now),
            .cancel
        )
        XCTAssertEqual(
            decidePinnedTrust(userConfirmedFingerprint: fingerprint, leaf: leaf(notAfter: now.addingTimeInterval(-1)), requestedHost: "192.168.1.20", now: now),
            .cancel
        )
        XCTAssertEqual(
            decidePinnedTrust(userConfirmedFingerprint: fingerprint, leaf: leaf(notBefore: now.addingTimeInterval(60)), requestedHost: "192.168.1.20", now: now),
            .cancel
        )
        XCTAssertEqual(
            decidePinnedTrust(userConfirmedFingerprint: fingerprint, leaf: leaf(), requestedHost: "10.9.9.9", now: now),
            .cancel
        )
        XCTAssertEqual(
            decidePinnedTrust(userConfirmedFingerprint: fingerprint, leaf: leaf(ips: []), requestedHost: "192.168.1.20", now: now),
            .cancel
        )
        XCTAssertNil(normalizeFingerprint("short"))
        XCTAssertEqual(credentialAfterSystemTrust(pinMatches: true, systemEvaluationSucceeded: false), .cancel)
        XCTAssertEqual(credentialAfterSystemTrust(pinMatches: false, systemEvaluationSucceeded: true), .cancel)
        XCTAssertEqual(credentialAfterSystemTrust(pinMatches: true, systemEvaluationSucceeded: true), .usePinnedCredential)
    }
}
