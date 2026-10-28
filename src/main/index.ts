// Lot 主进程 v2：窗口(关窗驻留) + 托盘 + 系统通知(W-08) + IPC + 模块装配(W-03~W-07)
import { app, BrowserWindow, Tray, Menu, Notification, nativeImage, ipcMain } from 'electron'
import { join } from 'node:path'
import { Agent } from './agent'
import { LotStore, type Task } from './store/store'
import { CodexManager } from './codex/manager'
import { CodexAppServer } from './codex/appServer'
import { trayIconPng } from './utils/icon'

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let store: LotStore
let agent: Agent
let codex: CodexManager
let isQuitting = false

function showWindow(): void {
  if (!mainWindow) return createWindow()
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1040,
    height: 760,
    minWidth: 720,
    minHeight: 520,
    title: 'Lot',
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
  tray = new Tray(nativeImage.createFromBuffer(trayIconPng()))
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

function registerIpc(): void {
  ipcMain.handle('chat:history', () => agent.getHistory())
  ipcMain.handle('task:list', () => store.listTasks())
  ipcMain.handle('settings:get', () => {
    const settings = store.getSettings()
    if (settings.model?.apiKey) settings.model.apiKey = '********'
    return settings
  })
  ipcMain.handle('settings:save', (_e, settings) => {
    const prev = store.getSettings()
    if (settings.model?.apiKey === '********' && prev.model?.apiKey) {
      settings.model.apiKey = prev.model.apiKey
    }
    store.saveSettings(settings)
    return true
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

  ipcMain.handle('memo:list', () => store.listMemos())
  ipcMain.handle('memo:add', (_e, content: string, dueAt?: string) => {
    const m = store.addMemo(content, { due_at: dueAt, source: 'manual' })
    send('memo:update', store.listMemos())
    return m
  })
  ipcMain.handle('memo:complete', (_e, id: string) => {
    const m = store.completeMemo(id)
    send('memo:update', store.listMemos())
    return m
  })
  ipcMain.handle('memo:delete', (_e, id: string) => {
    const ok = store.deleteMemo(id)
    send('memo:update', store.listMemos())
    return ok
  })

  ipcMain.on('chat:send', (_e, text: string) => {
    void (async () => {
      try {
        await agent.chat(
          text,
          (ev) => {
            if (ev.type === 'delta') send('chat:delta', ev.text)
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
            void codex.startTask(task).catch(async (err: Error) => {
              const updated = store.updateTask(task.id, { status: 'failed', error: err.message })
              if (updated) send('task:update', updated)
            })
            return task
          }
        )
        send('chat:done')
        send('memo:update', store.listMemos())
      } catch (err) {
        send('chat:error', String(err))
      }
    })()
  })
}

app.whenReady().then(() => {
  store = new LotStore(app.getPath('userData'))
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
})

app.on('window-all-closed', () => {
  // 托盘常驻（W-08）：关窗后任务继续（存在监听器即不自动退出）
})
