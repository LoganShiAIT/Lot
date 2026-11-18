// 本地记录（W-03）：结构化 JSON 存储 + 原子写。
// 决策记录：SQLite(better-sqlite3) 因 Electron/Node 双 ABI 重编成本暂缓，接口按表结构设计，后续可平移。
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import {
  emptyMemory,
  MEMORY_WRITE_CAP,
  withEvent,
  withFact,
  type BotMemory
} from '../agent/memory'
import { workspaceDir } from '../harness/paths'
import { mergeQq, normalizeQq, type QqSettingsPatch } from '../qq/settings'
import { sanitizeBindings } from '../qq/rules'
import type { QqReturn, QqSession, QqSettings } from '../qq/types'

export type TaskStatus = 'queued' | 'running' | 'needs_input' | 'completed' | 'failed' | 'stopped' | 'pending_check'

export interface Message {
  id: number
  conversation_id: string
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  kind: 'text' | 'task-card'
  task_id?: string
  tool_name?: string
  source?: 'desktop' | 'phone' | 'qq'
  memo_id?: string
  client_key?: string
  created_at: string
}

export interface TaskQuestion {
  id: string
  question: string
  header?: string
  options?: { label: string }[]
}

export interface Task {
  id: string
  conversation_id: string
  kind: 'codex' | 'harness'
  title: string
  instruction: string
  cwd: string
  status: TaskStatus
  thread_id?: string
  turn_id?: string
  session_id?: string
  model?: string
  progress?: string
  summary?: string
  error?: string
  memo_id?: string
  pending_kind?: 'question' | 'approval'
  pending_prompt?: string
  pending_rpc?: string
  pending_approval_id?: string
  pending_questions?: TaskQuestion[]
  resident_bot_id?: string
  created_at: string
  updated_at: string
}

export interface RemoteSettings {
  enabled: boolean
  allowLan: boolean
  port: number
  allowPhoneChat: boolean
  allowPhoneDelegate: boolean
}

export interface ResidentBot {
  id: string
  name: string
  created_at: string
  memory: BotMemory
}

/**
 * 一个 Lot 一份记录（each-lot-a-person）：名字、创建时的背景段落、
 * 自己的对话（消息按 conversation_id = Lot id 归属）、自己的记忆和压缩水位。
 */
export interface LotRecord {
  id: string
  name: string
  /** 创建时给的一段话：新人设，或这件事的背景。只存在这个 Lot 身上。 */
  background: string
  created_at: string
  memory: BotMemory
  compaction: CompactionState
}

export interface Settings {
  model: { baseUrl: string; model: string; apiKey?: string } | null
  codex?: { cwd?: string }
  remote?: RemoteSettings
  harness?: { command?: string; cwd?: string }
  /** 缺省视为通道关闭。normalizeSettings 总会补上。 */
  qq?: QqSettings
}

/** 空闲压缩状态（idle-context-compaction）。旧数据文件缺这张表时视为尚未压缩。 */
export interface CompactionState {
  /** 当前工作摘要；null 表示从未压缩过 */
  summary: string | null
  /** 已纳入摘要的最后一条消息 id（水位） */
  watermark: number | null
  /** 上次成功压缩时间 */
  last_run_at: string | null
}

export interface Memo {
  id: string
  content: string
  due_at?: string
  status: 'active' | 'done'
  reminded: boolean
  source: 'chat' | 'manual' | 'phone'
  client_key?: string
  /** 从 1 起单调增加。同一毫秒里的两次修改也不会共用一个版本。旧文件没有这个字段时按 0。 */
  revision: number
  created_at: string
  updated_at: string
}

export interface PairedDevice {
  id: string
  name: string
  tokenHash: string
  createdAt: string
  lastSeenAt: string
}

export interface DeviceSummary {
  id: string
  name: string
  createdAt: string
  lastSeenAt: string
}

