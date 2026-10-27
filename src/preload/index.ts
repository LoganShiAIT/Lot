// preload：渲染进程可用的受控 IPC 桥
import { contextBridge, ipcRenderer } from 'electron'

const api = {
  getHistory: (): Promise<unknown[]> => ipcRenderer.invoke('chat:history'),
  sendChat: (text: string): void => ipcRenderer.send('chat:send', text),
  onDelta: (cb: (delta: string) => void): (() => void) => {
    const listener = (_e: unknown, delta: string) => cb(delta)
    ipcRenderer.on('chat:delta', listener)
    return () => ipcRenderer.removeListener('chat:delta', listener)
  },
  onDone: (cb: () => void): (() => void) => {
    const listener = () => cb()
    ipcRenderer.on('chat:done', listener)
    return () => ipcRenderer.removeListener('chat:done', listener)
  },
  onError: (cb: (msg: string) => void): (() => void) => {
    const listener = (_e: unknown, msg: string) => cb(msg)
    ipcRenderer.on('chat:error', listener)
    return () => ipcRenderer.removeListener('chat:error', listener)
  },
  getSettings: (): Promise<unknown> => ipcRenderer.invoke('settings:get'),
  saveSettings: (settings: unknown): Promise<boolean> => ipcRenderer.invoke('settings:save', settings),
  isModelConfigured: (): Promise<boolean> => ipcRenderer.invoke('model:configured'),
  probeCodex: (): Promise<{ ok: boolean; detail: string }> => ipcRenderer.invoke('codex:probe')
}

contextBridge.exposeInMainWorld('lot', api)
