import Foundation
import LotLogic

func isUnreachable(_ error: Error) -> Bool {
    let code: URLError.Code
    if let url = error as? URLError {
        code = url.code
    } else {
        return false
    }
    switch code {
    case .notConnectedToInternet, .networkConnectionLost, .timedOut, .cannotConnectToHost, .cannotFindHost, .dnsLookupFailed, .dataNotAllowed, .internationalRoamingOff:
        return true
    default:
        return false
    }
}

@MainActor
final class Session: ObservableObject {
    enum Mode { case signedOut, live, demo }

    @Published var mode: Mode = .signedOut
    @Published var host = ""
    @Published var port = "47321"
    @Published var fingerprint = UserDefaults.standard.string(forKey: "lot.certFingerprint") ?? ""
    @Published var pendingPair: PairPayload?
    @Published var pendingReplacesTrusted = false
    private var pendingStagedAt: Date?
    private var usedPairCodes: Set<String>
    @Published var code = ""
    @Published var deviceName = "我的 iPhone"
    @Published var status: StatusDTO?
    @Published var memos: [MemoDTO] = []
    @Published var messages: [MessageDTO] = []
    @Published var tasks: [TaskDTO] = []
    @Published var banner: String?
    @Published var busy = false
    @Published var reach: Reach = .unknown
    @Published var hasSyncedOnce = false
    @Published var syncedAt: Date?
    private var reconnectSuppressed = false
    private var refreshFlight: Task<Void, Never>?
    @Published var taskNotes: [String: String] = [:]
    @Published var composeDraft = ""
    @Published var pendingMemoId: String?
    @Published var phoneTab = 0
    @Published var sendingChat = false
    private var chatClientKey: String?
    private var chatClientText = ""

    private let defaults = UserDefaults.standard
    private var token: String?

    init() {
        host = defaults.string(forKey: "lot.host") ?? ""
        port = defaults.string(forKey: "lot.port") ?? "47321"
        deviceName = defaults.string(forKey: "lot.deviceName") ?? "我的 iPhone"
        if let saved = KeychainStore.load(account: "device") {
            token = saved
            mode = .live
        }
        composeDraft = defaults.string(forKey: "lot.composeDraft") ?? ""
        pendingMemoId = defaults.string(forKey: "lot.pendingMemoId")
        usedPairCodes = Set(defaults.stringArray(forKey: "lot.usedPairCodes") ?? [])
    }

    var isDemo: Bool { mode == .demo }

    var linkSummary: String {
        presentLink(
            isDemo: isDemo,
            reach: reach,
            host: host,
            hasSnapshot: hasSyncedOnce,
            syncedAt: syncedAt,
            timeZone: .current
        ).text
    }

    func updateDraft(_ text: String) {
        composeDraft = text
        defaults.set(text, forKey: "lot.composeDraft")
    }

    func shouldRefreshOnForeground() -> Bool {
        LotLogic.shouldRefreshOnForeground(
            modeIsLive: mode == .live,
            reconnectSuppressed: reconnectSuppressed,
            alreadyRefreshing: refreshFlight != nil || reach == .refreshing
        )
    }

    func enterDemo() {
        pendingPair = nil
        pendingReplacesTrusted = false
        pendingStagedAt = nil
        mode = .demo
        token = nil
        reach = .unknown
        hasSyncedOnce = false
        banner = "演示数据 · 没有连接你的电脑，这里的操作不会发到电脑"
        status = StatusDTO(app: "Lot", version: "demo", platform: "demo", modelConfigured: false, allowPhoneChat: true, allowPhoneDelegate: false, activeTasks: 1)
        memos = DemoData.memos
        messages = DemoData.messages
        tasks = DemoData.tasks
    }

    func disconnect() {
        pendingPair = nil
        pendingReplacesTrusted = false
        pendingStagedAt = nil
        KeychainStore.delete(account: "device")
        token = nil
        mode = .signedOut
        reach = .unknown
        hasSyncedOnce = false
        taskNotes = [:]
        status = nil
        memos = []
        messages = []
        tasks = []
        banner = nil
    }

