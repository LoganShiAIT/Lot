import LotLogic
import SwiftUI

struct RootView: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            if session.mode == .signedOut {
                PairingView()
            } else {
                ConnectedView()
            }
        }
        .tint(LotColor.ink)
        .task {
            if session.shouldRefreshOnForeground() { await session.refresh() }
        }
        .onChange(of: scenePhase) { _, phase in
            guard phase == .active, session.shouldRefreshOnForeground() else { return }
            Task { await session.refresh() }
        }
        .sheet(isPresented: Binding(
            get: { session.pendingPair != nil },
            set: { if !$0 { session.cancelPendingPair() } }
        )) {
            if let pending = session.pendingPair {
                PairConfirmSheet(pending: pending)
            }
        }
    }
}

private struct PairConfirmSheet: View {
    @EnvironmentObject private var session: Session
    let pending: PairPayload

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text(session.mode == .demo
                         ? "演示模式只显示这个链接，不会发送配对，也不会连接电脑。"
                         : session.pendingReplacesTrusted
                         ? "这台手机已经配对过。下面的链接还没有换掉当前电脑。只有点“替换当前配对”才会发送新的配对码。"
                         : "还没有连接，也没有发送配对码。请对照电脑屏幕上的地址和指纹。确认后只发送这一次配对，不会执行任务。")
                        .font(.footnote)
                }
                Section("将要连接") {
                    Text(pending.host)
                    Text("端口 \(pending.port)")
                    Text(pending.fingerprint)
                        .font(.footnote)
                        .textSelection(.enabled)
                    Text("配对码 \(pending.code)")
                }
                Section {
                    if session.mode == .demo {
                        Button("关闭") { session.cancelPendingPair() }
                    } else if session.pendingReplacesTrusted {
                        Button(session.busy ? "正在配对…" : "替换当前配对") {
                            Task { await session.confirmPendingPair(allowReplacement: true) }
                        }
                        .lotGlassButton()
                        .disabled(session.busy)
                    } else {
                        Button(session.busy ? "正在配对…" : "确认配对") {
                            Task { await session.confirmPendingPair(allowReplacement: false) }
                        }
                        .lotGlassButton()
                        .disabled(session.busy)
                    }
                    if session.mode != .demo {
                        Button("取消") { session.cancelPendingPair() }
                            .disabled(session.busy)
                    }
                }
            }
            .navigationTitle("确认配对")
            .modifier(LotFormChrome())
        }
        .presentationDetents([.medium, .large])
    }
}

struct PairingView: View {
    @EnvironmentObject private var session: Session
    @State private var pastedLink = ""

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text("在电脑的 Lot 里打开「手机」，先启用控制，再打开「允许局域网」。把屏幕上的地址、端口和证书指纹填到下面，指纹要逐段对照，不要选信任所有证书。127.0.0.1 是电脑自己，填到手机上会连到手机自己。配对码大约 5 分钟、用一次。电脑更换证书后，旧指纹失效，需要重新对照并重新配对。令牌存在手机钥匙串，模型密钥不会到手机。连接只在你自己的局域网上走 TLS。")
                        .font(.footnote)
                        .foregroundStyle(LotColor.ink.opacity(0.7))
                }
                Section("从电脑带过来") {
                    Text("可以用系统相机扫描电脑上的二维码。相机只会打开这个 App，不会马上配对。也可以把链接粘贴到下面，先看清楚地址和指纹，再点确认。")
                        .font(.footnote)
                        .foregroundStyle(LotColor.ink.opacity(0.7))
                    TextField("粘贴配对链接", text: $pastedLink)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    Button("检查链接") { session.stagePairLink(pastedLink) }
                        .disabled(session.busy || pastedLink.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
                Section("这台电脑") {
                    TextField("电脑上显示的地址，例如 192.168.1.20", text: $session.host)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    TextField("端口", text: $session.port)
                        .keyboardType(.numberPad)
                    TextField("电脑屏幕上的证书指纹", text: $session.fingerprint)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    TextField("配对码", text: $session.code)
                        .keyboardType(.numberPad)
                    TextField("手机名称", text: $session.deviceName)
                }
                if let banner = session.banner {
                    Section { Text(banner).foregroundStyle(LotColor.overdue) }
                }
                Section {
                    Button(session.busy ? "正在配对…" : "配对") { Task { await session.pair() } }
                        .lotGlassButton()
                        .disabled(session.busy || session.pendingPair != nil)
                    Button("只看演示，不连接电脑") { session.enterDemo() }
                }
            }
            .navigationTitle("连接 Lot")
            .modifier(LotFormChrome())
        }
    }
}

struct ConnectedView: View {
    @EnvironmentObject private var session: Session

    var body: some View {
        VStack(spacing: 12) {
            LinkStrip()
                .padding(.horizontal, 16)
                .padding(.top, 8)
            if !session.isDemo, let banner = session.banner {
                Text(banner)
                    .font(.footnote)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 16)
            }
            TabView(selection: $session.phoneTab) {
                MemoPhoneView().tabItem { Label("备忘", systemImage: "bookmark") }.tag(0)
                ConversationPhoneView().tabItem { Label("对话", systemImage: "text.bubble") }.tag(1)
                TasksPhoneView().tabItem { Label("任务", systemImage: "checklist") }.tag(2)
            }
        }
        .modifier(LotPageFill())
    }
}

