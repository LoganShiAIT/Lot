# Tasks

## 1. LotLogic 失败类型

- [x] 1.1 在 `Lot-xcode-check` 的 `ios/LotLogic` 增加公开的 `Checked<Value>`，让 `parsePairLink` 返回它，失败值仍是原来的提示句；`PairAdmission` 继续把该句传给 `reject`。验证：在 `ios/LotLogic` 执行 `swift build`，命令成功结束。
- [x] 1.2 把 `PairLinkTests` 里 `isOk` 的参数改成新的返回类型，不改断言的链接样例。验证：在 `ios/LotLogic` 执行 `swift test`，测试通过。
- [x] 1.3 用 Xcode 26.2 编 macOS 目标：`xcodebuild -scheme LotLogic -destination 'platform=macOS' -configuration Debug CODE_SIGNING_ALLOWED=NO build`。验证：输出包含 `BUILD SUCCEEDED`。
- [x] 1.4 用本机已有的 iOS 26.2 模拟器 SDK 编同一个库：`swift build --triple arm64-apple-ios17.0-simulator --sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)"`。验证：输出包含 `Build complete`，且没有开始下载模拟器运行时。
