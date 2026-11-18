# Design

## Context

详见 `proposal.md` 中的背景说明。当前 `Lot` 的 QQ 通道（`src/main/qq/`）在 `acceptInbound`（`src/main/qq/ingress.ts`）中完成以下同步处理：
1. 调用 `isAllowed(event, settings.allow)` 校验白名单与群 `@` 状态；
2. 调用 `resolveLotId(event.session, settings.bindings)` 解析目标 `lotId`（默认 `'default'`），并以 `qqClientKey(event.adapter, event.messageId)` 生成幂等 `clientKey`（`qq:<adapter>:<messageId>`）；
3. 调用 `store.rememberQqReturn({ clientKey, adapter: event.adapter, session: event.session })` 在 `lot-data.json` 的 `qqReturns` 表中记录回传路由（不污染 `Message` 正文或 `Task` 对象）；
4. 同步调用 `await runChat(event.text, { lotId, allowDelegate: true, source: 'qq', clientKey })`，异常时通过 `reportFailure` 发送固定短句 `QQ_FAILURE_TEXT`（`'这句话没有得到回复。'`），正常完成时将新产出的助手消息经 `deliverLotLine` 送回原 QQ 会话，并将新开出的执行任务 `task.id` 登记到 `qqReturns`。

与此同时，`AgentQ` 仓库已实现对外 HTTP 业务网关（`add-http-ingest-api`，默认 `cmd/server` 监听 `127.0.0.1:18081`），提供免鉴权探活（`GET /healthz`）、独立 Bearer Token 鉴权的入队/查询/取消接口，以及任务终态（`task.succeeded` / `task.archived`）带 HMAC-SHA256 签名的 Webhook 主动回调机制。本设计文档定义 `Lot` 侧如何通过轻量级 TypeScript 薄 HTTP 客户端与本地回环 Webhook 接收端对接 `AgentQ`，并在 `AgentQ` 未启动或不可用时无缝回退至现有同步 `acceptInbound` 路径。

## Goals / Non-Goals

**Goals:**
- 在不引入任何重量级第三方队列依赖的前提下，基于 Node.js 原生 `fetch`、`node:http` 与 `node:crypto` 实现 `AgentQ` 薄 HTTP 客户端与本地回环 Webhook 接收端。
- 将 `AgentQ` 的 HTTP 路径、请求/响应 JSON 字段、错误码枚举、队列名（`qqbot`）、任务类型（`qqbot:message:async` 与 `qqbot:reminder:delayed`）及 HMAC-SHA256 签名防重放公式与 `AgentQ` 已落地实现 100% 严格对齐。
- 复用 `Lot` 现有的设置与密钥保护机制（`lot-data.json` + `SECRET_MASK` 掩码合并 + `qqReturns` 出线表 + `reportFailure` 固定失败短句），确保 `apiToken` 与 `webhookSecret` 绝不外泄。
- 提供确定性的本地「明早 8 点提醒我」类自然语言时间解析规则与 `unique_key` 幂等防重设计。
- 保证在 `AgentQ` 未启用、探活失败或入队报错时，100% 兼容并回退至现有的同步 `runChat` 处理路径。

**Non-Goals:**
- 不使用客户端轮询（`GET /api/v1/queues/{queue}/tasks/{id}`）来等待任务完成或获取执行结果（原因见决策 D2）。
- 不把 `AgentQ` 的 Go 源码拷贝或编译进 `Lot` 仓库，也不要求在单元测试中启动真实的 Go `AgentQ` 进程、Docker 或 Redis。
- 不支持取消已处于 `active` 执行状态的 `AgentQ` 任务，也不在桌面端默认向公网 `0.0.0.0` 暴露无保护的回调端口。

## Architecture & Diagrams

### 1. QQ 消息异步入队、延迟提醒与 Webhook 签名回调时序图

