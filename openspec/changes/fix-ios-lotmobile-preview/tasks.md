# Tasks

## 1. 地址校验类型

- [x] 1.1 确认 `fix-mac-lotlogic-compile` 已完成，`LotLogic` 公开了 `Checked`。在 `Lot-xcode-check` 里把 `interpretPhoneAddress` 的返回类型改成 `Checked<PhoneEndpoint>`（App 内定义 `struct PhoneEndpoint: Equatable`；元组不满足 `Checked` 的 `Equatable` 约束，不能直接作载荷），`SessionModel` 仍把失败句写入 banner，提示原文不改。验证：用 iOS 26.2 SDK 对 `ios/LotMobile/LotMobile/*.swift` 做 `swiftc -typecheck`，命令成功结束，且不需要模拟器运行时。

## 2. 模拟器里看界面

- [x] 2.1 安装 Xcode 26.2 对应的模拟器：`xcodebuild -downloadPlatform iOS`。不要指定 `-buildVersion 26.2`。验证：`xcrun simctl runtime list` 里有可用的 iOS 26.3.1（`23D8133`）。下载中断时只重试这一条，不回改源码。
- [x] 2.2 选择该运行时上的一台 iPhone 模拟器，构建并启动 `LotMobile`：`xcodebuild -project ios/LotMobile/LotMobile.xcodeproj -scheme LotMobile -destination '<该模拟器>' -configuration Debug CODE_SIGNING_ALLOWED=NO build`，然后安装并启动。验证：`xcodebuild` 输出 `BUILD SUCCEEDED`，模拟器里能看到配对页。
- [x] 2.3 在配对页点「只看演示，不连接电脑」。验证：主界面出现，且不需要连接电脑上的 Lot。
