# Proposal

## Why

当前 `Lot` 的 QQ 即时消息通道（`src/main/qq/ingress.ts` 中的 `acceptInbound`）在通过白名单校验后，只能在 Electron 主进程内同步调用 `await runChat(...)` 处理消息，既缺乏高并发削峰、失败退避重试与跨进程状态隔离能力，也无法利用独立队列实现「明早 8 点提醒我」这类跨时段延迟提醒与幂等去重。与此同时，`AgentQ` 已完成对外 HTTP 业务入队网关（`add-http-ingest-api`，默认监听 `127.0.0.1:18081`）与带 HMAC-SHA256 签名的 Webhook 终态回调机制；因此需要在 `Lot` 侧新增轻量级 TypeScript 薄 HTTP 客户端与本地 Webhook 接收端，将 QQ 消息异步入队、延迟提醒调度、签名结果回调及 `AgentQ` 不可用时的同步回退完整串联起来。

## What Changes

- **新增轻量级 TypeScript 薄 HTTP 客户端（`agentq-http-client`）**：
  - 基于 Node.js 原生 `fetch` 与 `AbortSignal` 封装对 `AgentQ` 对外 HTTP API（`GET /healthz`、`POST /api/v1/tasks`、`GET /api/v1/queues/{queue}/tasks/{id}`、`POST /api/v1/queues/{queue}/tasks/{id}/cancel`）的调用，不引入任何重量级第三方队列库。
  - 实现请求超时控制、针对可重试错误（网络异常、超时、`HTTP 429`、`HTTP 5xx`）的有限次指数退避重试，以及对非 `429` 的 `HTTP 4xx` 错误（`400`、`401`、`404`、`409`、`422`）的立即失败判定，并统一解析 `{"code","message","request_id"}` 结构化错误体。
  - 在 `Lot` 现有设置与密钥存储机制（`lot-data.json` 的 `settings`）中增加 `AgentQ` 配置项（服务地址、API Token、Webhook 共享签名密钥、本地回调端口等），复用 `SECRET_MASK`（`'********'`）密码框占位符保留原密钥的合并规矩，确保 Token 与签名密钥绝不出现在日志、消息正文、任务记录或出站 QQ 文本中。
- **新增 QQ 消息异步入队能力（`qq-async-enqueue`）**：
  - 改造 `acceptInbound` 进线流程：当 `AgentQ` 启用且可用时，白名单放行的 QQ 消息不再强制同步阻塞 `await runChat`，而是投递至 `AgentQ` 的 `qqbot` 队列（任务类型 `qqbot:message:async`），携带基于 `clientKey` 的 `unique_key` 防止重复入队，并将 `callback_url` 指向 `Lot` 本地 Webhook 接收端。
  - 登记 `clientKey` 与 `task_id` 到 `qqReturns` 出线表，支持可配置的入队回执策略（默认关闭普通消息的「已收到，正在处理」额外提示，避免与现有执行进度回复冲突）。
- **新增自然语言延迟提醒调度能力（`reminder-delay`）**：
  - 提供确定性的最小可测试提醒意图与时间解析规则，识别「明早 8 点提醒我…」「10 分钟后提醒我…」等延迟提醒表达以及取消提醒意图。
  - 使用 `process_at`（RFC3339）或 `process_in_seconds` 将提醒任务（任务类型 `qqbot:reminder:delayed`）提交至 `AgentQ` 的 `scheduled` 队列，并按会话、用户、目标时间戳与提醒内容生成确定性 `unique_key`（`lot:reminder:<hex>`），防止同一用户重复设置相同提醒。
