# Design

## Context

见 proposal.md。窗口里的一句话已经进当前 Lot：`chat:send` 调用 `runChat`，再进 `Agent.chat`，消息的 `conversation_id` 就是这个 Lot 的 id。手机控制另有一条入口，固定写进 `default`，这次不动。模型 API Key 存在 `lot-data.json` 的 `settings.model.apiKey`。`mergeSettings` 见到占位 `********` 时保留原值。手机的 `/v1/conversation` 只回放 `default` 里的用户和助手正文，并带上 `source`。

未归档的 `each-lot-a-person` 仍决定消息属于哪个 Lot。`project-workspace` 仍决定执行目录。`square-shell-memo-float` 仍决定壳的外观。

## Goals / Non-Goals

**Goals:**

- 官方机器人和 NapCat 都先收成同一种入站事件，再经过同一道白名单、绑定和 `runChat`。
- 回复只在助手正文完成之后整段送出，不把流式增量一段段打到 QQ。
- 密钥只活在本机 settings。失败通知用固定短句，不转发上游错误原文。

**Non-Goals:**

- 不实现微信、QQ 互联登录，也不改手机配对的路径和准入。
- 不在 QQ 里新建 Lot，不从句子里改绑定，不给 QQ 单独做一套群人格。
- 不把 NapCat 放进仓库、安装包或启动流程。

## Decisions

### D1 同一种入站事件

两条适配器只负责把协议译成 `{ adapter, session, messageId, text }`。`adapter` 是 `official` 或 `napcat`。`session` 是 `user` 或 `group` 加上对方标识。官方用 openid，NapCat 用 OneBot 的 `user_id` / `group_id`，两边的标识不互相借用。

译完之后只走一条进线：白名单、绑定、去重，然后 `runChat(text, { lotId, allowDelegate: true, source: 'qq', clientKey })`。`allowDelegate` 保持打开，这样「帮我做」仍按这个 Lot 已有的执行规则处理，包括 `project-workspace` 的目录。

备选：每个适配器各自调用 `Agent.chat`。那样白名单和绑定会写两遍，回复也容易送错会话。

### D2 官方走本机主动连出的网关

官方适配器用 AppID 和 AppSecret 换访问令牌，再由本机主动连接 QQ 机器人网关。不在 Lot 上挂一个公网 webhook。通道开着时，连接断开就重新换令牌并重连。群消息只处理已经 @ 到机器人的事件。

备选：让用户填一个公网回调地址。这台电脑没有稳定的公网入口，也会新开监听。

### D3 NapCat 只作为本机回环上的 OneBot 客户端

NapCat 默认关闭。用户打开时，设置里显示：非官方、可能封号、只用专用小号。地址只接受 `127.0.0.1` 或 `localhost`。Lot 作为 WebSocket 客户端去连用户已经开着的 OneBot v11，不启动 NapCat，也不为它监听端口。群消息要能认出 @ 到登录号；认不出登录号时，群消息整段丢掉。私聊不要求 @。

备选：把 NapCat 二进制放进 `package.json` 并随应用启动。这和「不内置」相反，也会把主号暴露在非官方协议上。

### D4 白名单和绑定写在 settings

`settings.qq` 与 `settings.model` 放在同一份 `lot-data.json`：

- `enabled`
- `official.appId` / `official.appSecret`
- `napcat.enabled` / `napcat.url` / `napcat.accessToken`
- `allow[]`：`adapter`、`kind`、`id`
- `bindings[]`：上述会话加上 `lotId`

缺省时通道关闭，名单为空。没有该会话的绑定时用 `default`。保存绑定前用 `getLot` 确认 Lot 存在，不存在则不改原来的记录。密钥字段沿用 API Key 的 `********`：界面回传占位符时保留原值。

出线地址不写进消息正文，也不挂进 `Task`。任务对象会被手机状态数到，多一个字段就会改到手机看见的形状。另记一张 `qqReturns`：入站 `clientKey` 或任务 id 对应 `{ adapter, session }`。这张表不进 `/v1/conversation`。

备选：把会话标识写进消息 `content` 的前缀。那会进对话、压缩和手机回放。

### D5 去重、回复和失败

`clientKey` 用 `qq:` 加上适配器和入站消息编号。`addMessage` 已按 `client_key` 去重，同一编号只留一条用户消息。

一次 `runChat` 里写出的助手正文，完成后经 `qqReturns` 送回原会话。工具消息不送。这段文本如果开出执行，把任务 id 记进同一张表；执行后来写入该 Lot 的结果再送一次。窗口仍收到现有的 `chat:user` 和 `chat:delta`，打开的是哪个 Lot 不因这条 QQ 消息而改。

QQ 侧只收完整的一段。超过该适配器的文本上限时截断，并在末尾注明已截断。模型失败或抛错时，QQ 只收到固定的「这句话没有得到回复。」上游错误原文不转发。

绑到 `default` 的 QQ 正文会出现在手机已有的 `/v1/conversation` 里，因为那就是这个 Lot 的对话。路径、准入和字段名不改。`source` 记为 `qq`。

### D6 设置放在现有面板

`App.tsx` 的设置里加一块 QQ：总开关、官方 AppID、两个密码框、NapCat 开关和回环地址、白名单、每个会话的 Lot 下拉。下拉的名单来自已有的 `lot:list`。NapCat 开关旁留下 D3 的那句警告。不加名册行，不改空对话，不加第二列。

### D7 测试用替身

`src/main/qq/` 的 `node:test` 喂入伪造的网关事件和 OneBot 事件，断言白名单、绑定、去重、密钥不进消息和出站文字、回复走回原适配器，以及非回环地址被拒绝。不打开真实套接字。把测试文件加进 `package.json` 的 `test`。`verify.yml` 已经执行 `npm test`，不另加 QQ 账号或 NapCat 服务。

## Risks / Trade-offs

- [NapCat 封号] → 默认关闭，只连回环，设置里写明只用小号，安装包里没有 NapCat。
- [官方令牌过期或网关断开] → 通道仍启用时重新换令牌并重连；连不上时不把错误原文发进 QQ。
- [群里刷屏] → 群必须在白名单上，并且文本要 @ 机器人。
- [两边标识撞号] → 白名单条目带适配器。官方 openid 不能放行 NapCat 的数字号。
- [上游错误里夹着密钥] → 出站失败通知是固定短句。测试把 API Key、AppSecret 和 NapCat 令牌放进故意抛出的错误，断言出站文字里没有它们。
- [手机回放看见 QQ 正文] → 这是 `default` 这个 Lot 自己的消息。密钥不在正文里。不为此改 `/v1/*`。
- [`each-lot-a-person` 尚未归档] → 实现时读它已经落地的 `conversation_id = Lot id`。不改它的 delta，也不把消息写回一条单独的主对话。

## Migration Plan

旧的 `lot-data.json` 没有 `settings.qq` 时，通道视为关闭，名单为空。不改已有消息。回滚应用版本后，QQ 不再连接；旧版本下次保存设置时会丢掉它不认识的 `qq` 字段。不迁移手机数据，也不重放已经中断的执行。
