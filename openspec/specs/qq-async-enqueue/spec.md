# qq-async-enqueue Specification

## Purpose
将白名单放行的 QQ 私聊与群聊入站文本通过薄 HTTP 客户端异步入队至 `AgentQ` 的 `qqbot` 队列，建立入站 `clientKey`、远端 `task_id` 与原 QQ 会话的出线映射，并控制入队幂等去重与可选回执行为。

## Requirements

### Requirement: 白名单放行的普通 QQ 消息异步入队至 AgentQ
当 QQ 通道与 `AgentQ` 客户端均已启用且探活正常时，系统 SHALL 在入站消息通过 `isAllowed` 白名单校验后，将其作为类型为 `qqbot:message:async` 的任务提交至 `AgentQ` 的 `qqbot` 队列，并在入队请求中附带指向 `Lot` 本地 Webhook 接收端的 `callback_url`，而不再阻塞等待同步 `runChat` 完成。不在白名单内的发送者或未 `@` 机器人的群消息 MUST 在入队前被拦截，不得向 `AgentQ` 发送任何请求。

#### Scenario: 白名单内的私聊或已 @ 群消息成功入队
- **WHEN** 白名单内的私聊用户或已 `@` 机器人的白名单群发来普通文本消息，且 `AgentQ` 服务健康可用
- **THEN** 系统向 `AgentQ` 发送 `POST /api/v1/tasks`，其中 `queue` 为 `"qqbot"`、`type` 为 `"qqbot:message:async"`、`callback_url` 为 `Lot` 本地 Webhook 地址
- **AND** `payload` 包含与 `AgentQ` 对齐的 `message_id`、`chat_type`（私聊为 `"private"`，群聊为 `"group"`）、`sender_id`、群聊 `group_id`、`text` 以及包含绑定 `lot_id` 与 `client_key` 的脱敏 `metadata`

#### Scenario: 非白名单消息在入队前被直接拒绝
- **WHEN** 不在白名单上的用户或未 `@` 机器人的群发来消息
- **THEN** 系统拒绝该消息，既不调用 `AgentQ` 入队接口，也不调用本地 `runChat`

### Requirement: 入站消息幂等去重与出线会话登记
系统 SHALL 以入站消息的 `clientKey`（格式为 `qq:<adapter>:<messageId>`）构造幂等键 `unique_key`（如 `lot:msg:qq:<adapter>:<messageId>`）随入队请求一并提交，并将 `{ clientKey, taskId, adapter, session }` 登记至本机 `qqReturns` 出线表，以便后续 Webhook 回调能够将回复准确送回原 QQ 会话。

#### Scenario: 网关重投同一入站消息编号时触发 UniqueKey 幂等保护
- **WHEN** QQ 网关或 OneBot 重复投递具有相同 `messageId` 的入站消息，且 `AgentQ` 因 `unique_key` 锁未过期返回 `HTTP 409 Conflict`（`code: "DUPLICATE_TASK"`）
- **THEN** 系统将该响应视为重复投递已幂等接收，不向所属 `Lot` 重复写入第二条用户消息，也不触发同步 `runChat` 回退

#### Scenario: 入队成功后关联 taskId 与原 QQ 会话
- **WHEN** `AgentQ` 返回 `HTTP 201 Created` 与新生成的 `task_id`
- **THEN** 系统在 `qqReturns` 中将该 `task_id` 与入站 `clientKey`、适配器类型及原 `session` 绑定保存
- **AND** 该出线会话标识不写入消息正文或 `Task` 对象字段

### Requirement: 可配置的入队即时回执策略且默认静默
系统 SHALL 支持通过配置项 `ackOnEnqueue` 控制普通异步消息入队成功后是否立即向原 QQ 会话发送简短「已收到，正在处理。」提示；该开关 MUST 默认设为关闭（`false`），以避免与后续助手回复或执行任务启动提示产生重复刷屏。

#### Scenario: 默认配置下入队成功不发送额外占位回复
- **WHEN** `ackOnEnqueue` 处于默认关闭状态且普通 QQ 消息成功入队至 `AgentQ`
- **THEN** 系统在入队瞬间不向 QQ 会话发送「已收到，正在处理。」文本，仅等待终态回调到来后发送真实回复

#### Scenario: 显式开启入队回执时发送简短确认
- **WHEN** 用户在设置中将 `ackOnEnqueue` 设为开启，且一条非重复的普通 QQ 消息首次入队返回 `HTTP 201 Created`
- **THEN** 系统经对应适配器向原 QQ 会话发送一条简短的「已收到，正在处理。」提示
