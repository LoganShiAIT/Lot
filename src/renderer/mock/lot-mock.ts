// 浏览器预览专用：给 window.lot 提供演示数据，不进 Electron 构建。
// 演示 each-lot-a-person 的壳：两个 Lot，一条藏在消息里的执行；没有任务页。
// 只由 src/renderer/browser.html 加载（npm run dev:browser）。
import type { LotApi, LotView, Memo, Msg, RemoteStatus, Task } from '../src/types'

type MockTask = Task & Pick<Task, 'conversation_id' | 'pending_kind' | 'pending_prompt'>

function channel<T>() {
  const listeners = new Set<(value: T) => void>()
  return {
    on(cb: (value: T) => void): () => void {
      listeners.add(cb)
      return () => {
        listeners.delete(cb)
      }
    },
    emit(value: T): void {
      for (const cb of listeners) cb(value)
    }
  }
}

const HOUR = 3_600_000
const DAY = 24 * HOUR
const now = Date.now()
const iso = (offsetMs: number): string => new Date(now + offsetMs).toISOString()

let nextMsgId = 100
let nextLotNum = 3
let nextMemoId = 10

const SECOND_LOT = 'lot-2'

const historyByLot = new Map<string, Msg[]>([
  [
    'default',
    [
      { id: 1, role: 'user', content: '帮我把 HandoffDocs 里的任务清单整理成一张表', kind: 'text', done: true },
      { id: 2, role: 'assistant', content: '好，我先把清单读一遍，再整理成表。', kind: 'text', done: true },
      {
        id: 4,
        role: 'assistant',
        content: '整理完了，表放在 docs/task-table.md，一共 9 项，其中 2 项标了「待核对」。',
        kind: 'text',
        done: true
      },
      { id: 5, role: 'user', content: '在外面，帮我盯着重构 README 的那个任务', kind: 'text', source: 'phone', done: true },
      { id: 6, role: 'assistant', content: '收到，任务还在执行，进度变化会同步到这条对话。', kind: 'text', done: true },
      { id: 7, role: 'user', content: '看看我的备忘', kind: 'text', done: true }
    ]
  ],
  [
    SECOND_LOT,
    [
      { id: 11, role: 'user', content: '把下载文件夹按类型归档，截图单独放一个目录', kind: 'text', done: true },
      { id: 12, role: 'assistant', content: '这件事我开始做了，进度和结果都会回到这条对话。', kind: 'text', done: true },
      { id: 13, role: 'assistant', content: '已经扫完前 4GB，截图目录建好了，继续归档。', kind: 'text', done: true }
    ]
  ]
])

const taskSeed: MockTask[] = [
  {
    id: 't-1',
    title: '整理下载文件夹',
    instruction: '把下载文件夹按类型归档，截图单独放一个目录',
    cwd: '/Users/logan/Downloads',
    status: 'running',
    conversation_id: SECOND_LOT,
    progress: '已扫完前 4GB，截图目录建好了',
    updated_at: iso(-5 * 60_000)
  },
  {
    id: 't-0',
    title: '整理任务清单',
    instruction: '把 HandoffDocs 里的任务清单整理成一张表',
    cwd: '/Users/logan/Documents/GitHub/Lot',
    status: 'completed',
    conversation_id: 'default',
    progress: '9 项已整理',
    summary: '表放在 docs/task-table.md，2 项待核对。',
    updated_at: iso(-2 * HOUR)
  }
]
const tasks = new Map<string, MockTask>(taskSeed.map((task) => [task.id, task]))

const lots = new Map<string, LotView>([
  { id: 'default', name: 'Lot', background: '', created_at: iso(-9 * DAY) },
  { id: SECOND_LOT, name: '整理助手', background: '这个 Lot 负责整理下载文件夹，偏好按类型分目录，截图单独放。', created_at: iso(-2 * DAY) }
].map((lot) => [lot.id, lot]))