struct LinkStrip: View {
    @EnvironmentObject private var session: Session

    private var offline: Bool { !session.isDemo && session.reach == .offline }

    var body: some View {
        if #available(iOS 26.0, *) {
            GlassEffectContainer {
                strip
            }
        } else {
            strip
        }
    }

    private var strip: some View {
        HStack(spacing: 12) {
            Text(session.linkSummary)
                .font(.footnote)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .lotGlassCapsule(attention: offline)
            if offline {
                Button("重试") { Task { await session.refresh() } }
                    .lotGlassButton()
            }
        }
    }
}

struct MemoPhoneView: View {
    @EnvironmentObject private var session: Session
    @State private var draft = ""
    @State private var query = ""
    @State private var filter = "open"
    @State private var saving = false
    @State private var inflightKey: String?
    @State private var editing: MemoDTO?
    @State private var editDraft = ""
    @State private var editDue = ""
    @State private var editError = ""
    @State private var editSaving = false

    private var visible: [MemoDTO] {
        session.memos.filter { memo in
            let matchesFilter: Bool
            if filter == "done" {
                matchesFilter = memo.status == "done"
            } else if filter == "overdue" {
                matchesFilter = memo.status == "active" && isOverdue(memo)
            } else {
                matchesFilter = memo.status == "active"
            }
            return matchesFilter && (query.isEmpty || memo.content.localizedCaseInsensitiveContains(query))
        }
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    TextField("写一条备忘", text: $draft)
                        .accessibilityLabel("备忘正文")
                    Button(saving ? "记下中…" : "记下") {
                        let text = draft
                        guard !saving else { return }
                        let key = inflightKey ?? UUID().uuidString
                        inflightKey = key
                        saving = true
                        Task {
                            let ok = await session.addMemo(content: text, dueAt: nil, clientKey: key)
                            saving = false
                            if ok {
                                draft = ""
                                inflightKey = nil
                            }
                        }
                    }
                    .lotGlassButton()
                    .disabled(saving || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
                Section {
                    TextField("搜索", text: $query)
                        .accessibilityLabel("搜索备忘")
                    Picker("范围", selection: $filter) {
                        Text("未完成").tag("open")
                        Text("逾期").tag("overdue")
                        Text("已完成").tag("done")
                    }
                    .pickerStyle(.segmented)
                }
                Section {
                    if visible.isEmpty {
                        Text(query.isEmpty ? (filter == "done" ? "还没有已完成的备忘" : filter == "overdue" ? "没有逾期备忘" : "还没有未完成的备忘") : "没有匹配的备忘")
                            .foregroundStyle(.secondary)
                    }
                    ForEach(visible) { memo in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(memo.content)
                                .font(.body)
                                .accessibilityLabel("备忘正文 \(memo.content)")
                            if editing?.id == memo.id {
                                TextEditor(text: $editDraft)
                                    .font(.body)
                                    .frame(minHeight: 88)
                                    .accessibilityLabel("编辑备忘正文")
                                TextField("到期，可留空", text: $editDue)
                                    .accessibilityLabel("到期时间")
                                if !editError.isEmpty {
                                    Text(editError).font(.caption).foregroundStyle(LotColor.overdue)
                                }
                                Button(editSaving ? "保存中…" : "保存") {
                                    guard let current = editing, !editSaving else { return }
                                    editSaving = true
                                    Task {
                                        let result = await session.updateMemo(id: current.id, content: editDraft, dueAt: editDue, baseUpdatedAt: current.updatedAt)
                                        editSaving = false
                                        switch result {
                                        case .saved:
                                            editing = nil
                                            editDraft = ""
                                            editError = ""
                                        case .failed(let message), .conflict(let message):
                                            editError = message
                                        }
                                    }
                                }
                                .lotGlassButton()
                                .disabled(editSaving || editDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                                Button("取消") {
                                    editing = nil
                                    editDraft = ""
                                    editDue = ""
                                    editError = ""
                                }
                                .accessibilityHint("不保存，保留原来的备忘")
                            }
                            Text(memoLine(memo)).font(.caption).foregroundStyle(memo.status == "active" && isOverdue(memo) ? LotColor.overdue : .secondary)
                            if let links = memo.links {
                                ForEach(links.messages) { message in
                                    Text("对话：\(message.excerpt)").font(.caption)
                                }
                                ForEach(links.tasks) { task in
                                    Text("\(statusTitle(task.status)) · \(task.title)").font(.caption)
                                }
                            }
                            if memo.status == "active" && editing?.id != memo.id {
                                Button("编辑") {
                                    editing = memo
                                    editDraft = memo.content
                                    editDue = memo.dueAt ?? ""
                                    editError = ""
                                }
                                .accessibilityHint("修改正文或日期。取消不会保存。")
                            }
                            if memo.status == "active" {
                                Button("放到对话") { session.stageMemo(memo) }
                                    .lotGlassButton()
                            }
                            Button(memo.status == "done" ? "撤销" : "完成") {
                                Task { await session.setMemo(memo, done: memo.status != "done") }
                            }
                            .buttonStyle(.bordered)
                        }
                        .padding(.vertical, 4)
                    }
                }
            }
            .navigationTitle(session.isDemo ? "备忘 · 未连接" : "备忘")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) { disconnect }
            }
            .refreshable { await session.refresh() }
        }
    }

    private var disconnect: some View {
        Button(session.isDemo ? "离开演示" : "断开") { session.disconnect() }
    }
}

