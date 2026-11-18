// Lot 主进程：窗口(关窗驻留) + 托盘 + 系统通知 + 手机控制（默认关闭）
import { app, BrowserWindow, Tray, Menu, Notification, ipcMain } from 'electron'
import { join } from 'node:path'
import { Agent, type TaskExecutor } from './agent'
import { LotStore, MemoConflict, mergeSettings, type Settings, type Task } from './store/store'
import { maybeCompactIdle } from './agent/compaction'
import { HarnessManager } from './harness/manager'
import { loadAppIcon, loadTrayTemplate } from './utils/icon'
import primaryIcon from './assets/mark-primary.png?asset'
import monoIcon from './assets/mark-mono.png?asset'
import { lanIPv4, pairHostForDisplay, quitWhenLastWindowCloses, remoteBindHost, usesMacAppMenu } from './platform'
import { buildPairLink, explainPhoneTarget } from './remote/pairLink'
import QRCode from 'qrcode'
import { ControlServer, statusAfterLocalStop } from './remote/controlServer'
import { acceptInbound, publishExecutionResult, type QqRunChat } from './qq/ingress'
import { NapCatClient } from './qq/napcat'
import { OfficialGateway, exchangeOfficialToken, postOfficialMessage } from './qq/official'
import { parseOfficial } from './qq/parse'
import { DEFAULT_AGENTQ_CALLBACK_PORT } from './qq/settings'
import { nodeSocket } from './qq/socket'
import type { QqSenders } from './qq/egress'
import { AgentqWebhookServer } from './qq/webhook'
import { formatFingerprint } from './remote/tlsMaterial'

if (process.env.LOT_USER_DATA) {
  app.setPath('userData', process.env.LOT_USER_DATA)
}

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let store: LotStore
let agent: Agent
let harness: HarnessManager
let control: ControlServer | null = null
let dataDir = ''
let remoteError = ''
let isQuitting = false

function showWindow(): void {
  if (!mainWindow) return createWindow()
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function installMacMenu(): void {
  if (!usesMacAppMenu()) return
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { label: '设置', accelerator: 'Command+,', click: () => openUi('settings') },
        { label: '写备忘', accelerator: 'Command+Shift+M', click: () => openUi('memo') },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: '窗口',
      submenu: [
        { label: '显示主窗口', accelerator: 'Command+1', click: () => showWindow() },
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { role: 'front' }
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function openUi(target: 'settings' | 'phone' | 'memo'): void {
  showWindow()
  send('ui:open', target)
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 880,
    minHeight: 560,
    title: 'Lot',
    icon: loadAppIcon(primaryIcon),
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 14 } }
      : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })
  // W-08：关窗不退出，任务由主进程继续管理；托盘可再打开
  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault()
      mainWindow?.hide()
    }
  })
  mainWindow.on('closed', () => {
    mainWindow = null
  })
  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function createTray(): void {
  const image = loadTrayTemplate(monoIcon)
  tray = new Tray(image)
  tray.setToolTip('Lot')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '显示 Lot', click: () => showWindow() },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          isQuitting = true
          app.quit()
        }
      }
    ])
  )
  tray.on('click', () => showWindow())
}

function notifyTask(task: Task): void {
  if (!['completed', 'failed', 'stopped', 'needs_input', 'pending_check'].includes(task.status)) return
  const label: Record<string, string> = {
    completed: '任务完成',
    failed: '任务失败',
    stopped: '任务已停止',
    needs_input: '需要你的输入',
    pending_check: '任务状态待核对'
  }
  const body = task.status === 'needs_input' ? (task.pending_prompt ?? task.instruction) : (task.summary ?? task.error ?? task.instruction)
  const n = new Notification({
    title: `Lot · ${label[task.status]}`,
    body: body.slice(0, 120)
  })
  n.on('click', () => {
    showWindow()
    send('ui:open', `lot:${task.conversation_id}`)
  })
  n.show()
}

