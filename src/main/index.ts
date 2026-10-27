// Lot 主进程入口：窗口、IPC、模块装配。
// 聊天窗口与任务执行生命周期分离（W-08 将补全关窗后台驻留与托盘）。
import { app, BrowserWindow, ipcMain, dialog } from 'electron'
import { join } from 'node:path'
import { Agent } from './agent'
import { JsonStore } from './store/jsonStore'
import { CodexAppServer } from './codex/appServer'

let mainWindow: BrowserWindow | null = null
let agent: Agent

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 980,
    height: 720,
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
  mainWindow.on('closed', () => {
    mainWindow = null
  })
  // electron-vite 开发模式注入 RENDERER_URL；生产加载打包文件
  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function registerIpc(): void {
  ipcMain.handle('chat:history', () => agent.getHistory())
  ipcMain.handle('settings:get', () => {
    const settings = agent.store.loadSettings()
    // 不把 key 原文发回渲染进程
    if (settings.model?.apiKey) settings.model.apiKey = '********'
    return settings
  })
  ipcMain.handle('settings:save', (_e, settings) => {
    const store = agent.store
    const prev = store.loadSettings()
    if (settings.model?.apiKey === '********' && prev.model?.apiKey) {
      settings.model.apiKey = prev.model.apiKey
    }
    store.saveSettings(settings)
    return true
  })
  ipcMain.handle('model:configured', () => agent.getModelConfig() !== null)
  ipcMain.handle('codex:probe', async () => {
    // W-02 验证入口：真实拉起 app-server 并做 initialize 握手
    const server = new CodexAppServer()
    return await new Promise<{ ok: boolean; detail: string }>((resolve) => {
      const timeout = setTimeout(() => {
        void server.stop()
        resolve({ ok: false, detail: 'initialize 超时（15s）' })
      }, 15000)
      server.on('stderr', () => {})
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
  ipcMain.on('chat:send', (_e, text: string) => {
    void (async () => {
      try {
        await agent.chat(text, {
          onDelta: (delta) => mainWindow?.webContents.send('chat:delta', delta),
        })
        mainWindow?.webContents.send('chat:done')
      } catch (err) {
        mainWindow?.webContents.send('chat:error', String(err))
      }
    })()
  })
}

app.whenReady().then(() => {
  agent = new Agent(new JsonStore(app.getPath('userData')))
  registerIpc()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
