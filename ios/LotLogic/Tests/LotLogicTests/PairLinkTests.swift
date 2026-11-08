import XCTest
@testable import LotLogic

final class PairLinkTests: XCTestCase {
    private let code = "12345678"

    private var fp: String { String(repeating: "ab", count: 32) }

    func testRoundTripKeepsOnlyPairingFields() {
        let raw = "lot://pair?v=1&host=192.168.1.20&port=47321&fp=\(fp)&code=\(code)"
        guard case .success(let payload) = parsePairLink(raw) else {
            return XCTFail("expected a payload")
        }
        XCTAssertEqual(payload.host, "192.168.1.20")
        XCTAssertEqual(payload.port, 47321)
        XCTAssertEqual(payload.fingerprint, fp)
        XCTAssertEqual(payload.code, code)
    }

    func testPlaintextMalformedAndExtraFieldsFail() {
        XCTAssertFalse(isOk(parsePairLink("http://192.168.1.20:47321")))
        XCTAssertFalse(isOk(parsePairLink("https://192.168.1.20/pair")))
        XCTAssertFalse(isOk(parsePairLink("javascript:alert(1)")))
        XCTAssertFalse(isOk(parsePairLink("lot://pair?v=1&host=192.168.1.20&port=47321&fp=\(fp)&code=\(code)&token=secret")))
        XCTAssertFalse(isOk(parsePairLink("lot://pair?v=1&host=evil.example&port=47321&fp=\(fp)&code=\(code)")))
        XCTAssertFalse(isOk(parsePairLink("lot://pair?v=1&host=127.0.0.1&port=47321&fp=\(fp)&code=\(code)")))
        XCTAssertFalse(isOk(parsePairLink("lot://pair?v=1&host=192.168.001.020&port=47321&fp=\(fp)&code=\(code)")))
        XCTAssertFalse(isOk(parsePairLink("lot://pair?v=1&host=192.168.1.20&port=047321&fp=\(fp)&code=\(code)")))
        XCTAssertFalse(isOk(parsePairLink("lot://pair?v=1&host=192.168.1.20&port=47321&fp=\(String(repeating: "ab", count: 31))&code=\(code)")))
        XCTAssertFalse(isOk(parsePairLink("lot://pair?v=1&host=192.168.1.20&port=47321&fp=\(fp)&code=1234567")))
        XCTAssertFalse(isOk(parsePairLink("lot://user:pass@pair?v=1")))
        XCTAssertFalse(isOk(parsePairLink(String(repeating: "x", count: 600))))
    }

    private func isOk(_ result: Result<PairPayload, String>) -> Bool {
        if case .success = result { return true }
        return false
    }
}
