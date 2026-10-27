// Codex 任务管理器（W-07）：单例 app-server，任务生命周期映射到 Task 记录。
// 协议依据 HandoffDocs/tasks/personal-agent-desktop-v1/verify-w02-windows.md（0.164.0 实测）。
import { homedir } from 'node:os'
import type { LotStore, Task } from '../store/store'
import { CodexAppServer } from './appServer'

export type TaskUpdateListener = (task: Task) => void

const SUMMARY_MAX = 2000

export class CodexManager {
  private server = new CodexAppServer()
  private threadToTask = new Map<string, string>()
  private listeners: TaskUpdateListener[] = []
  private starting: Promise<void> | null = null
  private initialized = false

  constructor(private store: LotStore) {
    this.server.on('notification', (n) => this.handleNotification(n))
    this.server.on('exit', () => {
      this.initialized = false
      this.onServerExit()
    })
  }

  onUpdate(fn: TaskUpdateListener): void {
    this.listeners.push(fn)
  }

  private emit(task: Task): void {
    for (const fn of this.listeners) fn(task)
  }

  /** Codex 后端密钥注入：provider 用 env_key 引用时，由 Lot 设置提供，不依赖用户环境变量 */
  private providerEnv(): Record<string, string> {
    const m = this.store.getSettings().model
    if (m?.apiKey && /deepseek/i.test(m.baseUrl)) return { DEEPSEEK_API_KEY: m.apiKey }
    return {}
  }

  private async ensureStarted(cwd: string): Promise<void> {
    if (this.server.running && this.initialized) return
    if (!this.starting) {
      this.starting = (async () => {
        if (!this.server.running) {
          this.server.start(cwd, this.providerEnv())
          await new Promise((r) => setTimeout(r, 800))
        }
        // initialize 握手（thread/start 前必需）；重试应对进程刚起未就绪
        let lastErr: unknown = null
        for (let i = 0; i < 5; i++) {
          try {
            await this.server.request('initialize', { clientInfo: { name: 'Lot', title: 'Lot', version: '0.1.0' } })
            this.initialized = true
            return
          } catch (err) {
            lastErr = err
            await new Promise((r) => setTimeout(r, 1000))
          }
        }
        throw new Error(`initialize 握手失败：${String(lastErr)}`)
      })().finally(() => {
        this.starting = null
      })
    }
    await this.starting
  }

  /** 创建并启动一个真实 Codex 任务（thread/start + turn/start） */
  async startTask(task: Task): Promise<Task> {
    await this.ensureStarted(task.cwd)
    const conv = await this.server.request('thread/start', {
      cwd: task.cwd,
      approvalPolicy: 'never',
      sandbox: 'workspace-write'
    })
    const threadId = (conv as { thread?: { id?: string } })?.thread?.id ?? ''
    if (!threadId) throw new Error('thread/start 未返回 thread.id')
    this.threadToTask.set(threadId, task.id)
    const updated = this.store.updateTask(task.id, { thread_id: threadId, status: 'running' }) ?? task
    this.store.addTaskEvent(task.id, 'thread/start', { threadId })
    this.emit(updated)
    const turn = await this.server.request('turn/start', {
      threadId,
      input: [{ type: 'text', text: task.instruction }]
    })
    const turnId = (turn as { turn?: { id?: string } })?.turn?.id ?? ''
    const updated2 = this.store.updateTask(task.id, { turn_id: turnId }) ?? updated
    this.store.addTaskEvent(task.id, 'turn/start', { turnId })
    this.emit(updated2)
    return updated2
  }

  /** 追加要求到运行中的任务（turn/steer，需定向 expectedTurnId） */
  async append(taskId: string, text: string): Promise<void> {
    const task = this.store.getTask(taskId)
    if (!task?.thread_id || !task.turn_id) throw new Error('任务没有可追加的 turn')
    await this.server.request('turn/steer', {
      threadId: task.thread_id,
      expectedTurnId: task.turn_id,
      input: [{ type: 'text', text }]
    })
    this.store.addTaskEvent(taskId, 'turn/steer', { text })
    const updated = this.store.updateTask(taskId, { status: task.status === 'running' ? 'running' : task.status })
    if (updated) this.emit(updated)
  }

