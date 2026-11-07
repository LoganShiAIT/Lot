## Why

Lot 的主对话已经在 Windows 上跑通，但「帮我做」后面的执行模块绑在 Codex app-server 上。这台 Mac 没有可用的 `codex` 命令，协议还要按另一份 CLI 复验，而本机已经有 DeepSeek Harness（`dsh` 0.1.0-rc.6）。现在要把执行工人换成 harness，主入口仍是 Lot，这样 Mac 适配不必再打通 Codex。

## What Changes

- Lot 窗口、主对话、只读工具、备忘和任务卡片保持为唯一界面。用户不进入 harness 自带的页面。
- **BREAKING**：明确执行（「帮我做 / 请执行 / 委派」，且未被「先讨论 / 只读」拦住）不再启动 Codex app-server。改为由 Lot 主进程拉起本机 `dsh` 宿主，用其会话接口创建任务、提交指令、追加、停止，并把进度和终态写回现有任务卡片。
- 执行宿主使用长驻的 web/desktop 级 profile（本机绑定）。不用 `headless`：它跑完一条任务就退出，没有追加，也没有事件流。
- 委派必须带上工作目录，并限制该轮可用的工具范围。Harness 自带的 bash、改文件和子代理不得变成整机随意执行。
- 任务记录从 `kind: 'codex'` 改为标识 harness 会话。系统提示词和界面文案不再把执行者称为 Codex。
- Codex 接入代码退出启动路径。本变更不删除历史验证记录。
- Mac 上用显式路径启动 nvm 中的 `dsh`。从 Dock 启动时 PATH 里没有 nvm。关窗驻留、菜单栏和系统通知仍由 Lot 负责。

## Capabilities

### New Capabilities

- `harness-execution`: Lot 把明确的执行请求委派给本机 DeepSeek Harness 会话，并在现有任务卡片上展示进度、追加、停止和终态。

### Modified Capabilities

- 无。`openspec/specs/` 下还没有既有能力规格。

## Impact

- 主进程：`src/main/agent/index.ts` 的委派分支，`src/main/index.ts` 的任务启动 / 追加 / 停止 / 通知，新增 harness 宿主客户端以替换 `src/main/codex/` 在启动路径上的位置。
- 存储：`src/main/store/store.ts` 的任务种类与会话标识。已有 `kind: 'codex'` 记录按中断恢复处理，不在新后端上重放。
- 界面：`src/renderer/src/App.tsx` 中执行者文案。任务卡片的追加与停止交互保留。
- 外部依赖：本机 `@deepseek-ai/dsh`（当前 0.1.0-rc.6）及其 `~/.dsh` 凭据与 profile。主对话仍用 Lot 设置中的模型 Key，与 harness 凭据分开。
- 验收脚本：`scripts/verify-codex.ts` 不再作为这条执行路径的回归入口；需要新的 harness 执行验证。Codex 的 Windows 验证记录保留为历史。