interface DbShape {
  conversations: { id: string; title: string; created_at: string; updated_at: string }[]
  messages: Message[]
  tasks: Task[]
  task_events: { id: number; task_id: string; method: string; payload: string; created_at: string }[]
  memos: Memo[]
  devices: PairedDevice[]
  /** 旧文件里的常驻 Bot。读取时收成 Lot；写回时恒为空数组，仅供旧版本阅读。 */
  residents: ResidentBot[]
  settings: Settings
  /** QQ 出线地址。按 clientKey 或任务 id 查找，不放进消息和 Task。 */
  qqReturns: QqReturn[]
  lots: LotRecord[]
  /** 旧字段。写回时始终同步为第一个 Lot 的压缩水位和记忆，让旧构建还能打开主对话。 */
  compaction: CompactionState
  memory: BotMemory
  seq: { message: number; event: number }
}

export const DEFAULT_REMOTE_PORT = 47321
const MAX_DEVICES = 8

export function defaultRemote(): RemoteSettings {
  return {
    enabled: false,
    allowLan: false,
    port: DEFAULT_REMOTE_PORT,
    allowPhoneChat: false,
    allowPhoneDelegate: false
  }
}

export function clampPort(port: number | undefined): number {
  if (port === undefined || !Number.isInteger(port) || port < 1024 || port > 65535) return DEFAULT_REMOTE_PORT
  return port
}

export type SettingsPatch = Omit<Partial<Settings>, 'qq'> & { qq?: QqSettingsPatch }

/** 补齐远程开关。手机发起执行必须同时允许手机发消息。 */
export function normalizeSettings(input?: SettingsPatch | null): Settings & { qq: QqSettings } {
  const remote: RemoteSettings = { ...defaultRemote(), ...input?.remote }
  remote.port = clampPort(remote.port)
  if (!remote.allowPhoneChat) remote.allowPhoneDelegate = false
  const harness = input?.harness ? { ...input.harness } : undefined
  if (harness && !harness.command) delete harness.command
  return {
    model: input?.model ? { ...input.model } : null,
    codex: input?.codex ? { ...input.codex } : undefined,
    remote,
    harness,
    qq: normalizeQq(input?.qq)
  }
}

export function mergeSettings(prev: Settings, patch: SettingsPatch): Settings {
  const base = normalizeSettings(prev)
  const model = patch.model
    ? {
        baseUrl: patch.model.baseUrl,
        model: patch.model.model,
        apiKey: patch.model.apiKey === '********' ? base.model?.apiKey : patch.model.apiKey
      }
    : base.model
  return normalizeSettings({
    model,
    codex: patch.codex ? { ...base.codex, ...patch.codex } : base.codex,
    remote: patch.remote ? { ...base.remote, ...patch.remote } : base.remote,
    harness: patch.harness ? { ...base.harness, ...patch.harness } : base.harness,
    qq: patch.qq ? mergeQq(base.qq, patch.qq) : base.qq
  })
}

const DEFAULT_CONVERSATION = 'default'

function objectRecords<T>(value: unknown): T[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is T => !!item && typeof item === 'object')
}

function nonNegativeInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : fallback
}

export class MemoConflict extends Error {
  readonly conflict = true
  constructor() {
    super('这条备忘刚刚被改过，没有覆盖。请取消后看最新内容。')
  }
}

export class LotStore {
  private db: DbShape
  private lastGood: DbShape
  private persistBlocked: string | null = null
  constructor(private dir: string, private clock: () => Date = () => new Date()) {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    this.db = this.load()
    this.lastGood = JSON.parse(JSON.stringify(this.db)) as DbShape
  }

  private stamp(): string {
    return this.clock().toISOString()
  }

  /** 原文件读不了时的说明。为空表示可以正常写入。 */
  readError(): string | null {
    return this.persistBlocked
  }

  private file(): string {
    return join(this.dir, 'lot-data.json')
  }