```mermaid
sequenceDiagram
    autonumber
    participant User as QQ 用户 / 群聊
    participant Adapter as Lot QQ 适配器 (Official / NapCat)
    participant Ingress as Lot acceptInbound & 提醒解析器
    participant Client as Lot AgentQ HTTP Client
    participant AgentQ as AgentQ cmd/server (127.0.0.1:18081)
    participant Webhook as Lot Webhook Receiver (127.0.0.1:19090)
    participant Egress as Lot Egress & LotStore

    User->>Adapter: 发送消息 (私聊或群内 @ 机器人)
    Adapter->>Ingress: InboundEvent {adapter, session, messageId, text}
    Ingress->>Ingress: isAllowed 白名单校验 & resolveLotId & 生成 clientKey
    Ingress->>Egress: store.rememberQqReturn({clientKey, adapter, session})
    Ingress->>Client: checkHealth() -> GET /healthz (免鉴权, 2s 超时)
    Client->>AgentQ: GET /healthz
    AgentQ-->>Client: HTTP 200 OK {"status":"ok"}

    alt 场景 A：普通消息异步入队 (qqbot:message:async)
        Ingress->>Client: enqueueTask(queue="qqbot", type="qqbot:message:async", unique_key="lot:msg:"+clientKey, callback_url)
        Client->>AgentQ: POST /api/v1/tasks (Authorization: Bearer <apiToken>)
        AgentQ-->>Client: HTTP 201 Created {"task_id":"t_101","state":"pending"}
        Ingress->>Egress: store.rememberQqReturn({clientKey, taskId:"t_101", adapter, session})
        Note over Ingress,User: 默认 ackOnEnqueue=false 不发额外占位回复；若显式开启则回「已收到，正在处理。」
        AgentQ->>AgentQ: Worker 消费任务并完成 Ack (删除 Redis 任务 Hash)
        AgentQ->>Webhook: POST /webhook/agentq (X-AgentQ-Event: task.succeeded, X-AgentQ-Timestamp, X-AgentQ-Delivery-ID, X-AgentQ-Signature)
        Webhook->>Webhook: 校验 |now - ts| <= 300s、Delivery-ID 未重放、timingSafeEqual 比对 HMAC-SHA256、event_id 幂等
        Webhook->>Egress: 按 task_id/clientKey 查 qqReturns，写入 Lot 对话并调用 deliverLotLine
        Egress->>Adapter: outboundBody 截断保护后送回原会话
        Adapter-->>User: 收到 Lot 助手回复
        Webhook-->>AgentQ: HTTP 200 OK
    else 场景 B：「明早 8 点提醒我」延迟提醒 (qqbot:reminder:delayed)
        Ingress->>Ingress: parseReminderIntent 解析出 process_at (RFC3339) 与提醒正文 content
        Ingress->>Client: enqueueTask(queue="qqbot", type="qqbot:reminder:delayed", process_at, unique_key="lot:reminder:<hex>", callback_url)
        Client->>AgentQ: POST /api/v1/tasks (Authorization: Bearer <apiToken>)
        AgentQ-->>Client: HTTP 201 Created {"task_id":"t_202","state":"scheduled","next_process_at":"..."}
        Ingress->>Egress: store.rememberQqReturn({clientKey, taskId:"t_202", adapter, session})
        Egress->>Adapter: 发送提醒已设置确认短句
        Adapter-->>User: 收到「已设置提醒：...」
        Note over AgentQ,Webhook: 次日 08:00 到期晋升并执行完成
        AgentQ->>Webhook: POST /webhook/agentq (X-AgentQ-Event: task.succeeded, task_id="t_202")
        Webhook->>Webhook: HMAC 验签 + 时间窗 + Delivery-ID 去重
        Webhook->>Egress: 格式化「⏰ 定时提醒：<content>」并经 deliverLotLine 送回原会话
        Egress->>Adapter: 发送到期提醒文本
        Adapter-->>User: 收到「⏰ 定时提醒：...」
        Webhook-->>AgentQ: HTTP 200 OK
    else 场景 C：任务耗尽重试进入死信 (task.archived)
        AgentQ->>Webhook: POST /webhook/agentq (X-AgentQ-Event: task.archived, error="upstream secret...")
        Webhook->>Webhook: HMAC 验签 + 时间窗 + Delivery-ID 去重
        Webhook->>Egress: reportFailure(store, clientKey, senders) 屏蔽错误原文与密钥
        Egress->>Adapter: 发送固定短句 QQ_FAILURE_TEXT ("这句话没有得到回复。")
        Adapter-->>User: 收到「这句话没有得到回复。」
        Webhook-->>AgentQ: HTTP 200 OK
    end
```

### 2. 进线路由与现有 `acceptInbound` 同步回退关系图

