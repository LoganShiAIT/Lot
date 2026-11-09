## Context

Lot 的主入口是 Electron 窗口里的主对话：DeepSeek 流式聊天、只读工具、备忘，以及命中「帮我做」后的任务卡片。执行模块今天是 `CodexManager`，它拉起 `codex app-server`，用 `thread/start`、`turn/start`、`turn/steer`、`turn/interrupt` 驱动一张 `kind: 'codex'` 的任务。关窗不退出主进程，终态走系统通知；进程丢失则标为待核对。

本机 Mac（Apple M5，macOS 26.3）上没有可执行的 `codex`。npm 全局的 `@openai/codex@0.147.0` 缺少 darwin-arm64 依赖。DeepSeek Harness 已安装：`dsh` 0.1.0-rc.6，家目录 `~/.dsh`，凭据和 `desktop` profile 已配置为 `deepseek-account` / `deepseek-flash`。`dsh` 在 nvm 的 Node 24.14.0 下，从 Dock 启动的应用看不到这条 PATH。

Harness 的 `headless` profile 提交一条任务后打印最终回复并退出，没有后续输入，也没有事件流。`web` / `desktop` profile 是长驻宿主，会话接口包括 `session.create`、`session.prompt`、`session.cancel`，事件经本机 WebSocket 推出。

## Goals / Non-Goals

**Goals:**

- 主入口保持 Lot。同一套窗口、主对话、只读工具、备忘和任务卡片。
- 「帮我做」类明确执行改为创建并驱动一条 DeepSeek Harness 会话。
- 追加、停止、进度、终态、关窗后继续、失败时待核对，仍由 Lot 呈现。
- 在这台 Mac 上用已安装的 `dsh` 完成真实委派，不依赖 Codex CLI。

**Non-Goals:**

- 用 harness 的 Web 页面替换 Lot 界面。
- 把主对话、只读工具或备忘搬进 harness。
- 使用 `headless` profile 作为执行工人。
- 把 Lot 设置里的模型 Key 迁进 Keychain，或合并两套凭据。
- 打包、签名、公证、开机自启。
- 删除 Codex 的历史验证记录。本变更只让它退出启动路径。

## Decisions

### 1. Lot 主进程做客户端，harness 只做本机宿主

窗口继续加载 Lot 的渲染进程。主进程用显式路径启动 `dsh`，只连接它打印出的本机地址，调用会话 RPC，并订阅事件。不把 harness 页面嵌进 `BrowserWindow`。

这样任务卡片、通知和 `lot-data.json` 仍是用户看到的记录。Harness 会话日志可以留在 `~/.dsh`，Lot 不把那份日志当作第二套界面。

备选是直接打开 `desktop` profile 的页面。那会换掉主入口，与已确认的决定不符。`headless` 不能追加，也不能在关窗后持续推送进度。

### 2. 使用独立的 `lot` profile，不占用用户现有的 `desktop` profile

`lot` profile 叠加与 web/desktop 相同的长驻组合（`dsh-base` 与 `dsh-web-app`），只监听环回地址。首次缺失时由 Lot 按 `dsh` 的 profile 机制创建。模型与凭据仍用 `~/.dsh` 里已经配好的 harness 账号，不读取 Lot 设置中的 API Key。

不复用 `desktop` profile：那份配置是用户自己的日常会话，Lot 的工具约束和任务生命周期不应写进那里。会话文件若仍落在共享的 `~/.dsh/sessions`，Lot 只把会话 id 记在自己的任务上，不提供浏览 harness 历史的入口。

### 3. 一条 Lot 任务对应一条 harness 会话

委派时 `session.create` 带上工作目录，再 `session.prompt` 送入用户原文。任务记录保存 harness 的 `sessionId`，`kind` 改为 `harness`。追加对同一 `sessionId` 再发 prompt（或宿主定义的队列更新）。停止调用 `session.cancel`。

工作目录沿用现有提取规则，并补上 macOS 绝对路径。送进宿主之前展开 `~`。提取不到时使用已保存的执行目录，再退回进程当前目录。

Codex 的中途 `turn/steer` 不假定等价。执行中的追加以宿主的实测为准：能进入当前轮就进入当前轮，否则作为同一会话的下一轮，卡片仍显示已提交到该任务。不得新建第二条任务。

