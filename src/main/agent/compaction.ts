// 空闲压缩（idle-context-compaction）：
// 用户离开满 30 分钟后，把主对话水位之后的文本收成一段摘要，并抽出长期记忆。
// 只用主对话已配置的模型做一次非流式调用；未配置、失败或解析不出来时不推进水位。
// 消息日志不删不改；任务和备忘留在自己的表里，不进摘要和记忆。
import { completeChat, type ChatMessage, type ModelConfig } from '../models/openaiCompat'
import type { LotStore } from '../store/store'

export const IDLE_MS = 30 * 60_000
export const MIN_COMPACT_GAP_MS = 30 * 60_000
/** 未摘要文本少于此条数时不调用模型 */
export const MIN_UNSUMMARIZED = 8
/** 一次调用最多纳入的最旧未摘要文本条数 */
export const CHUNK_CAP = 40

const COMPACTION_SYSTEM = [
  '你是 Lot 的对话压缩器。把提供的主对话记录压缩成一段摘要，并抽出长期记忆。只输出 JSON，不要输出其他文字。',
  '规则：',
  '- 摘要保留对后续对话有用的信息：话题、结论、决定、悬而未决的要点。不超过 300 字。',
  '- facts 是长期成立的陈述：用户画像、喜好、约定。每条给 1-5 的重要度，5 最重要。',
  '- events 是其他值得记住的瞬间，一句话一条。',
  '- 禁止把任务指令、任务 id 写进摘要或记忆；任务有自己的表，模型每轮会另行看到任务索引。',
  '- 禁止把备忘内容复制进记忆；备忘有自己的表。',
  '输出格式：{"summary": "...", "facts": [{"text": "...", "importance": 3}], "events": ["...", "..."]}',
  'facts 和 events 没有可写的内容时给空数组。'
].join('\n')

export interface CompactionResult {
  ran: boolean
  reason?:
    | 'model-not-configured'
    | 'in-flight'
    | 'busy'
    | 'no-user-message'
    | 'user-active'
    | 'too-soon'
    | 'too-few'
    | 'call-failed'
    | 'unparseable'
  detail?: string
}

export interface ParsedCompaction {
  summary: string
  facts: { text: string; importance: number }[]
  events: string[]
}

/** 主对话最后一条用户消息的时间。助手回复、任务进度、备忘通知不重置这个时钟。 */
export function lastUserActivityAt(store: LotStore): number | null {
  const messages = store.listMessages('default')
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user' && messages[i].kind === 'text') return Date.parse(messages[i].created_at)
  }
  return null
}

function extractJson(raw: string): unknown {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]
  for (const candidate of [fenced, raw]) {
    if (!candidate) continue
    const start = candidate.indexOf('{')
    const end = candidate.lastIndexOf('}')
    if (start < 0 || end <= start) continue
    try {
      return JSON.parse(candidate.slice(start, end + 1))
    } catch {
      // 换下一个候选片段
    }
  }
  return null
}

function normFact(v: unknown): { text: string; importance: number } | null {
  if (typeof v === 'string') {
    const text = v.trim()
    return text ? { text, importance: 2 } : null
  }
  if (v && typeof v === 'object') {
    const o = v as { text?: unknown; importance?: unknown }
    const text = typeof o.text === 'string' ? o.text.trim() : ''
    if (!text) return null
    const n = Number(o.importance)
    const importance = Number.isFinite(n) ? Math.min(5, Math.max(1, Math.round(n))) : 2
    return { text, importance }
  }
  return null
}

function normEvent(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

/** 解析压缩输出。摘要缺失或整体不是 JSON 时返回 null，调用方据此不推进水位。 */
export function parseCompactionResponse(raw: string): ParsedCompaction | null {
  const obj = extractJson(raw) as { summary?: unknown; facts?: unknown; events?: unknown } | null
  if (!obj || typeof obj !== 'object') return null
  const summary = typeof obj.summary === 'string' ? obj.summary.trim() : ''
  if (!summary) return null
  const facts = Array.isArray(obj.facts) ? obj.facts.map(normFact).filter((f): f is { text: string; importance: number } => !!f) : []
  const events = Array.isArray(obj.events) ? obj.events.map(normEvent).filter((e): e is string => !!e) : []
  return { summary, facts, events }
}

type CallFn = (cfg: ModelConfig, messages: ChatMessage[]) => Promise<string>

/**
 * 执行一次压缩：输入是上一段摘要加上最旧的最多 40 条未摘要文本。
 * 选定输入之后才出现的消息 id 更大，自然留在水位之外。
 * 任何一步失败都不改动存储，直接返回。
 */
export async function runCompaction(store: LotStore, cfg: ModelConfig, call: CallFn = completeChat): Promise<CompactionResult> {
  const unsummarized = store.listUnsummarizedTexts('default')
  if (unsummarized.length < MIN_UNSUMMARIZED) return { ran: false, reason: 'too-few' }
  const chunk = unsummarized.slice(0, CHUNK_CAP)
  const throughMessageId = chunk[chunk.length - 1].id

  const prev = store.getCompaction().summary
  const parts: string[] = []
  if (prev) parts.push(`上一段摘要（把它的内容折进新摘要，不要原样照抄）：\n${prev}`)
  parts.push(
    '本次纳入压缩的对话记录：\n' +
      chunk.map((m) => `${m.role === 'user' ? '用户' : '助手'}：${m.content}`).join('\n')
  )
  const messages: ChatMessage[] = [
    { role: 'system', content: COMPACTION_SYSTEM },
    { role: 'user', content: parts.join('\n\n') }
  ]

  let raw: string
  try {
    raw = await call(cfg, messages)
  } catch (err) {
    return { ran: false, reason: 'call-failed', detail: (err as Error).message }
  }
  const parsed = parseCompactionResponse(raw)
  if (!parsed) return { ran: false, reason: 'unparseable' }

  store.applyCompaction({
    summary: parsed.summary,
    throughMessageId,
    facts: parsed.facts,
    events: parsed.events
  })
  return { ran: true }
}

let inFlight = false

/**
 * 空闲检查（主进程周期定时器和启动补做都走这里）：
 * 未配置模型、主对话正在回复、用户未离开满 30 分钟、距上次成功压缩不足 30 分钟、
 * 或未摘要文本不足 8 条时跳过。同一次空闲最多花一次模型调用。
 */
export async function maybeCompactIdle(
  store: LotStore,
  cfg: ModelConfig | null,
  opts: { isBusy?: () => boolean; now?: number; call?: CallFn } = {}
): Promise<CompactionResult> {
  if (!cfg) return { ran: false, reason: 'model-not-configured' }
  if (inFlight) return { ran: false, reason: 'in-flight' }
  if (opts.isBusy?.()) return { ran: false, reason: 'busy' }
  const now = opts.now ?? Date.now()
  const lastUser = lastUserActivityAt(store)
  if (lastUser === null) return { ran: false, reason: 'no-user-message' }
  if (now - lastUser < IDLE_MS) return { ran: false, reason: 'user-active' }
  const lastRun = store.getCompaction().last_run_at
  if (lastRun && now - Date.parse(lastRun) < MIN_COMPACT_GAP_MS) return { ran: false, reason: 'too-soon' }
  if (store.listUnsummarizedTexts('default').length < MIN_UNSUMMARIZED) return { ran: false, reason: 'too-few' }
  inFlight = true
  try {
    return await runCompaction(store, cfg, opts.call)
  } finally {
    inFlight = false
  }
}
