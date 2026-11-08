import Foundation

public enum Reach: Equatable {
    case unknown
    case refreshing
    case synced
    case offline
}

public struct LinkPresentation: Equatable {
    public var text: String
    public var presentsAsLive: Bool

    public init(text: String, presentsAsLive: Bool) {
        self.text = text
        self.presentsAsLive = presentsAsLive
    }
}

public func snapshotStamp(_ date: Date, timeZone: TimeZone) -> String {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.timeZone = timeZone
    formatter.dateFormat = "yyyy-MM-dd HH:mm"
    return formatter.string(from: date)
}

/// 只有一次成功的读取才能叫实时。刷新中和离线都标明那是上次的快照。
public func presentLink(
    isDemo: Bool,
    reach: Reach,
    host: String,
    hasSnapshot: Bool,
    syncedAt: Date?,
    timeZone: TimeZone
) -> LinkPresentation {
    if isDemo {
        return LinkPresentation(text: "演示 · 没有连接电脑 · 不会发送请求", presentsAsLive: false)
    }
    let place = host.isEmpty ? "电脑" : host
    let stamp = syncedAt.map { snapshotStamp($0, timeZone: timeZone) }
    switch reach {
    case .refreshing:
        if hasSnapshot, let stamp {
            return LinkPresentation(text: "正在重新读取 \(place)。下面是 \(stamp) 的快照，不是最新状态。", presentsAsLive: false)
        }
        return LinkPresentation(text: "正在读取 \(place)…", presentsAsLive: false)
    case .synced:
        if let stamp {
            return LinkPresentation(text: "已连接 \(place) · 读于 \(stamp) · TLS · 只认这台电脑的证书指纹", presentsAsLive: true)
        }
        return LinkPresentation(text: "已连接 \(place) · TLS · 只认这台电脑的证书指纹", presentsAsLive: true)
    case .offline:
        if hasSnapshot, let stamp {
            return LinkPresentation(text: "连不上电脑。下面是 \(stamp) 的快照，不是现在的状态。", presentsAsLive: false)
        }
        return LinkPresentation(text: "连不上电脑，还没有读到内容。", presentsAsLive: false)
    case .unknown:
        return LinkPresentation(text: "还没有确认和电脑的连接", presentsAsLive: false)
    }
}

/// 回到前台只允许一次手动可控的读取。撤销后、演示中、已经在读时都不再发起。
public func shouldRefreshOnForeground(modeIsLive: Bool, reconnectSuppressed: Bool, alreadyRefreshing: Bool) -> Bool {
    modeIsLive && !reconnectSuppressed && !alreadyRefreshing
}

/// 电脑返回了 HTTP 错误。401 要解除配对。其它状态码，包括 429，都不能画成已连接。
public func httpFailureRevokesPairing(statusCode: Int) -> Bool {
    statusCode == 401
}

public func reachAfterHttpFailure(statusCode: Int) -> Reach {
    _ = statusCode
    return .offline
}

/// 桌面 `toISOString` 带小数秒。只开 `withInternetDateTime` 时，系统解析器会拒绝这种字符串。
public func parseRemoteDate(_ raw: String) -> Date? {
    let fractional = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let date = fractional.date(from: raw) { return date }
    let plain = ISO8601DateFormatter()
    plain.formatOptions = [.withInternetDateTime]
    if let date = plain.date(from: raw) { return date }
    return nil
}