```mermaid
flowchart TD
    InEvent["收到 QQ 入站事件 InboundEvent"] --> AllowCheck{"isAllowed 白名单与群 @ 校验"}
    AllowCheck -->|"未通过"| Drop["打脱敏 info 日志并丢弃 (return false)"]
    AllowCheck -->|"通过"| ResolveCtx["解析绑定 lotId 与 clientKey<br/>登记 store.rememberQqReturn"]

    ResolveCtx --> CheckEnabled{"settings.qq.agentq?.enabled<br/>且已配置 apiToken?"}
    CheckEnabled -->|"否 (未启用)"| SyncFallback["回退现有同步路径:<br/>await runChat(text, {lotId, allowDelegate:true, source:'qq', clientKey})"]

    CheckEnabled -->|"是"| HealthCheck["调用 GET /healthz 免鉴权探活 (2s 超时)"]
    HealthCheck -->|"探活失败 (503 / 连接拒绝 / 超时)"| LogFallback1["记录脱敏回退日志 (不含任何凭据)"]
    LogFallback1 --> SyncFallback

    HealthCheck -->|"HTTP 200 OK"| ParseIntent{"匹配自然语言延迟提醒意图?<br/>(如: 明早 8 点提醒我...)"}
    ParseIntent -->|"是"| BuildReminder["构造 qqbot:reminder:delayed 请求<br/>计算 process_at 与 lot:reminder:<hex> unique_key"]
    ParseIntent -->|"否"| BuildAsyncMsg["构造 qqbot:message:async 请求<br/>设置 lot:msg:<clientKey> unique_key"]

    BuildReminder --> EnqueueCall["POST /api/v1/tasks<br/>(可重试错误 429/5xx/超时 有限次重试)"]
    BuildAsyncMsg --> EnqueueCall

    EnqueueCall -->|"201 Created"| BindTask["在 qqReturns 绑定 task_id -> 原 QQ 会话<br/>(提醒任务回确认短句 / 普通任务按 ackOnEnqueue 处理)"]
    EnqueueCall -->|"409 DUPLICATE_TASK"| IdempotentDone["幂等去重命中: 不重复入队、不触发同步回退"]
    EnqueueCall -->|"网络异常 / 超时 / 重试耗尽 5xx / 401 / 422"| LogFallback2["记录脱敏回退日志 (不含任何凭据)"]
    LogFallback2 --> SyncFallback

    BindTask --> AsyncWait["异步等待本地 Webhook Receiver<br/>接收 task.succeeded / task.archived"]
    AsyncWait -->|"task.succeeded"| DeliverSuccess["deliverLotLine 送回原 QQ 会话"]
    AsyncWait -->|"task.archived"| DeliverFail["reportFailure 送出固定短句 QQ_FAILURE_TEXT"]

    SyncFallback -->|"runChat 成功"| SyncDeliver["绑定新 Task 到 qqReturns<br/>遍历新增助手消息调用 deliverLotLine"]
    SyncFallback -->|"runChat 抛错"| DeliverFail
```

---

## Decisions

### D1：与 `AgentQ` 对外 HTTP API 规格的精确字段与路径对齐

`Lot` 的薄 HTTP 客户端不自定义私有协议，所有路径、方法、请求头、JSON 字段及机器错误码严格对齐 `/home/box/agentq/openspec/changes/add-http-ingest-api/` 与 `/home/box/agentq/pkg/ingest/`、`/home/box/agentq/pkg/adapter/lot/`：

1. **HTTP 端点与鉴权**：
   - 默认服务根地址：`http://127.0.0.1:18081`（对应 `AgentQ` 的 `cmd/server` 默认监听地址）。
   - 免鉴权探活：`GET /healthz`（及 `GET /health`），不发送 `Authorization` 头；期望响应 `HTTP 200 OK` 及 `{"status": "ok"}`；若 Redis 不可用则返回 `HTTP 503 Service Unavailable`（`code: "SERVICE_UNAVAILABLE"`）。
   - 业务接口鉴权：所有 `/api/v1/*` 请求头携带 `Authorization: Bearer <apiToken>`（对应 `AgentQ` 环境变量 `AGENTQ_API_TOKEN`）及全链路追踪头 `X-Request-ID`。
