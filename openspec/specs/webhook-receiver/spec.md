# webhook-receiver Specification

## Purpose
在 `Lot` 主进程提供仅监听本机回环的 Webhook 回调接收端点，严格按照 `AgentQ` 的 HMAC-SHA256 签名协议校验 `X-AgentQ-Timestamp`、`X-AgentQ-Delivery-ID` 与 `X-AgentQ-Signature`，并在验签通过后将异步任务成功结果或到期提醒送回原 QQ 会话，对死信失败任务按固定短句降级且不泄露密钥。

## Requirements

### Requirement: 桌面端本地回环监听与远程回调网络边界约束
系统 SHALL 默认在 `127.0.0.1` 回环地址上启动轻量 HTTP Webhook 接收端（路径 `/webhook/agentq`），并将 `http://127.0.0.1:<port>/webhook/agentq` 作为入队时的默认 `callback_url`，以支持 `AgentQ` 与 `Lot` 在同一台机器上协同运行。系统 MUST NOT 默认在 `0.0.0.0` 或公网接口上裸开 Webhook 监听端口；当用户将 `AgentQ` 服务地址配置为非本机远程地址且未显式提供可达的回调隧道地址时，系统 SHALL 明确提示桌面应用不在公网时无法被远程 `AgentQ` 直接回调的网络限制。

#### Scenario: 同机部署下 Webhook 接收端仅绑定 127.0.0.1 回环地址
- **WHEN** `Lot` 启动本地 `AgentQ` Webhook 接收服务
- **THEN** 监听套接字绑定在 `127.0.0.1`（而非 `0.0.0.0`）
- **AND** 生成的默认 `callback_url` 指向 `http://127.0.0.1:<port>/webhook/agentq`

#### Scenario: 远程 AgentQ 地址缺少可达回调通道时提示网络边界限制
- **WHEN** 用户配置的 `AgentQ` `baseUrl` 指向非回环远程主机，且未配置受控内网穿透或可达回调地址
- **THEN** 系统明确指出桌面端位于本地私有网络时无法被远程 `AgentQ` 直接回调，不假装公网可直接连入本机端口

### Requirement: 对齐 AgentQ 的 HMAC-SHA256 恒定时间验签与防重放校验
Webhook 接收端在收到 `POST /webhook/agentq` 请求时，MUST 依次执行以下安全校验：检查 `X-AgentQ-Event`、`X-AgentQ-Timestamp`、`X-AgentQ-Delivery-ID` 与 `X-AgentQ-Signature` 请求头非空；校验 `X-AgentQ-Timestamp`（UTC 秒）与当前时间的绝对偏差不超过 `300` 秒（5 分钟时间窗）；检查 `X-AgentQ-Delivery-ID` 在时间窗口内未被重放；以本机保存的 `webhookSecret` 对 `<timestamp>.<delivery_id>.<raw_body>` 计算 HMAC-SHA256 摘要（`sha256=<hex>`），并使用恒定时间比较算法（`timingSafeEqual`）比对 `X-AgentQ-Signature`。任一步骤失败 MUST 立即拒绝请求，不得触发任何对话写入或 QQ 出站发送。

#### Scenario: 合法签名且在 5 分钟窗口内的首次回调通过验签
- **WHEN** `AgentQ` 发送携带合法 `X-AgentQ-Timestamp`（偏差 `<= 300s`）、全新 `X-AgentQ-Delivery-ID` 以及用相同共享密钥计算的 `X-AgentQ-Signature` 的 Webhook 请求
- **THEN** 接收端恒定时间验签通过，记录该 `X-AgentQ-Delivery-ID` 并返回 `HTTP 200 OK`

#### Scenario: 签名被篡改、密钥不匹配或超出 5 分钟时间窗时拒绝请求
- **WHEN** 回调请求体被篡改、`X-AgentQ-Signature` 不匹配、缺失签名头，或 `X-AgentQ-Timestamp` 距当前时间超过 `300` 秒
- **THEN** 接收端返回 `HTTP 401 Unauthorized`，不写入任何消息，也不向 QQ 发送任何内容

#### Scenario: 拦截重复 X-AgentQ-Delivery-ID 重放与重复 event_id 投递
- **WHEN** 攻击者或网络重传在 5 分钟窗口内重放具有相同 `X-AgentQ-Delivery-ID` 的报文，或 `AgentQ` 因超时重试投递具有相同 `event_id` 的终态事件
- **THEN** 系统拒绝重放报文或对已处理的 `event_id` 执行幂等跳过，确保原 QQ 会话只收到一次回复

### Requirement: 终态事件结果回传原 QQ 会话与死信失败固定短句保护
验签通过后，系统 SHALL 根据 `X-AgentQ-Event`（或请求体 `event`）与 `task_id` / `clientKey` 从 `qqReturns` 找回原 QQ 会话与绑定的 `Lot`：当事件为 `task.succeeded` 时，系统 SHALL 将异步消息处理生成的助手正文或到期提醒内容（如 `⏰ 定时提醒：<content>`）写入所绑定 `Lot` 的对话并经原适配器送回同一 QQ 会话；当事件为 `task.archived`（任务耗尽重试进入死信队列）时，系统 SHALL 复用 `reportFailure` 向原 QQ 会话发送固定短句 `'这句话没有得到回复。'`，且 MUST NOT 将回调中的 `error` 原文、工具输出或任何密钥转发到 QQ。

#### Scenario: task.succeeded 回调将助手回复或提醒送回原 QQ 会话
- **WHEN** 接收端收到验签通过的 `task.succeeded` 回调事件，且 `task_id` 对应 `qqReturns` 中已登记的私聊或群聊会话
- **THEN** 系统将对应回复或到期提醒文本写入所绑定的 `Lot` 对话并经原适配器送回该 QQ 会话
- **AND** 若正文超过该适配器长度上限则按现有规则截断并注明 `（已截断）`

#### Scenario: task.archived 死信回调仅发送固定失败短句且不泄露密钥
- **WHEN** 接收端收到验签通过的 `task.archived` 回调事件，且其 `error` 字段中包含上游报错详情或敏感凭据字符串
- **THEN** 原 QQ 会话仅收到固定短句 `'这句话没有得到回复。'`
- **AND** 出站文本与日志中均不包含 `error` 里的密钥、API Token 或 Webhook 签名密钥
