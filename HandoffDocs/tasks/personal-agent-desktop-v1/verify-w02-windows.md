# W-02 验证记录：Windows 端 Codex app-server

- 日期：2026-10-27 20:30 (+08:00)
- 环境：Windows 10 x64（开发机）、Codex CLI 0.164.0（npm 全局安装）、ChatGPT plus 账号登录
- 方式：`npm run verify:codex`（scripts/verify-codex.ts，真实拉起子进程与真实任务，无模拟）
- 结论：**通过**。六步全部成功：initialize 握手、模型选择、会话创建、真实任务执行（产出文件内容核对无误）、turn/steer 追加、turn/interrupt 停止（最终状态 interrupted）。

## 实测协议要点（0.164.0，Windows）

传输：`codex app-server` 子进程，JSON-RPC、按行分隔 JSON over stdio。响应不含 `jsonrpc` 字段，形如 `{id, result}` / `{id, error}`；事件为 `{method, params, emittedAtMs}` 通知。

| 能力 | 方法 | 关键参数（实测） | 结果/备注 |
| --- | --- | --- | --- |
| 握手 | `initialize` | `{clientInfo:{name,title,version}}` | 返回 `{userAgent, codexHome, platformFamily, platformOs}` |
| 模型列表 | `model/list` | `{}` | `{data:[{id, isDefault, …}]}；本账号实测默认 `gpt-6-luna`，另有 `gpt-5.6-terra`、`gpt-5.6-luna` |
| 会话创建 | `thread/start` | `{cwd, approvalPolicy:'never', sandbox:'workspace-write'}` | 返回 `{thread:{id, sessionId, …}}` |
| 发任务 | `turn/start` | `{threadId, model, input:[{type:'text',text}]}` | 返回 `{turn:{id, status:'inProgress'}}` |
| 追加 | `turn/steer` | `{threadId, expectedTurnId, input}` | 缺 `expectedTurnId` 会被拒绝 |
| 停止 | `turn/interrupt` | `{threadId, turnId}` | 缺 `turnId` 会被拒绝；确认以 `turn/completed` 事件 status=interrupted 为准 |

关键坑（均已实测踩中）：

- 旧文档的 `newConversation` / `sendUserTurn` 在 0.164.0 已不存在，改为 `thread/*` + `turn/*` 体系；完整方法清单可通过发送无效方法名从错误信息获得（含 `thread/*`、`turn/*`、`project/*`、`fs/*`、`process/*`、`model/list` 等 200+ 个）。
- `sandbox` 是**字符串枚举**（`read-only` / `workspace-write` / `danger-full-access`），传对象形式会被拒绝。
- 线程默认沙箱为只读 + 审批 on-request：不显式设置 `sandbox:'workspace-write'` 时，写文件任务会停滞等待审批，不会产出。
- 线程默认模型可能来自本机配置且不在账号可用列表内（实测 `gpt-6-sol` → 400 model_not_found）；须先 `model/list` 并显式传 `model`。
- 事件流：`thread/status/changed`、`thread/started`、`turn/started`、`item/started`、`item/completed`、`item/agentMessage/delta`、`turn/completed`（status: completed / interrupted / failed，error 可溯源）。

## 对后续工作项的含义

- W-07（Codex 完整接入）按本记录方法面实现接入层；版本升级时先跑 `npm run verify:codex` 回归。
- Mac 端（W-10）需复验同样六步；两端行为不假定一致（spec 约束）。
- 沙箱与审批策略属于「约定范围」的一部分：Lot 委派任务时按 spec R-04/R-05 的授权边界显式设置 `sandbox` 与 `approvalPolicy`，不使用 danger-full-access 作为默认。
