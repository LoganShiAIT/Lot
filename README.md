# Lot

在 Mac 与 Windows 上运行个人 Agent，用一个持续的主对话调用本机工具、把执行类工作委派给本机执行宿主（DeepSeek Harness，命令行 `dsh`），并把进度和结果带回原对话。历史任务记录里可能还有 `kind: 'codex'` 的旧数据，读取与展示仍然识别。模型以云端 API 为主，预留本地模型服务接口，iOS App 后续接入。

**当前状态：Windows 端首版功能仍在（2026-10-27，W-01~W-09 + W-11）。2026-11-07 起同一套 Electron 代码有 Mac 窗口/菜单适配（未在 macOS 上复验）、常驻备忘栏，以及默认关闭的手机控制。手机控制启用后只监听 HTTPS，没有明文端口。证书指纹用来核对是哪一张证书；手机要连的局域网地址还必须写在证书里，有效期也要盖住现在。没有“信任所有证书”。打开局域网并生成配对码后，电脑可以显示本机二维码和可复制链接，里面只有地址、端口、指纹和一次性配对码。备忘版本是整数 `revision`，编辑时带 `baseRevision`，不是用 `updatedAt` 当版本。桌面备忘和对话输入在本地记住这次提交的文字版本：在途时不能再交一次；成功只清掉还没改过的正文和日期；失败或取消留着文字，也不会自动再发。这只保护输入框，不代替服务器上的 `clientKey`。iPhone 工程在 `ios/LotMobile`。这里没有 Xcode，Swift 没有编译，真机 TLS 和系统相机扫码都没有测过。`npm run pack:mac` 打出的是未签名 `.app`，没有在 Mac 上启动过。Mac 端整体验收（W-10）仍待在真机上执行。**

桌面开发在 Mac 和 Windows 上相同：`npm install`，`npm test`，`npm run typecheck`，`npm run dev`。`npm run build` 只编译到 `out/`，不打包。手机协议测试包含在 `npm test` 里，不会连接真实模型。

未签名的 Mac 包：`npm run pack:mac` 打 Apple Silicon 的 `.app` 并放在 `dist/mac/`，`npm run pack:mac:x64` 是 Intel 选项。这是 zip/目录，不是 DMG，没有签名，也没有公证。在 Linux 上打出这个目录不能当成已经在 Mac 上启动成功。仓库里没有应用图标，包会用 Electron 自带图标。不要把 `dist/` 提交进 Git。Windows 仍用原来的 `npm run dev` 和 `npm run build`。

iOS 的液态玻璃路径要使用 Xcode 26 和 iOS 26 SDK 构建，步骤见 [ios/README.md](ios/README.md)。工程文件里的 `LastUpgradeCheck` 仍是 1500，这只说明工程文件没有被 Xcode 26 升级过，不代表可以用更早的 Xcode 编译玻璃 API。这里没有编译过该工程。

先阅读 [项目目标与首版方案](HandoffDocs/tasks/personal-agent-desktop-v1/brief.md)。

| 文档 | 内容 |
| --- | --- |
| [项目目标与首版方案](HandoffDocs/tasks/personal-agent-desktop-v1/brief.md) | 目标、已确定范围、首版体验和待定问题 |
| [需求与验收标准](HandoffDocs/tasks/personal-agent-desktop-v1/spec.md) | 需要实现的行为及完整验收场景 |
| [设计草案](HandoffDocs/tasks/personal-agent-desktop-v1/design.md) | 主对话、执行任务、模型接口与 Codex 的关系 |
| [工作项](HandoffDocs/tasks/personal-agent-desktop-v1/tasks.md) | 后续工作拆分与当前进度 |
| [任务记录](HandoffDocs/tasks/personal-agent-desktop-v1/task.md) | 规划状态、文档归属与执行绑定 |
| [W-02 验证记录](HandoffDocs/tasks/personal-agent-desktop-v1/verify-w02-windows.md) | Windows 端 Codex app-server 实测协议要点与验证结论 |
| [手机与 Mac 原型说明](HandoffDocs/tasks/personal-agent-desktop-v1/verify-phone-mac.md) | 功能、最短验收、已测与未测、安全限制 |

规划文档通过私有 GitHub 仓库 [LoganShiAIT/Lot](https://github.com/LoganShiAIT/Lot) 进行版本管理。首版覆盖 macOS 与 Windows 双端：同一套 Electron + TypeScript 代码，Windows 端先行开发与验收，Mac 端阶段性适配复验。iOS App 仍为后续目标。
