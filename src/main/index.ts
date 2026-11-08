// Lot 主进程：窗口(关窗驻留) + 托盘 + 系统通知 + 手机控制（默认关闭）
import { app, BrowserWindow, Tray, Menu, Notification, nativeImage, ipcMain } from 'electron'
import { join } from 'node:path'
import { Agent } from './agent'
import { LotStore, MemoConflict, mergeSettings, type Settings, type Task } from './store/store'
import { CodexManager } from './codex/manager'
import { CodexAppServer } from './codex/appServer'
import { trayIconPng } from './utils/icon'
import { lanIPv4, pairHostForDisplay, quitWhenLastWindowCloses, remoteBindHost, usesMacAppMenu } from './platform'
import { buildPairLink, explainPhoneTarget } from './remote/pairLink'
import QRCode from 'qrcode'
import { ControlServer, statusAfterLocalStop } from './remote/controlServer'
import { formatFingerprint } from './remote/tlsMaterial'

if (process.env.LOT_USER_DATA) {
  app.setPath('userData', process.env.LOT_USER_DATA)
}

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let store: LotStore
let agent: Agent
let codex: CodexManager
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
        { label: '手机控制', accelerator: 'Command+Shift+P', click: () => openUi('phone') },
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
    minWidth: 860,
    minHeight: 560,
    title: 'Lot',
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
  const image = nativeImage.createFromBuffer(trayIconPng())
  if (process.platform === 'darwin') image.setTemplateImage(true)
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
  const n = new Notification({
    title: `Lot · ${label[task.status]}`,
    body: (task.summary ?? task.error ?? task.instruction).slice(0, 120)
  })
  n.on('click', () => showWindow())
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
    onChat: (text, memoId, clientKey) => runChat(text, { allowDelegate: remote.allowPhoneDelegate, source: 'phone', memoId, clientKey }),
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
      await codex.stop(id)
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

function runChat(text: string, opts: { allowDelegate: boolean; source: 'desktop' | 'phone'; memoId?: string; clientKey?: string }): Promise<void> {
  return (async () => {
    try {
      await agent.chat(
        text,
        (ev) => {
          if (ev.type === 'user') send('chat:user', ev.message)
          else if (ev.type === 'delta') send('chat:delta', ev.text)
          else if (ev.type === 'tool_start') send('chat:tool', { phase: 'start', ...ev })
          else if (ev.type === 'tool_result') send('chat:tool', { phase: 'result', ...ev })
          else if (ev.type === 'task_card') send('task:update', ev.task)
        },
        (instruction, cwd) => {
          const task = store.createTask({
            conversation_id: 'default',
            kind: 'codex',
            title: instruction.slice(0, 60),
            instruction,
            cwd
          })
          void codex.startTask(task).catch((err: Error) => {
            const updated = store.updateTask(task.id, { status: 'failed', error: err.message })
            if (updated) send('task:update', updated)
          })
          return task
        },
        opts
      )
      send('chat:done')
      send('memo:update', memoViews())
    } catch {
      send('chat:error', '模型没有回复。这句话已经留在对话里，再发送同一句不会另写一条。')
      throw new Error('chat failed')
    }
  })()
}

function registerIpc(): void {
  ipcMain.handle('app:info', () => ({
    platform: process.platform,
    version: app.getVersion(),
    macMenu: usesMacAppMenu(),
    dataWarning: store.readError() ?? ''
  }))
  ipcMain.handle('chat:history', () => agent.getHistory())
  ipcMain.handle('task:list', () => store.listTasks())
  ipcMain.handle('settings:get', () => {
    const settings = store.getSettings()
    if (settings.model?.apiKey) settings.model.apiKey = '********'
    return settings
  })
  ipcMain.handle('settings:save', (_e, patch: Partial<Settings>) => {
    store.saveSettings(mergeSettings(store.getSettings(), patch ?? {}))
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
  ipcMain.handle('codex:probe', async () => {
    const server = new CodexAppServer()
    return await new Promise<{ ok: boolean; detail: string }>((resolve) => {
      const timeout = setTimeout(() => {
        void server.stop()
        resolve({ ok: false, detail: 'initialize 超时（15s）' })
      }, 15000)
      server.start(app.getPath('home'))
      server
        .request('initialize', { clientInfo: { name: 'Lot', title: 'Lot', version: '0.1.0' } })
        .then((result) => {
          clearTimeout(timeout)
          void server.stop()
          resolve({ ok: true, detail: JSON.stringify(result).slice(0, 500) })
        })
        .catch((err: Error) => {
          clearTimeout(timeout)
          void server.stop()
          resolve({ ok: false, detail: err.message })
        })
    })
  })
  ipcMain.handle('task:append', async (_e, taskId: string, text: string) => {
    try {
      await codex.append(taskId, text)
      return { ok: true }
    } catch (err) {
      return { ok: false, detail: (err as Error).message }
    }
  })
  ipcMain.handle('task:stop', async (_e, taskId: string) => {
    try {
      await codex.stop(taskId)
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

  ipcMain.on('chat:send', (_e, text: string, memoId?: string, clientKey?: string) => {
    void runChat(text, { allowDelegate: true, source: 'desktop', memoId, clientKey }).catch(() => undefined)
  })
}

app.whenReady().then(async () => {
  dataDir = app.getPath('userData')
  store = new LotStore(dataDir)
  agent = new Agent(store)
  codex = new CodexManager(store)
  codex.onUpdate((task) => {
    send('task:update', task)
    notifyTask(task)
  })
  // W-08/AC-08：重启后上次运行中的任务标待核对，不虚构终态
  const resumed = store.markInterruptedOnStartup()
  if (resumed > 0) {
    new Notification({ title: 'Lot', body: `${resumed} 个上次运行中的任务标记为待核对` }).show()
  }
  registerIpc()
  installMacMenu()
  await applyRemote()
  createWindow()
  createTray()
  // W-11：到期备忘检查（应用运行期间，每分钟一次，只提醒一次）
  setInterval(() => {
    for (const m of store.dueUnreminded()) {
      const n = new Notification({ title: 'Lot · 备忘到期', body: m.content.slice(0, 160) })
      n.on('click', () => showWindow())
      n.show()
      store.markReminded(m.id)
    }
  }, 60_000)
  app.on('activate', () => showWindow())
})

app.on('before-quit', () => {
  isQuitting = true
  void control?.stop()
})

app.on('window-all-closed', () => {
  // 托盘驻留：Mac 与 Windows 关窗都不退出，已接受的任务仍由主进程持有。
  if (quitWhenLastWindowCloses(process.platform)) app.quit()
})
