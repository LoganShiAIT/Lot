# Design

## Context

见 `proposal.md`。`interpretPhoneAddress` 的唯一调用方把 `.failure` 的句子写进 banner。`LotMobile` 还依赖 `LotLogic`，所以库本身必须先能编过（`fix-mac-lotlogic-compile` 引入的 `Checked`）。Xcode 26.2 的 SDK 是 iOS 26.2（`23C53`），下载目录把这个 SDK 映射到模拟器 `23D8133`（iOS 26.3.1，arm64，约 8.39 GB）。`xcodebuild -downloadPlatform iOS -buildVersion 26.2` 会返回不可用。

工程最低系统是 iOS 17，液态玻璃在 `#available(iOS 26.0, *)` 内。iOS 26.3 模拟器会走玻璃分支。这台手机是 iOS 27，Xcode 26.2 不能把它当作运行目标。

## Goals / Non-Goals

**Goals:**

- `interpretPhoneAddress` 在 iOS 26.2 SDK 下编过，提示句和 banner 行为不变。
- 装好 iOS 26.3.1 模拟器后，`LotMobile` 能在模拟器里启动。
- 能看到配对页，以及「只看演示，不连接电脑」之后的主界面。

**Non-Goals:**

- 不修改 `LotLogic` 的解析实现。只消费上一个变更里的 `Checked`。
- 不安装到 iOS 27 真机，不打开签名，不填写开发团队。
- 不改提示原文，也不处理与桌面端 `http://` 文案不一致的问题。

## Decisions

1. `interpretPhoneAddress` 返回 `Checked<PhoneEndpoint>`。`PhoneEndpoint` 是 App 目标里的 `struct PhoneEndpoint: Equatable { let host: String; let port: Int }`；元组不满足 `Checked` 的 `Value: Equatable` 约束（Xcode 26.2 实测编不过），所以载荷用结构体。`SessionModel` 继续 `case .failure(let message): banner = message`，调用点仍是 `endpoint.host`、`endpoint.port`。
   - 备选：在 App 目标里再定义一个只给地址用的结果枚举。类型会和库里的 `Checked` 重复，两个变更的形状会分叉（不用）。另一备选是放宽库里 `Checked` 的约束，那要改 `LotLogic`，越界（不用）。

2. 模拟器安装与源码修改分开执行，下载失败只重试下载。
   - 命令是 `xcodebuild -downloadPlatform iOS`，让 Xcode 自己解析到 26.3.1 arm64。不要加 `-buildVersion 26.2`。
   - 装完后用 `xcrun simctl list runtimes` 确认 `23D8133` 可用，再选一台 iPhone 模拟器作为 `-destination`。
   - 构建保持工程里已有的 `CODE_SIGNING_ALLOWED=NO`。

3. 看界面的路径使用 App 自带的演示模式，不连接电脑上的 Lot。
   - 启动后第一屏是配对页。
   - 点「只看演示，不连接电脑」进入主界面。演示数据不会发到电脑。

4. 与 Mac 变更相同：Swift 改动写在 `Lot-xcode-check`，不切换本仓库当前分支。

## Risks / Trade-offs

- [约 8.39 GB 下载在差网络上中断] → 源码修改不依赖下载完成。下载任务单独重试，不改用别的系统版本。
- [模拟器版本高于 SDK 一个小版本] → 这是 Xcode 26.2 目录里对 `23C53` 的现行映射。装 iOS 26.2 运行时已经不可行。
- [玻璃 API 在 26.3 模拟器上的外观与以后的 iOS 27 真机不同] → 本次只承诺在这台模拟器上看到当前工程画出的界面。
- [`LotLogic` 尚未改成 `Checked`] → 先完成 `fix-mac-lotlogic-compile`，再编 `LotMobile`。否则 App 会先停在 `PairLink.swift`。

## Migration Plan

没有数据迁移。回退 App 的签名改动即可恢复原来的 `Result` 声明；卸载模拟器运行时不影响源码。下载中断时不需要回退代码。

## Open Questions

无。
