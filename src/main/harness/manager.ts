import { randomUUID } from 'node:crypto'
import type { LotStore, Task } from '../store/store'
import { resolveWorkdir } from './paths'
import { HarnessHost } from './host'

export type TaskUpdateListener = (task: Task) => void

const SUMMARY_MAX = 2000
const PROGRESS_MAX = 4000
const CONFINING_PRESET = 'standard'
const CONFINING_MODE = 'workspace-write'

interface SessionEvent {
  type?: string
  data?: Record<string, unknown>
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return ''
  if (Array.isArray(value)) return value.map((item) => textOf(item)).join('')
  const record = value as { text?: unknown; content?: unknown; delta?: unknown; message?: unknown }
  if (typeof record.text === 'string') return record.text
  if (typeof record.delta === 'string') return record.delta
  if (record.content !== undefined) return textOf(record.content)
  if (record.message !== undefined) return textOf(record.message)
  return ''
}

export class HarnessManager {
  private host = new HarnessHost()
  private listeners: TaskUpdateListener[] = []
  private starting: Promise<void> | null = null
  private ready = false
  private sessionToTask = new Map<string, string>()
  private following = new Set<string>()
  private assistantText = new Map<string, string>()
  private progressText = new Map<string, string>()
  private cancelRequested = new Set<string>()

  constructor(private store: LotStore) {
    this.host.on('exit', () => {
      this.ready = false
      this.following.clear()
      this.markLost('执行宿主已退出，任务状态待核对')
    })
  }

  onUpdate(fn: TaskUpdateListener): void {
    this.listeners.push(fn)
  }

  stopNow(): void {
    this.markLost('应用正在退出，任务状态待核对')
    this.host.stopNow()
    this.ready = false
  }

  async startTask(task: Task): Promise<void> {
    const cwd = resolveWorkdir(task.cwd)
    const stored = this.store.updateTask(task.id, { cwd }) ?? task
    try {
      await this.ensureHost()
      const created = await this.call<{ sessionId: string; agentPreset?: string }>('session/create', {
        cwd,
        agentPreset: CONFINING_PRESET
      })
      if (!created.ok) throw new Error(created.error.message)
      const sessionId = created.value.sessionId
      if (!sessionId) throw new Error('session/create 没有返回 sessionId')
      this.sessionToTask.set(sessionId, task.id)
      this.store.updateTask(task.id, { session_id: sessionId, cwd })
      this.store.addTaskEvent(task.id, 'session/create', { sessionId, cwd, agentPreset: created.value.agentPreset ?? CONFINING_PRESET })
      const mode = await this.sandboxMode(sessionId)
      if (mode !== CONFINING_MODE) {
        await this.call('session/cancel', { sessionId }).catch(() => undefined)
        throw new Error(
          `这次委派被拒绝：standard 预设的沙箱模式是 ${mode || '未知'}，不能把改文件和命令限制在任务目录。没有启动这一轮。`
        )
      }
      const prompted = await this.prompt(sessionId, 'queue', this.store.executionPrompt(stored))
      if (!prompted.ok) throw new Error(modelFailure(prompted.error))
      this.store.addTaskEvent(task.id, 'session/prompt', { accepted: true })
      const running = this.store.updateTask(task.id, { status: 'running', session_id: sessionId, cwd })
      if (running) this.emit(running)
      this.watch(sessionId, task.id)
    } catch (error) {
      const current = this.store.getTask(task.id)
      if (current?.session_id) await this.call('session/cancel', { sessionId: current.session_id }).catch(() => undefined)
      this.fail(task.id, error instanceof Error ? error.message : String(error))
      throw error
    }
  }

  async append(taskId: string, text: string): Promise<void> {
    const task = this.store.getTask(taskId)
    if (!task) throw new Error('任务不存在')
    if (!task.session_id) {
      this.note(task, '该任务没有执行会话，不能追加，也不会另建任务')
      throw new Error('该任务没有执行会话，不能追加，也不会另建任务')
    }
    await this.ensureHost()
    const steerFirst = task.status === 'running' || task.status === 'needs_input'
    let result = await this.prompt(task.session_id, steerFirst ? 'steer' : 'queue', text)
    if (!result.ok && /steer/i.test(`${result.error.code} ${result.error.message}`)) {
      result = await this.prompt(task.session_id, 'queue', text)
    }
    if (!result.ok) {
      const message = result.error.code === 'session-not-found' ? '执行会话已不在，不能追加，也不会另建任务' : result.error.message
      this.note(task, message)
      if (result.error.code === 'session-not-found') this.markOne(task.id, message)
      throw new Error(message)
    }
    this.store.addTaskEvent(taskId, 'session/prompt', { append: true, accepted: true })
    const next = this.store.updateTask(taskId, {
      status: terminal(task.status) ? 'running' : task.status,
      error: undefined
    })
    if (next) this.emit(next)
    this.watch(task.session_id, taskId)
  }

