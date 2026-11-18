# Tasks

## 1. AgentQ 配置存储与 SECRET_MASK 合并

- [x] 1.1 在 `src/main/qq/types.ts` 与 `src/main/qq/settings.ts` 中扩展 `AgentqSettings`（包含 `enabled`、`baseUrl` 默认 `'http://127.0.0.1:18081'`、`apiToken`、`webhookSecret`、`callbackPort` 默认 `19090`、`ackOnEnqueue` 默认 `false`），并在 `defaultQq`、`normalizeQq` 与 `mergeQq` 中补齐默认值及 `SECRET_MASK`（`'********'`）占位符保留原密钥的合并规矩。验证：`src/main/store/store.test.ts` 与 `src/main/qq/qq.test.ts` 断言旧数据文件自动补齐默认关闭的 `agentq` 配置、回传 `'********'` 不覆盖已保存的 `apiToken` 与 `webhookSecret`、保存后手机配对与模型设置保持不变。
- [x] 1.2 在渲染层设置表单（`src/renderer/src/types.ts`、`src/renderer/src/App.tsx`）中接入 `AgentQ` 设置字段与密码框掩码往返，并在非回环 `baseUrl` 下展示桌面端本地回环回调限制提示。验证：`src/renderer/src/qq-settings.test.tsx` 使用 `renderToStaticMarkup` 纯函数测试断言密码框掩码往返不覆盖原密钥且无需打开真实桌面 GUI。

## 2. TypeScript 薄 HTTP 客户端（agentq-http-client）

- [x] 2.1 创建 `src/main/qq/agentqClient.ts`，基于原生 `fetch` 与 `AbortSignal` 封装 `checkHealth`（`GET /healthz`，免鉴权，默认 `2000ms` 超时）、`enqueueTask`（`POST /api/v1/tasks`，`Bearer <apiToken>`）、`getTask`（`GET /api/v1/queues/{queue}/tasks/{id}`）与 `cancelTask`（`POST /api/v1/queues/{queue}/tasks/{id}/cancel`），不引入第三方队列库。验证：在 `src/main/qq/agentq.test.ts` 中使用本地 `node:http` 替身服务断言四个端点的请求路径、方法、`Authorization` 头、JSON 载荷及 `404 TASK_NOT_FOUND` 响应解析。
- [x] 2.2 在 `agentqClient.ts` 中实现统一错误体 `{"code","message","request_id"}` 解析（`AgentqApiError`）与有限次指数退避重试：对网络错误、超时、`HTTP 429`、`HTTP 5xx` 最多重试 2 次（支持测试注入毫秒级退避）；对除 `429` 外的 `HTTP 4xx`（`400`、`401`、`404`、`409`、`422`）立即抛出错误不重试，且错误与日志绝不含 `apiToken`。验证：`src/main/qq/agentq.test.ts` 覆盖 `503`/`429` 重试后成功、`401`/`409`/`422` 仅请求 1 次即失败、请求超时中断，以及日志与异常文本不含测试 Token。

## 3. 自然语言延迟提醒解析与调度（reminder-delay）

- [x] 3.1 创建 `src/main/qq/reminder.ts`，实现确定性的本地提醒意图解析函数 `parseReminderIntent(text, now)`（支持「明早 8 点提醒我…」「明天下午 3 点半提醒我…」「30 分钟后提醒我…」等相对与日历时间表达，以及取消提醒意图）和与 `AgentQ` 对齐的幂等键计算函数 `buildReminderUniqueKey`（`lot:reminder:<24位sha256_hex>`）。验证：`src/main/qq/agentq.test.ts` 注入固定时钟 `now` 断言各类时间表达解析出的 RFC3339 `process_at`、提醒正文 `content`，以及相同用户/会话/时间/内容生成完全一致的 `unique_key`。
- [x] 3.2 在进线流程中接入延迟提醒入队（`queue: "qqbot"`、`type: "qqbot:reminder:delayed"`、`process_at`、`unique_key`）与未到期提醒取消（调用 `cancelTask` 释放 `unique_key` 锁）；当 `AgentQ` 返回 `409 DUPLICATE_TASK` 时幂等回复而不触发同步回退。验证：`src/main/qq/agentq.test.ts` 使用本地 Mock `AgentQ` 验证延迟提醒返回 `201 scheduled`、重复提醒命中 `409 DUPLICATE_TASK` 幂等保护，以及取消 `scheduled` 任务后可重新设置相同提醒。

