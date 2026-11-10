// 工作上下文（idle-context-compaction + each-lot-a-person）：
// 系统提示（这个 Lot 的创建段落 + 他的长期记忆 + 他的未完成任务索引 + 他的当前摘要）
//   + 他水位之后的用户/助手文本尾巴。
// 未压缩过时与旧行为一致：最近 40 条文本。事件召回只做本地匹配，不调用模型。
import type { ChatMessage } from '../models/openaiCompat'
import type { LotStore, Task, TaskStatus } from '../store/store'
import { selectEvents, selectFacts } from './memory'

/** 发给模型的消息条数上限（用户仍活跃时更早的原文留待空闲压缩） */
export const HISTORY_CAP = 40
/** 每轮注入的未完成任务索引条数上限 */
export const TASK_INDEX_CAP = 10

const UNFINISHED: TaskStatus[] = ['queued', 'running', 'needs_input', 'pending_check']
const STATUS_LABEL: Record<string, string> = {
  queued: '排队',
  running: '执行中',
  needs_input: '等待输入',
  pending_check: '待核对'
}

export function listUnfinishedTasks(store: LotStore, lotId: string): Task[] {
  return store.listTasks().filter((t) => t.conversation_id === lotId && UNFINISHED.includes(t.status))
}

/**
 * 组装这个 Lot 的系统提示：基础提示 + 创建段落（只进这个 Lot 的请求）+ 他的长期记忆
 * （最多 2 条事实；按当前用户消息本地召回最多 6 条、合计约 800 字的事件）
 * + 他的未完成任务索引（只含 id/标题/状态，不含指令）+ 他的当前摘要。
 */
export function buildSystemPrompt(store: LotStore, base: string, evidence: string | null, lotId: string = 'default'): string {
  const sections: string[] = [base]

  const lot = store.getLot(lotId)
  if (lot?.background) sections.push(`这个 Lot 的背景（创建时写下的一段话）：\n${lot.background}`)

  const memory = store.getLotMemory(lotId)
  const facts = selectFacts(memory)
  const events = evidence ? selectEvents(memory, evidence) : []
  if (facts.length > 0 || events.length > 0) {
    const lines = ['长期记忆：']
    for (const f of facts) lines.push(`- ${f.text}`)
    for (const e of events) lines.push(`- ${e.text}`)
    sections.push(lines.join('\n'))
  }

  const open = listUnfinishedTasks(store, lotId).slice(0, TASK_INDEX_CAP)
  if (open.length > 0) {
    const lines = [
      '未完成任务（这里只列状态和标题，不含正文；需要正文时用 read_task 按 id 读取，list_tasks 可按状态查询）：'
    ]
    for (const t of open) lines.push(`- ${t.id} ${t.title}（${STATUS_LABEL[t.status] ?? t.status}）`)
    if (listUnfinishedTasks(store, lotId).length > TASK_INDEX_CAP) lines.push('- …（其余用 list_tasks 查看）')
    sections.push(lines.join('\n'))
  }

  const { summary } = store.getLotCompaction(lotId)
  if (summary) sections.push(`此前对话的摘要（更早的原话不在本次输入里）：\n${summary}`)

  return sections.join('\n\n')
}

/** 这个 Lot 水位之后的用户/助手文本，最多最新 40 条。 */
export function buildHistory(store: LotStore, lotId: string = 'default'): ChatMessage[] {
  return store
    .listUnsummarizedTexts(lotId)
    .slice(-HISTORY_CAP)
    .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }))
}