  async stop(taskId: string): Promise<void> {
    const task = this.store.getTask(taskId)
    if (!task) throw new Error('任务不存在')
    if (!task.session_id) {
      this.note(task, '该任务没有执行会话，不能停止')
      throw new Error('该任务没有执行会话，不能停止')
    }
    await this.ensureHost()
    this.cancelRequested.add(task.session_id)
    const result = await this.call<{ accepted: true }>('session/cancel', { sessionId: task.session_id })
    if (!result.ok) {
      this.cancelRequested.delete(task.session_id)
      this.note(task, result.error.message)
      throw new Error(result.error.message)
    }
    this.store.addTaskEvent(taskId, 'session/cancel', { accepted: true })
    if (!this.following.has(task.session_id) && task.status !== 'running' && task.status !== 'needs_input') {
      const stopped = this.store.updateTask(taskId, { status: 'stopped' })
      if (stopped) this.emit(stopped)
    }
  }

  async reply(taskId: string, text: string): Promise<void> {
    const task = this.store.getTask(taskId)
    if (!task?.session_id || !task.pending_rpc || !task.pending_kind) {
      throw new Error('这个任务没有可提交的回复')
    }
    await this.ensureHost()
    const value =
      task.pending_kind === 'approval'
        ? {
            sessionId: task.session_id,
            approvalId: task.pending_approval_id,
            outcome: text === 'rejected' ? 'rejected' : 'allowed-once'
          }
        : {
            sessionId: task.session_id,
            answer: {
              answers: (task.pending_questions ?? []).map((question) => {
                const selected = question.options?.some((option) => option.label === text) ? [text] : []
                return selected.length > 0 ? { id: question.id, selected } : { id: question.id, selected: [], custom: text }
              })
            }
          }
    const receipt = await this.host.respond(task.pending_rpc, value)
    if (!receipt.accepted) {
      this.fail(taskId, `回复没有送回执行会话（${receipt.reason ?? '未接受'}）`)
      throw new Error('回复没有送回执行会话')
    }
    const updated = this.store.updateTask(taskId, {
      status: 'running',
      pending_kind: undefined,
      pending_prompt: undefined,
      pending_rpc: undefined,
      pending_approval_id: undefined,
      pending_questions: undefined
    })
    this.store.addTaskEvent(taskId, 'respond', { kind: task.pending_kind })
    if (updated) this.emit(updated)
  }

  private async ensureHost(): Promise<void> {
    if (this.ready && this.host.running) return
    if (!this.starting) {
      this.starting = this.boot().finally(() => {
        this.starting = null
      })
    }
    await this.starting
  }

  private async boot(): Promise<void> {
    const settings = this.store.getSettings()
    await this.host.start({
      configuredCommand: settings.harness?.command,
      lotApiKey: settings.model?.apiKey
    })
    this.ready = true
  }

  private call<T>(method: string, request: unknown) {
    return this.host.rpc<T>(method, { request })
  }

  private prompt(sessionId: string, mode: 'queue' | 'steer', text: string) {
    return this.call<{ accepted: true }>('session/prompt', {
      requestId: randomUUID(),
      sessionId,
      mode,
      content: [{ type: 'text', text }],
      clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone
    })
  }

  private async sessionEvents(sessionId: string): Promise<SessionEvent[]> {
    const page = await this.call<{ records?: { event?: SessionEvent }[] }>('session/events', {
      address: { kind: 'session', sessionId },
      maxMessages: 40
    })
    if (!page.ok) return []
    return (page.value.records ?? []).flatMap((record) => (record.event ? [record.event] : []))
  }

