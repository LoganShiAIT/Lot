# Design

## Context

见 `proposal.md`。`parsePairLink` 的调用方只把失败值当成一句提示：`PairAdmission` 收到后放进 `reject(String)`，测试只区分成功和失败。桌面端同一函数返回 `{ ok: false, message: string }`。源码在 `cursor/mac-ios-memo-remote-c3da`（`287acd7`），已有工作树 `/Users/2497088971qq.com/Documents/GitHub/Lot-xcode-check`。本仓库当前分支没有 `ios/`。

## Goals / Non-Goals

**Goals:**

- `LotLogic` 在 Xcode 26.2 的 macOS 目标上编过，`swift test` 通过。
- 用 Xcode 自带的 iOS 26.2 SDK 再编一次这个库，确认共享代码在 iOS 目标上也不再卡在 `String`。这一步不需要安装模拟器运行时。
- 失败提示的原文保持不变。

**Non-Goals:**

- 不改 `LotMobile` 和 `interpretPhoneAddress`。
- 不下载模拟器，不启动界面。
- 不把 `String` 声明成 `Error`。
- 不对齐 Swift 与 TypeScript 对 `http://` 的不同提示句。

## Decisions

1. 用公开的 `Checked<Value: Equatable>` 替换 `Result<PairPayload, String>`。两个 case 仍叫 `success` 和 `failure`，`failure` 的关联值是 `String`。
   - 现有 `switch` 里的 `.success` 和 `.failure(let message)` 可以保持原样，`PairAdmission` 继续 `reject(message)`。
   - 放在 `LotLogic` 里并公开，让后面的 iOS 变更对 `interpretPhoneAddress` 使用同一个类型。
   - 备选：继续用 `Result`，另写一个只含 `message` 的 `Error`。调用方会多一次解包，而这句文字并不会被 `throw`。
   - 备选：`extension String: Error`。能编过，但任何字符串都能被抛出，编译器也会警告这个实现以后可能失效。

2. 验收命令不依赖网络。
   - Mac：`xcodebuild -scheme LotLogic -destination 'platform=macOS' -configuration Debug CODE_SIGNING_ALLOWED=NO build`，然后在 `ios/LotLogic` 里 `swift test`。
   - iOS SDK：`swift build --triple arm64-apple-ios17.0-simulator --sdk <iphonesimulator SDK>`。本机已经有这个 SDK，没有模拟器运行时也能编库。

3. Swift 改动写在现有工作树 `Lot-xcode-check`，不把当前 `mac-implementation` 工作区切到那条分支。这条分支没有 `openspec/`，切过去会和本仓库已跟踪的 OpenSpec 文件冲突。

## Risks / Trade-offs

- [公开签名从 `Result` 变成 `Checked`] → 库内只有 `PairAdmission` 和 `PairLinkTests` 两个调用点；iOS App 不直接调用 `parsePairLink`。签名变化限制在这个库。
- [case 名如果不用 `success` / `failure`] → `PairAdmission` 的 switch 会大面积改写。保持这两个名字。
- [只在 macOS 上测试] → iOS SDK 的 `swift build` 覆盖同一份源码的另一套目标，避免把库的编译错误留到模拟器变更里。

## Migration Plan

没有数据迁移。回退就是恢复 `parsePairLink` 的 `Result` 签名；恢复后 Xcode 26.2 会重新无法编译。

## Open Questions

无。
