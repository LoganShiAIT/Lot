// 本地记录（W-03）：结构化 JSON 存储 + 原子写。
// 决策记录：SQLite(better-sqlite3) 因 Electron/Node 双 ABI 重编成本暂缓，接口按表结构设计，后续可平移。
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  composeResidentInstruction,
  emptyMemory,
  MEMORY_WRITE_CAP,
  withEvent,
  withFact,
  type BotMemory
} from '../agent/memory'

export type TaskStatus = 'queued' | 'running' | 'needs_input' | 'completed' | 'failed' | 'stopped' | 'pending_check'

export interface Message {
  id: number
  conversation_id: string
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  kind: 'text' | 'task-card'
  task_id?: string
  tool_name?: string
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
  pending_kind?: 'question' | 'approval'
  pending_prompt?: string
  pending_rpc?: string
  pending_approval_id?: string
  pending_questions?: TaskQuestion[]
  resident_bot_id?: string
  created_at: string
  updated_at: string
}

export interface ResidentBot {
  id: string
  name: string
  created_at: string
  memory: BotMemory
}

export interface Settings {
  model: { baseUrl: string; model: string; apiKey?: string } | null
  codex?: { cwd?: string }
  harness?: { command?: string; cwd?: string }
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
  source: 'chat' | 'manual'
  created_at: string
  updated_at: string
}

interface DbShape {
  conversations: { id: string; title: string; created_at: string; updated_at: string }[]
  messages: Message[]
  tasks: Task[]
  task_events: { id: number; task_id: string; method: string; payload: string; created_at: string }[]
  memos: Memo[]
  residents: ResidentBot[]
  settings: Settings
  compaction: CompactionState
  /** 主对话长期记忆（与常驻 Bot 的记忆、备忘、任务分开） */
  memory: BotMemory
  seq: { message: number; event: number }
}

const DEFAULT_CONVERSATION = 'default'

