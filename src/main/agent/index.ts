// 每句话都属于当前打开的 Lot（each-lot-a-person）。
// 只读工具和备忘工具随时可用。一句话不得新建 Lot；明确的动手请求在这个 Lot
// 没有未结束执行时新建一条内部任务，有则追加到原 Harness 会话。
import {
  streamChat,
  isConfigured,
  toWireToolCalls,
  type ChatMessage,
  type ModelConfig,
  type ToolCall
} from '../models/openaiCompat'
import { TOOL_DEFS, executeTool } from '../tools'
import type { LotStore, Task } from '../store/store'
import { ensureWorkspace, extractWorkdir, resolveProjectDir } from '../harness/paths'
import { looksLikeDelegate } from './intent'
import { buildHistory, buildSystemPrompt } from './context'

const SYSTEM_PROMPT_BASE =
  '你是 Lot，用户的个人 Agent，运行在用户的电脑上。' +
  '用户在这条对话里跟你说话。你直接回答，并可以调用只读工具（列目录/读文件/查任务）和备忘工具。' +
  '你内置备忘录系统：用户说「记一下/备忘/别忘了/提醒我…」时立即调用 create_memo（时间换算为 ISO 8601 绝对时间，含时区偏移，如 2026-10-28T09:00:00+08:00），' +
  '用户查询备忘时用 search_memos / list_memos，确认办完时用 complete_memo。' +
  '用户提到之前的任务时，用 list_tasks / read_task 查看任务表，不要凭记忆复述任务正文。' +
  '不要声称已经打开执行会话。对方只说「帮我做」且没有目录时，你就在这条对话里处理，不要表示任务已经派给别的会话。' +
  '你不能写文件或运行命令；做不到就说明做不到。' +
  '回答简洁、如实，不确定就说不确定。'

const MAX_TOOL_ROUNDS = 6
const DEFAULT_LOT = 'default'
/** 一个 Lot 同时最多一件这样的执行：再来的明确动手请求追加到原会话 */
const UNFINISHED: Task['status'][] = ['queued', 'running', 'needs_input']