function send(channel: string, ...args: unknown[]): void {
  mainWindow?.webContents.send(channel, ...args)
}

function remoteSnapshot() {
  const remote = store.getSettings().remote!
  return {
    running: control !== null,
    host: control?.host ?? remoteBindHost(remote.allowLan),
    port: control?.listeningPort() ?? remote.port,
    displayHost: pairHostForDisplay(remote.allowLan),
    enabled: remote.enabled,
    allowLan: remote.allowLan,
    allowPhoneChat: remote.allowPhoneChat,
    allowPhoneDelegate: remote.allowPhoneDelegate,
    pair: control?.currentPairCode() ?? null,
    fingerprint: control ? formatFingerprint(control.fingerprint()) : '',
    devices: store.listDeviceSummaries(),
    error: remoteError
  }
}

async function presentRemote() {
  const snap = remoteSnapshot()
  const certificateIps = control?.certificateIps() ?? []
  const target = explainPhoneTarget({
    allowLan: snap.allowLan,
    lanIp: snap.allowLan ? lanIPv4() : null,
    certificateIps,
    expired: control?.certificateExpired() ?? false
  })
  const notice = control?.certificateNotice() ?? ''
  let pairLink = ''
  let pairQr = ''
  if (target.host && snap.pair && control) {
    pairLink = buildPairLink({
      host: target.host,
      port: snap.port,
      fingerprint: control.fingerprint(),
      code: snap.pair.code
    }) ?? ''
    if (pairLink) {
      try {
        pairQr = await QRCode.toDataURL(pairLink, { errorCorrectionLevel: 'M', margin: 1, width: 280 })
      } catch {
        pairQr = ''
      }
    }
  }
  return {
    ...snap,
    certificateIps,
    phoneHost: target.host,
    phoneMessage: [notice, target.message].filter(Boolean).join(' '),
    pairLink,
    pairQr
  }
}

async function applyRemote() {
  if (control) {
    await control.stop()
    control = null
  }
  remoteError = ''
  const remote = store.getSettings().remote!
  if (!remote.enabled) return presentRemote()
  const lan = remote.allowLan ? lanIPv4() : null
  const server = new ControlServer({
    store,
    tlsDir: dataDir,
    sanIps: lan ? [lan] : [],
    host: remoteBindHost(remote.allowLan),
    port: remote.port,
    allowPhoneChat: remote.allowPhoneChat,
    allowPhoneDelegate: remote.allowPhoneDelegate,
    version: app.getVersion(),
    onChat: (text, memoId, clientKey) =>
      runChat(text, { lotId: 'default', allowDelegate: remote.allowPhoneDelegate, source: 'phone', memoId, clientKey }),
    onMemo: () => send('memo:update', memoViews()),
    onStopTask: async (id) => {
      const task = store.getTask(id)
      if (!task) throw new Error('任务不存在')
      if (!task.thread_id || !task.turn_id) {
        const next = statusAfterLocalStop(task.status)
        if (next !== task.status) {
          const updated = store.updateTask(id, { status: next as Task['status'] })
          if (updated) send('task:update', updated)
        }
        return
      }
      await harness.stop(id)
    }
  })
  try {
    await server.start()
    control = server
  } catch (err) {
    remoteError = err instanceof Error ? err.message : String(err)
  }
  return presentRemote()
}

function memoViews() {
  return store.listMemos().map((memo) => ({ ...memo, links: store.linksForMemo(memo.id) }))
}

function lotViews() {
  return store.listLots().map((lot) => ({ id: lot.id, name: lot.name, background: lot.background, created_at: lot.created_at }))
}

