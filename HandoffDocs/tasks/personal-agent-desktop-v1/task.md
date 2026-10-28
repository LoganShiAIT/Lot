# Lot 首版任务记录

## Metadata

- Slug: personal-agent-desktop-v1
- Status: in-progress
- Created: 2026-10-26 14:16:16 +08:00
- Last Updated: 2026-10-27 20:33:31 +08:00
- Storage Policy: versioned planning docs in a private repository
- Repository: https://github.com/LoganShiAIT/Lot
- Renamed From: personal-agent-mac-v1（2026-10-27，范围扩展为双端）

## Spec Source

- Owner: internal
- Workflow: internal
- Root: HandoffDocs/tasks/personal-agent-desktop-v1/
- Change / Spec ID: personal-agent-desktop-v1
- Required Files: brief.md, spec.md, design.md, tasks.md
- Work Item Source: HandoffDocs/tasks/personal-agent-desktop-v1/tasks.md

## Execution Bindings

| Work Item | Handoff | Owner | Status |
| --- | --- | --- | --- |
| W-01 技术栈与首版边界 | ZCode 会话 2026-10-27（Windows） | internal | done |
| W-02 Windows Codex app-server 验证 | ZCode 会话 2026-10-27（Windows） | internal | done |
| W-03~W-09 Windows 端功能闭环与验收 | ZCode 会话 2026-10-27（Windows） | internal | done（AC-07 人工场景待复验） |
| W-11 备忘录系统 | ZCode 会话 2026-10-27（Windows） | internal | done（AC-11 真实验证通过） |

## Coordination State

- Current focus: Windows 端首版功能闭环完成（W-01~W-09，2026-10-27）：主对话（默认先讨论、明确「帮我做」委派）、只读工具批、Codex 任务卡片（追加/停止/结果/进度）、关窗驻留 + 托盘 + 系统通知、重开恢复。全链路真实验收见 verify-w09-windows.md。下一步：日常使用反馈打磨；Mac 端适配复验（W-10）。
- Confirmed scope: 双端首版（macOS + Windows，一套代码各自单机）；云端 API = DeepSeek（主对话与 Codex 后端统一）；预留本地模型接口；iOS 后续；一个主对话协调本机工具与 Codex 任务。
- Open decisions: 写类工具与目录范围扩展、通知偏好最小界面、应用退出时运行中任务的确认流程、Mac 端复验时间点（W-10）。
- Blockers: 无阻塞；AC-07 通知点击等人工场景与整体交互体验待用户日常使用确认。
- Local state: Windows 开发机（Windows 10 x64，Node 24.19.0、npm 11.17.0，registry 走 npmmirror 镜像、npm allow-scripts 已批准 electron/esbuild postinstall）；Codex CLI 0.164.0，后端 DeepSeek（~/.codex/config.toml wire_api=responses，备份 config.toml.bak-lot；密钥由 Lot 启动子进程时注入，另存于用户环境变量 DEEPSEEK_API_KEY）；存储 = userData 结构化 JSON（lot-data.json，原子写）；回归：npm run verify:codex、npx tsx scripts/verify-e2e.ts。