2. **入队接口（`POST /api/v1/tasks` 或 `POST /api/v1/queues/{queue}/tasks`）**：
   - 请求体字段（对齐 `ingest.EnqueueRequest`）：
     - `queue`: 固定传 `"qqbot"`（对齐 `lot.DefaultQQBotQueue`）
     - `type`: 普通异步消息传 `"qqbot:message:async"`（对齐 `lot.TaskTypeAsyncMessage`），延迟提醒传 `"qqbot:reminder:delayed"`（对齐 `lot.TaskTypeDelayedReminder`）
     - `payload`: JSON 对象（字段结构见下表）
     - `task_id`: 可选自定义任务 ID（默认省略，由 `AgentQ` 生成）
     - `unique_key`: 幂等去重键（普通消息为 `"lot:msg:" + clientKey`，延迟提醒为 `"lot:reminder:" + sha256_hex_24`）
     - `unique_ttl_seconds`: 唯一键锁有效期（整数秒，普通消息默认 `600`，延迟提醒覆盖至目标触发时间之后）
     - `process_at`: RFC3339 时间戳字符串（如 `"2026-11-19T08:00:00+08:00"`），与 `process_in_seconds` **严格互斥**（绝不同时传非零值，否则 `AgentQ` 返回 `422 INVALID_PARAMETER`）
     - `process_in_seconds`: 相对延迟秒数（整数 `>= 0`）
     - `max_retry`: 最大重试次数（默认 `3`）
     - `timeout_seconds`: 单次执行超时秒数（默认 `30`）
     - `callback_url`: `Lot` 本地 Webhook 接收地址（默认 `"http://127.0.0.1:19090/webhook/agentq"`）
   - 载荷 `payload` 与 `AgentQ` 内置 `pkg/adapter/lot` 校验器对齐：
     - 普通异步消息（对齐 `lot.AsyncMessagePayload`）：
       ```json
       {
         "message_id": "m1",
         "chat_type": "private",
         "sender_id": "10001",
         "group_id": "",
         "text": "你好",
         "metadata": {
           "lot_id": "default",
           "client_key": "qq:official:m1",
           "adapter": "official",
           "session_kind": "user",
           "session_id": "10001"
         }
       }
       ```
       *注：`Lot` 内部 `QqSession.kind` 为 `'user' | 'group'`，映射为 `AgentQ` 的 `chat_type` 时，`'user'` 映射为 `'private'`，`'group'` 映射为 `'group'` 且必填 `group_id: session.id`。*
     - 延迟提醒消息（对齐 `lot.DelayedReminderPayload`）：
       ```json
       {
         "chat_type": "private",
         "user_id": "10001",
         "group_id": "",
         "content": "交周报",
         "process_at": "2026-11-19T08:00:00+08:00",
         "metadata": {
           "lot_id": "default",
           "client_key": "qq:official:m2",
           "adapter": "official",
           "session_kind": "user",
           "session_id": "10001"
         }
       }
       ```
   - 成功响应（`HTTP 201 Created`，对齐 `ingest.EnqueueResponse`）：
     `{"task_id": "...", "queue": "qqbot", "type": "...", "state": "pending" | "scheduled", "max_retry": 3, "retried": 0, "unique_key": "...", "callback_url": "...", "created_at": "...", "next_process_at": "..."}`。
3. **查询接口（`GET /api/v1/queues/{queue}/tasks/{id}`）**：
   - 在途或死信状态（`pending` / `scheduled` / `retry` / `active` / `archived`）返回 `HTTP 200 OK` 快照（对齐 `ingest.TaskSnapshotResponse`）。
   - 已成功完成（`ack.lua` 即时删除任务 Hash）、已取消或不存在的任务统一返回 `HTTP 404 Not Found`（`code: "TASK_NOT_FOUND"`）。
4. **取消接口（`POST /api/v1/queues/{queue}/tasks/{id}/cancel`）**：
   - 仅支持取消 `pending`、`scheduled`、`retry` 状态任务，成功返回 `HTTP 200 OK` `{"canceled": true, "queue": "qqbot", "task_id": "...", "previous_state": "scheduled"}` 并由 `AgentQ` 的 `cancel.lua` 安全释放 `unique_key` 锁。
   - 若任务已处于 `active` 或 `archived` 状态，返回 `HTTP 409 Conflict`（`code: "TASK_NOT_CANCELLABLE"`）；若任务已完成或已取消，返回 `HTTP 404 Not Found`（`code: "TASK_NOT_FOUND"`）。
5. **统一错误响应体（对齐 `ingest.ErrorResponse`）**：
   - 格式固定为 `{"code": string, "message": string, "request_id": string}`，覆盖 `INVALID_JSON`（400）、`BAD_REQUEST`（400）、`UNAUTHORIZED`（401）、`TASK_NOT_FOUND`（404）、`ROUTE_NOT_FOUND`（404）、`DUPLICATE_TASK`（409）、`TASK_ALREADY_EXISTS`（409）、`TASK_NOT_CANCELLABLE`（409）、`INVALID_PARAMETER`（422）、`RATE_LIMITED`（429）、`INTERNAL_ERROR`（500）、`SERVICE_UNAVAILABLE`（503）。

---

### D2：结果获取机制对齐——采用 HMAC 签名 Webhook 回调，严禁纯轮询