/** 执行通道：任务挂在请求它的 Lot 名下；追加和回答打到原会话。 */
function lotExecutor(): TaskExecutor {
  return {
    start: (instruction, cwd, meta) => {
      const task = store.createTask({
        conversation_id: meta?.lotId ?? 'default',
        kind: 'harness',
        title: meta?.title?.slice(0, 60) || instruction.slice(0, 60),
        instruction,
        cwd,
        memo_id: meta?.memoId
      })
      void harness.startTask(task).catch((err: Error) => {
        const current = store.getTask(task.id)
        if (current && (current.status === 'queued' || current.status === 'running')) {
          const updated = store.updateTask(task.id, { status: 'failed', error: err.message })
          if (updated) {
            send('task:update', updated)
            notifyTask(updated)
          }
        }
      })
      return task
    },
    append: (taskId, text) => harness.append(taskId, text),
    reply: (taskId, text) => harness.reply(taskId, text)
  }
}

function runChat(
  text: string,
  opts: { lotId: string; allowDelegate: boolean; source: 'desktop' | 'phone' | 'qq'; memoId?: string; clientKey?: string }
): Promise<void> {
  return (async () => {
    try {
      await agent.chat(
        text,
        (ev) => {
          if (ev.type === 'user') send('chat:user', ev.message)
          else if (ev.type === 'delta') send('chat:delta', ev.lotId, ev.text)
          else if (ev.type === 'tool_start') send('chat:tool', { phase: 'start', lotId: ev.lotId, name: ev.name, args: ev.args })
          else if (ev.type === 'tool_result') send('chat:tool', { phase: 'result', lotId: ev.lotId, name: ev.name, ok: ev.ok, output: ev.output })
        },
        lotExecutor(),
        opts
      )
      send('chat:done')
      send('memo:update', memoViews())
    } catch {
      send('chat:error', opts.lotId, '模型没有回复。这句话已经留在对话里，再发送同一句不会另写一条。')
      throw new Error('chat failed')
    }
  })()
}

/** 空闲压缩检查：每个 Lot 各自看空闲时钟和水位，够长才做一次压缩，其余情况静默跳过。 */
function compactTick(): void {
  void maybeCompactIdle(store, agent.getModelConfig(), { isBusy: () => agent.isBusy() })
}

let officialQq: OfficialGateway | null = null
let napcatQq: NapCatClient | null = null
let agentqWebhook: AgentqWebhookServer | null = null
let agentqWebhookStopping: Promise<void> | null = null

function qqSenders(): QqSenders {
  return {
    official: { send: (session, text) => { void officialQq?.send(session, text) } },
    napcat: { send: (session, text) => { napcatQq?.send(session, text) } }
  }
}

const qqChat: QqRunChat = (text, opts) => runChat(text, opts)

function stopQq(): void {
  officialQq?.stop()
  napcatQq?.stop()
  if (agentqWebhook) {
    const prev = agentqWebhook
    agentqWebhook = null
    agentqWebhookStopping = prev.stop().catch(() => undefined)
  }
  officialQq = null
  napcatQq = null
}

