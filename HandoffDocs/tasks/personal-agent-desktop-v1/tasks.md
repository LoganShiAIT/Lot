# Lot 首版工作项

以下为双端首版（macOS + Windows）的工作拆分。2026-10-27 修订：范围由 Mac 单端扩展为双端，Windows 先行。状态如实反映当前进度，不代表相应能力已完成验收。

## Work Items

| ID | Description | Depends On | Status | Acceptance Reference |
| --- | --- | --- | --- | --- |
| W-01 | 确定技术栈与首版边界：Electron + TypeScript 双端、Windows 先行、一套代码各自单机 | none | done (2026-10-27) | brief.md 范围表；spec.md 约束 |
| W-02 | 在 Windows 验证 Codex app-server：安装版本、会话创建、追加、停止和结果事件 | W-01 | done (2026-10-27) | AC-04, AC-05, AC-06 |
| W-03 | 建立主对话与任务的本地持久记录（SQLite）、身份关联和恢复方式 | W-01 | pending | AC-01, AC-08, AC-10 |
| W-04 | 接通默认云端 API 的流式对话和工具调用（设置面板已内置 DeepSeek / OpenAI 预设入口，真实流式验证待密钥），预留其他模型服务适配入口 | W-01 | pending | AC-09 |
| W-05 | 实现主对话界面、任务卡片及详情，连接记录与模型服务 | W-03, W-04 | pending | AC-01, AC-05 |
| W-06 | 接入首批本机工具并落实讨论与执行约束 | W-03, W-04 | pending | AC-02, AC-03 |
| W-07 | 接入 Codex 后台任务、追加要求、停止和结果汇总 | W-02, W-03, W-04, W-05 | pending | AC-04, AC-05, AC-06, AC-10 |
| W-08 | 完成窗口关闭后的后台行为、本机通知（Windows）及中断恢复 | W-05, W-07 | pending | AC-07, AC-08 |
| W-09 | 在 Windows 完整运行首版验收场景，记录实际结果及未通过项 | W-06, W-08 | pending | AC-01 至 AC-10 |
| W-10 | Mac 端适配与复验：构建、通知、Keychain、后台行为及全部 AC 复验 | W-09 | pending | AC-01 至 AC-10 |

## Execution Notes

- 当前任务状态为 in-progress（2026-10-27 起）；W-01、W-02 已关闭，其余工作项尚未启动。
- 上述工作项状态只反映实际完成情况；未验证的能力不因计划存在而视为可用。
- Windows 开发机环境（2026-10-27 实测）：Windows 10 x64、Node 24.19.0、npm 11.17.0；Codex CLI 0.164.0 于本轮安装并已完成 ChatGPT 登录。
- W-02 验证记录（实测协议方法面、沙箱枚举、模型列表行为）见 [verify-w02-windows.md](verify-w02-windows.md)，为 W-07 实现依据。
- 2026-10-27：Codex 后端已切至 DeepSeek（wire_api=responses 实测可用；0.164.0 已移除 wire_api=chat），OpenAI 订阅不再需要；主对话与执行端统一 DeepSeek。
- 模型 API 服务商与密钥尚未确定（DeepSeek 已列为首批候选入口，设置面板已内置预设 UI）；AC-09 相关验证待配置后进行，不阻塞 W-03。
- iOS App、外网访问、APNs、多电脑协同不在这批工作项中。
- Codex 接入验证遇到接口或平台兼容问题时，应据实收窄方案或更新规划，不能写成已验证可用。
