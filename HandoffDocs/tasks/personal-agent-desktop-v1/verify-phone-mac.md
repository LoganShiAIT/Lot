# 手机控制与 Mac 原型：功能、已测、未测、安全限制

验收走当前仓库的 Electron 代码和 `ios/LotMobile`。不要用 `origin/mac-implementation` 做这次验收。那条分支换成了另一套执行后端，并重写了桌面壳。

## 功能

- 桌面备忘栏：记下、搜索、未完成 / 逾期 / 已完成、完成、撤销。对话里的「记一下」仍在。
- 进行中或待核对的任务停在对话上方。
- Mac 仅在 `darwin` 上使用应用菜单、模板托盘图标和隐藏标题栏。关窗不退出，Windows 也一样。
- 手机控制默认关闭。不开「允许局域网」时只监听 `127.0.0.1`。打开后才监听所有网卡，并显示一个给手机填的局域网地址。
- 配对码 8 位、5 分钟、成功后作废。电脑只存令牌哈希。手机把令牌放进钥匙串。
- 已配对的手机可以看主对话、任务和备忘，也可以记备忘、完成和撤销。发消息、把「帮我做」交给 Codex，要分别再打开开关。
- 关掉这两个开关后，已经配对的手机不能继续发消息或发起执行，备忘读写仍可用。关掉「启用手机控制」后端口不再监听。
- iPhone 工程里的「只看演示」不建立连接，也不发请求。连上之后顶部会区分正在读取、已连接和连不上；断线时列表仍留着上次读到的内容，并可以重试。
- iPhone 的液态玻璃来自 iOS 26 SDK 的 `glassEffect`、`GlassEffectContainer` 和 `buttonStyle(.glass)`，只用在连接条和按钮上。备忘正文、对话和任务内容两边都是同一块实底。部署目标仍是 iOS 17。iOS 17–25 的这些按钮和连接条是实色，不是模糊仿玻璃。构建这条路径需要 Xcode 26。
- 手机停止任务时，只有电脑把状态写成停止或失败才叫已确认。执行中的任务在 `turn/completed` 到来之前仍显示原状态。没有逐次审批队列，也没有「催一下」。
- 备忘可以放进对话输入框。点发送之后，消息和因此创建的任务才带上这条备忘的 id；备忘不会因此自动完成。同一 `clientKey` 的重复提交返回原来的备忘。这是数据文件里的去重，不是输入框自己的保护。
- 桌面备忘栏和对话输入框另有一层本地草稿：同一次还没返回时，再点记下或发送会被拒绝。返回成功时，只有正文和到期时间都还是提交出去的那一版才清空。中途改了字或日期，旧的成功回执留着新内容。失败或取消留着文字，不会自动再发，也不会把后一次请求清掉。取消只结束本地这次等待，不会撤回已经写进数据文件的内容。编辑备忘时，若保存成功但输入框里又有了更新的字，下一次保存带上刚写成功的 `revision`。手机协议里的字段是 `baseRevision`，不是 `baseUpdatedAt`。

## 最短启动

桌面（Windows 与 Mac 同一套命令，需要 Node.js 22）：

```bash
npm install
npm test
npm run dev
```

手机连这台电脑：

1. 电脑和手机连同一个 Wi-Fi。
2. 桌面打开「手机」，启用控制，再打开「允许局域网」。
3. 把屏幕上的地址和端口填进 App。不要填 `127.0.0.1`。
4. 生成配对码，在手机上输入。大约 5 分钟，用一次。
5. Windows 若弹出防火墙，允许当前网络上的 Node / Electron。没有安装包；`npm run build` 之后用 `npx electron .` 打开的是同一程序。

iPhone 工程要用带 iOS 26 SDK 的 Xcode 26 构建。GitHub 文档里的标准托管标签是 `macos-26`；该镜像说明（macos-26-arm64）列出默认 Xcode 26.6，以及 iOS 26.5 模拟器 iPhone 17。`.github/workflows/verify.yml` 只在 pull_request 上跑这一次：桌面 `npm test` / `typecheck` / `build`，`ios/LotLogic` 的 `swift test`，以及无签名的 `xcodebuild`。没有在 Linux 上编译 Swift。本机手动命令：

