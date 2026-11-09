# Tasks

## 1. 合并前准备

- [x] 1.1 将本地两个 fix change 提交进 cursor 分支（`openspec/changes/fix-ios-lotmobile-preview`、`fix-mac-lotlogic-compile`），验证 `git status` 中 openspec/ 不再出现未跟踪条目
- [x] 1.2 `git fetch origin` 并确认 cursor 与 mac-implementation 均与各自远端同步，验证 `git status -sb` 无 ahead/behind 偏差

## 2. Merge 与冲突解决

- [x] 2.1 `git merge mac-implementation` 后按 D2 解决 `store/store.ts`（cursor 写安全语义无条件优先），验证文件内冲突标记清零且 `npm test -- store` 通过
- [x] 2.2 解决 `main/index.ts` 与 `agent/index.ts`：取 mac 的 harness 接线、保留 cursor 的 remote/配对接线、丢弃 codex 接线，验证 TypeScript 构建（typecheck）通过
- [x] 2.3 解决 `App.tsx` 与 `styles.css`：以 Shell 为宿主挂载 cursor 的 MemoRail/PhonePanel/TaskStrip，验证应用可启动且双方面板均渲染（手动冒烟）
- [x] 2.4 按 D2 解决 `package.json`（依赖并集），丢弃 `package-lock.json` 冲突标记后 `npm install` 重新生成，验证 install 退出码 0
- [x] 2.5 完成 merge 提交并跑本地门槛：`npm test` 全绿 + `verify-harness.ts`、`verify-lot-shell.tsx`、`verify-compaction.ts` 三脚本全部通过

## 3. Codex 后端移除（独立清理提交）

- [x] 3.1 删除 `src/main/codex/` 及 main/agent/preload 中的残留引用，验证全库 `grep -ri codex src/ scripts/ package.json` 仅剩 D4 允许的历史 kind 值与文档性引用
- [x] 3.2 清理 renderer 侧引用（`types.ts`、`PhonePanel.tsx`、`App.tsx`、`styles.css` 的标签与 IPC 类型），同时保留 `kind: 'codex'` 历史值的读取展示，验证含该 kind 的 fixture 在测试中正常渲染
- [x] 3.3 清理脚本与文档：删除 `scripts/verify-codex.ts`、处理 `verify-e2e.ts`、更新 `package.json` scripts 与 README，验证 `npm test` 与现存 verify 脚本全绿
- [x] 3.4 提交清理提交并重跑 D5-1/2 门槛（`npm test` + 三 verify 脚本），验证全部通过

## 4. 推送与主线收敛

- [x] 4.1 推送 cursor 分支，验证 macos-26 CI workflow 对合并后全量代码跑绿
- [x] 4.2 main `git merge --ff-only` cursor 后推送，验证 `origin/main` 与 cursor HEAD 指向同一提交
- [x] 4.3 归档 5 个已实施 change（harness-execution-module、idle-context-compaction、lot-shell、fix-ios-lotmobile-preview、fix-mac-lotlogic-compile），验证 `openspec list --specs` 出现晋升的 spec 且 `openspec list` 不再列出这 5 个 change

## Workflow follow-up

- 本 change 实施完成后归档：`openspec archive merge-mac-implementation`，并验证归档结果
- Shell 与 MemoRail/PhonePanel/TaskStrip 的完整 UI 整合另行提出新 change 承接