    func stagePairLink(_ raw: String) {
        let admission = admitPairLink(
            raw: raw,
            modeIsDemo: mode == .demo,
            hasTrustedDevice: token != nil && mode == .live,
            trustedFingerprint: fingerprint,
            pending: pendingPair,
            usedCodes: usedPairCodes,
            now: Date()
        )
        switch admission {
        case .alreadyPending:
            banner = "这个链接已经在确认页里，不会再次发送。"
        case .reject(let message):
            pendingPair = nil
            pendingReplacesTrusted = false
            pendingStagedAt = nil
            banner = message
        case .showConfirm(let payload, let replacesTrusted):
            pendingPair = payload
            pendingReplacesTrusted = replacesTrusted
            pendingStagedAt = Date()
            banner = replacesTrusted
                ? "已经配对过。这个链接还没有换掉当前电脑，也没有发送。"
                : "已读到配对链接。还没有连接，也没有发送。"
        }
    }

    func cancelPendingPair() {
        pendingPair = nil
        pendingReplacesTrusted = false
        pendingStagedAt = nil
        banner = nil
    }

    func confirmPendingPair(allowReplacement: Bool) async {
        guard let pending = pendingPair, let stagedAt = pendingStagedAt else { return }
        if busy { return }
        switch maySendPairing(
            modeIsDemo: mode == .demo,
            replacesTrusted: pendingReplacesTrusted,
            confirmedReplacement: allowReplacement,
            stagedAt: stagedAt,
            now: Date(),
            code: pending.code,
            usedCodes: usedPairCodes
        ) {
        case .refuse(let message):
            banner = message
            return
        case .send:
            break
        }
        guard let client = makeClient(host: pending.host, port: String(pending.port), fingerprint: pending.fingerprint, includeToken: false, persistFingerprint: false) else {
            return
        }
        busy = true
        defer { busy = false }
        do {
            let paired: PairDTO = try await client.post("/v1/pair", body: ["code": pending.code, "deviceName": deviceName])
            token = paired.token
            let stored = KeychainStore.save(account: "device", secret: paired.token)
            host = pending.host
            port = String(pending.port)
            fingerprint = pending.fingerprint
            code = pending.code
            defaults.set(host, forKey: "lot.host")
            defaults.set(port, forKey: "lot.port")
            defaults.set(fingerprint, forKey: "lot.certFingerprint")
            defaults.set(deviceName, forKey: "lot.deviceName")
            rememberUsedCode(pending.code)
            pendingPair = nil
            pendingReplacesTrusted = false
            pendingStagedAt = nil
            mode = .live
            banner = nil
            await refresh()
            if !stored && banner == nil {
                banner = "已配对，但令牌没能写入钥匙串。这次打开期间还能用，完全退出 App 后要重新配对。"
            }
        } catch {
            banner = error.localizedDescription
        }
    }

    private func rememberUsedCode(_ code: String) {
        usedPairCodes.insert(code)
        defaults.set(Array(usedPairCodes.suffix(20)), forKey: "lot.usedPairCodes")
    }

    func pair() async {
        reconnectSuppressed = false
        banner = nil
        guard let client = makeClient(includeToken: false) else { return }
        busy = true
        defer { busy = false }
        do {
            let paired: PairDTO = try await client.post("/v1/pair", body: ["code": code.trimmingCharacters(in: .whitespaces), "deviceName": deviceName])
            token = paired.token
            let stored = KeychainStore.save(account: "device", secret: paired.token)
            defaults.set(host, forKey: "lot.host")
            defaults.set(port, forKey: "lot.port")
            defaults.set(deviceName, forKey: "lot.deviceName")
            mode = .live
            banner = nil
            await refresh()
            if !stored && banner == nil {
                banner = "已配对，但令牌没能写入钥匙串。这次打开期间还能用，完全退出 App 后要重新配对。"
            }
        } catch {
            banner = error.localizedDescription
        }
    }

    func refresh() async {
        if mode == .demo {
            reach = .unknown
            banner = "演示模式没有连接电脑，下拉也不会同步。"
            return
        }
        if reconnectSuppressed || mode != .live {
            return
        }
        if let flight = refreshFlight {
            await flight.value
            return
        }
        let flight = Task { @MainActor in
            await self.performRefresh()
        }
        refreshFlight = flight
        await flight.value
        refreshFlight = nil
    }

