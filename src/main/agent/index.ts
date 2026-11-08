// 个人 Agent v2（W-04/W-06/W-07）：
// - 默认讨论；「先讨论/只读」约束本回合禁止委派；明确「帮我做/执行/委派」才创建 Codex 任务
// - 只读工具（list_dir/read_file）随时可用，工具与任务结果不构成新授权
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
import { looksLikeDelegate } from './intent'

const SYSTEM_PROMPT_BASE =
  '你是 Lot，用户的个人 Agent，运行在用户的 Windows 电脑上（后续同一套代码跑 Mac）。' +
  '规则：默认先讨论、直接回答；你可以调用只读工具（列目录/读文件）了解情况；' +
  '你内置备忘录系统：用户说「记一下/备忘/别忘了/提醒我…」时立即调用 create_memo（时间换算为 ISO 8601 绝对时间，含时区偏移，如 2026-10-28T09:00:00+08:00），' +
  '用户查询备忘时用 search_memos / list_memos，确认办完时用 complete_memo；' +
  '涉及写文件、运行命令、编码任务时不要自己动手，告诉用户可以说「帮我做：…」交给 Codex 执行。' +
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

export type AgentEvent =
  | { type: 'user'; message: { id: number; role: 'user'; content: string; source?: 'desktop' | 'phone'; memo_id?: string } }
  | { type: 'delta'; text: string }
  | { type: 'tool_start'; name: string; args: string }
  | { type: 'tool_result'; name: string; ok: boolean; output: string }
  | { type: 'task_card'; task: Task }

export class Agent {
  constructor(private store: LotStore) {}

  getModelConfig(): ModelConfig | null {
    const m = this.store.getSettings().model
    if (!m?.baseUrl || !m.model || !m.apiKey) return null
    return { baseUrl: m.baseUrl, model: m.model, apiKey: m.apiKey }
  }

  /** 处理一轮用户消息。委派意图时创建 Codex 任务（taskCard 回调）并立即回复；否则走模型+工具循环。 */
  async chat(
    userText: string,
    emit: (e: AgentEvent) => void,
    delegate: (instruction: string, cwd: string) => Task,
    opts?: { allowDelegate?: boolean; source?: 'desktop' | 'phone'; memoId?: string; clientKey?: string }
  ): Promise<void> {
    const memoId = opts?.memoId && this.store.getMemo(opts.memoId) ? opts.memoId : undefined
    const userMessage = this.store.addMessage('default', 'user', userText, {
      source: opts?.source ?? 'desktop',
      memo_id: memoId,
      client_key: opts?.clientKey
    })
    emit({ type: 'user', message: { id: userMessage.id, role: 'user', content: userMessage.content, source: userMessage.source, memo_id: userMessage.memo_id } })

    const cfg = this.getModelConfig()
    if (!isConfigured(cfg)) {
      const notice = '尚未配置模型服务：右上角「设置」里选择 DeepSeek 并填入 API Key。'
      this.store.addMessage('default', 'assistant', notice)
      emit({ type: 'delta', text: notice })
      return
    }

    // 委派判定（W-07 入口）：明确执行意图且未被「先讨论」约束。手机默认不允许委派。
    if (opts?.allowDelegate !== false && looksLikeDelegate(userText)) {
      const cwd = this.extractCwd(userText) ?? this.store.getSettings().codex?.cwd ?? process.cwd()
      const task = delegate(userText, cwd)
      if (memoId) this.store.updateTask(task.id, { memo_id: memoId })
      this.store.addMessage('default', 'assistant', task.id, { kind: 'task-card', task_id: task.id, memo_id: memoId })
      emit({ type: 'task_card', task })
      const text = `已委派 Codex（${task.cwd}）：${task.instruction.slice(0, 120)}…\n任务卡片见上，进度与结果会实时更新；可继续聊其他事。`
      this.store.addMessage('default', 'assistant', text)
      emit({ type: 'delta', text })
      return
    }

    // 模型 + 工具循环（每轮注入当前时间，供备忘时间换算）
    const history = this.listChatMessages()
    const messages: ChatMessage[] = [
      { role: 'system', content: `${SYSTEM_PROMPT_BASE}\n当前时间：${localIsoNow()}` },
      ...history
    ]
    let finalText = ''
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      let roundText = ''
      let toolCalls: ToolCall[] = []
      for await (const ev of streamChat(cfg!, messages, TOOL_DEFS)) {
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

  getHistory() {
    return this.store.listMessages('default')
  }

  private listChatMessages(): ChatMessage[] {
    // 工具轮中间消息不重放，只重放 user/assistant 文本，控制上下文体积
    return this.store
      .listMessages('default')
      .filter((m) => m.kind === 'text' && (m.role === 'user' || m.role === 'assistant'))
      .slice(-40)
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }))
  }

  private extractCwd(text: string): string | null {
    const m = text.match(/在\s+([A-Za-z]:\\[^\s，。；,;]+|~[/\\][^\s，。；,;]+)/)
    return m ? m[1] : null
  }
}
