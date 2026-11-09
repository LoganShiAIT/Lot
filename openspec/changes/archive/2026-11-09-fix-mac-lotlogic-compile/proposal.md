# Proposal

## Why

Xcode 26.2 编不过共享库 `LotLogic`：`parsePairLink` 返回 `Result<PairPayload, String>`，而 `String` 不能作为 `Result` 的失败类型。Mac 端的编译停在这里。这次只修这个库，不下载模拟器。

## What Changes

- **BREAKING**：`parsePairLink` 不再返回 `Result<PairPayload, String>`。改为一个成功/失败枚举，失败值仍是原来那句提示。
- 接受和拒绝的链接、提示原文、`PairAdmission` 的 `reject(String)` 保持不变。
- `PairLinkTests` 里写死 `Result<PairPayload, String>` 的辅助函数改成新类型。
- 在 Mac 上用 `xcodebuild`（`platform=macOS`）和 `swift test` 验收。
- 不改 `SessionModel`、不编 `LotMobile`、不装模拟器、不改 `http://` 提示文案与桌面端的差异。

## Capabilities

### New Capabilities

- 无。配对链接的接受与拒绝结果不变，这次只换承载失败句子的类型。

### Modified Capabilities

- 无。`openspec/specs/` 下没有既有规格。行为不变，本变更在 `.openspec.yaml` 中设置 `skip_specs: true`。

## Impact

- 源码在分支 `cursor/mac-ios-memo-remote-c3da`（`287acd7`）。当前 `mac-implementation` 没有 `ios/`。实施时要在那条分支上改这些文件。
- `ios/LotLogic/Sources/LotLogic/PairLink.swift` 的公开签名。
- `ios/LotLogic/Sources/LotLogic/PairAdmission.swift` 只在失败绑定对不上时改一行。
- `ios/LotLogic/Tests/LotLogicTests/PairLinkTests.swift`。
- 后续变更 `fix-ios-lotmobile-preview` 依赖这次先编过，因为 `LotMobile` 会一起编译 `LotLogic`。
