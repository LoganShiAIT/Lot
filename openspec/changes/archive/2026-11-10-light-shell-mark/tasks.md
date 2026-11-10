# Tasks

## 1. 一套浅色

- [x] 1.1 把 `lot-theme.css` 的主操作色、选中态和浅底从饱和蓝改成墨色 `#586878` 及其浅色；红、琥珀、绿只留在失败、逾期、完成。验证：变量里不再把 `#1f5faf` 或 `#2f7fe0` 用作主操作，纸色变量仍在。
- [x] 1.2 删掉 `styles.css` 后半段写死的近黑和丢失选择器的声明，壳的布局改指浅色变量。阅读列仍最宽约 720，名册仍宽 212，用户消息仍是低对比圆角而不是蓝气泡。验证：`styles.css` 不含 `#111110` 和 `#1f5faf`，仍含 `max-width: 720px`、`width: 212px` 和用户消息的 `border-radius: 18px`。
- [x] 1.3 让名册行压过 `.lot-theme button`：未选中为透明底、墨色字，选中为浅墨色底。验证：开发窗口或 `npm run dev:browser` 里，名册、备忘栏、手机栏和任务条同为浅底，未选中的名册行不是白底按钮。

## 2. 双环标志

- [x] 2.1 把 `assets/mark-primary.png` 和 `assets/mark-mono.png` 拷到 `src/main/assets/`。验证：两张都是 1024×1024 的 PNG，且能从仓库路径读到，不依赖变更目录。
- [x] 2.2 程序坞和窗口改用 `mark-primary.png`；菜单栏用 `mark-mono.png` 的透明度做成黑色模板图标；`write-app-icon.ts` 只缩放这张彩色 PNG 来生成 `build/icon.icns`。删除方框绘制。验证：打包脚本不再调用方框生成；菜单栏图标调用了模板图像。
- [x] 2.3 名册主行和助手旁的小标志改成 `currentColor` 的双环 SVG，Bot 行改成单环 SVG，`data-mark` 使用 `primary` 和 `single`。验证：`npm run verify:shell` 断言主行是双环、Bot 行是单环，且两处都不含字标 Lot。

## 3. 合在一起看

- [x] 3.1 跑 `npm run verify:shell` 和 `npm run typecheck`，确认标志断言和类型一起通过。
- [x] 3.2 在开发窗口里看空对话、有消息的对话、备忘栏和任务条：一种浅底、一种墨色，发送按钮不是饱和蓝；程序坞图标是双环，名册主行与它一致。

## Workflow follow-up

- 实现并核对之后再归档 `light-shell-mark`。归档会把规格增量写进 `openspec/specs/conversation-shell/spec.md`。
