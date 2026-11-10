# Proposal

## Why

一句动手的话今天会落在句子里的绝对路径上，没有路径就落在进程自己的当前目录。项目里没有一块固定用来落笔的地方，执行会话也听不到「外面只读」。人和对话已经按 Lot 分开，该补上项目这一侧。

## What Changes

- 执行用的项目目录来自这句话里的绝对路径；没有时用已保存的 `harness.cwd`，再没有则用已保存的 `codex.cwd`。**BREAKING**：不再退回进程当前目录。解析不到项目目录时，不创建执行会话，并在当前 Lot 的对话里说明。
- 项目目录确定后，在它下面建立 `workspace/`（已存在则沿用）。执行会话的工作目录仍是项目目录本身，沙箱仍是 `workspace-write`。
- 新建会话和追加到原会话时，正文都先写明：可以读整个项目，要保存的文件只写在这个 `workspace/` 里。用户原句跟在这段话后面。这段话不是记忆，也不包含 Lot 的事实、事件或创建背景。
- 不新增窗口、名册行或设置项。聊天用的只读工具范围不变。

## Capabilities

### New Capabilities

- `project-workspace`：解析项目目录，在其下建立 `workspace/`，并把读写要求写进每一次交给执行会话的正文。

### Modified Capabilities

- 无。沙箱仍把会话工作目录当作可写边界；本变更不把那条边界收成 `workspace/`。

## Impact

- 派发与提示词：`src/main/agent/index.ts` 的目录选择，`src/main/store/store.ts` 的 `executionPrompt`，以及 `src/main/harness/manager.ts` 里追加时直接送出的原文。
- 文件系统：开始执行前创建 `<项目>/workspace`。失败则这次正文不送出。
- 规格关系：未归档的 `each-lot-a-person` 仍决定进度写进对话、窗口不出现任务卡。本变更不把任务卡加回去。`long-term-memory` 仍禁止把记忆送进执行会话。
- 不改手机接口的路径和字段。手机发起的执行走同一条目录和提示词规则。