  /** 请求停止（turn/interrupt）；终态以 turn/completed status=interrupted 为准 */
  async stop(taskId: string): Promise<void> {
    const task = this.store.getTask(taskId)
    if (!task?.thread_id || !task.turn_id) throw new Error('任务没有可停止的 turn')
    await this.server.request('turn/interrupt', { threadId: task.thread_id, turnId: task.turn_id })
    this.store.addTaskEvent(taskId, 'turn/interrupt', {})
    const updated = this.store.updateTask(taskId, { status: 'stopped' })
    if (updated) this.emit(updated)
  }

  /** 停止 app-server（应用退出或测试收尾） */
  async dispose(): Promise<void> {
    await this.server.stop()
    this.initialized = false
  }

  private handleNotification(n: { method: string; params: unknown }): void {
    if (n.method === 'item/agentMessage/delta') {
      const p = n.params as { threadId?: string; delta?: string; text?: string }
      const taskId = this.threadToTask.get(p.threadId ?? '')
      if (!taskId) return
      const text = p.delta ?? p.text ?? ''
      const task = this.store.getTask(taskId)
      if (task) {
        // 进度只保留最近文本，不逐条落盘
        this.store.updateTask(taskId, { progress: (task.progress ?? '') + text })
        this.emit({ ...task, progress: (task.progress ?? '') + text })
      }
      return
    }
    if (n.method === 'item/completed') {
      const p = n.params as { threadId?: string; item?: { type?: string; text?: string; content?: unknown } }
      const taskId = this.threadToTask.get(p.threadId ?? '')
      if (!taskId) return
      const itemType = p.item?.type ?? ''
      if (itemType === 'agentMessage') {
        const text = p.item?.text ?? this.extractText(p.item?.content)
        if (text) {
          const updated = this.store.updateTask(taskId, { summary: text.slice(0, SUMMARY_MAX) })
          if (updated) this.emit(updated)
        }
      }
      this.store.addTaskEvent(taskId, 'item/completed', { type: itemType })
      return
    }
    if (n.method === 'turn/completed') {
      const p = n.params as { threadId?: string; turn?: { id?: string; status?: string; error?: { message?: string } | null } }
      const taskId = this.threadToTask.get(p.threadId ?? '')
      if (!taskId) return
      const status = p.turn?.status
      const map: Record<string, string> = { completed: 'completed', interrupted: 'stopped', failed: 'failed' }
      const next = map[status ?? ''] ?? 'pending_check'
      const patch: Record<string, unknown> = { status: next }
      if (p.turn?.error?.message) patch.error = p.turn.error.message
      if (next === 'completed' && !this.store.getTask(taskId)?.summary) {
        patch.summary = '（执行结束，未收到总结消息；详情见事件记录）'
      }
      const updated = this.store.updateTask(taskId, patch)
      this.store.addTaskEvent(taskId, 'turn/completed', { status })
      if (updated) this.emit(updated)
      return
    }
    if (n.method === 'error') {
      const p = n.params as { threadId?: string; error?: { message?: string } }
      const taskId = this.threadToTask.get(p.threadId ?? '')
      if (!taskId) return
      const updated = this.store.updateTask(taskId, { status: 'failed', error: p.error?.message ?? '未知错误' })
      this.store.addTaskEvent(taskId, 'error', p.error)
      if (updated) this.emit(updated)
    }
  }

  private onServerExit(): void {
    // 服务进程退出：运行中任务标待核对（AC-08），不虚构终态
    for (const [threadId, taskId] of this.threadToTask) {
      const t = this.store.getTask(taskId)
      if (t && (t.status === 'running' || t.status === 'needs_input')) {
        const updated = this.store.updateTask(taskId, { status: 'pending_check' })
        if (updated) this.emit(updated)
      }
    }
    this.threadToTask.clear()
  }

  private extractText(content: unknown): string {
    if (typeof content === 'string') return content
    if (Array.isArray(content)) {
      return content.map((c) => (typeof c === 'string' ? c : (c as { text?: string })?.text ?? '')).join('')
    }
    return ''
  }
}