- **设计选择**：`Lot` 通过本地 HTTP Webhook 接收端被动接收 `AgentQ` 的 `task.succeeded` 与 `task.archived` 回调通知，绝不通过定时轮询 `GET /api/v1/queues/{queue}/tasks/{id}` 来判断任务是否完成。
- **核心理由**：
  1. `AgentQ` 的 `ack.lua` 在 Worker 完成任务确认（`Ack`）时立即删除 Redis 中的任务 Hash，不保留 `completed` 状态；轮询遇到 `404 TASK_NOT_FOUND` 时无法区分「任务刚成功完成」与「任务已被取消/从未存在」，也拿不到任务的 `result` 输出。
  2. 跨天延迟提醒（如「明早 8 点提醒我」）长达十余小时，轮询会产生大量无效请求，而 Webhook 事件驱动在到期瞬间精准回调一次。
- **Webhook 签名与防重放验签公式（与 `AgentQ` `pkg/ingest/webhook.go` 完全一致）**：
  - 请求头：
    - `X-AgentQ-Event`: `"task.succeeded"` 或 `"task.archived"`
    - `X-AgentQ-Timestamp`: UTC 秒级十进制整数字符串（如 `"1795000000"`）
    - `X-AgentQ-Delivery-ID`: 每次投递尝试生成的唯一随机 hex 字符串
    - `X-AgentQ-Signature`: `"sha256=" + hexDigest`
  - 签名计算公式：
    ```text
    signing_string = `${timestamp}.${deliveryId}.${rawBodyUtf8}`
    expected_sig   = "sha256=" + HMAC_SHA256_HEX(webhookSecret, signing_string)
    ```
  - `Lot` 接收端四步校验：
    1. **头部与密钥非空检查**：任一签名头缺失或本地 `webhookSecret` 未配置时，直接返回 `HTTP 401 Unauthorized`。
    2. **5 分钟时间窗口校验**：解析 `ts = Number.parseInt(timestamp, 10)`，若 `!Number.isFinite(ts)` 或 `Math.abs(Math.floor(nowMs / 1000) - ts) > 300`，返回 `HTTP 401 Unauthorized`。
    3. **恒定时间签名比对**：将 `expected_sig` 与 `X-AgentQ-Signature` 转为 `Buffer`，先判断 `a.byteLength === b.byteLength`，再调用 `crypto.timingSafeEqual(a, b)`；不匹配则返回 `HTTP 401 Unauthorized`。
    4. **双层防重放与业务幂等**：
       - 维护窗口期 `seenDeliveryIds: Map<string, number>`（TTL 300 秒）：若同一 `X-AgentQ-Delivery-ID` 在窗口内再次出现，判定为报文重放并拒绝（返回 `HTTP 409 Conflict`）。
       - 维护已处理终态事件 `processedEventIds: Set<string>`（基于请求体 `event_id`，如 `evt_qqbot_<task_id>_task.succeeded`）：若 `AgentQ` 因网络超时重投同一 `event_id`（带新 `Delivery-ID`），直接返回 `HTTP 200 OK` 并跳过业务执行，保证同一条 QQ 回复或提醒绝不发送两次。
- **Webhook 终态业务处理**：
  - 当收到 `task.succeeded` 时：
    - 通过 `task_id`（或 `payload.metadata.client_key`）查询 `store.qqReturnByTask(taskId)` / `store.qqReturnByClientKey(clientKey)` 找回 `{ adapter, session }` 与 `lotId`。
    - 若 `type === "qqbot:reminder:delayed"`：取 `result?.text` 或按 `⏰ 定时提醒：${payload.content}` 生成提醒文本，写入该 `lotId` 的助手消息并通过 `deliverLotLine` 送回原 QQ 会话。
    - 若 `type === "qqbot:message:async"`：若 `result` 中已包含有效回复文本（如 `result.reply_text` 或 `result.text`），则将用户消息（按 `clientKey` 去重）与助手回复写入 `lotId` 并通过 `deliverLotLine` 送回原 QQ 会话；若 `result` 仅为 `{"delivered": true}`（如连接 `AgentQ` 内置演示 Worker 时），则调用注入的 `runChat` 完成该 `lotId` 的对话生成并将新产出的助手消息送回原 QQ 会话。
  - 当收到 `task.archived` 时：
    - 调用现有 `reportFailure(store, clientKey, senders, eventPayload.error)`，仅向原 QQ 会话发送固定短句 `QQ_FAILURE_TEXT`（`'这句话没有得到回复。'`），严禁将 `eventPayload.error` 中的错误原文或潜在敏感凭据发往 QQ。

---

### D3：Electron 桌面应用的本地回调监听方案与远程部署网络边界

