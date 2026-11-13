# Spec Delta

## Purpose

让白名单中的 QQ 私聊和群，把文本送进已经绑定的那个 Lot 的对话，再把 Lot 的回复送回同一个 QQ 会话。官方机器人和可选的 NapCat 共用这一条进线和出线。

## ADDED Requirements

### Requirement: 官方机器人是默认适配器
用户打开 QQ 通道时，系统 SHALL 使用腾讯官方 QQ 机器人作为已启用的适配器。在用户另行打开之前，NapCat 适配器 MUST 保持关闭。

#### Scenario: 通道从官方机器人开始
- **WHEN** 用户启用 QQ 通道，且没有启用 NapCat
- **THEN** 只有官方机器人适配器去连接
- **AND** NapCat 保持未连接

### Requirement: 两条适配器共用一条进线和一条出线
系统 SHALL 把一条允许进入的官方机器人文本，和一条允许进入的 NapCat OneBot v11 文本，收成同一种入站消息。系统 SHALL 经收到该消息的那条适配器，把 Lot 的回复送回去。

#### Scenario: 两种文本以同样的方式进入
- **WHEN** 一条允许的官方文本和一条允许的 NapCat 文本各自绑定了一个 Lot
- **THEN** 两者都成为所绑定 Lot 的一条用户消息
- **AND** 两条适配器都不另开对话

#### Scenario: 回复走收到消息的那条适配器
- **WHEN** Lot 为从某一条适配器进来的消息写出回复
- **THEN** 该回复从同一条适配器送出
- **AND** 送回同一个 QQ 会话

### Requirement: 不内置 NapCat
系统 MUST NOT 下载、打包或启动 NapCat。系统 SHALL 只连接用户已经配置的地址。

#### Scenario: 打开 NapCat 不会把它拉起来
- **WHEN** 用户启用 NapCat 适配器
- **THEN** 系统不启动 NapCat 进程
- **AND** 只有用户给出地址时系统才去连接

#### Scenario: 警告看得见
- **WHEN** 用户打开 NapCat 适配器
- **THEN** 设置中写明 NapCat 不是官方客户端、账号可能被封，并且只应使用专用小号

### Requirement: NapCat 只连本机
系统 SHALL 只接受回环地址上的 NapCat。两条 QQ 适配器都 MUST NOT 为 QQ 新开监听端口。

#### Scenario: 非回环地址被拒绝
- **WHEN** 用户保存的 NapCat 地址不是回环地址
- **THEN** 系统拒绝该地址
- **AND** NapCat 适配器不去连接

#### Scenario: QQ 不增加监听端口
- **WHEN** 任一适配器处于启用
- **THEN** Lot 不为 QQ 监听新端口

### Requirement: 一个 QQ 会话绑定一个已有 Lot
系统 SHALL 把每个 QQ 会话（一个私聊用户，或一个群）绑定到一个已经存在的 Lot。没有单独保存绑定时，系统 SHALL 使用 id 为 `default` 的 Lot。系统 MUST NOT 因一条 QQ 消息新建 Lot，也 MUST NOT 改窗口当前打开的 Lot。

#### Scenario: 未绑定的会话使用默认 Lot
- **WHEN** 允许进入的文本来自一个没有保存绑定的会话
- **THEN** 这段文本在 id 为 `default` 的 Lot 里处理

#### Scenario: 用户改选另一个 Lot
- **WHEN** 用户在设置里把该会话改绑到另一个已存在的 Lot
- **THEN** 该会话之后的文本在所选 Lot 里处理

#### Scenario: 不存在的 Lot 不能被绑上
- **WHEN** 用户选择一个不存在的 Lot id
- **THEN** 系统保留原来的绑定

#### Scenario: QQ 文本不新建 Lot
- **WHEN** QQ 文本要求新建一个人，或要求开始做事
- **THEN** 不新建 Lot
- **AND** 窗口打开的仍是用户原来打开的那个 Lot

### Requirement: 白名单决定谁可以进入
系统 SHALL 只接受该适配器白名单内用户的私聊文本。系统 SHALL 只接受该适配器白名单内的群，且文本 @ 了这个机器人。白名单为空时，系统 SHALL 不接受任何 QQ 文本。只在一个适配器上允许的标识，MUST NOT 使另一个适配器上的同一标识也被接受。

