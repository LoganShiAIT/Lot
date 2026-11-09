# Tasks

## 1. 直边浅色壳

- [x] 1.1 按 design D3 改 `.shell` 实际渲染的底色、文字和圆角：名册 `#f3f3f3`、阅读列 `#ffffff`、选中行 `#e4e4e4`，输入胶囊和用户消息 8px 圆角，其余壳控件直角。同步改 `scripts/verify-lot-shell.tsx` 的样式断言（保留 720 与 212，拒绝 `#2f7fe0` 和壳底 `#111110`，用户消息仍有圆角）。验证 `npm run verify:shell` 通过，且 `PhonePanel.tsx` 无改动
- [x] 1.2 删掉空对话两句说明、任务空态「还没有任务。」、设置里密钥字段下的段落和标签中的用法括号。保留「写给 Lot」和「填写 API Key」。验证 `npm run verify:shell` 断言空列含「写给 Lot」且不含那两句原文
- [x] 1.3 从 `Shell` 卸下 `TaskStrip`。验证 `npm run verify:shell` 在存在进行中任务时的渲染结果不含 `task-strip`

## 2. 备忘浮层

- [x] 2.1 在 `shellState` 增加浮层排序：有到期的未完成（早的在前），然后无到期的未完成，然后已完成。在 `scripts/verify-lot-shell.tsx` 加一条数据断言。验证 `npm run verify:shell` 通过
- [x] 2.2 用盖在阅读列上的直角浮层替换备忘栏和右下 banner。名册「备忘」带未完成数，点击切换，Esc 关闭；「看备忘」打开同一层。勾选走 `completeMemo`，取消勾选走 `reopenMemo`。已完成正文划掉。浮层不含搜索、编辑、删除和放进输入框。从 `Shell` props 去掉 `rail`、`taskStrip`、`composerHint`、`memoExpanded`。验证 `npm run verify:shell`：请求备忘时有 `data-memo="sheet"`、无 `data-memo="banner"`，混合备忘按 2.1 的顺序出现且每条有勾选框；`App.tsx` 不再引用 `MemoRail` 或 `TaskStrip`

## 3. 合拢

- [ ] 3.1 跑通 `npm run typecheck`、`npm test` 和 `npm run verify:shell`，三者退出码都为 0。验证 `PhonePanel.tsx` 相对改动前无差异
  - Windows（2026-11-10）：typecheck、verify:shell 退出码 0，`PhonePanel.tsx` 无差异。npm test 56 项中 2 项失败（`iosProject.test.ts` 需要 python3，本机只有应用商店别名；`controlServer.test.ts:188` 的 TLS 用例收到 ECONNRESET），两项在 HEAD 上同样失败。按决定在 Mac 上跑完整 npm test 后再打勾

## Workflow follow-up

- 实现并复查后归档：`openspec archive square-shell-memo-float`，并验证 `conversation-shell` 主规格已带上本变更的要求