function localIsoNow(): string {
  const d = new Date()
  const off = -d.getTimezoneOffset()
  const sign = off >= 0 ? '+' : '-'
  const pad = (n: number): string => String(Math.abs(n)).padStart(2, '0')
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`
  )
}

function unconfiguredNotice(): string {
  return '尚未配置模型服务：侧栏底部「设置」里填入服务商和 API Key。'
}

/** 主进程交给 Agent 的执行通道：新开一条任务，或把话打到既有会话上。 */
export interface TaskExecutor {
  start(instruction: string, cwd: string, meta?: { title?: string; memoId?: string; lotId?: string }): Task
  append(taskId: string, text: string): Promise<void>
  reply(taskId: string, text: string): Promise<void>
}

export type AgentEvent =
  | { type: 'user'; message: { id: number; conversation_id: string; role: 'user'; content: string; source?: 'desktop' | 'phone' | 'qq'; memo_id?: string } }
  | { type: 'delta'; lotId: string; text: string }
  | { type: 'tool_start'; lotId: string; name: string; args: string }
  | { type: 'tool_result'; lotId: string; name: string; ok: boolean; output: string }

export interface AgentOptions {
  converse?: (userText: string, emit: (event: AgentEvent) => void) => Promise<void>
}

export interface ChatOptions {
  lotId?: string
  allowDelegate?: boolean
  source?: 'desktop' | 'phone' | 'qq'
  memoId?: string
  clientKey?: string
}

export class Agent {
  private busy = false

  constructor(
    private store: LotStore,
    private options: AgentOptions = {}
  ) {}

  getModelConfig(): ModelConfig | null {
    const m = this.store.getSettings().model
    if (!m?.baseUrl || !m.model || !m.apiKey) return null
    return { baseUrl: m.baseUrl, model: m.model, apiKey: m.apiKey }
  }

  /** 是否正在生成回复。空闲压缩据此避让，不和对话抢同一次生成。 */
  isBusy(): boolean {
    return this.busy
  }

  /** 用户消息只进入当前打开的 Lot。 */
  async chat(userText: string, emit: (e: AgentEvent) => void, executor: TaskExecutor, opts?: ChatOptions): Promise<void> {
    this.busy = true
    try {
      await this.run(userText, emit, executor, opts)
    } finally {
      this.busy = false
    }
  }

  /** 这个 Lot 还没结束的那条执行（queued/running/needs_input）；pending_check 不算。 */
  activeExecution(lotId: string): Task | null {
    const active = this.store
      .listTasks()
      .filter((t) => t.conversation_id === lotId && UNFINISHED.includes(t.status))
    return active[active.length - 1] ?? null
  }

  private async run(
    userText: string,
    emit: (e: AgentEvent) => void,
    executor: TaskExecutor,
    opts?: ChatOptions
  ): Promise<void> {
    const lotId = opts?.lotId && this.store.getLot(opts.lotId) ? opts.lotId : DEFAULT_LOT
    const memoId = opts?.memoId && this.store.getMemo(opts.memoId) ? opts.memoId : undefined
    const userMessage = this.store.addMessage(lotId, 'user', userText, {
      source: opts?.source ?? 'desktop',
      memo_id: memoId,
      client_key: opts?.clientKey
    })
    emit({
      type: 'user',
      message: {
        id: userMessage.id,
        conversation_id: lotId,
        role: 'user',
        content: userMessage.content,
        source: userMessage.source,
        memo_id: userMessage.memo_id
      }
    })

    const cfg = this.getModelConfig()
    if (!cfg || !isConfigured(cfg)) {
      this.say(lotId, unconfiguredNotice(), emit)
      return
    }

    if (opts?.allowDelegate !== false) {
      const active = this.activeExecution(lotId)
      if (active?.status === 'needs_input') {
        // 提问出现在这条对话里，回答也从这句对话送回原会话
        try {
          await executor.reply(active.id, userText)
          this.say(lotId, '回答已经送回正在执行的会话。', emit)
        } catch (err) {
          this.say(lotId, `回答没有送回执行会话：${(err as Error).message}`, emit)
        }
        return
      }
      if (active && looksLikeDelegate(userText)) {
        // 已有未结束执行：明确的动手请求追加到原会话，不建第二条任务
        try {
          await executor.append(active.id, userText)
          this.say(lotId, '已把这句追加到正在执行的会话。', emit)
        } catch (err) {
          this.say(lotId, (err as Error).message, emit)
        }
        return
      }
      if (!active && looksLikeDelegate(userText)) {
        // 没有未结束执行（pending_check 也不算）才新建一条内部任务和一个会话。
        // 项目目录解析成功、workspace 建好之后才算数；否则不新建，对话里说明原因
        const settings = this.store.getSettings()
        const named = extractWorkdir(userText)
        const resolved = resolveProjectDir({
          named,
          savedHarness: settings.harness?.cwd,
          savedCodex: settings.codex?.cwd
        })
        if (!resolved.ok) {
          this.say(lotId, resolved.reason, emit)
          return
        }
        const workspace = ensureWorkspace(resolved.dir)
        if (!workspace.ok) {
          this.say(lotId, workspace.reason, emit)
          return
        }
        executor.start(userText, resolved.dir, { title: userText.slice(0, 60), memoId, lotId })
        this.say(lotId, '这件事我开始做了，进度和结果都会回到这条对话。', emit)
        return
      }
    }

    if (this.options.converse) {
      await this.options.converse(userText, emit)
      return
    }
    await this.toolLoop(cfg, emit, lotId, userText)
  }

  getHistory(lotId: string = DEFAULT_LOT) {
    return this.store.listMessages(lotId)
  }

  private say(lotId: string, text: string, emit: (e: AgentEvent) => void): void {
    this.store.addMessage(lotId, 'assistant', text)
    emit({ type: 'delta', lotId, text })
  }

  private async toolLoop(
    cfg: ModelConfig,
    emit: (e: AgentEvent) => void,
    lotId: string,
    userText: string
  ): Promise<void> {
    // 工作上下文 = 系统提示（创建段落 + 长期记忆 + 本 Lot 未完成任务索引 + 当前摘要）
    //   + 这个 Lot 水位之后的文本尾巴（≤40 条）
    const system = `${buildSystemPrompt(this.store, SYSTEM_PROMPT_BASE, userText, lotId)}\n\n当前时间：${localIsoNow()}`
    const messages: ChatMessage[] = [{ role: 'system', content: system }, ...buildHistory(this.store, lotId)]
    let finalText = ''
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      let roundText = ''
      let toolCalls: ToolCall[] = []
      for await (const ev of streamChat(cfg, messages, TOOL_DEFS)) {
        if (ev.type === 'delta') {
          roundText += ev.text
          emit({ type: 'delta', lotId, text: ev.text })
        } else {
          toolCalls = ev.calls
        }
      }
      if (toolCalls.length === 0) {
        finalText = roundText
        break
      }
      messages.push({ role: 'assistant', content: roundText, tool_calls: toWireToolCalls(toolCalls) })
      for (const call of toolCalls) {
        emit({ type: 'tool_start', lotId, name: call.name, args: call.arguments })
        const result = executeTool(call.name, call.arguments, { store: this.store })
        emit({ type: 'tool_result', lotId, name: call.name, ok: result.ok, output: result.output })
        this.store.addMessage(lotId, 'tool', result.output.slice(0, 8000), { tool_name: call.name })
        messages.push({ role: 'tool', content: result.output.slice(0, 16000), tool_call_id: call.id, name: call.name })
      }
    }
    if (!finalText) finalText = '（工具调用达到轮次上限，未产出最终回复）'
    this.store.addMessage(lotId, 'assistant', finalText)
  }
}
