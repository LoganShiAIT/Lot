# Lot

在 Mac 与 Windows 上运行个人 Agent，用一个持续的主对话调用本机工具、委派 Codex 任务，并把进度和结果带回原对话。模型以云端 API 为主，预留本地模型服务接口，iOS App 后续接入。

**当前状态：Windows 端首版功能闭环完成（2026-10-27，W-01~W-09 + W-11 备忘录）：主对话（先讨论默认 /「帮我做」委派 Codex）、只读工具、任务卡片（追加/停止/结果）、备忘录（对话录入/检索/到期通知）、关窗驻留 + 托盘 + 通知、重开恢复；验收见 W-09 记录。Mac 端适配复验（W-10）待执行。技术栈 Electron + TypeScript，模型与 Codex 后端统一 DeepSeek。**

先阅读 [项目目标与首版方案](HandoffDocs/tasks/personal-agent-desktop-v1/brief.md)。

| 文档 | 内容 |
| --- | --- |
| [项目目标与首版方案](HandoffDocs/tasks/personal-agent-desktop-v1/brief.md) | 目标、已确定范围、首版体验和待定问题 |
| [需求与验收标准](HandoffDocs/tasks/personal-agent-desktop-v1/spec.md) | 需要实现的行为及完整验收场景 |
| [设计草案](HandoffDocs/tasks/personal-agent-desktop-v1/design.md) | 主对话、执行任务、模型接口与 Codex 的关系 |
| [工作项](HandoffDocs/tasks/personal-agent-desktop-v1/tasks.md) | 后续工作拆分与当前进度 |
| [任务记录](HandoffDocs/tasks/personal-agent-desktop-v1/task.md) | 规划状态、文档归属与执行绑定 |
| [W-02 验证记录](HandoffDocs/tasks/personal-agent-desktop-v1/verify-w02-windows.md) | Windows 端 Codex app-server 实测协议要点与验证结论 |

规划文档通过私有 GitHub 仓库 [LoganShiAIT/Lot](https://github.com/LoganShiAIT/Lot) 进行版本管理。首版覆盖 macOS 与 Windows 双端：同一套 Electron + TypeScript 代码，Windows 端先行开发与验收，Mac 端阶段性适配复验。iOS App 仍为后续目标。