- **默认同机方案（`127.0.0.1` 回环监听）**：
  - `Lot` 是运行在用户个人电脑上的 Electron 桌面应用。默认使用场景是 **`AgentQ` 与 `Lot` 运行在同一台机器**。
  - 当 `settings.qq.agentq.enabled` 开启时，`Lot` 主进程在本地回环地址 `127.0.0.1:<callbackPort>`（默认端口 `19090`，单测支持传 `0` 分配临时空闲端口）启动 `node:http` 服务，仅处理 `POST /webhook/agentq`，并将 `http://127.0.0.1:<listeningPort>/webhook/agentq` 作为入队请求的默认 `callback_url`。
  - 监听地址强制绑定 `127.0.0.1`（与 `NapCat` 只连回环、`ControlServer` 默认回环的最小暴露原则一致），不在局域网或 `0.0.0.0` 上开放未授权端口。
- **远程 `AgentQ` 与 `Lot` 不在公网时的明确限制**：
  - 若用户将 `AgentQ` 部署在远程服务器（`baseUrl` 非 `127.0.0.1` / `localhost`），而 `Lot` 桌面端运行在家庭/办公 NAT 局域网内且无公网入口，远程 `AgentQ` **无法直接回调**桌面端的 `http://127.0.0.1:19090/webhook/agentq`。
  - 对此限制，`Lot` 不做虚假承诺，也不尝试 UPnP 打洞或裸开 `0.0.0.0`：
    1. 若 `baseUrl` 为非回环远程地址且用户未显式配置可达的外部回调 URL（`callbackUrl`），系统在日志与配置状态中给出明确警告，说明远程 `AgentQ` 需配合受控内网穿透隧道/VPN 并配置可达 `callbackUrl` 方能接收 Webhook；
    2. 若用户未配置可达回调地址且拒绝启用不完整远程模式，可自动回退至本地同步 `runChat` 路径。

---

### D4：超时、退避重试与错误分类策略

- **超时默认值**：
  - 健康检查 `GET /healthz`：默认超时 `2000ms`（快速判定 `AgentQ` 是否在线，避免阻塞 QQ 消息回退）。
  - 业务接口（入队 `POST /api/v1/tasks`、查询 `GET`、取消 `POST .../cancel`）：单次请求默认超时 `5000ms`。
- **有限次退避重试规则**：
  - 默认最大重试次数：`maxRetries = 2`（即首次请求 + 最多 2 次重试 = 总共最多 3 次尝试）。
  - 退避间隔：指数退避，基础延迟 `200ms`（第 1 次重试等 `200ms`，第 2 次重试等 `400ms`；支持在单元测试中注入 `baseDelayMs: 1` 以毫秒级跑完测试）。
  - **可重试条件（Retryable）**：
    - 网络传输层异常（如 `ECONNREFUSED`、`ECONNRESET`、`fetch failed`）；
    - 单次请求超时（`TimeoutError` / `AbortError`）；
    - `HTTP 429 Too Many Requests`（`RATE_LIMITED`）；
    - `HTTP 500` ~ `599` 服务端错误（如 `500 INTERNAL_ERROR`、`503 SERVICE_UNAVAILABLE`）。
  - **不可重试条件（Non-Retryable，立即抛出 `AgentqApiError`）**：
    - 除 `429` 以外的所有 `HTTP 4xx` 状态码：
      - `400 Bad Request`（`INVALID_JSON` / `BAD_REQUEST`）
      - `401 Unauthorized`（`UNAUTHORIZED`）
      - `404 Not Found`（`TASK_NOT_FOUND` / `ROUTE_NOT_FOUND`）
      - `409 Conflict`（`DUPLICATE_TASK` / `TASK_ALREADY_EXISTS` / `TASK_NOT_CANCELLABLE`）
      - `422 Unprocessable Entity`（`INVALID_PARAMETER`）

---

### D5：配置存储与 `SECRET_MASK` 合并规矩

- 在 `QqSettings`（`src/main/qq/types.ts` 与 `src/main/qq/settings.ts`）或 `Settings` 中扩展 `agentq` 配置块：
  ```ts
  export interface AgentqSettings {
    enabled: boolean
    baseUrl: string
    apiToken: string
    webhookSecret: string
    callbackPort: number
    ackOnEnqueue: boolean
  }
  ```
- **默认值（`defaultAgentq()`）**：
  - `enabled: false`
  - `baseUrl: 'http://127.0.0.1:18081'`
  - `apiToken: ''`
  - `webhookSecret: ''`
  - `callbackPort: 19090`
  - `ackOnEnqueue: false`
- **掩码合并（`mergeQq` / `mergeSettings`）**：
  - 遵循与 `model.apiKey`、`qq.official.appSecret`、`qq.napcat.accessToken` 完全一致的 `SECRET_MASK`（`'********'`）规矩：
    - `apiToken: patch.apiToken === SECRET_MASK ? prev.apiToken : (patch.apiToken ?? prev.apiToken)`
    - `webhookSecret: patch.webhookSecret === SECRET_MASK ? prev.webhookSecret : (patch.webhookSecret ?? prev.webhookSecret)`
  - 签名密钥绝不随入队请求发送给 `AgentQ`，只在本地 Webhook 验签时使用。

