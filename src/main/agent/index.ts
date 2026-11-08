// 主对话先判断再决定要不要派发。
// 只读工具和备忘工具随时可用。临时 Bot 不写人设，也不拿走主对话的长期记忆。
import {
  streamChat,
  isConfigured,
  toWireToolCalls,
  type ChatMessage,
  type ModelConfig,
  type ToolCall
} from '../models/openaiCompat'
import { TOOL_DEFS, executeTool } from '../tools'
import type { LotStore, ResidentBot, Task } from '../store/store'
import { extractWorkdir, resolveWorkdir } from '../harness/paths'
import {
  decideDispatch,
  explicitResidentName,
  judgeDispatch,
  type DispatchJob,
  type DispatchJudgment
} from './dispatch'
import { buildHistory, buildSystemPrompt } from './context'

const SYSTEM_PROMPT_BASE =
  '你是 Lot，用户的个人 Agent，运行在用户的电脑上。' +
  '用户只在这条主对话里跟你说话。你直接回答，并可以调用只读工具（列目录/读文件/查任务）和备忘工具。' +
  '你内置备忘录系统：用户说「记一下/备忘/别忘了/提醒我…」时立即调用 create_memo（时间换算为 ISO 8601 绝对时间，含时区偏移，如 2026-10-28T09:00:00+08:00），' +
  '用户查询备忘时用 search_memos / list_memos，确认办完时用 complete_memo。' +
  '用户提到之前的任务时，用 list_tasks / read_task 查看任务表，不要凭记忆复述任务正文。' +
  '不要声称已经打开执行会话。对方只说「帮我做」时，你就在这条对话里处理，不要表示任务已经派给别的会话。' +
  '你不能写文件或运行命令；做不到就说明做不到。' +
  '回答简洁、如实，不确定就说不确定。'

const MAX_TOOL_ROUNDS = 6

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

function unconfiguredNotice(created: ResidentBot | null): string {
  const setup = '尚未配置模型服务：侧栏底部「设置」里填入服务商和 API Key。'
  if (!created) return setup
  return `已新建常驻 Bot「${created.name}」，它留在名册上。${setup}`
}

export type Delegate = (
  instruction: string,
  cwd: string,
  meta?: { title?: string; residentBotId?: string }
) => Task

export type AgentEvent =
  | { type: 'user'; message: { id: number; role: 'user'; content: string; source?: 'desktop' | 'phone'; memo_id?: string } }
  | { type: 'delta'; text: string }
  | { type: 'tool_start'; name: string; args: string }
  | { type: 'tool_result'; name: string; ok: boolean; output: string }
  | { type: 'task_card'; task: Task }

export interface AgentOptions {
  judge?: (userText: string, residents: ResidentBot[]) => Promise<DispatchJudgment | null>
  converse?: (userText: string, emit: (event: AgentEvent) => void) => Promise<void>
  onResident?: () => void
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

  /** 主对话是否正在生成回复。空闲压缩据此避让，不和主对话抢同一次生成。 */
  isBusy(): boolean {
    return this.busy
  }

  /** 每句话都进主对话。两条判断没同时成立就不创建 harness 会话。 */
  async chat(
    userText: string,
    emit: (e: AgentEvent) => void,
    delegate: Delegate,
    opts?: { allowDelegate?: boolean; source?: 'desktop' | 'phone'; memoId?: string; clientKey?: string }
  ): Promise<void> {
    this.busy = true
    try {
      await this.run(userText, emit, delegate, opts)
    } finally {
      this.busy = false
    }
  }

