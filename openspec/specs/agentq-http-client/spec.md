# agentq-http-client Specification

## Purpose
为 `Lot` 提供调用 `AgentQ` 对外 HTTP 网关的轻量级客户端与设置存储契约，涵盖免鉴权探活、任务入队、状态查询、未执行任务取消、超时与有限次退避重试、统一错误码解析以及基于 `SECRET_MASK` 的密钥保护规则。

## Requirements

### Requirement: AgentQ 配置与密钥存储复用现有 SECRET_MASK 合并规矩
系统 SHALL 在本机设置记录中保存 `AgentQ` 的启用开关、服务地址（默认 `http://127.0.0.1:18081`）、API Token、Webhook 共享签名密钥、本地回调端口及入队回执开关。当界面或调用方保存设置且 `apiToken` 或 `webhookSecret` 为掩码占位符 `********`（`SECRET_MASK`）时，系统 MUST 保留已保存的原密钥值。系统 MUST NOT 将 `apiToken` 或 `webhookSecret` 写入对话消息、任务正文、任务事件、日志输出或发往 QQ 的任何文本。

#### Scenario: 缺省配置下 AgentQ 通道保持关闭
- **WHEN** 系统加载不包含 `agentq` 字段的旧版本设置文件或新建空白设置
- **THEN** 系统补齐默认配置，其中启用开关为关闭、默认服务地址为 `http://127.0.0.1:18081`、API Token 与 Webhook 签名密钥均为空字符串

#### Scenario: 保存掩码占位符时保留原 API Token 与 Webhook 密钥
- **WHEN** 本机设置中已保存非空的 `apiToken` 与 `webhookSecret`，且后续更新传入 `apiToken: "********"` 与 `webhookSecret: "********"`
- **THEN** 合并后的设置仍保留原来的 `apiToken` 与 `webhookSecret` 真实值
- **AND** 已保存的模型 API Key、QQ 官方密钥、NapCat 令牌与手机配对设置均保持不变

#### Scenario: 日志与出站文本绝不泄露 AgentQ 凭据
- **WHEN** 客户端发起请求、记录告警日志或向 QQ 会话报告错误
- **THEN** 输出内容中不含 `apiToken` 与 `webhookSecret` 明文

### Requirement: 封装入队、查询、取消与免鉴权健康检查接口
系统 SHALL 使用原生 HTTP 请求能力封装 `AgentQ` 的四个对外端点：`GET /healthz`（免鉴权探活）、`POST /api/v1/tasks`（或 `POST /api/v1/queues/{queue}/tasks` 任务入队）、`GET /api/v1/queues/{queue}/tasks/{id}`（状态查询）与 `POST /api/v1/queues/{queue}/tasks/{id}/cancel`（取消未执行任务）。除 `/healthz` 与 `/health` 外，所有 `/api/v1/*` 请求 MUST 在请求头携带 `Authorization: Bearer <apiToken>`。系统 MUST NOT 引入重量级第三方队列客户端依赖。

#### Scenario: 免鉴权调用健康检查接口
- **WHEN** 客户端调用健康检查探活接口 `GET /healthz`
- **THEN** 请求不携带 `Authorization` 头
- **AND** 当服务端返回 `HTTP 200 OK` 且响应体包含 `{"status": "ok"}` 时判定为健康可用

#### Scenario: 携带 Bearer Token 提交任务入队
- **WHEN** 客户端调用入队接口提交包含 `queue`、`type`、`payload` 及可选 `unique_key`、`unique_ttl_seconds`、`process_at`、`process_in_seconds`、`callback_url`、`max_retry` 的任务请求
- **THEN** 请求头包含 `Authorization: Bearer <apiToken>` 与 `Content-Type: application/json`
- **AND** 在收到 `HTTP 201 Created` 时解析并返回 `task_id`、`queue`、`state` 与 `next_process_at`

#### Scenario: 查询在途任务快照与识别 404 已清理语义
- **WHEN** 客户端调用 `GET /api/v1/queues/{queue}/tasks/{id}` 查询任务状态
- **THEN** 对处于 `pending`、`scheduled`、`retry`、`active` 或 `archived` 的任务返回完整状态快照
- **AND** 当服务端因任务已完成（由 `ack.lua` 立即清理任务 Hash）、已取消或不存在而返回 `HTTP 404 Not Found`（`code: "TASK_NOT_FOUND"`）时，客户端将其识别为任务不在队列中，且 SHALL NOT 依靠轮询该查询接口来等待任务完成结果

#### Scenario: 取消未执行任务并处理状态冲突
- **WHEN** 客户端调用 `POST /api/v1/queues/{queue}/tasks/{id}/cancel` 取消处于 `pending`、`scheduled` 或 `retry` 状态的任务
- **THEN** 客户端在收到 `HTTP 200 OK` 时返回 `canceled: true` 与 `previous_state`
- **AND** 当目标任务已处于 `active` 或 `archived` 状态导致服务端返回 `HTTP 409 Conflict`（`code: "TASK_NOT_CANCELLABLE"`）时，客户端按不可取消错误分支处理

### Requirement: 请求超时控制、有限次重试与统一错误码解析
系统 SHALL 为每次 HTTP 请求施加超时限制，并对网络超时、连接异常、`HTTP 429` 及 `HTTP 5xx` 错误执行有限次退避重试；对于除 `429` 以外的所有 `HTTP 4xx` 错误（如 `400`、`401`、`404`、`409`、`422`），系统 MUST 立即终止请求且不执行重试。所有非 `2xx` 响应 MUST 解析 `{"code","message","request_id"}` 结构化错误体。

#### Scenario: 遇到 503 或 429 时执行有限次重试后成功
- **WHEN** `AgentQ` 服务端首次返回 `HTTP 503 Service Unavailable` 或 `HTTP 429 Too Many Requests`，但在有限重试次数内恢复并返回 `HTTP 201 Created`
- **THEN** 客户端按退避策略自动重试并返回最终成功响应

#### Scenario: 遇到 4xx 客户端错误时立即失败不重试
- **WHEN** `AgentQ` 服务端返回 `HTTP 401 Unauthorized`（`UNAUTHORIZED`）、`HTTP 409 Conflict`（`DUPLICATE_TASK` 或 `TASK_NOT_CANCELLABLE`）或 `HTTP 422 Unprocessable Entity`（`INVALID_PARAMETER`）
- **THEN** 客户端仅发起 1 次请求即抛出包含 `status`、`code`、`message` 与 `request_id` 的错误对象，不进行任何重试

#### Scenario: 单次请求超时并在耗尽重试后报错
- **WHEN** 对端超过客户端设定的单次请求超时时间仍未响应，且重试次数耗尽
- **THEN** 客户端主动中断连接并抛出超时错误，供上层调用方触发同步回退