- **新增本地 HMAC 验签 Webhook 结果回调接收端（`webhook-receiver`）**：
  - 在 `Lot` 主进程提供默认仅监听本机回环（`127.0.0.1`）的 Webhook 接收端点，严格对齐 `AgentQ` 的签名回调协议：校验 `X-AgentQ-Timestamp`（5 分钟防重放窗口）、`X-AgentQ-Delivery-ID`（窗口期去重）、`X-AgentQ-Signature`（对 `timestamp.delivery_id.raw_body` 的 HMAC-SHA256 恒定时间比对）以及请求体 `event_id` 业务幂等。
  - 处理 `task.succeeded` 事件并将回复或到期提醒送回原 QQ 会话；处理 `task.archived` 死信事件时复用现有 `reportFailure` 发送固定短句（`'这句话没有得到回复。'`），绝不泄露内部错误或密钥。明确说明 Electron 桌面应用仅支持本机回环或受控内网穿透回调的网络边界限制。
- **新增 AgentQ 故障与未启动时的同步回退机制（`sync-fallback`）**：
  - 当 `AgentQ` 未启用、`/healthz` 探活失败、网络连接拒绝或入队请求失败（非 `409 DUPLICATE_TASK`）时，自动无缝回退至现有 `acceptInbound` 的同步 `await runChat` 处理路径，确保 `AgentQ` 宕机或未启动时 QQ 机器人仍可正常工作。

## Capabilities

### New Capabilities
- `agentq-http-client`: 封装 `AgentQ` 入队、查询、取消、免鉴权探活的 TypeScript 薄 HTTP 客户端，涵盖超时控制、有限次指数退避重试、统一错误码解析及基于 `SECRET_MASK` 的密钥安全存储规范。
- `qq-async-enqueue`: 将白名单放行的 QQ 私聊与群聊消息异步入队至 `AgentQ`（`qqbot` 队列）的能力，涵盖载荷构造、基于 `clientKey` 的幂等去重、出线会话映射及入队回执策略。
- `reminder-delay`: 解析「明早 8 点提醒我」等延迟提醒意图并通过 `process_at` / `process_in_seconds` 与确定性 `unique_key` 调度及取消 `AgentQ` 延迟任务的能力。
- `webhook-receiver`: `Lot` 主进程本地 Webhook 回调接收端能力，涵盖 HMAC-SHA256 恒定时间验签、5 分钟时间窗与 `Delivery-ID` 防重放、终态结果回传原 QQ 会话、死信短句降级及桌面端本地监听网络边界约束。
- `sync-fallback`: 当 `AgentQ` 探活失败、连接异常或入队失败时，自动回退至现有 `acceptInbound` 同步 `runChat` 对话路径的容灾保障能力。

### Modified Capabilities
<!-- 现有 openspec/specs/ 下无需要修改的已归档规格，且严禁归档或修改 qq-im-channel 等未归档 change，因此本次全部作为 New Capabilities 增量定义 -->

## Impact

- **模块与代码规划（本阶段仅交付 OpenSpec 规格文档，不修改 `src/` 下任何业务代码）**：
  - 后续实现阶段预计在 `src/main/qq/`（或 `src/main/agentq/`）下新增薄 HTTP 客户端、提醒意图解析器、本地回环 Webhook 接收器，并在 `src/main/qq/ingress.ts`、`src/main/qq/settings.ts`、`src/main/qq/types.ts`、`src/main/store/store.ts` 中接入异步入队、配置合并与同步回退逻辑。
  - 严禁修改或归档仓库内已有的未归档 change（如 `qq-im-channel`、`each-lot-a-person`、`project-workspace`、`square-shell-memo-float`）。
- **外部依赖与测试约束**：
  - 仅使用 Node.js 内置模块（`node:http`、`node:crypto`、原生 `fetch`），不安装任何新 npm 依赖，不修改 `package.json` 或 `package-lock.json`。
  - 所有单元测试使用本地轻量 HTTP Mock 服务模拟 `AgentQ`，不依赖真实 `AgentQ` 进程、Docker、Redis、真实 QQ 网关或真实模型密钥；现有 `npm run typecheck` 与 `npm test` 必须保持通过。
