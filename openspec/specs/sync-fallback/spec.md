# sync-fallback Specification

## Purpose
保障 `Lot` 在 `AgentQ` 未启用、未启动、健康检查失败、连接超时或入队请求报错时，自动无缝回退至现有 `acceptInbound` 的进程内同步 `runChat` 对话路径，确保 QQ 机器人服务的高可用性。

## Requirements

### Requirement: AgentQ 不可用或入队失败时自动回退原同步 runChat 路径
当白名单放行的 QQ 入站消息准备投递至 `AgentQ` 时，若 `AgentQ` 开关未启用、`GET /healthz` 探活失败（返回非 `200` 状态码、连接拒绝或探活超时），或调用 `POST /api/v1/tasks` 入队失败（如连接拒绝、请求超时、重试耗尽后的 `HTTP 5xx`/`429` 或配置错误，但排除幂等命中的 `409 DUPLICATE_TASK`），系统 SHALL 记录一条不含任何密钥的脱敏日志，并立即回退执行现有的同步 `await runChat` 处理流程，把生成的助手回复与开出的执行结果经原适配器送回同一 QQ 会话。

#### Scenario: AgentQ 未启动或 /healthz 返回 503 时回退同步对话
- **WHEN** 白名单用户发来 QQ 消息，而 `AgentQ` 进程未启动（连接被拒绝）或 `GET /healthz` 返回 `HTTP 503 Service Unavailable`
- **THEN** 系统不中断本次消息处理，自动回退调用同步 `runChat(event.text, { lotId, allowDelegate: true, source: 'qq', clientKey })`
- **AND** 所绑定的 `Lot` 正常生成助手回复并经原适配器送回该 QQ 会话

#### Scenario: 入队接口超时或重试后仍返回 5xx 时回退同步对话
- **WHEN** `GET /healthz` 探活通过，但随后调用 `POST /api/v1/tasks` 发生网络超时或重试耗尽后仍返回 `HTTP 500 Internal Server Error`
- **THEN** 系统捕获该入队异常并自动回退至同步 `runChat` 路径完成回复
- **AND** 同一 `clientKey` 在所绑定的 `Lot` 对话中仍只保存一条用户消息

#### Scenario: 回退后的同步 runChat 依然失败时发送固定短句
- **WHEN** 系统因 `AgentQ` 不可用回退至同步 `runChat`，而本地模型调用也抛出包含密钥的异常
- **THEN** 系统调用 `reportFailure` 向原 QQ 会话发送固定短句 `'这句话没有得到回复。'`，不泄露任何密钥或错误原文