const memoSeed: Memo[] = [
  {
    id: 'm-1',
    content: '回复出版社关于封面初稿的邮件',
    due_at: iso(DAY),
    status: 'active',
    source: 'chat',
    created_at: iso(-2 * DAY),
    revision: 3,
    links: {
      messages: [{ id: 1, excerpt: '帮我把 HandoffDocs 里的任务清单整理成一张表' }],
      tasks: [{ id: 't-0', title: '整理任务清单', status: 'completed' }]
    }
  },
  {
    id: 'm-2',
    content: '把 build/icon-future.png 转成正方形再替换应用图标',
    status: 'active',
    source: 'manual',
    created_at: iso(-HOUR),
    revision: 1
  },
  {
    id: 'm-3',
    content: '确认 4.1 CI 门禁通过',
    status: 'done',
    source: 'chat',
    created_at: iso(-3 * DAY),
    updated_at: iso(-DAY),
    revision: 2
  }
]
const memos = new Map<string, Memo>(memoSeed.map((memo) => [memo.id, memo]))

let settings: {
  model: { baseUrl: string; model: string; apiKey?: string }
  harness?: { command?: string; cwd?: string }
} = {
  model: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'sk-browser-preview' },
  harness: { command: 'dsh' }
}

const remoteChannel = channel<RemoteStatus>()
let remote: RemoteStatus = {
  running: false,
  host: '127.0.0.1',
  port: 47321,
  displayHost: '127.0.0.1',
  enabled: false,
  allowLan: false,
  allowPhoneChat: false,
  allowPhoneDelegate: false,
  pair: null,
  fingerprint: '',
  certificateIps: ['127.0.0.1'],
  phoneHost: null,
  phoneMessage: '',
  pairLink: '',
  pairQr: '',
  devices: [],
  error: ''
}

const FINGERPRINT = '3f9d2a7c51b8e04d6c8f21a9b7e5340c1d2f8a6b9e7c4d3f2a1b8e6c5d4f7a29'
const QR_PLACEHOLDER =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="132" height="132"><rect width="132" height="132" fill="white"/><g fill="#1c1c1e">' +
      Array.from({ length: 8 * 8 }, (_, i) => ((i * 7 + Math.floor(i / 8) * 3) % 5 < 2 ? `<rect x="${12 + (i % 8) * 14}" y="${12 + Math.floor(i / 8) * 14}" width="12" height="12"/>` : '')
    ).join('') +
      '</g></svg>'
  )

const snapshotRemote = (): RemoteStatus => ({ ...remote, pair: remote.pair ? { ...remote.pair } : null, devices: [...remote.devices], certificateIps: [...remote.certificateIps] })

const userChannel = channel<{ id?: number; conversation_id?: string; role: 'user'; content: string; source?: 'desktop' | 'phone' | 'qq'; memo_id?: string }>()
const deltaChannel = channel<{ lotId: string; text: string }>()
const toolChannel = channel<{ phase: string; name: string; args?: string; output?: string; ok?: boolean; lotId?: string }>()
const doneChannel = channel<void>()
const errorChannel = channel<{ lotId: string; msg: string }>()
const taskChannel = channel<Task>()
const memoChannel = channel<Memo[]>()
const lotChannel = channel<LotView[]>()
const uiChannel = channel<string>()

const emitMemos = (): void => memoChannel.emit([...memos.values()])
const emitTask = (task: MockTask): void => taskChannel.emit({ ...task })
const emitLots = (): void => lotChannel.emit([...lots.values()])
const say = (lotId: string, text: string): void => {
  historyByLot.set(lotId, [...(historyByLot.get(lotId) ?? []), { id: ++nextMsgId, conversation_id: lotId, role: 'assistant', content: text, kind: 'text', done: true }])
}

