## Why

合并之后同一扇窗口里叠着两套颜色：近黑的阅读列，和暖灰浅蓝的备忘、手机、任务条。名册、按钮、任务卡各用各的色。新标志是一张 1168×784 的横版字标，花瓣内容大约 270 像素宽，放进 `build/` 也不会被读到；程序坞、窗口和名册仍在画旧的乳白色方框。

## What Changes

- 界面只留一套近白浅色。底是暖灰纸色，字、图标和主操作共用一种石板灰蓝墨色。红、琥珀、绿只表示失败、逾期和完成。删掉 `styles.css` 后半段写死的近黑。饱和蓝 `#1f5faf` 不再当作操作强调。
- **BREAKING**：产品标志从「圆角方框加内块」换成花瓣环。应用图标、程序坞、窗口、菜单栏和名册主行用同一枚双环。派出的和常驻 Bot 只用其中一环。字标「Lot」仍是名字，不画进图标。不用风车、星星，也不用单独的字母 L。
- 图标用重绘的 1024 正方形，不把 `build/icon-future.png` 直接放大。双环彩色稿给程序坞和打包图标；单色双环给菜单栏和名册小尺寸；单环给 Bot。
- 空对话的衬线问句、阅读列宽度、名册顺序、任务索引和备忘的出现方式保持不变，只涂进同一套颜色。

## Capabilities

### New Capabilities

- 无。

### Modified Capabilities

- `conversation-shell`：安静阅读列改为只用近白浅色，主操作不再使用饱和蓝。标志从方框内块改为双环与单环。

## Impact

- 样式：`src/renderer/src/lot-theme.css`、`src/renderer/src/styles.css`。同名规则只留一套，浅色变量覆盖阅读列、名册、备忘栏、手机栏和任务条。
- 界面标志：`src/renderer/src/Shell.tsx` 的主行和 Bot 行。
- 应用图标：`src/main/utils/icon.ts`、`src/main/index.ts` 的窗口、程序坞和菜单栏，以及 `scripts/write-app-icon.ts`。打包不再每次用方框程序盖掉成品。
- 验收：`scripts/verify-lot-shell.tsx` 里对方框几何和乳白色的断言改为双环与单环。
- 素材：`openspec/changes/light-shell-mark/assets/` 里的 `mark-primary.png`、`mark-mono.png`、`mark-bot.png`。`build/icon-future.png` 只作来源参考。