export class LotStore {
  private db: DbShape
  constructor(private dir: string) {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    this.db = this.load()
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
      residents: [],
      settings: this.migrateLegacySettings(),
      compaction: { summary: null, watermark: null, last_run_at: null },
      memory: emptyMemory(),
      seq: { message: 1, event: 1 }
    }
    try {
      const parsed = JSON.parse(readFileSync(this.file(), 'utf-8')) as Partial<DbShape>
      // 字段级合并：旧版本数据文件可能缺少新增字段；缺 compaction/memory 时视为尚未压缩
      return {
        ...fresh,
        ...parsed,
        residents: Array.isArray(parsed.residents) ? parsed.residents : [],
        compaction: { ...fresh.compaction, ...parsed.compaction },
        memory:
          parsed.memory && Array.isArray(parsed.memory.facts) && Array.isArray(parsed.memory.events)
            ? parsed.memory
            : fresh.memory,
        seq: { ...fresh.seq, ...parsed.seq }
      }
    } catch {
      return fresh
    }
  }

  /** 迁移早期 settings.json（W-03 前的 userData 文件） */
  private migrateLegacySettings(): Settings {
    try {
      const legacy = JSON.parse(readFileSync(join(this.dir, 'settings.json'), 'utf-8'))
      if (legacy?.model) {
        writeFileSync(join(this.dir, 'settings.json'), JSON.stringify(legacy), 'utf-8')
        return legacy
      }
    } catch {
      // 无旧配置
    }
    return { model: null }
  }

  private flush(): void {
    const tmp = this.file() + '.tmp'
    writeFileSync(tmp, JSON.stringify(this.db), 'utf-8')
    renameSync(tmp, this.file())
  }

  getSettings(): Settings {
    return this.db.settings
  }

  saveSettings(s: Settings): void {
    this.db.settings = s
    this.flush()
  }

  addMessage(conversationId: string, role: Message['role'], content: string, opts: Partial<Message> = {}): Message {
    const m: Message = {
      id: this.db.seq.message++,
      conversation_id: conversationId,
      role,
      content,
      kind: opts.kind ?? 'text',
      task_id: opts.task_id,
      tool_name: opts.tool_name,
      created_at: new Date().toISOString()
    }
    this.db.messages.push(m)
    this.flush()
    return m
  }

  listMessages(conversationId: string = DEFAULT_CONVERSATION): Message[] {
    return this.db.messages.filter((m) => m.conversation_id === conversationId)
  }

  createTask(input: Omit<Task, 'id' | 'created_at' | 'updated_at' | 'status'> & { status?: TaskStatus }): Task {
    const now = new Date().toISOString()
    const t: Task = { id: randomUUID(), created_at: now, updated_at: now, status: input.status ?? 'queued', ...input }
    this.db.tasks.push(t)
    this.flush()
    return t
  }

  updateTask(id: string, patch: Partial<Task>): Task | null {
    const t = this.db.tasks.find((x) => x.id === id)
    if (!t) return null
    Object.assign(t, patch, { updated_at: new Date().toISOString() })
    this.flush()
    return t
  }

  getTask(id: string): Task | null {
    return this.db.tasks.find((x) => x.id === id) ?? null
  }

  listTasks(): Task[] {
    return this.db.tasks
  }

  addTaskEvent(taskId: string, method: string, payload: unknown): void {
    this.db.task_events.push({
      id: this.db.seq.event++,
      task_id: taskId,
      method,
      payload: JSON.stringify(payload ?? null).slice(0, 4000),
      created_at: new Date().toISOString()
    })
    this.flush()
  }

  /**
   * 重启后不重放指令。运行中的 Codex 任务、以及运行中或等待输入的 harness 任务都标为待核对。
   * 这里只改状态，不为旧任务创建会话。
   */
  markInterruptedOnStartup(): number {
    let n = 0
    for (const t of this.db.tasks) {
      if (t.status === 'running' || t.status === 'queued' || t.status === 'needs_input') {
        t.status = 'pending_check'
        t.updated_at = new Date().toISOString()
        n++
      }
    }
    if (n > 0) this.flush()
    return n
  }

  // ---- 备忘录（W-11） ----

  addMemo(content: string, opts: { due_at?: string; source: 'chat' | 'manual' } = { source: 'manual' }): Memo {
    const now = new Date().toISOString()
    const m: Memo = {
      id: randomUUID().slice(0, 8),
      content,
      due_at: opts.due_at,
      status: 'active',
      reminded: false,
      source: opts.source,
      created_at: now,
      updated_at: now
    }
    this.db.memos.push(m)
    this.flush()
    return m
  }

  listMemos(status?: 'active' | 'done'): Memo[] {
    return this.db.memos.filter((m) => !status || m.status === status)
  }

  searchMemos(query: string): Memo[] {
    const q = query.trim().toLowerCase()
    if (!q) return []
    return this.db.memos.filter((m) => m.content.toLowerCase().includes(q))
  }

  completeMemo(id: string): Memo | null {
    const m = this.db.memos.find((x) => x.id === id)
    if (!m) return null
    m.status = 'done'
    m.updated_at = new Date().toISOString()
    this.flush()
    return m
  }

  deleteMemo(id: string): boolean {
    const before = this.db.memos.length
    this.db.memos = this.db.memos.filter((m) => m.id !== id)
    if (this.db.memos.length === before) return false
    this.flush()
    return true
  }

  /** 到期未提醒的备忘（主进程定时检查用） */
  dueUnreminded(): Memo[] {
    const now = Date.now()
    return this.db.memos.filter(
      (m) => m.status === 'active' && !m.reminded && m.due_at && Date.parse(m.due_at) <= now
    )
  }

  markReminded(id: string): void {
    const m = this.db.memos.find((x) => x.id === id)
    if (m) {
      m.reminded = true
      this.flush()
    }
  }

  // ---- 空闲压缩与长期记忆（idle-context-compaction） ----

  getCompaction(): CompactionState {
    return this.db.compaction
  }

  getLongTermMemory(): BotMemory {
    return this.db.memory
  }

  /** 水位之后、尚未纳入摘要的用户/助手文本（不含任务卡片和工具消息）。 */
  listUnsummarizedTexts(conversationId: string = DEFAULT_CONVERSATION): Message[] {
    const watermark = this.db.compaction.watermark ?? 0
    return this.db.messages.filter(
      (m) =>
        m.conversation_id === conversationId &&
        m.id > watermark &&
        m.kind === 'text' &&
        (m.role === 'user' || m.role === 'assistant')
    )
  }

  /**
   * 压缩成功后落盘：替换摘要、把水位推进到本次纳入的最后一条消息，并合并长期记忆。
   * 不删除也不改写任何已存消息。一次最多写入 8 条记忆；事实超过 12 条时丢掉重要度最低的。
   * 这里只存摘要文本和记忆，不保存任务或备忘的副本。
   */
  applyCompaction(input: {
    summary: string
    throughMessageId: number
    facts?: { text: string; importance: number }[]
    events?: string[]
  }): void {
    const summary = input.summary.trim()
    if (!summary) return
    const watermark = Math.max(this.db.compaction.watermark ?? 0, input.throughMessageId)
    this.db.compaction = { summary, watermark, last_run_at: new Date().toISOString() }
    let memory = this.db.memory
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
    this.db.memory = memory
    this.flush()
  }

  // ---- 常驻 Bot（与主对话记忆、临时任务分开） ----

  createResident(name: string): ResidentBot {
    const bot: ResidentBot = {
      id: randomUUID(),
      name: name.trim().slice(0, 24) || 'Bot',
      created_at: new Date().toISOString(),
      memory: emptyMemory()
    }
    this.db.residents.push(bot)
    this.flush()
    return bot
  }

  listResidents(): ResidentBot[] {
    return this.db.residents
  }

  getResident(id: string): ResidentBot | null {
    return this.db.residents.find((bot) => bot.id === id) ?? null
  }

  addResidentFact(id: string, text: string, importance = 1): void {
    const bot = this.getResident(id)
    if (!bot || !text.trim()) return
    bot.memory = withFact(bot.memory, text.trim(), importance, new Date().toISOString())
    this.flush()
  }

  addResidentEvent(id: string, text: string): void {
    const bot = this.getResident(id)
    if (!bot || !text.trim()) return
    bot.memory = withEvent(bot.memory, text.trim(), new Date().toISOString())
    this.flush()
  }

  /**
   * 发给执行宿主的正文。临时任务原样返回，不附带任何人设或主对话记忆。
   * 常驻 Bot 被叫醒时，只附上它自己的事实和事件。
   */
  executionPrompt(task: Task): string {
    if (!task.resident_bot_id) return task.instruction
    const bot = this.getResident(task.resident_bot_id)
    return composeResidentInstruction(task.instruction, bot?.memory ?? null)
  }
}