终态以宿主事件为准。RPC 已返回只表示请求已提交。完成、失败、停止之外无法确认的状态标为待核对。宿主进程退出时，运行中和等待输入的任务标为待核对，不虚构完成。

### 4. 授权边界跟任务的工作目录走

创建会话时传入的 `cwd` 就是这一轮的工作目录。`lot` profile 选择能在该目录内改文件、跑命令的最窄预设。不能把范围限制在该目录时，这一次委派失败并在卡片上写明原因，不降级成整机可写。

只读工具和备忘仍只在主对话里，不因执行结果扩大授权。

### 5. 提问和审批必须出现在 Lot 卡片上

宿主若发出需要用户处理的提问或审批，任务变为 `needs_input`，正文显示在卡片上，并走现有系统通知。用户在卡片里提交的回复经宿主的 respond 接口送回同一会话。

没有可显示的回复通道时，不让任务停在无人能回答的状态：这次执行失败并说明 harness 要求了 Lot 无法转交的交互。

### 6. 可执行文件用显式路径，生命周期跟主进程

解析顺序：用户设置中的 harness 命令，然后在 macOS 上经登录 shell 查找 `dsh`（使 Dock 启动也能看见 nvm），再失败就拒绝委派并说明找不到宿主。Windows 上若 `dsh` 是 npm 的 `.cmd` 壳，启动时允许 `shell`。不回退到 Codex。

`dsh` 是 Electron 主进程的子进程。隐藏窗口不结束它。应用退出时结束它。开发态通知仍可能以 Electron 的名义出现，这不改变任务记录。

### 7. Codex 模块留在树里，但启动路径不再引用

`src/main/index.ts` 的装配改为 harness 客户端。`src/main/codex/` 与 `scripts/verify-codex.ts` 保留，便于回退时重新接上，也保留 Windows 上已经做过的协议记录。新回归脚本覆盖 harness 的创建、真实执行、追加和停止。

已有 `kind: 'codex'` 且仍为运行中的任务，启动时标为待核对，不在 harness 上重放。

## Risks / Trade-offs

- [Harness 0.1.0-rc.6 的 RPC 与事件名仍可能变] → 先写只依赖真实进程的探测脚本，再把方法名封在客户端里。探测失败则停止接线，不把未验证的调用写死成通过。
- [执行中追加不是 Codex 的中途 steer] → 验收看「同一张卡片、同一 sessionId、不误建任务」，不要求字节级等价于 `turn/steer`。
- [bash / 改文件可能越出工作目录] → 窄预设做不到就拒绝委派。不用 `danger` 级别的整机权限当默认。
- [两套凭据] → 主对话继续用 Lot 的模型设置；执行失败时提示 harness 侧模型不可用，不把 Lot 的 Key 偷偷写入 `~/.dsh`。
- [从 Dock 启动找不到 nvm 里的 `dsh`] → 登录 shell 解析加可配置路径。两种都失败时给出明确错误。
- [共享 `~/.dsh/sessions` 会留下 Lot 创建的会话] → Lot 不展示这份目录。隔离若以后成为问题，再改存储根，不放进本次。

## Migration Plan

1. 在 Mac 上探测已安装的 `dsh`：拉起 `lot` profile，完成一次真实的创建、执行、追加、停止。
2. 将主进程的委派、追加、停止从 `CodexManager` 换到 harness 客户端。
3. 任务新记录使用 `kind: 'harness'`。旧的运行中 Codex 任务只标待核对。
4. 更新主对话提示词和界面里的执行者名称。
5. 回退：把主进程装配指回 `CodexManager`。不迁移已经写在 harness 里的会话；那些任务在 Lot 里保持当时的终态或待核对。

## Open Questions

- `lot` profile 的哪一个随附预设能把文件和命令限制在 `cwd` 内，要靠探测确认。做不到就按决策 4 拒绝委派。
- 执行中 `session.prompt` 进入当前轮还是下一轮，以探测记录为准，不在实现前写死。
- 提问事件的具体帧格式在第一次真实运行时定，卡片只依赖「有待回答的文本 + 一条回复通道」。