  private async sandboxMode(sessionId: string): Promise<string> {
    const started = Date.now()
    while (Date.now() - started < 5000) {
      const mode = (await this.sessionEvents(sessionId)).find((event) => event.type === 'sandbox/mode')?.data?.mode
      if (typeof mode === 'string') return mode
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    return ''
  }

  private watch(sessionId: string, taskId: string): void {
    if (this.following.has(sessionId)) return
    this.following.add(sessionId)
    void this.follow(sessionId, taskId).finally(() => this.following.delete(sessionId))
  }

  private async follow(sessionId: string, taskId: string): Promise<void> {
    while (this.host.running) {
      const task = this.store.getTask(taskId)
      if (!task || terminal(task.status)) return
      const waited = await this.call<{
        reason?: 'idle' | 'input-required' | 'timeout'
        state?: { running?: boolean; cursor?: number }
      }>('session/wait', { sessionId, timeoutMs: 15000, maxMessages: 4 })
      if (!waited.ok) {
        this.markOne(taskId, waited.error.message)
        return
      }
      if (waited.value.reason === 'input-required') {
        await this.call('session/cancel', { sessionId }).catch(() => undefined)
        this.fail(taskId, '执行宿主要求了 Lot 还不能在卡片上回答的交互，这次执行失败。')
        return
      }
      const events = await this.sessionEvents(sessionId)
      const assistant = [...events].reverse().find((event) => event.type === 'assistant/message')
      const summary = textOf(assistant?.data?.message)
      if (summary) this.noteProgress(taskId, summary)
      const end = [...events].reverse().find((event) => event.type === 'turn/end')
      if (waited.value.reason === 'idle' && waited.value.state?.running === false && end) {
        this.onTurnEnd(taskId, sessionId, end.data)
        return
      }
      if (waited.value.reason === 'idle') await new Promise((resolve) => setTimeout(resolve, 300))
    }
  }

  private noteProgress(taskId: string, text: string): void {
    const next = text.slice(-PROGRESS_MAX)
    this.progressText.set(taskId, next)
    this.assistantText.set(taskId, next)
    const task = this.store.getTask(taskId)
    if (!task || terminal(task.status)) return
    const updated = this.store.updateTask(taskId, { progress: next })
    if (updated) this.emit(updated)
  }

  private onTurnEnd(taskId: string, sessionId: string, data: Record<string, unknown> | undefined): void {
    const reason = (data?.reason ?? {}) as { kind?: string; error?: { message?: string; code?: string } }
    const kind = reason.kind ?? ''
    const task = this.store.getTask(taskId)
    if (!task || terminal(task.status)) return
    let status: Task['status'] = 'pending_check'
    let error: string | undefined
    let summary = this.assistantText.get(taskId) ?? task.summary
    if (kind === 'completed') {
      status = 'completed'
      if (!summary) summary = '执行结束，宿主没有返回可摘录的回复。'
    } else if (kind === 'aborted') status = 'stopped'
    else if (kind === 'error') {
      status = 'failed'
      error = modelFailure({ message: reason.error?.message ?? '执行失败', code: reason.error?.code ?? '' })
    } else if (kind === 'max-tokens') {
      status = 'failed'
      error = '执行因达到输出上限而结束'
    } else if (kind === 'blocked') {
      status = 'failed'
      error = '执行停在 Lot 无法继续的阻塞状态'
    } else if (kind === 'interrupted') {
      status = 'pending_check'
      error = '执行在宿主侧中断，状态待核对'
    }
    if (this.cancelRequested.has(sessionId) && kind === 'aborted') status = 'stopped'
    this.cancelRequested.delete(sessionId)
    const updated = this.store.updateTask(taskId, {
      status,
      summary: summary?.slice(0, SUMMARY_MAX),
      error,
      progress: this.progressText.get(taskId) ?? task.progress,
      pending_kind: undefined,
      pending_prompt: undefined,
      pending_rpc: undefined,
      pending_approval_id: undefined,
      pending_questions: undefined
    })
    this.store.addTaskEvent(taskId, 'turn/end', { kind })
    if (updated) this.emit(updated)
  }

  private fail(taskId: string, message: string): void {
    const task = this.store.getTask(taskId)
    if (!task || task.status === 'failed') return
    const updated = this.store.updateTask(taskId, { status: 'failed', error: message })
    if (updated) this.emit(updated)
  }

  private note(task: Task, message: string): void {
    const updated = this.store.updateTask(task.id, { error: message })
    if (updated) this.emit(updated)
  }

  private markLost(message: string): void {
    for (const task of this.store.listTasks()) {
      if (task.kind !== 'harness') continue
      if (task.status === 'running' || task.status === 'needs_input' || task.status === 'queued') {
        this.markOne(task.id, message)
      }
    }
  }

  private markOne(taskId: string, message: string): void {
    const updated = this.store.updateTask(taskId, { status: 'pending_check', error: message })
    if (updated) this.emit(updated)
  }

  private emit(task: Task): void {
    for (const listener of this.listeners) listener(task)
  }
}

function terminal(status: Task['status']): boolean {
  return status === 'completed' || status === 'failed' || status === 'stopped' || status === 'pending_check'
}

function modelFailure(error: { message: string; code: string }): string {
  if (error.code === 'model-unavailable' || error.code === 'AUTH') {
    return `执行模块的模型不可用：${error.message}`
  }
  return error.message
}
