# Lot iPhone

配套控制端。它连接你自己电脑上已经启用的 Lot，不自带模型密钥，也不能开远程命令。

这台 Linux 环境没有 Xcode，Swift 工程没有在这里编译。下面的命令要在 macOS 上跑。

## 在 Mac 上构建

1. 安装 Xcode 15 或更新版本。
2. 电脑端 Lot 里打开「手机」，启用控制，再打开「允许局域网」。把电脑上显示的地址和端口填进 App。不要填 `127.0.0.1`，那是电脑自己，填到手机会连到手机自己。然后生成配对码。
3. 模拟器：

```bash
xcodebuild -project ios/LotMobile/LotMobile.xcodeproj -scheme LotMobile -destination 'platform=iOS Simulator,name=iPhone 16' -configuration Debug CODE_SIGNING_ALLOWED=NO build
```

4. 真机需要在 Xcode 里填写你的 Development Team，并把该 target 的 `CODE_SIGNING_ALLOWED` 改回允许签名。工程目前为了模拟器原型关闭了签名。
5. 打开 App，填写电脑显示的地址、端口和配对码。演示入口只使用内置数据，横幅会写明没有连接电脑。

协议由桌面端 `src/main/remote/controlServer.ts` 提供。未配对的请求会被拒绝。