```bash
cd ios/LotLogic && swift test
xcodebuild -project ios/LotMobile/LotMobile.xcodeproj -scheme LotMobile -destination 'platform=iOS Simulator,OS=26.5,name=iPhone 17' -configuration Debug CODE_SIGNING_ALLOWED=NO build
```

真机需要自己的 Development Team，并允许签名。工程里为了模拟器原型关闭了签名。

## 已测

2026-11-07，Linux，Node 22。没有连接真实模型，也没有读取本机密钥。

- 当时的 `npm test` 是 16 项。下面 2026-11-08 的记录才是当前套件，不要把 16 当成现在的结果。
- `npm run typecheck` 通过。
- `npm run build` 通过。
- 真实 HTTP：未配对 401；配对后读取状态、对话、备忘；备忘写入、完成、撤销；错误码、数字配对码、空内容、非法到期时间、超大正文 413、坏 JSON、数组正文；查询串里的令牌不能代替请求头；`/v1/exec` 与 `/v1/settings` 为 404；路径里的 `..` 不会读文件；同一配对码第二次失败；解除一台设备后另一台仍可用；服务停止后连接失败，用同一令牌重新监听可以读回备忘；关掉发消息和发起执行后，旧令牌发「帮我做」得到 403，处理函数不会被调用；只关发起执行时普通消息仍可发送。
- 状态和错误响应里不出现测试用的模型密钥，也不出现配对码。
- 尚未执行就被电脑标成停止时，停止回执 `confirmed` 为 true。执行中的任务若状态没变，回执 `confirmed` 为 false，正文写明还不能当成已经停止，也不会撤销已有修改。
- 处理函数抛出含密钥的错误时，HTTP 正文是「请求无法处理」。
- 给手机看的地址：docker0 `172.17.0.1` 排在前面时，选中的是 `192.168.1.20`，不是网桥地址。
- 回环监听的实际绑定地址包含 `127.0.0.1`。
- 桌面「手机」面板在 Linux 上点过：启用控制、不打开局域网时，文案写明现在只监听 `127.0.0.1`，这是电脑自己，填到手机上会连到手机自己。

## 未测

