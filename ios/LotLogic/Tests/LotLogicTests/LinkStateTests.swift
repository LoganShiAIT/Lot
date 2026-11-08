import XCTest
@testable import LotLogic

final class LinkStateTests: XCTestCase {
    private let zone = TimeZone(secondsFromGMT: 0)!
    private var stamp: Date!

    override func setUp() {
        super.setUp()
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        stamp = calendar.date(from: DateComponents(year: 2026, month: 11, day: 7, hour: 15, minute: 35))
    }

    func testOfflineSnapshotIsNotPresentedAsLive() {
        let view = presentLink(isDemo: false, reach: .offline, host: "192.168.1.20", hasSnapshot: true, syncedAt: stamp, timeZone: zone)
        XCTAssertFalse(view.presentsAsLive)
        XCTAssertTrue(view.text.contains("2026-11-07 15:35"))
        XCTAssertTrue(view.text.contains("不是现在的状态"))
        XCTAssertFalse(view.text.contains("已连接"))
    }

    func testRefreshingKeepsThePreviousSnapshotLabel() {
        let view = presentLink(isDemo: false, reach: .refreshing, host: "192.168.1.20", hasSnapshot: true, syncedAt: stamp, timeZone: zone)
        XCTAssertFalse(view.presentsAsLive)
        XCTAssertTrue(view.text.contains("快照"))
        XCTAssertTrue(view.text.contains("2026-11-07 15:35"))
    }

    func testSyncedNamesTheReadTime() {
        let view = presentLink(isDemo: false, reach: .synced, host: "192.168.1.20", hasSnapshot: true, syncedAt: stamp, timeZone: zone)
        XCTAssertTrue(view.presentsAsLive)
        XCTAssertTrue(view.text.contains("读于 2026-11-07 15:35"))
    }

    func testDemoAndRevokedForegroundDoNotReconnect() {
        let demo = presentLink(isDemo: true, reach: .synced, host: "192.168.1.20", hasSnapshot: true, syncedAt: stamp, timeZone: zone)
        XCTAssertFalse(demo.presentsAsLive)
        XCTAssertFalse(shouldRefreshOnForeground(modeIsLive: false, reconnectSuppressed: false, alreadyRefreshing: false))
        XCTAssertFalse(shouldRefreshOnForeground(modeIsLive: true, reconnectSuppressed: true, alreadyRefreshing: false))
        XCTAssertFalse(shouldRefreshOnForeground(modeIsLive: true, reconnectSuppressed: false, alreadyRefreshing: true))
        XCTAssertTrue(shouldRefreshOnForeground(modeIsLive: true, reconnectSuppressed: false, alreadyRefreshing: false))
    }

    func testHttpFailureIsNotPresentedAsSyncedAndFractionalDatesParse() {
        XCTAssertTrue(httpFailureRevokesPairing(statusCode: 401))
        XCTAssertFalse(httpFailureRevokesPairing(statusCode: 429))
        XCTAssertEqual(reachAfterHttpFailure(statusCode: 429), .offline)
        XCTAssertEqual(reachAfterHttpFailure(statusCode: 500), .offline)
        XCTAssertNotNil(parseRemoteDate("2026-11-08T01:30:00Z"))
        XCTAssertNotNil(parseRemoteDate("2026-11-08T01:30:00.000Z"))
        XCTAssertNil(parseRemoteDate("明天"))
    }
}