  private load(): DbShape {
    const now = new Date().toISOString()
    const fresh: DbShape = {
      conversations: [{ id: DEFAULT_CONVERSATION, title: '主对话', created_at: now, updated_at: now }],
      messages: [],
      tasks: [],
      task_events: [],
      memos: [],
      devices: [],
      residents: [],
      settings: this.migrateLegacySettings(),
      qqReturns: [],
      lots: [this.firstLot(now, emptyMemory(), { summary: null, watermark: null, last_run_at: null })],
      compaction: { summary: null, watermark: null, last_run_at: null },
      memory: emptyMemory(),
      seq: { message: 1, event: 1 }
    }
    if (!existsSync(this.file())) return fresh
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.file(), 'utf-8'))
    } catch {
      this.persistBlocked = '数据文件不是完整的 JSON，已停止写入，原文件没有被覆盖。'
      return fresh
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.persistBlocked = '数据文件结构无法识别，已停止写入，原文件没有被覆盖。'
      return fresh
    }
    const record = parsed as Partial<DbShape>
    // 旧版本数据文件可能缺少新增字段；缺 compaction/memory 时视为尚未压缩
    const legacyCompaction: CompactionState = { ...fresh.compaction, ...record.compaction }
    const legacyMemory: BotMemory =
      record.memory && Array.isArray(record.memory.facts) && Array.isArray(record.memory.events)
        ? record.memory
        : fresh.memory
    const legacyResidents = record.residents === undefined ? [] : objectRecords<ResidentBot>(record.residents)
    const tasks = record.tasks === undefined ? fresh.tasks : objectRecords<Task>(record.tasks)
    return {
      ...fresh,
      ...record,
      messages: record.messages === undefined ? fresh.messages : objectRecords(record.messages),
      tasks,
      task_events: record.task_events === undefined ? fresh.task_events : objectRecords(record.task_events),
      memos: record.memos === undefined ? fresh.memos : objectRecords<Memo>(record.memos).map((memo) => ({
        ...memo,
        revision: typeof memo.revision === 'number' && Number.isInteger(memo.revision) && memo.revision >= 0 ? memo.revision : 0
      })),
      devices: record.devices === undefined ? fresh.devices : objectRecords(record.devices),
      // 没有 Lot 列表的旧文件：主对话变第一个 Lot，每个常驻 Bot 各成一个 Lot；
      // 指向常驻 Bot 的任务改记到对应 Lot。不删除任务，不重放会话。
      lots: this.migrateLots(record, legacyMemory, legacyCompaction, legacyResidents, tasks, now),
      residents: [],
      compaction: legacyCompaction,
      memory: legacyMemory,
      settings: normalizeSettings(record.settings ?? fresh.settings),
      qqReturns: record.qqReturns === undefined ? [] : objectRecords<QqReturn>(record.qqReturns).flatMap((item) => {
        const session = item.session
        if (!session || (session.adapter !== 'official' && session.adapter !== 'napcat')) return []
        if (session.kind !== 'user' && session.kind !== 'group') return []
        if (typeof session.id !== 'string' || !session.id) return []
        return [{
          clientKey: typeof item.clientKey === 'string' ? item.clientKey : undefined,
          taskId: typeof item.taskId === 'string' ? item.taskId : undefined,
          adapter: session.adapter,
          session: { adapter: session.adapter, kind: session.kind, id: session.id }
        }]
      }),
      seq: {
        message: nonNegativeInt(record.seq?.message, fresh.seq.message),
        event: nonNegativeInt(record.seq?.event, fresh.seq.event)
      }
    }
  }

  private firstLot(now: string, memory: BotMemory, compaction: CompactionState): LotRecord {
    return { id: DEFAULT_CONVERSATION, name: 'Lot', background: '', created_at: now, memory, compaction }
  }

  private migrateLots(
    record: Partial<DbShape>,
    legacyMemory: BotMemory,
    legacyCompaction: CompactionState,
    legacyResidents: ResidentBot[],
    tasks: Task[],
    now: string
  ): LotRecord[] {
    const stored = Array.isArray(record.lots) ? objectRecords<LotRecord>(record.lots) : []
    if (stored.length > 0) {
      const lots = stored.map((lot) => ({
        id: typeof lot.id === 'string' && lot.id ? lot.id : DEFAULT_CONVERSATION,
        name: typeof lot.name === 'string' && lot.name.trim() ? lot.name.trim() : 'Lot',
        background: typeof lot.background === 'string' ? lot.background : '',
        created_at: typeof lot.created_at === 'string' ? lot.created_at : now,
        memory: lot.memory && Array.isArray(lot.memory.facts) && Array.isArray(lot.memory.events) ? lot.memory : emptyMemory(),
        compaction: { summary: null, watermark: null, last_run_at: null, ...(lot.compaction as Partial<CompactionState>) }
      }))
      // 第一个 Lot 恒为 default（主对话），旧字段写回以它为准
      const primaryAt = lots.findIndex((lot) => lot.id === DEFAULT_CONVERSATION)
      if (primaryAt < 0) lots.unshift(this.firstLot(now, legacyMemory, legacyCompaction))
      else if (primaryAt > 0) lots.unshift(...lots.splice(primaryAt, 1))
      return lots
    }
    const lots: LotRecord[] = [this.firstLot(now, legacyMemory, legacyCompaction)]
    for (const bot of legacyResidents) {
      if (!bot.id || typeof bot.id !== 'string') continue
      lots.push({
        id: bot.id,
        name: typeof bot.name === 'string' && bot.name.trim() ? bot.name : 'Lot',
        background: '',
        created_at: typeof bot.created_at === 'string' ? bot.created_at : now,
        memory: bot.memory && Array.isArray(bot.memory.facts) && Array.isArray(bot.memory.events) ? bot.memory : emptyMemory(),
        compaction: { summary: null, watermark: null, last_run_at: null }
      })
    }
    // 指向常驻 Bot 的任务改记到对应 Lot（conversation_id 即归属）
    const residentIds = new Set(lots.slice(1).map((lot) => lot.id))
    for (const task of tasks) {
      if (task.resident_bot_id && residentIds.has(task.resident_bot_id)) task.conversation_id = task.resident_bot_id
    }
    return lots
  }

  /** 迁移早期 settings.json（W-03 前的 userData 文件） */
  private migrateLegacySettings(): Settings {
    try {
      const legacy = JSON.parse(readFileSync(join(this.dir, 'settings.json'), 'utf-8'))
      if (legacy?.model) {
        writeFileSync(join(this.dir, 'settings.json'), JSON.stringify(legacy), 'utf-8')
        return normalizeSettings(legacy)
      }
    } catch {
      // 无旧配置
    }
    return normalizeSettings({ model: null })
  }

  private cloneDb(db: DbShape): DbShape {
    return JSON.parse(JSON.stringify(db)) as DbShape
  }

  /** 数据文件被禁止写入时，在改内存之前就失败。写盘失败则回到这次修改之前。 */
  private commit<T>(apply: () => T): T {
    if (this.persistBlocked) throw new Error(this.persistBlocked)
    const before = this.cloneDb(this.db)
    try {
      const result = apply()
      this.syncLegacyFields()
      const tmp = this.file() + '.tmp'
      writeFileSync(tmp, JSON.stringify(this.db), 'utf-8')
      renameSync(tmp, this.file())
      this.lastGood = this.cloneDb(this.db)
      return result
    } catch (err) {
      this.db = before
      if (err instanceof MemoConflict) throw err
      if (err instanceof Error && /^(备忘内容不能为空|备忘最长 4000 字|到期时间无法识别|已配对设备已达上限（8）|名字不能为空|背景段落不能为空)$/.test(err.message)) {
        throw err
      }
      throw new Error('数据没有写到磁盘，这次修改已撤销。')
    }
  }

  /**
   * 旧版本只认识 default 会话、全局 memory 和 compaction。写回时把第一个 Lot
   * （id 为 default）的消息本来就在 conversation_id 上、记忆和水位同步过去，
   * 让旧构建至少还能打开主对话。常驻 Bot 已收成 Lot，不再写回 residents。
   */
  private syncLegacyFields(): void {
    const first = this.db.lots[0]
    if (!first) return
    this.db.conversations = [
      { id: DEFAULT_CONVERSATION, title: '主对话', created_at: first.created_at, updated_at: this.stamp() }
    ]
    this.db.memory = first.memory
    this.db.compaction = first.compaction
    this.db.residents = []
  }

  getSettings(): Settings & { qq: QqSettings } {
    return normalizeSettings(this.db.settings)
  }

  saveSettings(s: Settings): void {
    const next = normalizeSettings(s)
    const prev = normalizeSettings(this.db.settings)
    const qq = normalizeQq(next.qq)
    qq.bindings = sanitizeBindings(qq.bindings, prev.qq.bindings, (lotId) => this.getLot(lotId) !== null)
    this.commit(() => {
      this.db.settings = {
        model: next.model ? { ...next.model } : null,
        codex: next.codex ? { ...next.codex } : undefined,
        remote: { ...next.remote! },
        harness: next.harness ? { ...next.harness } : undefined,
        qq
      }
    })
  }

  rememberQqReturn(input: { clientKey?: string; taskId?: string; adapter: QqSession['adapter']; session: QqSession }): QqReturn {
    return this.commit(() => {
      const found = this.db.qqReturns.find((item) =>
        (input.clientKey !== undefined && item.clientKey === input.clientKey) ||
        (input.taskId !== undefined && item.taskId === input.taskId)
      )
      if (found) {
        if (input.clientKey) found.clientKey = input.clientKey
        if (input.taskId) found.taskId = input.taskId
        found.adapter = input.adapter
        found.session = { ...input.session }
        return { ...found, session: { ...found.session } }
      }
      const created: QqReturn = {
        clientKey: input.clientKey,
        taskId: input.taskId,
        adapter: input.adapter,
        session: { ...input.session }
      }
      this.db.qqReturns.push(created)
      return { ...created, session: { ...created.session } }
    })
  }

  qqReturnByClientKey(clientKey: string): QqReturn | null {
    const found = this.db.qqReturns.find((item) => item.clientKey === clientKey)
    return found ? { ...found, session: { ...found.session } } : null
  }

  qqReturnByTask(taskId: string): QqReturn | null {
    const found = this.db.qqReturns.find((item) => item.taskId === taskId)
    return found ? { ...found, session: { ...found.session } } : null
  }

  addMessage(conversationId: string, role: Message['role'], content: string, opts: Partial<Message> = {}): Message {
    const clientKey = opts.client_key?.trim()
    if (clientKey) {
      const existing = this.db.messages.find((item) => item.client_key === clientKey && item.role === 'user')
      if (existing) return existing
    }
    return this.commit(() => {
      const m: Message = {
        id: this.db.seq.message++,
        conversation_id: conversationId,
        role,
        content,
        kind: opts.kind ?? 'text',
        task_id: opts.task_id,
        tool_name: opts.tool_name,
        source: opts.source,
        memo_id: opts.memo_id,
        client_key: clientKey || undefined,
        created_at: this.stamp()
      }
      this.db.messages.push(m)
      return m
    })
  }

  listMessages(conversationId: string = DEFAULT_CONVERSATION): Message[] {
    return this.db.messages.filter((m) => m.conversation_id === conversationId)
  }

  createTask(input: Omit<Task, 'id' | 'created_at' | 'updated_at' | 'status'> & { status?: TaskStatus }): Task {
    const now = new Date().toISOString()
    return this.commit(() => {
      const t: Task = { id: randomUUID(), created_at: now, updated_at: now, status: input.status ?? 'queued', ...input }
      this.db.tasks.push(t)
      return t
    })
  }

  updateTask(id: string, patch: Partial<Task>): Task | null {
    if (!this.db.tasks.some((item) => item.id === id)) return null
    return this.commit(() => {
      const t = this.db.tasks.find((item) => item.id === id)
      if (!t) return null
      Object.assign(t, patch, { updated_at: this.stamp() })
      return t
    })
  }

  getTask(id: string): Task | null {
    return this.db.tasks.find((x) => x.id === id) ?? null
  }

  listTasks(): Task[] {
    return this.db.tasks
  }

  addTaskEvent(taskId: string, method: string, payload: unknown): void {
    this.commit(() => {
      this.db.task_events.push({
        id: this.db.seq.event++,
        task_id: taskId,
        method,
        payload: JSON.stringify(payload ?? null).slice(0, 4000),
        created_at: this.stamp()
      })
    })
  }

  /**
   * 重启后不重放指令。运行中的 Codex 任务、以及运行中或等待输入的 harness 任务都标为待核对。
   * 这里只改状态，不为旧任务创建会话。返回被改动的任务，供调用方在各自的 Lot 对话里说明。
   */
  markInterruptedOnStartup(): Task[] {
    if (!this.db.tasks.some((task) => task.status === 'running' || task.status === 'queued' || task.status === 'needs_input')) return []
    return this.commit(() => {
      const marked: Task[] = []
      for (const task of this.db.tasks) {
        if (task.status === 'running' || task.status === 'queued' || task.status === 'needs_input') {
          task.status = 'pending_check'
          task.updated_at = this.stamp()
          marked.push(task)
        }
      }
      return marked
    })
  }

  // ---- 备忘录（W-11） ----

  getMemo(id: string): Memo | null {
    return this.db.memos.find((m) => m.id === id) ?? null
  }

  /** 同一个 client_key 只创建一次，且不会改写已有内容。它不是登录凭据。旧备忘没有这个字段，不受影响。 */
  addMemo(content: string, opts: { due_at?: string; source: Memo['source']; clientKey?: string } = { source: 'manual' }): Memo {
    const clientKey = opts.clientKey?.trim()
    if (clientKey) {
      const existing = this.db.memos.find((m) => m.client_key === clientKey)
      if (existing) return existing
    }
    const now = this.stamp()
    return this.commit(() => {
      const m: Memo = {
        id: randomUUID().slice(0, 8),
        content,
        due_at: opts.due_at,
        status: 'active',
        reminded: false,
        source: opts.source,
        client_key: clientKey || undefined,
        revision: 1,
        created_at: now,
        updated_at: now
      }
      this.db.memos.push(m)
      return m
    })
  }

  listMemos(status?: 'active' | 'done'): Memo[] {
    return this.db.memos.filter((m) => !status || m.status === status)
  }

  updateMemo(id: string, patch: { content?: string; due_at?: string | null }, expectedRevision?: number): Memo | null {
    const m = this.db.memos.find((item) => item.id === id)
    if (!m) return null
    const revision = typeof m.revision === 'number' && Number.isInteger(m.revision) && m.revision >= 0 ? m.revision : 0
    if (expectedRevision !== undefined && expectedRevision !== revision) throw new MemoConflict()
    let content = m.content
    if (patch.content !== undefined) {
      content = patch.content.trim()
      if (!content) throw new Error('备忘内容不能为空')
      if (content.length > 4000) throw new Error('备忘最长 4000 字')
    }
    let due = m.due_at
    if (patch.due_at !== undefined) {
      if (patch.due_at === null || patch.due_at === '') {
        due = undefined
      } else {
        const time = Date.parse(patch.due_at)
        if (Number.isNaN(time)) throw new Error('到期时间无法识别')
        due = new Date(time).toISOString()
      }
    }
    return this.commit(() => {
      const current = this.db.memos.find((item) => item.id === id)
      if (!current) return null
      current.content = content
      if (due) current.due_at = due
      else delete current.due_at
      current.revision = revision + 1
      current.updated_at = this.stamp()
      return current
    })
  }

  searchMemos(query: string): Memo[] {
    const q = query.trim().toLowerCase()
    if (!q) return []
    return this.db.memos.filter((m) => m.content.toLowerCase().includes(q))
  }

  completeMemo(id: string): Memo | null {
    if (!this.db.memos.some((item) => item.id === id)) return null
    return this.commit(() => {
      const m = this.db.memos.find((item) => item.id === id)
      if (!m) return null
      m.status = 'done'
      m.revision = (typeof m.revision === 'number' ? m.revision : 0) + 1
      m.updated_at = this.stamp()
      return m
    })
  }

  /** 撤销完成。到期提醒重新武装，便于再次通知。 */
  reopenMemo(id: string): Memo | null {
    if (!this.db.memos.some((item) => item.id === id)) return null
    return this.commit(() => {
      const m = this.db.memos.find((item) => item.id === id)
      if (!m) return null
      m.status = 'active'
      m.reminded = false
      m.revision = (typeof m.revision === 'number' ? m.revision : 0) + 1
      m.updated_at = this.stamp()
      return m
    })
  }

  deleteMemo(id: string): boolean {
    if (!this.db.memos.some((item) => item.id === id)) return false
    this.commit(() => {
      this.db.memos = this.db.memos.filter((item) => item.id !== id)
    })
    return true
  }

  /** 到期未提醒的备忘（主进程定时检查用） */
  dueUnreminded(): Memo[] {
    const now = Date.now()
    return this.db.memos.filter(
      (m) => m.status === 'active' && !m.reminded && m.due_at && Date.parse(m.due_at) <= now
    )
  }

  linksForMemo(memoId: string): { messages: { id: number; excerpt: string }[]; tasks: { id: string; title: string; status: TaskStatus }[] } {
    return {
      messages: this.db.messages
        .filter((m) => m.memo_id === memoId && m.kind === 'text' && m.role === 'user')
        .map((m) => ({ id: m.id, excerpt: m.content.slice(0, 80) })),
      tasks: this.db.tasks
        .filter((t) => t.memo_id === memoId)
        .map((t) => ({ id: t.id, title: t.title, status: t.status }))
    }
  }

  markReminded(id: string): void {
    if (!this.db.memos.some((item) => item.id === id)) return
    this.commit(() => {
      const m = this.db.memos.find((item) => item.id === id)
      if (m) m.reminded = true
    })
  }

  // ---- 已配对手机（只存令牌哈希） ----

  addDevice(name: string, tokenHash: string): PairedDevice {
    if (this.db.devices.length >= MAX_DEVICES) throw new Error('已配对设备已达上限（8）')
    const now = new Date().toISOString()
    return this.commit(() => {
      const device: PairedDevice = {
        id: randomUUID(),
        name: name.trim().slice(0, 40) || 'iPhone',
        tokenHash,
        createdAt: now,
        lastSeenAt: now
      }
      this.db.devices.push(device)
      return device
    })
  }

  listDeviceSummaries(): DeviceSummary[] {
    return this.db.devices.map((d) => ({
      id: d.id,
      name: d.name,
      createdAt: d.createdAt,
      lastSeenAt: d.lastSeenAt
    }))
  }

  findDeviceByHash(tokenHash: string): PairedDevice | null {
    return (
      this.db.devices.find((d) => {
        if (d.tokenHash.length !== tokenHash.length) return false
        return timingSafeEqual(Buffer.from(d.tokenHash), Buffer.from(tokenHash))
      }) ?? null
    )
  }

  touchDevice(id: string): void {
    if (!this.db.devices.some((item) => item.id === id)) return
    this.commit(() => {
      const device = this.db.devices.find((item) => item.id === id)
      if (device) device.lastSeenAt = this.stamp()
    })
  }

  revokeDevice(id: string): boolean {
    if (!this.db.devices.some((item) => item.id === id)) return false
    this.commit(() => {
      this.db.devices = this.db.devices.filter((item) => item.id !== id)
    })
    return true
  }

  revokeAllDevices(): number {
    const n = this.db.devices.length
    if (n === 0) return 0
    this.commit(() => {
      this.db.devices = []
    })
    return n
  }

  // ---- 空闲压缩与长期记忆（idle-context-compaction，each-lot-a-person 起按 Lot 各一份） ----

  getLotCompaction(lotId: string): CompactionState {
    return this.getLot(lotId)?.compaction ?? { summary: null, watermark: null, last_run_at: null }
  }

  getLotMemory(lotId: string): BotMemory {
    return this.getLot(lotId)?.memory ?? emptyMemory()
  }

  /** 水位之后、尚未纳入摘要的用户/助手文本（不含任务卡片和工具消息）。 */
  listUnsummarizedTexts(conversationId: string = DEFAULT_CONVERSATION): Message[] {
    const watermark = this.getLotCompaction(conversationId).watermark ?? 0
    return this.db.messages.filter(
      (m) =>
        m.conversation_id === conversationId &&
        m.id > watermark &&
        m.kind === 'text' &&
        (m.role === 'user' || m.role === 'assistant')
    )
  }

  /**
   * 压缩成功后落盘：替换这个 Lot 的摘要、把他的水位推进到本次纳入的最后一条消息，
   * 并把抽出的记忆合并到他的记忆里。不动别的 Lot，也不删除或改写任何已存消息。
   * 一次最多写入 8 条记忆；事实超过 12 条时丢掉重要度最低的。
   * 这里只存摘要文本和记忆，不保存任务或备忘的副本。
   */
  applyCompaction(input: {
    lotId: string
    summary: string
    throughMessageId: number
    facts?: { text: string; importance: number }[]
    events?: string[]
  }): void {
    const summary = input.summary.trim()
    if (!summary) return
    this.commit(() => {
      const lot = this.db.lots.find((item) => item.id === input.lotId)
      if (!lot) return
      lot.compaction = {
        summary,
        watermark: Math.max(lot.compaction.watermark ?? 0, input.throughMessageId),
        last_run_at: new Date().toISOString()
      }
      let memory = lot.memory
      let budget = MEMORY_WRITE_CAP
      for (const f of input.facts ?? []) {
        if (budget <= 0) break
        memory = withFact(memory, f.text, f.importance, new Date().toISOString())
        budget--
      }
      for (const e of input.events ?? []) {
        if (budget <= 0) break
        memory = withEvent(memory, e, new Date().toISOString())
        budget--
      }
      lot.memory = memory
    })
  }

  // ---- Lot 名册（each-lot-a-person） ----

  listLots(): LotRecord[] {
    return this.db.lots
  }

  getLot(id: string): LotRecord | null {
    return this.db.lots.find((lot) => lot.id === id) ?? null
  }

  /** 创建 Lot 只走明确的创建动作：必须有名字和非空段落。 */
  createLot(name: string, background: string): LotRecord {
    const trimmedName = name.trim().slice(0, 24)
    const trimmedBackground = background.trim()
    if (!trimmedName) throw new Error('名字不能为空')
    if (!trimmedBackground) throw new Error('背景段落不能为空')
    const now = this.stamp()
    return this.commit(() => {
      const lot: LotRecord = {
        id: randomUUID(),
        name: trimmedName,
        background: trimmedBackground,
        created_at: now,
        memory: emptyMemory(),
        compaction: { summary: null, watermark: null, last_run_at: null }
      }
      this.db.lots.push(lot)
      return lot
    })
  }

  /**
   * 三行项目说明（project-workspace D4）：项目绝对路径、可以阅读整个项目、
   * 要保存的文件只写在 workspace。新建与追加共用，放在用户原句前面。
   */
  workspaceStatement(cwd: string): string {
    return (
      `项目目录：${cwd}\n` +
      '可以阅读这个项目目录里的文件。\n' +
      `要保存的文件只写在 ${workspaceDir(cwd)} 里，项目目录里的其他文件只读。`
    )
  }

  /**
   * 发给执行宿主的正文：三行项目说明 + 空行 + 用户原句。任务上保存的
   * instruction 仍是用户原句；Lot 的事实、事件和创建段落不进入 Harness 会话
   * （long-term-memory 的 Worker sessions 规则）。
   */
  executionPrompt(task: Task): string {
    return `${this.workspaceStatement(task.cwd)}\n\n${task.instruction}`
  }

  /** 追加正文与新建共用三行说明：即使这句话里写了别的路径，写的仍是原任务的项目。 */
  appendPrompt(task: Task, text: string): string {
    return `${this.workspaceStatement(task.cwd)}\n\n${text}`
  }
}
