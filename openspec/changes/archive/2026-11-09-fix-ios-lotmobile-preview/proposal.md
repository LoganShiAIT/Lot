# Proposal

## Why

要在模拟器里看到 Lot 手机界面。源码还有一处同样的编译错误：`interpretPhoneAddress` 返回 `Result<(host, port), String>`。这台 Mac 也没有 iOS 模拟器，`xcodebuild` 找不到 iOS 目标。模拟器约 8.39 GB，网络不好，所以和 Mac 库的修改分开。

## What Changes

- `interpretPhoneAddress` 不再返回 `Result<(host: String, port: Int), String>`。失败值仍是原来的提示句，界面仍把该句写入 banner。
- 安装 Xcode 26.2 目录所对应的模拟器运行时：iOS 26.3.1（构建号 `23D8133`）。iOS 26.2 运行时已不在下载目录中。
- 用该模拟器构建并启动 `LotMobile`（保持 `CODE_SIGNING_ALLOWED=NO`）。打开配对页，再点「只看演示，不连接电脑」，看到主界面。iOS 26.3 会走液态玻璃分支。
- 不把 App 装到这台 iOS 27 的 iPhone 上。Xcode 26.2 不支持这个系统版本。
- 不改 Mac 库的类型。那是 `fix-mac-lotlogic-compile` 的范围。不改提示原文。

## Capabilities

### New Capabilities

- 无。配对页和演示主界面已经存在，这次是把它们编过并在模拟器里打开。

### Modified Capabilities

- 无。`openspec/specs/` 下没有既有规格。地址校验的结果不变，本变更在 `.openspec.yaml` 中设置 `skip_specs: true`。

## Impact

- 依赖 `fix-mac-lotlogic-compile` 先让 `LotLogic` 在 Xcode 26.2 下编过。
- 源码同样在 `cursor/mac-ios-memo-remote-c3da`（`287acd7`）。
- `ios/LotMobile/LotMobile/SessionModel.swift`。
- 本机需要下载并安装约 8.39 GB 的 iOS 26.3.1 模拟器。下载可以单独重试，不和 Mac 编译绑在一起。
- 真机签名、开发团队、iOS 27 设备支持不在这次范围内。
