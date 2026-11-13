# Proposal

## Why

Lot 今天只在这台电脑的窗口里说话，人离开电脑就断了。QQ 上已经有一类常驻机器人（社区里常叫「大肥鱼」）能在聊天窗口里收一句话、再把回复送回来。Lot 要接上同一条路：人在 QQ 里跟自己电脑上正在跑的 Lot 说话，而不是用 QQ 互联登录另一个账号。

## What Changes

- 增加一条 QQ 即时消息通道。一个 QQ 会话（一个私聊用户，或一个群）绑定一个已经存在的 Lot。没单独选过时，绑定 id 为 `default` 的那个 Lot。进来的文本写进这个 Lot 的对话，Lot 的回复送回同一个 QQ 会话。
- 两条适配器共用这一条进线和出线。默认、推荐的是腾讯官方 QQ 开放平台机器人。另一条可选，是用户自己另外部署的 NapCat（OneBot v11）。Lot 不下载、不内置、不启动 NapCat。
- 启用 NapCat 时，设置里写明：它不是官方客户端，有封号风险，只应使用专用小号。
- 私聊只接收白名单里的 QQ 用户；群只接收白名单里的群，并且只接收 @ 到这个机器人的文本。名单为空时，谁的消息都不进入对话。
- 绑定在桌面设置里改。QQ 里的一句话不能新建 Lot，也不能改窗口当前打开的是哪一个。
- 官方机器人的 AppID / AppSecret，以及 NapCat 的访问令牌，写在本机 `lot-data.json` 的 settings 里，和模型 API Key 同一处。这些密钥不出现在消息、任务正文、任务事件或发回 QQ 的文字里。
- 官方适配器由本机主动连接 QQ 网关。NapCat 由本机去连接用户已经打开的本机 OneBot。这条通道不新开局域网端口。
- 测试用假的网关和假的 OneBot。持续集成不登录真实 QQ 账号。

## Capabilities

### New Capabilities

- `qq-im-channel`：把白名单内的 QQ 文本送进已绑定 Lot 的现有对话，并把该 Lot 的回复送回同一 QQ 会话；官方机器人与可选的 NapCat 共用这一条进线和出线。

### Modified Capabilities

- 无。消息属于哪个 Lot，仍由未归档的 `each-lot-a-person` 决定：一条消息的 `conversation_id` 就是那个 Lot 的 id。本变更只增加一个外部入口，不改派发、执行、记忆或压缩的要求。

## Impact

- 新的通道代码放在 `src/main/qq/`：把两种协议收成同一种事件，做白名单和绑定，再调用现有的 `runChat`。回复从同一次对话写回的助手正文，以及这次因此开出的执行写回该 Lot 的结果，经原来的适配器送出。
- 存储：`src/main/store/store.ts` 的 settings 增加 QQ 配置和会话绑定。消息仍走现有 `addMessage`，`source` 增加 `qq`。不改手机控制的字段和路径。
- 界面：`src/renderer/src/App.tsx` 的设置里增加 QQ 一段。密钥用密码框。NapCat 默认关闭，旁边保留封号和小号的短警告。
- 预加载和类型：`src/preload/index.ts`、`src/renderer/src/types.ts`。
- 测试：`src/main/qq/` 下的 `node:test`，并列入 `package.json` 的 `test`。`.github/workflows/verify.yml` 已经执行 `npm test`，不增加真实 QQ 步骤。
- 不改 `ios/`，不改 `src/main/remote/` 的配对。未归档的 `project-workspace` 仍决定执行目录；`square-shell-memo-float` 仍决定壳的外观。本变更不加第二列，也不把说明文字印回空对话。
