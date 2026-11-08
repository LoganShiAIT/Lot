// preload v2：受控 IPC 桥（聊天 + 任务 + 设置）
import { contextBridge, ipcRenderer } from 'electron'

const api = {
  getHistory: (): Promise<unknown[]> => ipcRenderer.invoke('chat:history'),
  sendChat: (text: string, memoId?: string, clientKey?: string): void => ipcRenderer.send('chat:send', text, memoId, clientKey),
  onDelta: (cb: (delta: string) => void): (() => void) => {
    const listener = (_e: unknown, delta: string) => cb(delta)
    ipcRenderer.on('chat:delta', listener)
    return () => ipcRenderer.removeListener('chat:delta', listener)
  },
  onTool: (cb: (ev: unknown) => void): (() => void) => {
    const listener = (_e: unknown, ev: unknown) => cb(ev)
    ipcRenderer.on('chat:tool', listener)
    return () => ipcRenderer.removeListener('chat:tool', listener)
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
  listTasks: (): Promise<unknown[]> => ipcRenderer.invoke('task:list'),
  listBots: (): Promise<{ id: string; name: string }[]> => ipcRenderer.invoke('bot:list'),
  onBotUpdate: (cb: (bots: { id: string; name: string }[]) => void): (() => void) => {
    const listener = (_e: unknown, bots: { id: string; name: string }[]) => cb(bots)
    ipcRenderer.on('bot:update', listener)
    return () => ipcRenderer.removeListener('bot:update', listener)
  },
  onTaskUpdate: (cb: (task: unknown) => void): (() => void) => {
    const listener = (_e: unknown, task: unknown) => cb(task)
    ipcRenderer.on('task:update', listener)
    return () => ipcRenderer.removeListener('task:update', listener)
  },
  appendTask: (taskId: string, text: string): Promise<{ ok: boolean; detail?: string }> =>
    ipcRenderer.invoke('task:append', taskId, text),
  stopTask: (taskId: string): Promise<{ ok: boolean; detail?: string }> => ipcRenderer.invoke('task:stop', taskId),
  replyTask: (taskId: string, text: string): Promise<{ ok: boolean; detail?: string }> =>
    ipcRenderer.invoke('task:reply', taskId, text),
  listMemos: (): Promise<unknown[]> => ipcRenderer.invoke('memo:list'),
  addMemo: (content: string, dueAt?: string, clientKey?: string): Promise<unknown> =>
    ipcRenderer.invoke('memo:add', content, dueAt, clientKey),
  updateMemo: (id: string, patch: { content?: string; dueAt?: string | null; baseRevision?: number }): Promise<{ ok: boolean; conflict?: boolean; detail?: string }> =>
    ipcRenderer.invoke('memo:update', id, patch),
  onUser: (cb: (message: { id?: number; role: 'user'; content: string; source?: 'desktop' | 'phone'; memo_id?: string }) => void): (() => void) => {
    const listener = (_e: unknown, message: { id?: number; role: 'user'; content: string; source?: 'desktop' | 'phone'; memo_id?: string }) => cb(message)
    ipcRenderer.on('chat:user', listener)
    return () => ipcRenderer.removeListener('chat:user', listener)
  },
  completeMemo: (id: string): Promise<unknown> => ipcRenderer.invoke('memo:complete', id),
  reopenMemo: (id: string): Promise<unknown> => ipcRenderer.invoke('memo:reopen', id),
  deleteMemo: (id: string): Promise<boolean> => ipcRenderer.invoke('memo:delete', id),
  onMemoUpdate: (cb: (memos: unknown[]) => void): (() => void) => {
    const listener = (_e: unknown, memos: unknown[]) => cb(memos)
    ipcRenderer.on('memo:update', listener)
    return () => ipcRenderer.removeListener('memo:update', listener)
  },
  getAppInfo: (): Promise<unknown> => ipcRenderer.invoke('app:info'),
  remoteStatus: (): Promise<unknown> => ipcRenderer.invoke('remote:status'),
  configureRemote: (patch: unknown): Promise<unknown> => ipcRenderer.invoke('remote:configure', patch),
  issuePairCode: (): Promise<unknown> => ipcRenderer.invoke('remote:issueCode'),
  revokeDevice: (id: string): Promise<unknown> => ipcRenderer.invoke('remote:revoke', id),
  rotateCert: (): Promise<unknown> => ipcRenderer.invoke('remote:rotateCert'),
  onUiOpen: (cb: (target: string) => void): (() => void) => {
    const listener = (_e: unknown, target: string) => cb(target)
    ipcRenderer.on('ui:open', listener)
    return () => ipcRenderer.removeListener('ui:open', listener)
  }
}

contextBridge.exposeInMainWorld('lot', api)
