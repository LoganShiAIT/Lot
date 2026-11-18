# reminder-delay Specification

## Purpose
识别 QQ 入站消息中如「明早 8 点提醒我…」或「10 分钟后提醒我…」的延迟提醒意图与取消提醒指令，利用 `AgentQ` 的 `process_at` / `process_in_seconds` 延迟调度参数与确定性 `unique_key` 实现防重复的跨时段定时提醒。

## Requirements

### Requirement: 自然语言延迟提醒意图与时间规则解析
系统 SHALL 提供确定性的本地提醒意图解析规则，基于当前参考时间（支持注入测试时钟）将包含相对时间偏移（如「N 秒/分钟/小时后提醒我…」）或日历时间点（如「今天/明天/明早/明晚/次日 + 点钟/半/分 + 提醒我…」）的入站文本解析为目标触发时间 `process_at`（RFC3339 格式）与规范化提醒正文 `content`。不匹配提醒语法或缺失提醒正文的文本 SHALL 作为普通对话消息处理。

#### Scenario: 解析「明早 8 点提醒我」类日历时间表达
- **WHEN** 当前参考时间为 `2026-11-18T16:12:00+08:00`，用户发送「明早 8 点提醒我交周报」
- **THEN** 系统将其识别为延迟提醒意图，解析出目标时间 `process_at` 为 `2026-11-19T08:00:00+08:00`（或其等价 UTC RFC3339 时间戳），提醒正文 `content` 为 `"交周报"`

#### Scenario: 解析「N 分钟/小时后提醒我」类相对延迟表达
- **WHEN** 当前参考时间为 `2026-11-18T16:00:00+08:00`，用户发送「30 分钟后提醒我关火」
- **THEN** 系统将其识别为延迟提醒意图，解析出距离当前时间 `1800` 秒的目标触发时间与提醒正文 `"关火"`

### Requirement: 延迟提醒任务入队与确定性 UniqueKey 防重复
系统 SHALL 将解析成功的延迟提醒请求以队列名 `qqbot`、任务类型 `qqbot:reminder:delayed` 提交至 `AgentQ`，携带 `process_at`（或 `process_in_seconds`）延迟参数，并基于会话类型、用户标识、群标识、目标秒级时间戳与规范化提醒正文计算确定性 `unique_key`（格式 `lot:reminder:<hex>`），防止同一用户在同一目标时刻重复设置相同提醒。

#### Scenario: 延迟提醒成功进入 AgentQ scheduled 队列并回复确认
- **WHEN** 白名单用户发送「明早 8 点提醒我交周报」且 `AgentQ` 入队返回 `HTTP 201 Created`（`state: "scheduled"`）
- **THEN** 系统在 `qqReturns` 中登记该提醒任务的 `task_id` 与原 QQ 会话映射
- **AND** 向原 QQ 会话发送一条包含目标时间与提醒内容的已设置确认回复

#### Scenario: 同一用户重复设置相同提醒时触发 409 去重保护
- **WHEN** 同一用户在同一个会话中再次发送具有相同目标时间点与相同提醒正文的「明早 8 点提醒我交周报」，导致 `AgentQ` 因 `unique_key` 冲突返回 `HTTP 409 Conflict`（`code: "DUPLICATE_TASK"`）
- **THEN** 系统不创建重复提醒，也不触发同步 `runChat` 回退，而是向用户回复该提醒已存在（或保持幂等确认）

### Requirement: 支持取消尚未触发的延迟提醒任务
当用户发送取消提醒指令且目标提醒任务尚未到达执行时刻时，系统 SHALL 调用 `POST /api/v1/queues/qqbot/tasks/{id}/cancel` 原子取消该延迟任务并释放其 `unique_key` 锁，使同一提醒可被重新设置。

#### Scenario: 取消处于 scheduled 状态的未到期提醒任务
- **WHEN** 用户请求取消先前已入队且处于 `scheduled` 状态的提醒任务
- **THEN** 系统调用 `AgentQ` 取消接口并收到 `HTTP 200 OK`（`canceled: true`）
- **AND** 该提醒的 `unique_key` 锁被释放，用户随后可再次设置相同时间与内容的提醒
