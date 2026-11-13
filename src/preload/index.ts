// preload v2：受控 IPC 桥（聊天 + 任务 + 设置）
import { contextBridge, ipcRenderer } from 'electron'

const api = {
  getHistory: (lotId?: string): Promise<unknown[]> => ipcRenderer.invoke('chat:history', lotId),
  sendChat: (text: string, lotId?: string, memoId?: string, clientKey?: string): void =>
    ipcRenderer.send('chat:send', text, lotId, memoId, clientKey),
  onDelta: (cb: (lotId: string, delta: string) => void): (() => void) => {
    const listener = (_e: unknown, lotId: string, delta: string) => cb(lotId, delta)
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
  onError: (cb: (lotId: string, msg: string) => void): (() => void) => {
    const listener = (_e: unknown, lotId: string, msg: string) => cb(lotId, msg)
    ipcRenderer.on('chat:error', listener)
    return () => ipcRenderer.removeListener('chat:error', listener)
  },
  getSettings: (): Promise<unknown> => ipcRenderer.invoke('settings:get'),
  saveSettings: (settings: unknown): Promise<boolean> => ipcRenderer.invoke('settings:save', settings),
  isModelConfigured: (): Promise<boolean> => ipcRenderer.invoke('model:configured'),
  listTasks: (): Promise<unknown[]> => ipcRenderer.invoke('task:list'),
  listLots: (): Promise<unknown[]> => ipcRenderer.invoke('lot:list'),
  onLotsUpdate: (cb: (lots: unknown[]) => void): (() => void) => {
    const listener = (_e: unknown, lots: unknown[]) => cb(lots)
    ipcRenderer.on('lot:update', listener)
    return () => ipcRenderer.removeListener('lot:update', listener)
  },
  createLot: (name: string, background: string): Promise<{ ok: boolean; detail?: string; lot?: unknown }> =>
    ipcRenderer.invoke('lot:create', name, background),
  onTaskUpdate: (cb: (task: unknown) => void): (() => void) => {
    const listener = (_e: unknown, task: unknown) => cb(task)
    ipcRenderer.on('task:update', listener)
    return () => ipcRenderer.removeListener('task:update', listener)
  },
  stopTask: (taskId: string): Promise<{ ok: boolean; detail?: string }> => ipcRenderer.invoke('task:stop', taskId),
  listMemos: (): Promise<unknown[]> => ipcRenderer.invoke('memo:list'),
  addMemo: (content: string, dueAt?: string, clientKey?: string): Promise<unknown> =>
    ipcRenderer.invoke('memo:add', content, dueAt, clientKey),
  updateMemo: (id: string, patch: { content?: string; dueAt?: string | null; baseRevision?: number }): Promise<{ ok: boolean; conflict?: boolean; detail?: string }> =>
    ipcRenderer.invoke('memo:update', id, patch),
  onUser: (cb: (message: { id?: number; conversation_id?: string; role: 'user'; content: string; source?: 'desktop' | 'phone' | 'qq'; memo_id?: string }) => void): (() => void) => {
    const listener = (_e: unknown, message: { id?: number; conversation_id?: string; role: 'user'; content: string; source?: 'desktop' | 'phone' | 'qq'; memo_id?: string }) => cb(message)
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
