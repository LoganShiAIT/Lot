import Foundation

@MainActor
final class Session: ObservableObject {
    enum Mode { case signedOut, live, demo }

    @Published var mode: Mode = .signedOut
    @Published var host = ""
    @Published var port = "47321"
    @Published var code = ""
    @Published var deviceName = "我的 iPhone"
    @Published var status: StatusDTO?
    @Published var memos: [MemoDTO] = []
    @Published var messages: [MessageDTO] = []
    @Published var tasks: [TaskDTO] = []
    @Published var banner: String?
    @Published var busy = false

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
    }

    var isDemo: Bool { mode == .demo }

    func enterDemo() {
        mode = .demo
        token = nil
        banner = "演示数据 · 没有连接你的电脑"
        status = StatusDTO(app: "Lot", version: "demo", platform: "demo", modelConfigured: false, allowPhoneChat: true, allowPhoneDelegate: false, activeTasks: 1)
        memos = DemoData.memos
        messages = DemoData.messages
        tasks = DemoData.tasks
    }

    func disconnect() {
        KeychainStore.delete(account: "device")
        token = nil
        mode = .signedOut
        status = nil
        memos = []
        messages = []
        tasks = []
        banner = nil
    }

    func pair() async {
        banner = nil
        guard let client = makeClient(includeToken: false) else { return }
        busy = true
        defer { busy = false }
        do {
            let paired: PairDTO = try await client.post("/v1/pair", body: ["code": code.trimmingCharacters(in: .whitespaces), "deviceName": deviceName])
            token = paired.token
            KeychainStore.save(account: "device", secret: paired.token)
            defaults.set(host, forKey: "lot.host")
            defaults.set(port, forKey: "lot.port")
            defaults.set(deviceName, forKey: "lot.deviceName")
            mode = .live
            banner = nil
            await refresh()
        } catch {
            banner = error.localizedDescription
        }
    }

    func refresh() async {
        guard mode == .live, let client = makeClient(includeToken: true) else { return }
        do {
            async let status: StatusDTO = try client.get("/v1/status")
            async let memos: MemoList = try client.get("/v1/memos")
            async let messages: MessageList = try client.get("/v1/conversation")
            async let tasks: TaskList = try client.get("/v1/tasks")
            self.status = try await status
            self.memos = try await memos.memos
            self.messages = try await messages.messages
            self.tasks = try await tasks.tasks
            banner = nil
        } catch {
            banner = error.localizedDescription
            if case LotClientError.http(401, _) = error { disconnect() }
        }
    }

    func addMemo(content: String, dueAt: String?) async {
        let text = content.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        if mode == .demo {
            memos.insert(MemoDTO(id: UUID().uuidString, content: text, dueAt: dueAt, status: "active", source: "phone", createdAt: ISO8601DateFormatter().string(from: Date()), updatedAt: ISO8601DateFormatter().string(from: Date())), at: 0)
            return
        }
        guard let client = makeClient(includeToken: true) else { return }
        var body: [String: Any] = ["content": text]
        if let dueAt, !dueAt.isEmpty { body["dueAt"] = dueAt }
        do {
            let box: MemoBox = try await client.post("/v1/memos", body: body)
            upsert(box.memo)
        } catch {
            banner = error.localizedDescription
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
        } catch {
            banner = error.localizedDescription
        }
    }

    func sendChat(_ text: String) async {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        if mode == .demo {
            messages.append(MessageDTO(id: messages.count + 1, role: "user", content: trimmed, source: "phone", createdAt: ""))
            messages.append(MessageDTO(id: messages.count + 1, role: "assistant", content: "演示模式不会调用模型，也不会在电脑上执行。", source: "desktop", createdAt: ""))
            return
        }
        guard let client = makeClient(includeToken: true) else { return }
        do {
            let _: ChatBox = try await client.post("/v1/chat", body: ["text": trimmed])
            await refresh()
        } catch {
            banner = error.localizedDescription
        }
    }

    func stopTask(_ task: TaskDTO) async {
        if mode == .demo {
            guard let index = tasks.firstIndex(where: { $0.id == task.id }) else { return }
            tasks[index].status = "stopped"
            return
        }
        guard let client = makeClient(includeToken: true) else { return }
        do {
            let box: StopBox = try await client.post("/v1/tasks/\(task.id)/stop", body: [:])
            if let updated = box.task, let index = tasks.firstIndex(where: { $0.id == updated.id }) {
                tasks[index] = updated
            } else {
                await refresh()
            }
        } catch {
            banner = error.localizedDescription
        }
    }

    private func upsert(_ memo: MemoDTO) {
        if let index = memos.firstIndex(where: { $0.id == memo.id }) {
            memos[index] = memo
        } else {
            memos.insert(memo, at: 0)
        }
    }

    private func makeClient(includeToken: Bool) -> LotClient? {
        let trimmedHost = host.trimmingCharacters(in: .whitespaces)
        guard !trimmedHost.isEmpty, let portNumber = Int(port), let url = URL(string: "http://\(trimmedHost):\(portNumber)") else {
            banner = "填写电脑的局域网地址和端口"
            return nil
        }
        return LotClient(base: url, token: includeToken ? token : nil)
    }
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