const mock: LotApi = {
  getHistory: (lotId?: string) => Promise.resolve([...(historyByLot.get(lotId ?? 'default') ?? [])]),
  sendChat: (text: string, lotId?: string, _memoId?: string) => {
    const target = lotId ?? 'default'
    const trimmed = text.trim()
    window.setTimeout(() => {
      userChannel.emit({ id: ++nextMsgId, conversation_id: target, role: 'user', content: trimmed, source: 'desktop' })
    }, 30)
    const running = [...tasks.values()].find(
      (task) => (task.conversation_id ?? 'default') === target && ['queued', 'running', 'needs_input'].includes(task.status)
    )
    let reply: string
    if (running && /帮我做|请执行|去完成/.test(trimmed)) {
      reply = '已把这句追加到正在执行的会话。'
      running.progress = '浏览器预览：收到追加指令'
      running.updated_at = new Date().toISOString()
      window.setTimeout(() => emitTask(running), 500)
    } else {
      reply =
        `（浏览器预览的模拟回复）收到：「${trimmed.slice(0, 40)}」。` +
        '这里没有连真实模型，只用来调界面：左侧名册都是 Lot，点「整理助手」看一条藏在消息里的执行；设置页是模型表单。'
    }
    window.setTimeout(() => toolChannel.emit({ phase: 'start', lotId: target, name: 'memo.search', args: trimmed.slice(0, 20) }), 350)
    window.setTimeout(() => toolChannel.emit({ phase: 'end', lotId: target, name: 'memo.search', ok: true }), 900)
    let cursor = 0
    const timer = window.setInterval(() => {
      cursor += 4
      if (cursor >= reply.length) {
        window.clearInterval(timer)
        deltaChannel.emit({ lotId: target, text: reply.slice((cursor - 4) as number) })
        doneChannel.emit()
      } else {
        deltaChannel.emit({ lotId: target, text: reply.slice(cursor - 4, cursor) })
      }
    }, 90)
  },
  onUser: (cb) => userChannel.on((payload) => cb({ ...payload, kind: 'text', done: true })),
  onDelta: (cb) => deltaChannel.on(({ lotId, text }) => cb(lotId, text)),
  onTool: (cb) => toolChannel.on(cb),
  onDone: (cb) => doneChannel.on(cb),
  onError: (cb) => errorChannel.on(({ lotId, msg }) => cb(lotId, msg)),
  getSettings: () => Promise.resolve({ ...settings, model: { ...settings.model } }),
  saveSettings: (next) => {
    const patch = next as typeof settings
    if (patch?.model) settings = { ...settings, model: { ...patch.model } }
    if (patch?.harness) settings = { ...settings, harness: { ...patch.harness } }
    return Promise.resolve(true)
  },
  isModelConfigured: () => Promise.resolve(true),
  listTasks: () => Promise.resolve([...tasks.values()].map((task) => ({ ...task }))),
  onTaskUpdate: (cb) => taskChannel.on(cb),
  stopTask: (taskId) => {
    const task = tasks.get(taskId)
    if (!task) return Promise.resolve({ ok: false, detail: '任务不存在（浏览器预览）' })
    task.status = 'stopped'
    task.updated_at = new Date().toISOString()
    // 先把对话里的消息放好，再广播任务状态：真实现里消息先落库，界面随后读到
    say(task.conversation_id ?? 'default', '这次执行已停止，宿主已确认中断。')
    emitTask(task)
    return Promise.resolve({ ok: true })
  },
  listLots: () => Promise.resolve([...lots.values()]),
  onLotsUpdate: (cb) => lotChannel.on(cb),
  createLot: (name, background) => {
    const trimmedName = name.trim()
    const trimmedBackground = background.trim()
    if (!trimmedName) return Promise.resolve({ ok: false, detail: '名字不能为空' })
    if (!trimmedBackground) return Promise.resolve({ ok: false, detail: '背景段落不能为空' })
    const lot: LotView = { id: `lot-${nextLotNum++}`, name: trimmedName, background: trimmedBackground, created_at: new Date().toISOString() }
    lots.set(lot.id, lot)
    historyByLot.set(lot.id, [])
    emitLots()
    return Promise.resolve({ ok: true, lot })
  },
  listMemos: () => Promise.resolve([...memos.values()]),
  addMemo: (content, dueAt) => {
    const memo: Memo = {
      id: `m-${nextMemoId++}`,
      content,
      due_at: dueAt,
      status: 'active',
      source: 'manual',
      created_at: new Date().toISOString(),
      revision: 1
    }
    memos.set(memo.id, memo)
    emitMemos()
    return Promise.resolve(memo)
  },
  updateMemo: (id, patch) => {
    const memo = memos.get(id)
    if (!memo) return Promise.resolve({ ok: false, detail: '备忘不存在（浏览器预览）' })
    if (patch.content !== undefined) memo.content = patch.content
    if (patch.dueAt !== undefined) memo.due_at = patch.dueAt ?? undefined
    memo.revision = (memo.revision ?? 0) + 1
    memo.updated_at = new Date().toISOString()
    emitMemos()
    return Promise.resolve({ ok: true, memo: { ...memo } })
  },
  completeMemo: (id) => {
    const memo = memos.get(id)
    if (memo) {
      memo.status = 'done'
      memo.updated_at = new Date().toISOString()
      emitMemos()
    }
    return Promise.resolve({ ok: true })
  },
  reopenMemo: (id) => {
    const memo = memos.get(id)
    if (memo) {
      memo.status = 'active'
      memo.updated_at = new Date().toISOString()
      emitMemos()
    }
    return Promise.resolve({ ok: true })
  },
  deleteMemo: (id) => {
    const ok = memos.delete(id)
    emitMemos()
    return Promise.resolve(ok)
  },
  onMemoUpdate: (cb) => memoChannel.on(cb),
  getAppInfo: () => Promise.resolve({ platform: 'darwin', version: '0.2.0', macMenu: true }),
  remoteStatus: () => Promise.resolve(snapshotRemote()),
  configureRemote: (patch) => {
    remote = {
      ...remote,
      enabled: patch.enabled,
      allowLan: patch.allowLan,
      allowPhoneChat: patch.allowPhoneChat,
      allowPhoneDelegate: patch.allowPhoneDelegate
    }
    remote.running = remote.enabled
    if (remote.enabled && remote.allowLan) {
      remote.phoneHost = '192.168.1.8'
      remote.displayHost = '192.168.1.8'
      remote.phoneMessage = '已允许局域网，手机可以连 192.168.1.8。'
    } else {
      remote.phoneHost = null
      remote.displayHost = remote.host
      remote.phoneMessage = ''
    }
    if (!remote.enabled) {
      remote.pair = null
      remote.pairLink = ''
      remote.pairQr = ''
    }
    remote.fingerprint = remote.enabled ? FINGERPRINT : ''
    const next = snapshotRemote()
    remoteChannel.emit(next)
    return Promise.resolve(next)
  },
  issuePairCode: () => {
    remote.pair = { code: '482913', expiresAt: new Date(now + 5 * 60_000).toISOString() }
    remote.pairLink = `https://${remote.phoneHost ?? '127.0.0.1'}:${remote.port}/pair?f=${FINGERPRINT.slice(0, 16)}&c=${remote.pair.code}`
    remote.pairQr = remote.allowLan ? QR_PLACEHOLDER : ''
    const next = snapshotRemote()
    remoteChannel.emit(next)
    return Promise.resolve({ ok: true, pair: { ...remote.pair }, status: next })
  },
  revokeDevice: (id) => {
    remote.devices = remote.devices.filter((device) => device.id !== id)
    const next = snapshotRemote()
    remoteChannel.emit(next)
    return Promise.resolve({ ok: true, status: next })
  },
  rotateCert: () => {
    remote.pair = null
    remote.pairLink = ''
    remote.pairQr = ''
    remote.devices = []
    const next = snapshotRemote()
    remoteChannel.emit(next)
    return Promise.resolve({ ok: true, status: next })
  },
  onUiOpen: (cb) => uiChannel.on(cb)
}

window.lot = mock