    private func performRefresh() async {
        guard mode == .live, let client = makeClient(includeToken: true) else { return }
        let previous = reach
        reach = .refreshing
        do {
            async let status: StatusDTO = try client.get("/v1/status")
            async let memos: MemoList = try client.get("/v1/memos")
            async let messages: MessageList = try client.get("/v1/conversation")
            async let tasks: TaskList = try client.get("/v1/tasks")
            self.status = try await status
            self.memos = try await memos.memos
            self.messages = try await messages.messages
            self.tasks = try await tasks.tasks
            for item in self.tasks where item.status == "stopped" || item.status == "failed" || item.status == "completed" {
                taskNotes[item.id] = nil
            }
            banner = nil
            hasSyncedOnce = true
            syncedAt = Date()
            reach = .synced
        } catch {
            noteFailure(error, previous: previous)
        }
    }

    func stageMemo(_ memo: MemoDTO) {
        composeDraft = memo.content
        defaults.set(memo.content, forKey: "lot.composeDraft")
        pendingMemoId = memo.id
        defaults.set(memo.id, forKey: "lot.pendingMemoId")
        phoneTab = 1
        banner = "已放进对话输入框。点发送才会送出，现在不会执行，也不会把备忘标成完成。"
    }

    enum MemoSave {
        case saved
        case failed(String)
        case conflict(String)
    }

    func updateMemo(id: String, content: String, dueAt: String?, baseRevision: Int) async -> MemoSave {
        let text = content.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { return .failed("备忘内容不能为空") }
        if text.count > 4000 { return .failed("备忘最长 4000 字") }
        if mode == .demo {
            guard let index = memos.firstIndex(where: { $0.id == id }) else { return .failed("没有这条备忘") }
            memos[index].content = text
            memos[index].dueAt = dueAt?.isEmpty == false ? dueAt : nil
            memos[index].updatedAt = ISO8601DateFormatter().string(from: Date())
            return .saved
        }
        guard let client = makeClient(includeToken: true) else { return .failed(banner ?? "还没有连接电脑") }
        var body: [String: Any] = ["content": text, "baseRevision": baseRevision]
        if let dueAt, !dueAt.isEmpty { body["dueAt"] = dueAt } else { body["dueAt"] = NSNull() }
        do {
            let box: MemoBox = try await client.post("/v1/memos/\(id)", body: body)
            upsert(box.memo)
            markReached()
            return .saved
        } catch let error as LotClientError {
            if case .http(let status, let message) = error, status == 409 {
                return .conflict(message)
            }
            noteFailure(error, previous: reach)
            return .failed(error.localizedDescription)
        } catch {
            noteFailure(error, previous: reach)
            return .failed(error.localizedDescription)
        }
    }

    @discardableResult
    func addMemo(content: String, dueAt: String?, clientKey: String?) async -> Bool {
        let text = content.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.count <= 4000 else { return false }
        if mode == .demo {
            memos.insert(MemoDTO(id: UUID().uuidString, content: text, dueAt: dueAt, status: "active", source: "phone", createdAt: ISO8601DateFormatter().string(from: Date()), updatedAt: ISO8601DateFormatter().string(from: Date())), at: 0)
            return true
        }
        guard let client = makeClient(includeToken: true) else { return false }
        var body: [String: Any] = ["content": text]
        if let dueAt, !dueAt.isEmpty { body["dueAt"] = dueAt }
        if let clientKey, !clientKey.isEmpty { body["clientKey"] = clientKey }
        do {
            let box: MemoBox = try await client.post("/v1/memos", body: body)
            upsert(box.memo)
            markReached()
            return true
        } catch {
            noteFailure(error, previous: reach)
            return false
        }
    }

    func setMemo(_ memo: MemoDTO, done: Bool) async {
        if mode == .demo {
            guard let index = memos.firstIndex(where: { $0.id == memo.id }) else { return }
            memos[index].status = done ? "done" : "active"
            return
        }
        guard let client = makeClient(includeToken: true) else { return }
        let path = done ? "/v1/memos/\(memo.id)/complete" : "/v1/memos/\(memo.id)/reopen"
        do {
            let box: MemoBox = try await client.post(path, body: [:])
            upsert(box.memo)
            markReached()
        } catch {
            noteFailure(error, previous: reach)
        }
    }

