# Lot iPhone

配套控制端。它连接你自己电脑上已经启用的 Lot，不自带模型密钥，也不能开远程命令。

这台 Linux 环境没有 Xcode，Swift 工程没有在这里编译。真机 TLS、系统信任评估和系统相机扫码都没有在这里测过。下面的命令要在 macOS 上跑。Mac 桌面包是未签名的 `.app`，也没有在 Mac 上启动过。

液态玻璃用的是 iOS 26 SDK 里的 `glassEffect(_:in:)`、`GlassEffectContainer` 和 `buttonStyle(.glass)`。这些符号在更早的 SDK 里不存在，所以这条路径要用 **Xcode 26** 构建。工程最低部署仍是 iOS 17：系统在 iOS 26 上使用原生液态玻璃；在 iOS 17–25 上同一控件是实色，不是模糊仿玻璃。没有设置 `UIDesignRequiresCompatibility`。

## 在 Mac 上构建

1. 安装 Xcode 26，用它打开 `ios/LotMobile/LotMobile.xcodeproj`。Xcode 16 及更早版本编不过 `LotGlass.swift`。工程文件的 `LastUpgradeCheck` 仍是 1500，共享 scheme 也是。这不是已经用 Xcode 26 升级过的标记。部署目标是 iOS 17，`SDKROOT` 是 `iphoneos`。
2. 电脑端 Lot 里打开「手机」，启用控制，再打开「允许局域网」。如果屏幕说当前局域网地址不在证书里，先点「更换证书并解除手机」，新证书会写上这个地址。然后生成配对码。可以手动填写地址、端口、指纹和配对码，也可以用系统相机扫描二维码，或把链接粘贴进 App。扫到或粘贴后先看预览，再点「确认配对」才会发出配对码。指纹要和屏幕一致。App 不会学习服务器发来的证书，也不会提供信任所有证书。不要填 `127.0.0.1`。更换证书后，旧手机全部解除。
3. 先看本机有哪些模拟器，再构建。模拟器名字以你安装的 runtime 为准：

GitHub 标准托管标签 `macos-26` 的官方镜像说明写明默认 Xcode 是 26.6，并装有 iOS 26.5 模拟器 iPhone 17。工作流 `.github/workflows/verify.yml` 用的就是这个标签和这个模拟器，不是 Xcode 27 镜像。仓库如果没有 Actions 权限，就在本机执行：

```bash
cd ios/LotLogic && swift test
xcodebuild -project ios/LotMobile/LotMobile.xcodeproj -scheme LotMobile -destination 'platform=iOS Simulator,OS=26.5,name=iPhone 17' -configuration Debug CODE_SIGNING_ALLOWED=NO build
```

4. 真机需要在 Xcode 里填写你的 Development Team，并把该 target 的 `CODE_SIGNING_ALLOWED` 改回允许签名。工程目前为了模拟器原型关闭了签名。
5. 打开 App。手动填写，或让系统相机打开 `lot://` 链接。确认页会写出地址、端口、指纹和配对码。已经配对时要再点“替换当前配对”才会发送。演示模式不会发送。这里没有跑过 Xcode，不能把系统信任评估或系统相机扫码当成已经在真机上成功。手机工程不再调用 macOS 专有的 `SecCertificateCopyValues`。

协议由桌面端 `src/main/remote/controlServer.ts` 提供。未配对的请求会被拒绝。