---

### D6：「明早 8 点提醒我」自然语言解析与幂等 `unique_key` 规则

由于现有 `Lot` 仓库仅在 `src/main/agent/intent.ts` 中定义了 `looksLikeDelegate` 正则，备忘录时间此前依赖大模型在对话轮次中调用 `create_memo` 工具生成，主进程尚无确定性的本地提醒时间解析器；因此本设计定义最小可测试的确定性解析函数 `parseReminderIntent(text: string, now: Date)`：

1. **支持的提醒意图语法**：
   - **相对时间模式**：匹配 `/^(?:请|帮我)?在?\s*(\d+)\s*(秒|分钟|分|小时|个小时)后提醒我[:：，,\s]*(.+)$/`
     - 换算规则：`秒 -> * 1000`，`分/分钟 -> * 60_000`，`小时/个小时 -> * 3_600_000`，得出 `targetDate = new Date(now.getTime() + deltaMs)` 与 `processInSeconds = Math.floor(deltaMs / 1000)`。
   - **日历时间模式**：匹配 `/^(?:请|帮我)?在?\s*(今天|今晚|明天|明早|明晚|次日)?\s*(早上|上午|中午|下午|晚上|凌晨)?\s*(\d{1,2})\s*(?:点|时|:|：)(?:(\d{1,2})\s*分?|(半))?\s*提醒我[:：，,\s]*(.+)$/`
     - 日期偏移：含 `明天` / `明早` / `明晚` / `次日` 时日期 `+1` 天；含 `今天` / `今晚` 时为当天；若未写日期词且目标时刻已早于或等于 `now`，自动顺延至次日（`+1` 天）。
     - 小时换算：含 `下午` / `晚上` / `今晚` / `明晚` 且小时数 `< 12` 时，`hour += 12`；含 `中午` 且小时数为 `12` 时保持 `12`。
     - 分钟换算：匹配到 `半` 时为 `30` 分，匹配到数字时为对应分钟（`0..59`），未写时为 `0` 分，秒与毫秒置 `0`。
     - 输出：带本地时区偏移（或 UTC `Z`）的 RFC3339 字符串 `process_at`（如 `2026-11-19T08:00:00+08:00`）以及去除首尾空白后的提醒正文 `content`。
2. **幂等 `unique_key` 构造算法（与 `AgentQ` `DelayedReminderPayload.BuildUniqueKey` 完全对齐）**：
   - 拼接原文：`${chatType}|${userId}|${groupId}|${Math.floor(targetDate.getTime() / 1000)}|${content.trim()}`
   - 计算 SHA-256 摘要并取前 12 字节（24 位十六进制小写字符）：
     `uniqueKey = "lot:reminder:" + sha256Hex.slice(0, 24)`
   - 同一用户在同一会话对同一目标时间戳设置相同内容的提醒时，必定生成完全相同的 `uniqueKey`，由 `AgentQ` 原子拦截并返回 `409 DUPLICATE_TASK`。

---

### D7：入队即时回执（「已收到，正在处理」）的默认取舍

- **默认选择**：普通异步消息（`qqbot:message:async`）默认 **`ackOnEnqueue = false`（不发送「已收到，正在处理。」）**；而延迟提醒任务（`qqbot:reminder:delayed`）在入队成功（`201 Created`）后默认**发送一次简短的已设置提醒确认**（如 `已设置提醒：...`）。
- **原因说明**：
  1. 现有 `qq-im-channel` 规格与 `src/main/qq/qq.test.ts` 约定：当用户发送「帮我做」等指令时，对话与执行完成后只向原会话发送助手回复（如 `['开始了', '做完了']`），且腾讯官方 QQ 机器人的被动回复对同一入站 `msg_id` 有严格的 `msg_seq` 次数与频率限制。如果每条普通聊天都先发一条「已收到，正在处理。」，不仅会消耗被动回复配额、造成群聊刷屏，还会改变现有会话的出站消息条数预期。
  2. 通过提供 `ackOnEnqueue` 布尔配置项（默认 `false`），既保护了现有出站行为的一致性，又允许在慢速推理场景下按需打开入队回执。
  3. 延迟提醒任务的实际触发时间在数分钟乃至十余小时之后，入队当下立即给用户一条「已设置提醒」回执符合自然交互预期。

---

### D8：供 Logan 拍板的剩余设计取舍（最多 3 条，均已给出默认方案）