/** 官方默认连出网关；NapCat 仅在打开且地址为回环时作为客户端连接（NapCat 不监听新端口）；AgentQ 已启用时在本地回环 127.0.0.1 监听 Webhook 回调端口。 */
function startQq(): void {
  stopQq()
  officialQq = new OfficialGateway({
    settings: () => {
      const qq = store.getSettings().qq
      return { enabled: qq.enabled, appId: qq.official.appId, appSecret: qq.official.appSecret }
    },
    exchange: exchangeOfficialToken,
    open: nodeSocket,
    post: postOfficialMessage,
    onEvent: (payload) => {
      const parsed = parseOfficial(payload)
      if (!parsed) return
      officialQq?.noteInbound(parsed.session, parsed.messageId)
      void acceptInbound(store, parsed, qqChat, qqSenders())
    }
  })
  napcatQq = new NapCatClient({
    settings: () => {
      const qq = store.getSettings().qq
      return { enabled: qq.enabled, napcat: qq.napcat }
    },
    open: nodeSocket,
    onEvent: (inbound) => {
      void acceptInbound(store, inbound, qqChat, qqSenders())
    }
  })
  const qq = store.getSettings().qq
  if (!qq.enabled) return
  void officialQq.start()
  if (qq.napcat.enabled) napcatQq.start()
  if (qq.agentq?.enabled) {
    const webhook = new AgentqWebhookServer({
      store,
      senders: qqSenders,
      runChat: qqChat,
      secret: () => store.getSettings().qq.agentq.webhookSecret,
      port: qq.agentq.callbackPort || DEFAULT_AGENTQ_CALLBACK_PORT,
      log: (line) => console.info(line)
    })
    agentqWebhook = webhook
    const prevStop = agentqWebhookStopping ?? Promise.resolve()
    void prevStop
      .then(() => {
        if (agentqWebhook !== webhook) return
        return webhook.start()
      })
      .catch((err: Error) => {
        console.warn(`[qq-agentq] Webhook 本地回环监听启动失败: ${err.message}`)
      })
  }
}

function registerIpc(): void {
  ipcMain.handle('app:info', () => ({
    platform: process.platform,
    version: app.getVersion(),
    macMenu: usesMacAppMenu(),
    dataWarning: store.readError() ?? ''
  }))
  ipcMain.handle('chat:history', (_e, lotId?: string) => agent.getHistory(lotId ?? 'default'))
  ipcMain.handle('task:list', () => store.listTasks())
  ipcMain.handle('lot:list', () => lotViews())
  ipcMain.handle('lot:create', (_e, name: string, background: string) => {
    try {
      const lot = store.createLot(name, background)
      send('lot:update', lotViews())
      return { ok: true, lot: { id: lot.id, name: lot.name, background: lot.background, created_at: lot.created_at } }
    } catch (err) {
      return { ok: false, detail: (err as Error).message }
    }
  })
  ipcMain.handle('settings:get', () => {
    const settings = store.getSettings()
    return {
      ...settings,
      model: settings.model ? { ...settings.model } : null,
      harness: settings.harness ? { ...settings.harness } : undefined
    }
  })
  ipcMain.handle('settings:save', (_e, patch: Partial<Settings>) => {
    store.saveSettings(mergeSettings(store.getSettings(), patch ?? {}))
    startQq()
    return true
  })
  ipcMain.handle('remote:status', () => presentRemote())
  ipcMain.handle('remote:configure', async (_e, patch: Settings['remote']) => {
    store.saveSettings(mergeSettings(store.getSettings(), { remote: patch }))
    return applyRemote()
  })
  ipcMain.handle('remote:issueCode', async () => {
    if (!control) return { ok: false, detail: '请先启用手机控制', status: await presentRemote() }
    return { ok: true, pair: control.issuePairCode(), status: await presentRemote() }
  })
  ipcMain.handle('remote:rotateCert', async () => {
    if (!control) return { ok: false, detail: '请先启用手机控制', status: await presentRemote() }
    const remote = store.getSettings().remote!
    const lan = remote.allowLan ? lanIPv4() : null
    await control.rotateCertificate(lan ? [lan] : [])
    store.revokeAllDevices()
    const status = await applyRemote()
    return { ok: true, status }
  })
  ipcMain.handle('remote:revoke', async (_e, id: string) => {
    const ok = store.revokeDevice(id)
    return { ok, status: await presentRemote() }
  })
  ipcMain.handle('model:configured', () => agent.getModelConfig() !== null)
  ipcMain.handle('task:stop', async (_e, taskId: string) => {
    try {
      await harness.stop(taskId)
      return { ok: true }
    } catch (err) {
      return { ok: false, detail: (err as Error).message }
    }
  })

  ipcMain.handle('memo:list', () => memoViews())
  ipcMain.handle('memo:add', (_e, content: string, dueAt?: string, clientKey?: string) => {
    const m = store.addMemo(content, { due_at: dueAt, source: 'manual', clientKey })
    send('memo:update', memoViews())
    return { ...m, links: store.linksForMemo(m.id) }
  })
  ipcMain.handle('memo:update', (_e, id: string, patch: { content?: string; dueAt?: string | null; baseRevision?: number }) => {
    try {
      const m = store.updateMemo(id, { content: patch?.content, due_at: patch?.dueAt }, patch?.baseRevision)
      if (!m) return { ok: false, detail: '没有这条备忘' }
      send('memo:update', memoViews())
      return { ok: true, memo: { ...m, links: store.linksForMemo(m.id) } }
    } catch (err) {
      const conflict = err instanceof MemoConflict
      return { ok: false, conflict, detail: err instanceof Error ? err.message : '没有保存' }
    }
  })
  ipcMain.handle('memo:complete', (_e, id: string) => {
    const m = store.completeMemo(id)
    send('memo:update', memoViews())
    return m
  })
  ipcMain.handle('memo:reopen', (_e, id: string) => {
    const m = store.reopenMemo(id)
    send('memo:update', memoViews())
    return m
  })
  ipcMain.handle('memo:delete', (_e, id: string) => {
    const ok = store.deleteMemo(id)
    send('memo:update', memoViews())
    return ok
  })

  ipcMain.on('chat:send', (_e, text: string, lotId?: string, memoId?: string, clientKey?: string) => {
    void runChat(text, { lotId: lotId ?? 'default', allowDelegate: true, source: 'desktop', memoId, clientKey }).catch(() => undefined)
  })
}

