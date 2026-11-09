# Harness 0.1.0-rc.6 探测记录

日期：2026-11-07。可执行文件：`/Users/2497088971qq.com/.nvm/versions/node/v24.14.0/bin/dsh`，`dsh --version` 为 `0.1.0-rc.6`。

## 1.1 启动与环回

命令：

```sh
dsh --profile web --host 127.0.0.1 --port 0
```

`--profile` 之后的 `--host` / `--port` 属于 web 应用。`--port 0` 由系统分配端口。

就绪信号是标准输出中的一行：

```text
dsh web: http://127.0.0.1:<port>
```

随后对该 URL 的 HTTP GET 返回 200。`lsof -nP -a -p <pid> -iTCP -sTCP:LISTEN` 只看到 `TCP 127.0.0.1:<port> (LISTEN)`，没有 `0.0.0.0` 或其它地址。

实现以这一行作为就绪条件，并且只连接 `127.0.0.1` / `localhost`。

## 1.2 会话协议

传输：

- 一元调用：`POST /api/<method>`，正文 `{ type: "client-request", rpcId, method, payload }`。应答 `{ type: "server-response", rpcId, result: { ok: true, value } | { ok: false, error } }`。
- 事件：`ws://127.0.0.1:<port>/api/events.mux` 与 `/api/events.host`。帧是 `{ type: "server-request", rpcId, method, payload }`，`method` 等于 `payload.type`。下行只读。
- 回答提问或审批：`POST /api/respond`，正文 `{ type: "client-response", rpcId, result }`，`rpcId` 回显对应的 server-request。

实测方法与事件：

| 动作 | 方法 | 结果 |
| --- | --- | --- |
| 列预设 | `agentPreset.list` | `ok`，预设 id 为 `standard`（默认）、`code`、`minimal`、`cordis` |
| 创建 | `session.create`，payload `{ cwd, agentPreset: "standard" }` | `value.sessionId`，并带 `agentPreset` |
| 提交 | `session.prompt`，`mode: "queue"`，`content: [{ type: "text", text }]` | `value.accepted: true`。这只表示已接收 |
| 执行中追加 | `session.prompt`，`mode: "steer"` | 同样 `accepted: true` |
| 空闲追加 | `session.prompt`，`mode: "queue"` | 同一 `sessionId` 上新开一轮 |
| 停止 | `session.cancel`，payload `{ sessionId }` | `accepted: true`。终态不看这个应答 |

终态事件是 mux 上的 `session/event`，其中 `event.type === "turn/end"`，`event.data.reason.kind` 为：

- `completed`：成功结束
- `aborted`：`session.cancel` 打断了正在进行的轮。实测在模型步骤之前取消时，`turn/end` 的 reason 就是 `aborted`
- `error`：失败。`reason.error.message` 与 `reason.error.code` 是宿主错误。本次模型请求以 `AUTH` / 401 结束
- 另外还有 `blocked`、`max-tokens`、`interrupted`（类型定义里有；这次没有打到）

过程事件：`turn/start`、`step/start`、`assistant/chunk`、`assistant/message`、`tool/call`、`tool/result`、`host/session-status`（`running`）、`host/agent-error`、`approval/requested`、`question/requested`。

追加落在哪一轮：

- 上一轮已经 `turn/end` 之后再 `mode: "queue"`，文本出现在**下一轮**（同一 `sessionId` 的 `turn: 2`），不会新建会话。
- 轮次刚开始时立刻 `mode: "steer"`，RPC 接受，并出现额外的 `agent/inbox/spliced`，但在该轮因认证失败而 `turn/end` 之前，steer 文本**没有**成为这一轮的 `user/message`。类型里另有错误码 `steer-unavailable`。
- 因此实现在任务仍处于运行或等待输入时先发 `steer`，收到 `steer-unavailable` 再改为 `queue`；任务不在运行中则直接 `queue`。两种都发到卡片上已有的 `sessionId`。

`session.prompt` 的 `accepted: true` 与 `session.cancel` 的 `accepted: true` 都不是终态。

提问与审批（协议，本次运行没有实际弹窗）：