#### Scenario: 白名单内的私聊进入
- **WHEN** 白名单中的用户发来私聊文本
- **THEN** 这段文本送进所绑定的 Lot

#### Scenario: 名单外的人被丢弃
- **WHEN** 不在该适配器白名单上的用户发来私聊文本
- **THEN** 没有任何 Lot 的对话收到这段文本

#### Scenario: 白名单中的群仍要 @
- **WHEN** 文本来自白名单中的群，且没有 @ 这个机器人
- **THEN** 没有任何 Lot 的对话收到这段文本

#### Scenario: 空白名单谁都不收
- **WHEN** 白名单里没有用户也没有群
- **THEN** 没有任何 QQ 文本送进 Lot

#### Scenario: 另一条适配器不继承名单
- **WHEN** 某个标识只在官方机器人的白名单上
- **THEN** NapCat 上的同一标识不被接受

### Requirement: 只送入纯文本
系统 SHALL 送入一条允许消息里的纯文本。没有纯文本的 QQ 消息，系统 MUST NOT 把它存成用户消息。

#### Scenario: 图片被忽略
- **WHEN** 一个允许的会话发来没有纯文本的消息
- **THEN** 所绑定的 Lot 不增加用户消息

### Requirement: 同一个入站编号只存一次
系统 SHALL 为一个入站 QQ 消息编号只保存一条用户消息。同一编号再次送达时，MUST NOT 再增加一条用户消息。

#### Scenario: 网关把同一条消息送了两次
- **WHEN** 同一个入站消息编号再次被收到
- **THEN** 所绑定的 Lot 里仍只有一条对应该编号的用户消息

### Requirement: 回复回到同一个会话
系统 SHALL 把为这条入站消息写出的助手正文送回同一个 QQ 会话。这条消息如果开出一次执行，系统 SHALL 把后来写入该 Lot 的执行结果也送回同一个会话。系统 MUST NOT 把工具输出发到 QQ。

#### Scenario: 对话回复送回
- **WHEN** 所绑定的 Lot 为这段 QQ 文本写出助手回复
- **THEN** 同一个 QQ 会话收到这段回复

#### Scenario: 执行结果送回
- **WHEN** 这段 QQ 文本开出一次执行，并且该执行后来把结果写入这个 Lot
- **THEN** 同一个 QQ 会话收到该结果

#### Scenario: 工具输出留在 Lot
- **WHEN** Lot 在处理这段 QQ 文本时记下一条工具结果
- **THEN** 该工具结果不发到 QQ

### Requirement: 密钥与 API Key 放在一起
系统 SHALL 把官方应用密钥和 NapCat 访问令牌存在与模型 API Key 相同的本机设置记录里。系统 MUST NOT 把这些密钥写入消息、任务正文、任务事件，或发给 QQ 的文字。

#### Scenario: 密钥存在设置里
- **WHEN** 用户保存官方应用密钥或 NapCat 访问令牌
- **THEN** 该值写入本机设置记录
- **AND** 不写入对话

#### Scenario: 回复带不出密钥
- **WHEN** 系统发送一条 QQ 回复或一条失败通知
- **THEN** 文字中不含官方应用密钥、NapCat 访问令牌或模型 API Key

### Requirement: 失败不把用户文本再存一遍
所绑定的 Lot 无法给出回复时，系统 SHALL 向该 QQ 会话发送一条短的失败通知。系统 MUST NOT 把那段用户文本再存一条。

#### Scenario: 模型调用失败
- **WHEN** 入站文本已经保存，而回复无法产生
- **THEN** 该 QQ 会话收到一条失败通知
- **AND** 这个 Lot 里对应该入站编号的用户消息仍只有一条

### Requirement: 手机配对保持原样
配置 QQ 通道时，系统 MUST NOT 改变手机配对、手机发消息的准入，或手机控制的路径。

#### Scenario: QQ 设置不改写手机设置
- **WHEN** 用户保存 QQ 设置
- **THEN** 已保存的手机配对和手机控制设置保持不变

### Requirement: 测试不接触 QQ
系统 SHALL 用 QQ 网关和 OneBot 的替身覆盖白名单、绑定、密钥不外泄和回复去向。这些检查 MUST NOT 依赖真实 QQ 账号或正在运行的 NapCat。

#### Scenario: 自动检查使用替身
- **WHEN** 本通道的自动测试运行
- **THEN** 它们不连接 QQ，也不连接 NapCat
