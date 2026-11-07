# Lot iPhone

配套控制端。它连接你自己电脑上已经启用的 Lot，不自带模型密钥，也不能开远程命令。

这台 Linux 环境没有 Xcode，Swift 工程没有在这里编译。下面的命令要在 macOS 上跑。

液态玻璃用的是 iOS 26 SDK 里的 `glassEffect(_:in:)`、`GlassEffectContainer` 和 `buttonStyle(.glass)`。这些符号在更早的 SDK 里不存在，所以这条路径要用 **Xcode 26** 构建。工程最低部署仍是 iOS 17：系统在 iOS 26 上使用原生液态玻璃；在 iOS 17–25 上同一控件是实色，不是模糊仿玻璃。没有设置 `UIDesignRequiresCompatibility`。

## 在 Mac 上构建

1. 安装 Xcode 26，用它打开 `ios/LotMobile/LotMobile.xcodeproj`。Xcode 16 及更早版本编不过 `LotGlass.swift`。
2. 电脑端 Lot 里打开「手机」，启用控制，再打开「允许局域网」。把电脑上显示的地址和端口填进 App。不要填 `127.0.0.1`，那是电脑自己，填到手机会连到手机自己。然后生成配对码。
3. 先看本机有哪些模拟器，再构建。模拟器名字以你安装的 runtime 为准：

```bash
xcodebuild -project ios/LotMobile/LotMobile.xcodeproj -scheme LotMobile -showdestinations
xcodebuild -project ios/LotMobile/LotMobile.xcodeproj -scheme LotMobile -destination 'platform=iOS Simulator,OS=26.0,name=iPhone 16' -configuration Debug CODE_SIGNING_ALLOWED=NO build
```

4. 真机需要在 Xcode 里填写你的 Development Team，并把该 target 的 `CODE_SIGNING_ALLOWED` 改回允许签名。工程目前为了模拟器原型关闭了签名。
5. 打开 App，填写电脑显示的地址、端口和配对码。顶部会写明已连接、正在读取，或连不上。演示入口只使用内置数据，并写明没有连接电脑。

协议由桌面端 `src/main/remote/controlServer.ts` 提供。未配对的请求会被拒绝。