    @discardableResult
    func sendChat(_ text: String) async -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        if sendingChat { return false }
        sendingChat = true
        defer { sendingChat = false }
        if mode == .demo {
            messages.append(MessageDTO(id: messages.count + 1, role: "user", content: trimmed, source: "phone", createdAt: ""))
            messages.append(MessageDTO(id: messages.count + 1, role: "assistant", content: "演示模式不会调用模型，也不会在电脑上执行。", source: "desktop", createdAt: ""))
            pendingMemoId = nil
            defaults.removeObject(forKey: "lot.pendingMemoId")
            return true
        }
        guard let client = makeClient(includeToken: true) else { return false }
        let memoId = pendingMemoId
        do {
            var body: [String: Any] = ["text": trimmed]
            if chatClientKey == nil || chatClientText != trimmed {
                chatClientKey = UUID().uuidString.replacingOccurrences(of: "-", with: "")
                chatClientText = trimmed
            }
            if let chatClientKey { body["clientKey"] = String(chatClientKey.prefix(40)) }
            if let memoId { body["memoId"] = memoId }
            let _: ChatBox = try await client.post("/v1/chat", body: body)
            chatClientKey = nil
            chatClientText = ""
            pendingMemoId = nil
            defaults.removeObject(forKey: "lot.pendingMemoId")
            markReached()
            await refresh()
            return true
        } catch {
            noteFailure(error, previous: reach)
            return false
        }
    }

    func stopTask(_ task: TaskDTO) async {
        if mode == .demo {
            taskNotes[task.id] = "演示没有把停止发给电脑，也不会撤销已经发生的执行。"
            return
        }
        guard let client = makeClient(includeToken: true) else { return }
        do {
            let box: StopBox = try await client.post("/v1/tasks/\(task.id)/stop", body: [:])
            markReached()
            if let updated = box.task, let index = tasks.firstIndex(where: { $0.id == updated.id }) {
                tasks[index] = updated
            } else {
                await refresh()
            }
            let note = box.message ?? "停止请求已送到电脑，还不能当成已经停止。已经写下的修改不会撤销。"
            taskNotes[task.id] = note
            banner = note
        } catch {
            noteFailure(error, previous: reach)
        }
    }

    private func markReached() {
        hasSyncedOnce = true
        reach = .synced
    }

    private func noteFailure(_ error: Error, previous: Reach) {
        if case LotClientError.http(let status, let message) = error {
            if httpFailureRevokesPairing(statusCode: status) {
                reconnectSuppressed = true
                disconnect()
                banner = message.isEmpty ? "电脑已拒绝这台手机，请重新配对。" : message
                return
            }
            reach = reachAfterHttpFailure(statusCode: status)
            banner = message
            return
        }
        if isUnreachable(error) {
            reach = .offline
            banner = nil
            return
        }
        reach = previous == .synced ? .synced : .unknown
        banner = error.localizedDescription
    }

    private func upsert(_ memo: MemoDTO) {
        if let index = memos.firstIndex(where: { $0.id == memo.id }) {
            memos[index] = memo
        } else {
            memos.insert(memo, at: 0)
        }
    }

    private func makeClient(
        host rawHost: String? = nil,
        port rawPort: String? = nil,
        fingerprint rawFingerprint: String? = nil,
        includeToken: Bool,
        persistFingerprint: Bool = true
    ) -> LotClient? {
        if mode == .demo {
            banner = "演示模式没有连接电脑，也不会发送请求。"
            return nil
        }
        let chosenHost = rawHost ?? host
        let chosenPort = rawPort ?? port
        let chosenFingerprint = rawFingerprint ?? fingerprint
        switch interpretPhoneAddress(rawHost: chosenHost, rawPort: chosenPort) {
        case .failure(let message):
            banner = message
            return nil
        case .success(let endpoint):
            guard let url = URL(string: "https://\(endpoint.host):\(endpoint.port)") else {
                banner = "地址无法识别。请填电脑上显示的局域网地址，例如 192.168.1.20"
                return nil
            }
            guard normalizeFingerprint(chosenFingerprint) != nil else {
                banner = "先对照电脑屏幕填写证书指纹。不要选择信任所有证书，也不要跳过验证。"
                return nil
            }
            if persistFingerprint {
                defaults.set(chosenFingerprint, forKey: "lot.certFingerprint")
            }
            return LotClient(base: url, token: includeToken ? token : nil, fingerprint: chosenFingerprint)
        }
    }
}