  private async run(
    userText: string,
    emit: (e: AgentEvent) => void,
    delegate: Delegate,
    opts?: { allowDelegate?: boolean; source?: 'desktop' | 'phone'; memoId?: string; clientKey?: string }
  ): Promise<void> {
    const memoId = opts?.memoId && this.store.getMemo(opts.memoId) ? opts.memoId : undefined
    const userMessage = this.store.addMessage('default', 'user', userText, {
      source: opts?.source ?? 'desktop',
      memo_id: memoId,
      client_key: opts?.clientKey
    })
    emit({ type: 'user', message: { id: userMessage.id, role: 'user', content: userMessage.content, source: userMessage.source, memo_id: userMessage.memo_id } })
    const created = this.createResidentIfAsked(userText)

    const cfg = this.getModelConfig()
    if (!cfg || !isConfigured(cfg)) {
      this.say(unconfiguredNotice(created), emit)
      return
    }

    // 委派判定：协作与复杂度两条判断都成立才派发（dispatch-policy）。手机未授权执行时整段跳过。
    if (!created && opts?.allowDelegate !== false) {
      let judgment: DispatchJudgment | null = null
      try {
        judgment = this.options.judge
          ? await this.options.judge(userText, this.store.listResidents())
          : await judgeDispatch(cfg, userText, this.store.listResidents())
      } catch {
        judgment = null
      }
      const decision = decideDispatch(userText, judgment, this.store.listResidents())
      if (decision.kind === 'dispatch') {
        this.dispatchAll(decision.jobs, emit, delegate, memoId)
        return
      }
    }

    if (this.options.converse) {
      await this.options.converse(userText, emit)
      return
    }
    await this.toolLoop(cfg, emit, created, userText)
  }

  getHistory() {
    return this.store.listMessages('default')
  }

  private createResidentIfAsked(userText: string): ResidentBot | null {
    const name = explicitResidentName(userText)
    if (!name) return null
    const bot = this.store.createResident(name)
    this.options.onResident?.()
    return bot
  }

  private dispatchAll(jobs: DispatchJob[], emit: (e: AgentEvent) => void, delegate: Delegate, memoId?: string): void {
    const settings = this.store.getSettings()
    for (const job of jobs) {
      const named = extractWorkdir(job.instruction)
      const cwd = resolveWorkdir(named ?? settings.harness?.cwd ?? settings.codex?.cwd ?? process.cwd())
      const task = delegate(job.instruction, cwd, { title: job.title, residentBotId: job.residentBotId })
      if (memoId) this.store.updateTask(task.id, { memo_id: memoId })
      this.store.addMessage('default', 'assistant', task.id, { kind: 'task-card', task_id: task.id, memo_id: memoId })
      emit({ type: 'task_card', task })
    }
    const text =
      jobs.length === 1
        ? `这件事交给「${jobs[0].title}」。进度在任务卡片上，结果回到这条对话。`
        : `这件事分成 ${jobs.length} 件。进度在任务卡片上，结果回到这条对话。`
    this.say(text, emit)
  }

  private say(text: string, emit: (e: AgentEvent) => void): void {
    this.store.addMessage('default', 'assistant', text)
    emit({ type: 'delta', text })
  }

  private async toolLoop(
    cfg: ModelConfig,
    emit: (e: AgentEvent) => void,
    created: ResidentBot | null,
    userText: string
  ): Promise<void> {
    const createdNote = created
      ? `\n系统已经把常驻 Bot「${created.name}」留在名册上，并给了它一份空的事实与事件记忆。不要再创建执行会话。请简短确认。`
      : ''
    // 工作上下文 = 系统提示（长期记忆 + 未完成任务索引 + 当前摘要）+ 水位之后的文本尾巴（≤40 条）
    const system = `${buildSystemPrompt(this.store, SYSTEM_PROMPT_BASE + createdNote, userText)}\n\n当前时间：${localIsoNow()}`
    const messages: ChatMessage[] = [{ role: 'system', content: system }, ...buildHistory(this.store)]
    let finalText = ''
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      let roundText = ''
      let toolCalls: ToolCall[] = []
      for await (const ev of streamChat(cfg, messages, TOOL_DEFS)) {
        if (ev.type === 'delta') {
          roundText += ev.text
          emit({ type: 'delta', text: ev.text })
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
        emit({ type: 'tool_start', name: call.name, args: call.arguments })
        const result = executeTool(call.name, call.arguments, { store: this.store })
        emit({ type: 'tool_result', name: call.name, ok: result.ok, output: result.output })
        this.store.addMessage('default', 'tool', result.output.slice(0, 8000), { tool_name: call.name })
        messages.push({ role: 'tool', content: result.output.slice(0, 16000), tool_call_id: call.id, name: call.name })
      }
    }
    if (!finalText) finalText = '（工具调用达到轮次上限，未产出最终回复）'
    this.store.addMessage('default', 'assistant', finalText)
  }
}