1. **普通 QQ 异步消息入队成功后的即时回执策略（默认静默 `ackOnEnqueue: false` vs 默认发送「已收到，正在处理。」）【待确认】**：
   - **默认方案**：普通消息默认 `ackOnEnqueue = false`（不额外发入队占位提示，仅在终态回调时发送真实回复）；延迟提醒入队成功后立即发送一次提醒已设置确认。
   - **取舍考量**：避免消耗官方 QQ 机器人被动回复 `msg_seq` 配额并保持与现有 `qq.test.ts` 回复序列一致；若希望所有异步消息都有即时体感反馈，可将默认值改为 `true`。
2. **`qqbot:message:async` 任务的 LLM 推理执行归属（优先消费 `AgentQ` 回调 `result` 文本 + 本地 `runChat` 双模兼容 vs 纯队列调度回调本地 `runChat`）【待确认】**：
   - **默认方案**：双模兼容——当 `AgentQ` 的 `task.succeeded` 回调 `result` 中包含非空回复正文（`reply_text` / `text`）时，直接写入绑定 `Lot` 并回传 QQ；当 `result` 仅含 `{"delivered": true}`（无正文）时，由回调触发绑定 `Lot` 的本地 `runChat`（保留本地工具调用、备忘录、长期记忆与 Harness 委派能力）。
   - **取舍考量**：`Lot` 拥有完整的本地记忆（`BotMemory`）、只读文件工具与 Harness 执行器，而 `AgentQ` 擅长分布式限流、排队与定时调度；双模兼容既能让 `AgentQ` 直接返回推理文本，也能无缝复用 `Lot` 完整的本地 Agent 能力。
3. **跨机器部署时 `Lot` Webhook 接收端的暴露策略（严格限制 `127.0.0.1` + 外部受控隧道 vs 允许绑定局域网网卡 IP）【待确认】**：
   - **默认方案**：Webhook 接收端固定绑定 `127.0.0.1` 回环地址；若 `AgentQ` 在远程主机运行，要求通过 SSH 端口转发或受控内网穿透隧道将回调流量转发至本机回环。
   - **取舍考量**：遵循桌面应用最小攻击面原则（与 `NapCat` 仅连回环一致），防止局域网内其他设备伪造请求探测桌面端口。

## Risks / Trade-offs

- **[Risk] `AgentQ` 服务未启动或运行中崩溃导致 QQ 消息入队失败** → **Mitigation**：入队前执行 `2s` 短超时 `GET /healthz` 探活，且在探活失败或 `POST /api/v1/tasks` 抛出异常时立即回退至现有 `acceptInbound` 的同步 `runChat` 路径，确保 QQ 机器人零停机降级。
- **[Risk] 任务完成后查询接口返回 `404 TASK_NOT_FOUND` 无法通过轮询获知结果** → **Mitigation**：全面采用 HMAC-SHA256 签名 Webhook 回调（`task.succeeded` / `task.archived`）推送终态结果，不在客户端编写轮询等待逻辑。
- **[Risk] 网络抖动导致 `AgentQ` 重试投递同一终态 Webhook 引发 QQ 重复回复** → **Mitigation**：接收端同时校验 `X-AgentQ-Delivery-ID` 窗口期去重与请求体 `event_id` 业务幂等，且 `egress.ts` 的 `deliverLotLine` 对同一 `messageId` 具备去重保护。
- **[Risk] 上游错误或死信回调 `error` 字段夹带敏感凭据** → **Mitigation**：`task.archived` 死信回调与同步回退异常均统一走 `reportFailure` 发送固定短句 `QQ_FAILURE_TEXT`（`'这句话没有得到回复。'`），且所有日志均剥离 `apiToken` 与 `webhookSecret`。

## Migration Plan

1. 旧版本 `lot-data.json` 不含 `settings.qq.agentq` 字段时，`normalizeQq` / `normalizeSettings` 自动补齐默认关闭的 `agentq` 配置（`enabled: false`），所有 QQ 入站消息继续走原有的同步 `acceptInbound -> runChat` 路径，对现有用户零破坏。
2. 用户在本机启动 `AgentQ`（`cmd/server` 监听 `127.0.0.1:18081`）并在 `Lot` 设置中填入匹配的 `apiToken` 与 `webhookSecret` 并开启 `agentq.enabled` 后，`Lot` 主进程自动拉起 `127.0.0.1` 本地 Webhook 接收端并切换至异步入队模式。
3. 若回滚或关闭 `agentq.enabled` 开关，主进程立即停止本地 Webhook 接收端并切回同步 `runChat` 模式，无需迁移历史消息或任务数据。