struct ConversationPhoneView: View {
    @EnvironmentObject private var session: Session

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if session.status?.allowPhoneChat == false && !session.isDemo {
                    Text("电脑端没有允许手机发消息。你可以查看，不能从这里开口。")
                        .font(.footnote)
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(LotColor.paper)
                }
                List(session.messages) { message in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(message.role == "user" ? (message.source == "phone" ? "我 · 手机" : "我 · 电脑") : "Lot")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Text(message.content)
                    }
                }
                .listStyle(.plain)
                if session.pendingMemoId != nil {
                    Text(session.isDemo ? "演示：文字在输入框里，发送也不会连到电脑，备忘不会自动完成。" : "已放入输入框。点发送才会送出，现在不会执行，备忘也不会自动完成。")
                        .font(.caption)
                        .padding(.horizontal, 12)
                        .padding(.top, 8)
                }
                HStack {
                    TextField(session.isDemo ? "演示不会发到电脑" : (session.status?.allowPhoneChat == false ? "发消息未授权" : "发到主对话"), text: Binding(
                        get: { session.composeDraft },
                        set: { session.updateDraft($0) }
                    ))
                        .textFieldStyle(.roundedBorder)
                    Button("发送") {
                        Task {
                            if await session.sendChat(session.composeDraft) {
                                session.composeDraft = ""
                            }
                        }
                    }
                    .lotGlassButton()
                    .disabled(session.sendingChat || session.composeDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || (session.status?.allowPhoneChat == false && !session.isDemo))
                }
                .padding(12)
            }
            .navigationTitle(session.isDemo ? "主对话 · 未连接" : "主对话")
            .toolbar { ToolbarItem(placement: .topBarTrailing) { Button(session.isDemo ? "离开演示" : "断开") { session.disconnect() } } }
            .refreshable { await session.refresh() }
        }
    }
}

struct TasksPhoneView: View {
    @EnvironmentObject private var session: Session

    var body: some View {
        NavigationStack {
            List(session.tasks) { task in
                VStack(alignment: .leading, spacing: 6) {
                    Text(statusTitle(task.status)).font(.caption.weight(.semibold))
                    Text(task.title).font(.body)
                    if let progress = task.progress, !progress.isEmpty {
                        Text(progress).font(.caption).foregroundStyle(.secondary).lineLimit(4)
                    }
                    if let summary = task.summary, !summary.isEmpty {
                        Text(summary).font(.callout)
                    }
                    if let error = task.error, !error.isEmpty {
                        Text(error).font(.caption).foregroundStyle(LotColor.overdue)
                    }
                    if let note = session.taskNotes[task.id] {
                        Text(note).font(.caption)
                    }
                    if task.status == "running" || task.status == "queued" {
                        Button("停止这个任务") { Task { await session.stopTask(task) } }
                            .buttonStyle(.bordered)
                    }
                }
                .padding(.vertical, 4)
            }
            .navigationTitle(session.isDemo ? "执行进度 · 未连接" : "执行进度")
            .toolbar { ToolbarItem(placement: .topBarTrailing) { Button(session.isDemo ? "离开演示" : "断开") { session.disconnect() } } }
            .refreshable { await session.refresh() }
            .overlay {
                if session.tasks.isEmpty {
                    Text("没有任务").foregroundStyle(.secondary)
                }
            }
        }
    }
}

private func statusTitle(_ status: String) -> String {
    switch status {
    case "queued": return "等待执行"
    case "running": return "执行中"
    case "needs_input": return "需要回答"
    case "completed": return "完成"
    case "failed": return "失败"
    case "stopped": return "已停止"
    case "pending_check": return "待核对"
    default: return status
    }
}

private func isOverdue(_ memo: MemoDTO) -> Bool {
    guard let due = memo.dueAt else { return false }
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime]
    guard let date = formatter.date(from: due) else { return false }
    return date < Date()
}

private func memoLine(_ memo: MemoDTO) -> String {
    let source = memo.source == "phone" ? "手机" : memo.source == "chat" ? "对话" : "手记"
    if let due = memo.dueAt { return "\(source) · \(due)" }
    return source
}

enum LotColor {
    static let paper = Color(red: 0.953, green: 0.925, blue: 0.875)
    static let ink = Color(red: 0.122, green: 0.306, blue: 0.373)
    static let overdue = Color(red: 0.549, green: 0.227, blue: 0.184)
    static let demo = Color(red: 0.965, green: 0.886, blue: 0.722)
}
