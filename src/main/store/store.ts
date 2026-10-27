// 本地记录（W-03）：结构化 JSON 存储 + 原子写。
// 决策记录：SQLite(better-sqlite3) 因 Electron/Node 双 ABI 重编成本暂缓，接口按表结构设计，后续可平移。
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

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

export interface Task {
  id: string
  conversation_id: string
  kind: 'codex'
  title: string
  instruction: string
  cwd: string
  status: TaskStatus
  thread_id?: string
  turn_id?: string
  model?: string
  progress?: string
  summary?: string
  error?: string
  created_at: string
  updated_at: string
}

export interface Settings {
  model: { baseUrl: string; model: string; apiKey?: string } | null
  codex?: { cwd?: string }
}

interface DbShape {
  conversations: { id: string; title: string; created_at: string; updated_at: string }[]
  messages: Message[]
  tasks: Task[]
  task_events: { id: number; task_id: string; method: string; payload: string; created_at: string }[]
  settings: Settings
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
    try {
      return JSON.parse(readFileSync(this.file(), 'utf-8'))
    } catch {
      const now = new Date().toISOString()
      return {
        conversations: [{ id: DEFAULT_CONVERSATION, title: '主对话', created_at: now, updated_at: now }],
        messages: [],
        tasks: [],
        task_events: [],
        settings: this.migrateLegacySettings(),
        seq: { message: 1, event: 1 }
      }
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

  /** 应用重启后恢复：上一次仍在运行/排队的任务标记待核对（AC-08） */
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
}
