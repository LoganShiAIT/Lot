export interface Task {
  id: string
  title: string
  instruction: string
  cwd: string
  status: string
  conversation_id?: string
  progress?: string
  summary?: string
  error?: string
  pending_kind?: 'question' | 'approval'
  pending_prompt?: string
  updated_at: string
}

/** 名册上的一行：一个 Lot。 */
export interface LotView {
  id: string
  name: string
  background: string
  created_at?: string
}

export interface Msg {
  id?: number
  conversation_id?: string
  role: 'user' | 'assistant'
  content: string
  kind: 'text' | 'task-card'
  task_id?: string
  source?: 'desktop' | 'phone' | 'qq'
  memo_id?: string
  done?: boolean
}

export interface Memo {
  id: string
  content: string
  due_at?: string
  status: 'active' | 'done'
  source?: 'chat' | 'manual' | 'phone'
  created_at: string
  updated_at?: string
  revision?: number
  links?: {
    messages: { id: number; excerpt: string }[]
    tasks: { id: string; title: string; status: string }[]
  }
}

export interface RemoteStatus {
  running: boolean
  host: string
  port: number
  displayHost: string
  enabled: boolean
  allowLan: boolean
  allowPhoneChat: boolean
  allowPhoneDelegate: boolean
  pair: { code: string; expiresAt: string } | null
  fingerprint: string
  certificateIps: string[]
  phoneHost: string | null
  phoneMessage: string
  pairLink: string
  pairQr: string
  devices: { id: string; name: string; createdAt: string; lastSeenAt: string }[]
  error: string
}

export interface AppInfo {
  platform: string
  version: string
  macMenu: boolean
  dataWarning?: string
}

export interface QqFormState {
  enabled: boolean
  appId: string
  appSecret: string
  napcatEnabled: boolean
  napcatUrl: string
  napcatToken: string
  allow: { adapter: 'official' | 'napcat'; kind: 'user' | 'group'; id: string }[]
  bindings: { adapter: 'official' | 'napcat'; kind: 'user' | 'group'; id: string; lotId: string }[]
  agentqEnabled: boolean
  agentqBaseUrl: string
  agentqApiToken: string
  agentqWebhookSecret: string
  agentqCallbackPort: number
  agentqAckOnEnqueue: boolean
  stored?: {
    enabled: boolean
    official: { appId: string; appSecret: string }
    napcat: { enabled: boolean; url: string; accessToken: string }
    allow: { adapter: 'official' | 'napcat'; kind: 'user' | 'group'; id: string }[]
    bindings: { adapter: 'official' | 'napcat'; kind: 'user' | 'group'; id: string; lotId: string }[]
    agentq?: {
      enabled: boolean
      baseUrl: string
      apiToken: string
      webhookSecret: string
      callbackPort: number
      ackOnEnqueue: boolean
    }
  }
}

export interface LotApi {
  getHistory: (lotId?: string) => Promise<Msg[]>
  sendChat: (text: string, lotId?: string, memoId?: string, clientKey?: string) => void
  onUser: (cb: (message: Msg) => void) => () => void
  onDelta: (cb: (lotId: string, delta: string) => void) => () => void
  onTool: (cb: (ev: { phase: string; name: string; args?: string; output?: string; ok?: boolean; lotId?: string }) => void) => () => void
  onDone: (cb: () => void) => () => void
  onError: (cb: (lotId: string, msg: string) => void) => () => void
  getSettings: () => Promise<{ model: { baseUrl: string; model: string; apiKey?: string } | null; codex?: { cwd?: string }; harness?: { command?: string; cwd?: string }; remote?: RemoteStatus; qq?: QqFormState['stored'] }>
  saveSettings: (settings: unknown) => Promise<boolean>
  isModelConfigured: () => Promise<boolean>
  listTasks: () => Promise<Task[]>
  onTaskUpdate: (cb: (task: Task) => void) => () => void
  stopTask: (taskId: string) => Promise<{ ok: boolean; detail?: string }>
  listLots: () => Promise<LotView[]>
  onLotsUpdate: (cb: (lots: LotView[]) => void) => () => void
  createLot: (name: string, background: string) => Promise<{ ok: boolean; detail?: string; lot?: LotView }>
  listMemos: () => Promise<Memo[]>
  addMemo: (content: string, dueAt?: string, clientKey?: string) => Promise<unknown>
  updateMemo: (id: string, patch: { content?: string; dueAt?: string | null; baseRevision?: number }) => Promise<{ ok: boolean; conflict?: boolean; detail?: string; memo?: Memo }>
  completeMemo: (id: string) => Promise<unknown>
  reopenMemo: (id: string) => Promise<unknown>
  deleteMemo: (id: string) => Promise<boolean>
  onMemoUpdate: (cb: (memos: Memo[]) => void) => () => void
  getAppInfo: () => Promise<AppInfo>
  remoteStatus: () => Promise<RemoteStatus>
  configureRemote: (patch: {
    enabled: boolean
    allowLan: boolean
    port: number
    allowPhoneChat: boolean
    allowPhoneDelegate: boolean
  }) => Promise<RemoteStatus>
  issuePairCode: () => Promise<{ ok: boolean; detail?: string; pair?: { code: string; expiresAt: string }; status: RemoteStatus }>
  revokeDevice: (id: string) => Promise<{ ok: boolean; status: RemoteStatus }>
  rotateCert: () => Promise<{ ok: boolean; detail?: string; status: RemoteStatus }>
  onUiOpen: (cb: (target: string) => void) => () => void
}

declare global {
  interface Window {
    lot: LotApi
  }
}

export const STATUS_LABEL: Record<string, string> = {
  queued: '等待执行',
  running: '执行中',
  needs_input: '需要回答',
  completed: '完成',
  failed: '失败',
  stopped: '已停止',
  pending_check: '待核对'
}

export function platformLabel(platform: string): string {
  if (platform === 'darwin') return 'macOS 原型'
  if (platform === 'win32') return 'Windows'
  if (platform === 'linux') return 'Linux'
  return platform || '桌面'
}