app.whenReady().then(async () => {
  dataDir = app.getPath('userData')
  store = new LotStore(dataDir)
  agent = new Agent(store)
  harness = new HarnessManager(store)
  harness.onUpdate((task) => {
    send('task:update', task)
    notifyTask(task)
  })
  harness.onAssistantLine((task, text, messageId) => {
    publishExecutionResult(store, task.id, text, qqSenders(), messageId)
  })
  // W-08/AC-08：重启后上次运行中的任务标待核对，不虚构终态，也不自动重放；
  // 各自在所属 Lot 的对话里说明
  const resumed = store.markInterruptedOnStartup()
  for (const task of resumed) {
    store.addMessage(
      task.conversation_id,
      'assistant',
      '上次执行在这里中断了，已标记为待核对；不会再自动重放。想继续就说一声，会另开一次执行。'
    )
  }
  if (resumed.length > 0) {
    new Notification({ title: 'Lot', body: `${resumed.length} 个上次运行中的任务标记为待核对` }).show()
  }
  registerIpc()
  installMacMenu()
  await applyRemote()
  startQq()
  createWindow()
  createTray()
  if (process.platform === 'darwin') app.dock?.setIcon(loadAppIcon(primaryIcon))
  // W-11：到期备忘检查（应用运行期间，每分钟一次，只提醒一次）；
  // idle-context-compaction：每个 Lot 的空闲压缩检查挂在同一次驻留定时器上
  setInterval(() => {
    for (const m of store.dueUnreminded()) {
      const n = new Notification({ title: 'Lot · 备忘到期', body: m.content.slice(0, 160) })
      n.on('click', () => showWindow())
      n.show()
      store.markReminded(m.id)
    }
    compactTick()
  }, 60_000)
  // 上次运行离开后一直没打开：空闲已超 30 分钟时不另等一个周期，启动即补做同一次检查
  compactTick()
  app.on('activate', () => showWindow())
})

app.on('before-quit', () => {
  isQuitting = true
  stopQq()
  void control?.stop()
  harness?.stopNow()
})

app.on('window-all-closed', () => {
  // 托盘驻留：已接受的任务与执行宿主挂在主进程上，是否随最后一个窗口退出由平台配置决定。
  if (quitWhenLastWindowCloses(process.platform)) app.quit()
})