## 4. 本地回环 Webhook 接收端（webhook-receiver）

- [x] 4.1 创建 `src/main/qq/webhook.ts`，实现仅绑定 `127.0.0.1` 的本地 HTTP Webhook 接收服务（路径 `POST /webhook/agentq`），严格按 `<timestamp>.<delivery_id>.<raw_body>` 公式与 `crypto.timingSafeEqual` 校验 `X-AgentQ-Signature`（`sha256=<hex>`）、校验 `X-AgentQ-Timestamp`（`±300s` 防重放窗口）、拦截窗口期内重复的 `X-AgentQ-Delivery-ID`，并对 `event_id` 执行幂等去重。验证：`src/main/qq/agentq.test.ts` 覆盖合法签名放行、篡改请求体返回 `401`、时间戳过期返回 `401`、`Delivery-ID` 重放拦截、相同 `event_id` 重投仅触发一次业务处理，以及监听地址固定为 `127.0.0.1`。
- [x] 4.2 在 Webhook 接收端实现 `task.succeeded` 与 `task.archived` 终态分发：成功时按 `task_id` / `clientKey` 从 `qqReturns` 找回绑定 `Lot` 与原 QQ 会话，将异步回复或 `⏰ 定时提醒：<content>` 写入对话并经 `deliverLotLine` 送回原会话；死信失败（`task.archived`）时调用 `reportFailure` 发送固定短句 `QQ_FAILURE_TEXT`（`'这句话没有得到回复。'`），屏蔽 `error` 原文与任何密钥。验证：`src/main/qq/agentq.test.ts` 断言成功结果准确送回原适配器与会话，死信回调中夹带的模拟密钥绝不出现在出站 QQ 文本或日志中。

## 5. QQ 异步入队与 AgentQ 不可用同步回退（qq-async-enqueue & sync-fallback）

- [x] 5.1 改造 `src/main/qq/ingress.ts` 的 `acceptInbound`（保持原有函数签名向后兼容，支持可选注入 `AgentQ` 客户端/调度器）：当 `AgentQ` 已启用且 `/healthz` 探活正常时，将普通白名单消息异步入队（`queue: "qqbot"`、`type: "qqbot:message:async"`、`unique_key: "lot:msg:" + clientKey`），在 `qqReturns` 中绑定 `task_id`，并按 `ackOnEnqueue`（默认 `false`）控制入队回执。验证：`src/main/qq/agentq.test.ts` 断言白名单消息异步入队后关联 `task_id`、非白名单消息不入队、网关重投 `409 DUPLICATE_TASK` 不写重复消息、默认不发额外占位回复。
- [x] 5.2 实现 `AgentQ` 不可用时的自动同步回退：当 `AgentQ` 未启用、`/healthz` 返回 `503`/连接拒绝/超时，或 `POST /api/v1/tasks` 抛出异常（非 `409 DUPLICATE_TASK`）时，输出脱敏日志并回退执行现有 `await runChat` 同步路径；并在 `src/main/index.ts` 与 `package.json` 的 `test` 脚本中完成接线。验证：运行 `npm run typecheck` 与 `npm test` 全部通过（无 Docker、无真实 `AgentQ`、无真实 QQ、无真实密钥），且 Mock `AgentQ` 宕机测试断言 QQ 消息自动回退至同步 `runChat` 并成功回复原会话。

## Workflow follow-up

- 在后续实现阶段按上述任务完成代码与单测后，保持 `qq-im-channel` 等已有未归档 change 原状，待人工验收通过后再決定是否归档 `add-agentq-client`。
