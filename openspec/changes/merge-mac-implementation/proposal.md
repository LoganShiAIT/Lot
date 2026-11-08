# Proposal

## Why

`mac-implementation` 与 `cursor/mac-ios-memo-remote-c3da` 从同一 main 提交（47d3ba2，10-28）分叉后各自演进了 11 天：前者长出了 Shell 架构、DeepSeek Harness 执行和闲时压缩，后者长出了 iOS 配对/远程控制、MemoRail 和 store 写安全修复。两条线互不知晓，继续分叉只会放大合并成本；同时两条线各自实现了一个接口几乎相同的任务执行后端（Codex vs Harness），需要收敛到唯一实现。

## What Changes

- 将 `mac-implementation`（2 个提交，+9034 行）merge 进 cursor 分支，解决 7 个文件的文本冲突（解决原则见 design.md）
- **BREAKING**（对内）：移除 Codex 执行后端——删除 `src/main/codex/` 并清理 18 处引用；DeepSeek Harness 成为唯一任务执行后端
- store 数据写入以 cursor 分支的写安全语义为准（回滚失败写入、拒绝阻塞写、保护损坏数据文件）
- `App.tsx` 冲突以"编译通过、双方组件都能渲染"为底线解决；Shell 架构与 MemoRail/PhonePanel 的完整 UI 和解不在本 change 范围，另行立 change
- 合并验证通过后将 cursor 分支 fast-forward 推送 main，终结分叉
- 归档 mac 分支带入的 3 个已实施 openspec change（harness-execution-module、idle-context-compaction、lot-shell）及本地 2 个 fix change

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

（无）

**Spec 豁免说明**：本 change 设置 `skip_specs: true`。合并引入的行为级 spec 由 mac-implementation 分支自带的 change delta 承载（harness-execution、conversation-compaction、long-term-memory、conversation-shell、dispatch-policy），随 merge 一并到达；Codex 后端从未有存量 spec，移除它无需（也不应）新造需求。

## Impact

- **代码**：7 个冲突文件（store.ts / main/index.ts / App.tsx / agent/index.ts / styles.css / package.json / package-lock.json）；`src/main/codex/` 整目录删除；preload/renderer/intent/scripts/README 共 18 处 codex 引用清理
- **数据兼容**：既有任务记录含 `kind: 'codex'`，读取与展示路径须继续识别该枚举值
- **依赖**：package.json 取两边依赖并集，package-lock.json 重新生成
- **CI**：cursor 分支的 macos-26 verify workflow 将首次覆盖合并后的全量代码
- **git 结构**：main 被 fast-forward 到合并结果；两条特性分支线终结