- `question/requested`：`questions[]` 含 `id`、`question`、可选 `options`。回答 `result.value` 为 `{ sessionId, answer: { answers: [{ id, selected, custom? }] } }`。
- `approval/requested`：`approvalId`、`toolName`、可选 `reason`。回答 `{ sessionId, approvalId, outcome: "allowed-once" | "rejected" }`。

## 1.3 预设与目录边界

`session.create` 使用 `agentPreset: "standard"` 后，同一会话立刻出现：

- `permission/preset`：`{ preset: "workspace-write" }`
- `sandbox/mode`：`{ mode: "workspace-write" }`

宿主写进会话的策略原文包括：当前文件策略是 `workspace-write`；受 DSH 文件沙箱约束的操作可以改会话工作区（路径等于这次传入的 `cwd`）；某些平台临时目录也可能可写；审批策略是 `ask`，没有回答者时失败关闭。

随附预设：

- `standard`：走宿主沙箱，是仍能改文件、跑命令的最窄一档。实现使用它，并且只在实测 `sandbox/mode` 仍为 `workspace-write` 时才 `session.prompt`。模式不是 `workspace-write` 就 `session.cancel` 并在卡片上拒绝。
- `minimal`：预设文件把 `ctx.fs` 换成不受沙箱约束的 `@deepseek-ai/dsh-fs-local`，编辑器可以写到会话目录以外。不用。
- `code`：在 standard 之上增加进程内 `run_code`。更宽。不用。
- `cordis`：预设自己写明等同于对 harness 的 shell 访问。不用。

平台临时目录这条例外是宿主 `workspace-write` 的公开行为，不是 `danger-full-access`。升到 `danger-full-access` 必须走审批，Lot 只展示审批，不自动放行。

这次没有做成「在目录内写文件、在父目录写文件」的工具实验：下面的凭据问题让模型请求在工具调用前失败。目录边界的结论来自活会话事件、宿主策略句，以及该安装包里的预设组合。

## 0.2.2-rc.1（2026-11-07 升级后）

本机 `dsh` 已从 0.1.0-rc.6 升到 0.2.2-rc.1。这个版本能读取现有的嵌套凭据，并且带有 `deepseek-account`。

启动要加 `--no-open`，否则会打开 harness 自己的浏览器页面。就绪行仍是 `dsh web: http://127.0.0.1:<port>/?token=...`。只监听 `127.0.0.1`。令牌只用于换本机 cookie：`GET /connect?token=...&interactions=answer`，之后请求带该 cookie。令牌不写入 Lot。

一元调用仍是 `POST /api/<method>`，正文 `{ type: "client-request", rpcId, method, payload: { args: { request } } }`。方法名改为斜杠：`session/create`、`session/prompt`、`session/cancel`、`session/events`、`session/wait`。`session/prompt` 需要客户端生成的 `requestId`。`standard` 预设创建后，`session/events` 里仍是 `sandbox/mode: workspace-write`。终态看 `turn/end`，`session/wait` 返回 `idle` 且 `running: false` 时再读事件。

`lot` profile 的默认模型设为 `deepseek-account` / `deepseek-flash`，与用户 desktop profile 的账号选择相同，不读取 Lot 的聊天 API Key。`npm run verify:harness` 在这台 Mac 上已通过：创建、回复 PONG、同会话追加 APPENDED、停止。关窗和通知点击尚未人工确认。

## 凭据（实现不能绕过）

直接用现有 `~/.dsh` 启动 `dsh --profile web` 会在监听之前退出：`~/.dsh/.credentials.yaml` 的根是嵌套文档（`version` 为数字，另有 `refs` 与 `records`），而 0.1.0-rc.6 的 `dsh-credentials-local` 只接受「引用名 → 非空字符串」的平面映射。

探测改用隔离的 `DSH_HOME`，只为让进程能启动。没有改写 `~/.dsh`，也没有把 Lot 的聊天 API Key 写进去。隔离环境里的 `DEEPSEEK_API_KEY` 被模型接口以 401 / `AUTH` 拒绝。已安装的 0.1.0-rc.6 没有 `deepseek-account` 提供方；用户 desktop 配置里的账号令牌不能被这个版本读取。

因此这次没有观察到 `turn/end` reason `completed`。Lot 必须把宿主启动失败和 `turn/end` 的 `error` 显示为任务失败，不能编造成功，也不能把 Lot 的 Key 写入 `~/.dsh`。
