# Lot 首版工作项

以下为双端首版（macOS + Windows）的工作拆分。2026-10-27 修订：范围由 Mac 单端扩展为双端，Windows 先行；同日完成 Windows 端功能闭环（W-01~W-09）。状态如实反映实际完成情况。

## Work Items

| ID | Description | Depends On | Status | Acceptance Reference |
| --- | --- | --- | --- | --- |
| W-01 | 确定技术栈与首版边界：Electron + TypeScript 双端、Windows 先行、一套代码各自单机 | none | done (2026-10-27) | brief.md 范围表；spec.md 约束 |
| W-02 | 在 Windows 验证 Codex app-server：安装版本、会话创建、追加、停止和结果事件 | W-01 | done (2026-10-27)，见 [verify-w02-windows.md](verify-w02-windows.md) | AC-04, AC-05, AC-06 |
| W-03 | 本地持久记录、身份关联和恢复方式（结构化 JSON 原子写；SQLite 因 Electron/Node 双 ABI 重编成本暂缓，接口按表结构设计可平移） | W-01 | done (2026-10-27) | AC-01, AC-08, AC-10 |
| W-04 | 接通默认云端 API 的流式对话和工具调用（DeepSeek 预设已内置并真实验证） | W-01 | done (2026-10-27) | AC-09 |
| W-05 | 主对话界面、任务卡片及详情（追加/停止操作），连接记录与模型服务 | W-03, W-04 | done (2026-10-27)，交互体验待日常使用反馈 | AC-01, AC-05 |
| W-06 | 首批本机工具（只读批 list_dir/read_file，范围 Documents/Desktop/Downloads）并落实讨论与执行约束 | W-03, W-04 | done (2026-10-27) | AC-02, AC-03 |
| W-07 | Codex 后台任务、追加要求、停止和结果汇总（经 CodexManager 全链路真实验证） | W-02, W-03, W-04, W-05 | done (2026-10-27) | AC-04, AC-05, AC-06, AC-10 |
| W-08 | 窗口关闭后台驻留（托盘）、本机通知（Windows）、中断恢复 | W-05, W-07 | done (2026-10-27)，AC-07 人工场景待复验 | AC-07, AC-08 |
| W-09 | Windows 完整验收：AC-01~06、08~10 逻辑层真实验证通过；AC-07 实现完成待人工复验 | W-06, W-08 | done (2026-10-27)，见 [verify-w09-windows.md](verify-w09-windows.md) | AC-01 至 AC-10 |
| W-10 | Mac 端适配与复验：构建、通知、Keychain、后台行为及全部 AC 复验 | W-09 | pending | AC-01 至 AC-10 |
| W-11 | 备忘录系统：对话录入（自然语言时间→绝对时间）、检索、完成、界面面板、到期本机通知、持久化 | W-03, W-04 | done (2026-10-27)，AC-11 真实验证通过（scripts/verify-memo.ts） | AC-11 |

## 2026-11-07 手机控制与备忘栏

这一轮没有合并 `mac-implementation`。那条分支换成了另一套执行后端，并重写了桌面壳，直接合进来会碰现有 Windows 闭环。

| ID | Description | Status |
| --- | --- | --- |
| W-12 | Mac 菜单、模板托盘图标、隐藏标题栏和关窗不退出。与 Windows 共用代码 | 代码已写。未在 macOS 上运行 |
| W-13 | 备忘改为常驻栏：快速记录、搜索、未完成/逾期/已完成、完成与撤销 | 界面已接上现有存储。自动化覆盖存储，不管界面像素 |
| W-14 | 电脑端本地控制服务 + iOS SwiftUI 工程。默认关闭，配对码一次性，令牌只存哈希，不下发 API Key，无 shell | 协议测试在 Node 里跑。Swift 工程未编译。范围和限制见 [verify-phone-mac.md](verify-phone-mac.md) |

## Execution Notes

- Windows 端首版功能闭环已完成（2026-10-27）：主对话（先讨论默认、明确「帮我做」才委派）、只读工具、Codex 任务卡片（追加/停止/结果）、关窗驻留 + 托盘 + 系统通知、重开恢复与待核对标记。
- 回归入口：`npm run typecheck`、`npm run verify:codex`（W-02 协议回归）、`npx tsx scripts/verify-e2e.ts`（W-09 验收）。
- 模型服务：DeepSeek（deepseek-chat）已配置并真实验证；Codex 后端同为 DeepSeek（见 task.md Local state）。
- iOS App、外网访问、APNs、多电脑协同不在这批工作项中；Mac 复验（W-10）待具备目标 Mac 时执行。
- Codex 接入遇到接口或平台兼容问题时，据实收窄方案或更新规划，不写成已验证可用。