- 没有 `swiftc` / Xcode。对照过 Apple 文档：[glassEffect(_:in:)](https://developer.apple.com/documentation/swiftui/view/glasseffect(_:in:))、[Applying Liquid Glass to custom views](https://developer.apple.com/documentation/swiftui/applying-liquid-glass-to-custom-views)、[Adopting Liquid Glass](https://developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass)、[UIDesignRequiresCompatibility](https://developer.apple.com/documentation/bundleresources/information-property-list/uidesignrequirescompatibility)。`glassEffect`、`GlassEffectContainer`、`buttonStyle(.glass)` 和 `.regular.interactive()` 写在 `#available(iOS 26.0, *)` 里。这不是编译结果，Xcode 26 构建没有在这里跑过。
- 没有在 macOS 上打开 Electron，因此 Mac 菜单、模板托盘图标、隐藏标题栏和通知没有运行验收。
- 这一轮没有在 Windows 上点界面。关窗不退出和 Codex 的 `shell: win32` 仍是代码路径，不是这次的运行结果。
- 没有真机配对，没有验证钥匙串在未签名模拟器里是否写入成功。写入失败时界面会说明，重启后需要重新配对。
- 没有让手机和电脑走真实 Wi-Fi，也没有验证系统防火墙弹窗。

## 2026-11-07 安全复核

这一轮在 Linux 上 `npm test` 为 56 项，`npm run typecheck` 和 `npm run build` 通过。其中 8 项是审阅后放进仓库的本地草稿状态机（初稿 7 项，另加「改走又改回仍算新修订」），8 项覆盖桌面输入框适配：在途拒绝重入、成功只清未改过的正文和日期、失败沿用同一把 `clientKey`、旧回执不覆盖新请求、换备忘关联不会被旧成功清掉。状态机来自 ZCode/GLM 初稿；到期时间、`clientKey` 和备忘 id 是仓库里的适配，不是那份初稿原有的。写盘失败会把内存改动撤掉，同一把 clientKey 可以再试。半截 JSON 会在改内存之前拒绝写入。备忘版本是单调整数 `revision`，编辑请求带 `baseRevision`。同一毫秒里的 30 次修改不会互相覆盖。已配对请求不再占用每分钟 30 次的匿名额度。模型返回 500 时用户消息只留一条，同一把钥匙再发不会重复。工程结构测试用 Python 读了 Info.plist，并核对 pbxproj：手机目标里的 Swift 文件和磁盘一致，`LotLogic` 本地包路径是 `../LotLogic`，URL scheme 是 `lot`，部署目标是 iOS 17。`LastUpgradeCheck` 仍是 1500。工作流仍是 `macos-26` 上的 `npm test`、`swift test` 和 iPhone 17 / iOS 26.5 模拟器，这次没有访问 Actions。

Xcode 没有在这里运行，Swift 工程没有编译。真机 TLS、系统信任评估和系统相机扫码都没有测。`npm run pack:mac` 的 Apple Silicon `.app` 未签名，也没有在 Mac 上启动。

`npm run pack:mac` 用 `@electron/packager` 打出未签名的 Apple Silicon `.app`。二进制是 Mach-O arm64，包标识是 `local.lot.desktop`，没有 `_CodeSignature`，也没有做 DMG。这个包没有在 Mac 上启动过。317MB 的 zip 没能放进交付目录，需要的话在本机重新执行 `npm run pack:mac`。Intel 用 `npm run pack:mac:x64`。Windows 的开发命令没有改。

握手实际连的是 127.0.0.1，以及查找结果被固定到 127.0.0.1 的 `lot.local`。不在证书里的域名会在这次握手里被拒绝。`192.0.2.20` 只拿来调用 Node 的 `checkServerIdentity`，对象是服务器出示的那张证书；没有向这个地址发起连接，也没有手机参与。过期证书、另一张证书、损坏文件和删不掉的旧文件都有测试。配对链接的解析测试拒绝明文、多余字段和回环地址。没有访问 Actions，也没有把 CI 写成通过。Swift 只增加了源码和纯逻辑测试，没有 Xcode 编译。

修过的问题：

- 数据文件里混进 `null` 记录，或序号不是非负整数时，下一次写入会崩。现在只保留对象记录，坏序号回到默认值。这是原有存储路径上的问题。
- 手机停止一个还没有执行端回合的任务时，会把已经完成或失败的记录改成停止。现在只改排队、执行中、需要回答和待核对。这是本 PR 的手机停止路径引入的。

复核后没有改行为的结论：

- 配对码来自 `crypto.randomInt`，8 位，5 分钟，成功后作废。同一来源地址每分钟 8 次配对尝试，第 9 次返回 429，并且不会提前消耗正确的码。
- 响应不带 `Access-Control-Allow-Origin`。令牌只从 `Authorization` 读取，状态正文里不出现令牌。
- `clientKey` 不是凭据。未配对时不能用它创建备忘。同一把钥匙返回原来的备忘，不改内容。已经配对的设备本来就能列出全部备忘，撞上一把钥匙不会多看到清单之外的数据。
- 关掉发起执行后，「帮我做」在进入模型之前被拒绝。允许发消息时，原有的只读文件工具和备忘工具仍然可用，这不会创建 Codex 任务。
- 删掉备忘不会删掉已经写下的对话。之后的新消息不会再挂上这个 id。
- 聊天处理失败只进入一次，不会自动再请求。

还留着的风险：证书是本机自签。防中间人靠你核对 SHA-256 指纹，不是靠系统里已经信任的证书机构。苹果 TN2232 写明，一旦用 useCredential 放行，系统不再采用信任对象原来的评估结果。所以手机先核对指纹，再把这张叶子证书设成唯一锚点，用 SecPolicyCreateSSL 按本次主机名做系统评估；评估失败就取消，不会放行。换一张证书但人没有重新核对，不能算防住了中间人。这张自签叶子证书被 iOS 当成锚点之后，系统评估会不会因为 CA 位而失败，这里没有 Xcode，不能下结论。失败时连接会被取消，不会改成接受。默认仍然只绑定 127.0.0.1，不打开路由端口，也不使用云中继。系统相机扫码也没有在真机上试过。

## 安全限制

- 默认不监听局域网。打开之后只有 HTTPS，没有明文端口。证书由 Node 的 WebCrypto 生成 EC P-256。叶子证书 DER 的 SHA-256 是证书身份，显示在电脑上，不从接口下发。
- 主机名是另一件事。Node 的 `checkServerIdentity` 要求请求的地址写在使用者可选名称里。新证书会带上当时的局域网地址和 `127.0.0.1`。测试把 TCP 指到 `127.0.0.1`，再用 `192.0.2.20` 这种测试地址做主机名检查。这证明了策略，不是一部手机连上了局域网。地址不在证书里时，电脑不给二维码，并提示更换证书。
- 有效期也单独检查。过期证书在 Node 握手里会被拒绝，已有文件不会被悄悄换成另一张。损坏或只有一半的文件会删掉后重做，并标明身份已经变了。更换证书会换指纹；旧文件删不掉时不会假装已经换过。
- 手机拒绝 `http://`。配对链接只接受 `lot://pair`，字段只有版本、地址、端口、指纹和 8 位配对码。多出来的参数、网址、`127.0.0.1` 和错指纹都会失败，解析本身不会去访问那个地址。
- 不要在系统里选择信任所有证书，也不要跳过验证。第一次看到证书就自动记住，不能当成防中间人。二维码扫到以后还要在手机上点确认，确认前不发送配对码。
- `127.0.0.1`、`localhost` 和 `127.` 开头的地址在手机上会被拒绝。那是手机自己。
- 模型密钥留在电脑的本地数据里，手机协议不返回它。桌面读取设置时用的是副本，掩码不会写回密钥。
- 没有远程命令接口。手机不能追加已有 Codex 任务。停止已有任务不需要「发起执行」开关。
- 发消息和发起执行的开关存在服务进程上。保存设置时会停掉旧监听再用新开关启动。旧令牌还在，但越权请求会被拒绝。
- 令牌只以 SHA-256 存在电脑上。手机端放在钥匙串，不放进 UserDefaults。地址和端口会记在 UserDefaults，这两项不是密钥。
- 展示的局域网地址会跳过 docker、WSL、虚拟网卡和常见 VPN 网卡。跳过之后如果一个地址都没有，界面会说明没找到，而不是拿网桥地址充数。
- iOS 的 `NSAllowsLocalNetworking` 仍在，没有打开任意网站访问。自签证书不靠这条例外放行。`SecCertificateCopyValues` 和 `kSecPropertyKey*` 只在 macOS，已经从手机工程删掉。iOS 路径用的是 `SecTrustCopyCertificateChain`、`SecCertificateCopyData`、`SecPolicyCreateSSL`、`SecTrustSetAnchorCertificates`、`SecTrustSetAnchorCertificatesOnly`、`SecTrustSetNetworkFetchAllowed` 和 `SecTrustEvaluateWithError`，外加 CryptoKit 的 SHA-256。指纹不符就取消，不会先把别人的证书设成锚点。评估不通过也不会 `useCredential`。
- 已经配对的手机打开另一条链接时，确认页变成“替换当前配对”。普通确认不会发送。演示模式只显示链接，不发请求。同一个链接再打开不会把 5 分钟计时重置。用过的配对码会拒绝。这些规则有 Node 测试；Swift 源里有同样的测试，没有编译。
- 更换证书会写新的密钥文件、解除全部手机并重启监听。旧手机要重新对照指纹、重新配对。解除配对会清掉手机上的令牌。