/// 地址校验成功的载荷。元组不满足 Checked 的 Equatable 约束，所以用结构体。
struct PhoneEndpoint: Equatable {
    let host: String
    let port: Int
}

/// 与 src/main/platform.ts 的 interpretPhoneAddress 使用同一组规则。
func interpretPhoneAddress(rawHost: String, rawPort: String) -> Checked<PhoneEndpoint> {
    var host = rawHost.trimmingCharacters(in: .whitespacesAndNewlines)
    var portText = rawPort.trimmingCharacters(in: .whitespacesAndNewlines)
    if host.isEmpty { return .failure("填写电脑上显示的局域网地址，例如 192.168.1.20") }
    let lower = host.lowercased()
    if lower.hasPrefix("http://") {
        return .failure("明文 HTTP 已不再连接。请填电脑上的地址，并核对屏幕上的证书指纹。")
    }
    if lower.hasPrefix("https://") { host = String(host.dropFirst("https://".count)) }
    host = host.split(separator: "/").first.map(String.init) ?? ""
    host = host.trimmingCharacters(in: .whitespacesAndNewlines)
    if let colon = host.lastIndex(of: ":"),
       host[host.index(after: colon)...].allSatisfy(\.isNumber),
       host.distance(from: host.index(after: colon), to: host.endIndex) <= 5,
       !host.contains("]") {
        let embedded = String(host[host.index(after: colon)...])
        let bare = String(host[..<colon])
        if portText.isEmpty || portText == embedded {
            host = bare
            portText = embedded
        } else {
            return .failure("地址里已经有端口 \(embedded)。地址栏只填 \(bare)，端口栏填 \(embedded)。")
        }
    }
    let name = host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
    if host.isEmpty || ["127.0.0.1", "localhost", "0.0.0.0", "::1"].contains(name) || name.hasPrefix("127.") {
        return .failure("127.0.0.1 是手机自己，不是你的电脑。请在电脑上打开「允许局域网」，再填写那里显示的地址。")
    }
    if host.contains(where: \.isWhitespace) {
        return .failure("地址无法识别。请填电脑上显示的局域网地址，例如 192.168.1.20")
    }
    let port = Int(portText.isEmpty ? "47321" : portText) ?? -1
    if port < 1 || port > 65535 {
        return .failure("端口应是 1 到 65535。电脑上的默认端口是 47321")
    }
    return .success(PhoneEndpoint(host: host, port: port))
}

enum DemoData {
    static let memos: [MemoDTO] = [
        MemoDTO(id: "demo-overdue", content: "给温室的番茄浇水", dueAt: "2026-11-01T09:00:00+08:00", status: "active", source: "manual", createdAt: "2026-11-01T01:00:00Z", updatedAt: "2026-11-01T01:00:00Z"),
        MemoDTO(id: "demo-open", content: "把 Lot 的手机配对码记在便签上", dueAt: nil, status: "active", source: "chat", createdAt: "2026-11-07T01:00:00Z", updatedAt: "2026-11-07T01:00:00Z"),
        MemoDTO(id: "demo-done", content: "确认电脑上的模型密钥没有发到手机", dueAt: nil, status: "done", source: "phone", createdAt: "2026-11-06T01:00:00Z", updatedAt: "2026-11-06T02:00:00Z")
    ]
    static let messages: [MessageDTO] = [
        MessageDTO(id: 1, role: "user", content: "先讨论一下今晚要不要改备忘录界面", source: "desktop", createdAt: ""),
        MessageDTO(id: 2, role: "assistant", content: "可以。先把快速记录留在主界面，不必再藏进一个按钮。", source: "desktop", createdAt: "")
    ]
    static let tasks: [TaskDTO] = [
        TaskDTO(id: "demo-task", title: "整理桌面上的笔记", status: "running", progress: "正在读约定目录…", summary: nil, error: nil, cwd: "~/Documents/notes", updatedAt: "2026-11-07T08:00:00Z")
    ]
}
