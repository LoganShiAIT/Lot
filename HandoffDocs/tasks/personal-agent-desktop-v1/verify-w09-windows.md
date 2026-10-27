# W-09 验证记录：Windows 端首版验收（逻辑层真实执行）

- 日期：2026-10-27 21:15 (+08:00)
- 环境：Windows 10 x64、Codex CLI 0.164.0（DeepSeek provider，wire_api=responses）、模型 DeepSeek deepseek-chat
- 方式：`npx tsx scripts/verify-e2e.ts`（与 Electron 主进程相同的模块：Agent / LotStore / CodexManager；全部真实调用，无模拟）
- 结论：**AC-01~AC-06、AC-08~AC-10 全部通过；AC-07 实现完成、人工场景待复验**

| AC | 结果 | 说明 |
| --- | --- | --- |
| AC-01 连续聊天 | ✓ | 新 Store 实例重开，历史与任务卡片完整保留 |
| AC-02 先讨论不执行 | ✓ | 「先讨论」未创建任务，正常回复 |
| AC-03 本机工具 | ✓ | read_file 真实调用，回复含 name=lot |
| AC-04 Codex 完整任务 | ✓ | 真实创建文件、内容核对一致、任务卡片入对话 |
| AC-05 执行中交流与追加 | ✓ | Codex 运行时主对话可回答；steer 进入原任务，无误建 |
| AC-06 停止任务 | ✓ | interrupt 获执行端确认，状态 stopped |
| AC-07 关窗与通知 | 部分 | 关窗驻留/托盘/系统通知已实现并随应用启动；通知点击回对话等人工场景待用户复验 |
| AC-08 中断与恢复 | ✓ | 坏密钥产生真实错误上抛；重启后运行中任务标待核对（markInterruptedOnStartup） |
| AC-09 模型接入边界 | ✓ | DeepSeek 流式 + 工具调用往返真实验证；适配层可换服务商 |
| AC-10 结果与记录一致 | ✓ | 摘要「已创建 lot-e2e.txt」与实际文件对应 |

## 过程中实测发现并修复

1. CodexManager 必须先发 `initialize` 握手才能 `thread/start`（否则 -32600 Not initialized）。
2. DeepSeek 工具调用要求标准 OpenAI 线格式 `tool_calls:[{id,type:'function',function:{name,arguments}}]`（扁平结构 422）。
3. Codex provider 的 `env_key` 密钥由 Lot 启动子进程时从自身设置注入（`providerEnv()`），不依赖用户环境变量——setx 仅对未来进程生效。
4. 验收比较文件内容用 trim（模型写入常带尾换行）。

## 已知边界（如实）

- `item/agentMessage/delta` 事件按实测字段兼容（threadId/delta|text），进度文本非关键路径。
- 工具首批为只读（list_dir/read_file，范围：用户 Documents/Desktop/Downloads）；写操作全部经 Codex 任务（workspace-write 沙箱 + approvalPolicy=never，范围=cwd）。
- UI 交互体验（任务卡片操作、通知点击）未做自动化测试，待日常使用反馈。
