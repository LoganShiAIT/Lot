// 空闲压缩（idle-context-compaction，each-lot-a-person 起按 Lot 各算各的）：
// 一个 Lot 的用户离开满 30 分钟后，把这个 Lot 水位之后的文本收成一段摘要，并抽出他的长期记忆。
// 压缩一个 Lot 不改另一个 Lot 的消息、摘要和水位。
// 只用已配置的模型做一次非流式调用；未配置、失败或解析不出来时不推进水位。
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
  '你是 Lot 的对话压缩器。把提供的这条对话的记录压缩成一段摘要，并抽出长期记忆。只输出 JSON，不要输出其他文字。',
  '规则：',
  '- 摘要保留对后续对话有用的信息：话题、结论、决定、悬而未决的要点。不超过 300 字。',
  '- facts 是长期成立的陈述：用户画像、喜好、约定。每条给 1-5 的重要度，5 最重要。',
  '- events 是其他值得记住的瞬间，一句话一条。',
  '- 禁止把任务指令、任务 id 写进摘要或记忆；任务有自己的表，模型每轮会另行看到任务索引。',
  '- 禁止把备忘内容复制进记忆；备忘有自己的表。',
  '输出格式：{"summary": "...", "facts": [{"text": "...", "importance": 3}], "events": ["...", "..."]}',
  'facts 和 events 没有可写的内容时给空数组。'
].join('\n')

export type CompactionReason =
  | 'model-not-configured'
  | 'in-flight'
  | 'busy'
  | 'no-user-message'
  | 'user-active'
  | 'too-soon'
  | 'too-few'
  | 'call-failed'
  | 'unparseable'

export interface CompactionResult {
  ran: boolean
  reason?: CompactionReason
  detail?: string
}

/** 一次空闲检查里每个 Lot 各自的结果 */
export interface LotCompactionResult extends CompactionResult {
  lotId: string
}

export interface ParsedCompaction {
  summary: string
  facts: { text: string; importance: number }[]
  events: string[]
}

/** 这个 Lot 最后一条用户消息的时间。助手回复、任务进度、备忘通知不重置这个时钟。 */
export function lastUserActivityAt(store: LotStore, lotId: string): number | null {
  const messages = store.listMessages(lotId)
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
 * 对一个 Lot 执行一次压缩：输入是他的上一段摘要加上他的最旧最多 40 条未摘要文本。
 * 选定输入之后才出现的消息 id 更大，自然留在水位之外。
 * 任何一步失败都不改动存储，直接返回。
 */
export async function runCompaction(
  store: LotStore,
  cfg: ModelConfig,
  lotId: string,
  call: CallFn = completeChat
): Promise<CompactionResult> {
  const unsummarized = store.listUnsummarizedTexts(lotId)
  if (unsummarized.length < MIN_UNSUMMARIZED) return { ran: false, reason: 'too-few' }
  const chunk = unsummarized.slice(0, CHUNK_CAP)
  const throughMessageId = chunk[chunk.length - 1].id

  const prev = store.getLotCompaction(lotId).summary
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
    lotId,
    summary: parsed.summary,
    throughMessageId,
    facts: parsed.facts,
    events: parsed.events
  })
  return { ran: true }
}

let inFlight = false

function allSkipped(lotIds: string[], reason: CompactionReason): LotCompactionResult[] {
  return lotIds.map((lotId) => ({ lotId, ran: false, reason }))
}

/**
 * 空闲检查（主进程周期定时器和启动补做都走这里），逐个 Lot 检查：
 * 未配置模型、正在回复、这个 Lot 没有用户消息、用户未离开满 30 分钟、
 * 距这个 Lot 上次成功压缩不足 30 分钟、或他的未摘要文本不足 8 条时跳过。
 * 同一时间至多一次压缩调用；每个 Lot 一次空闲最多花一次模型调用，
 * 另一个 Lot 可以在同一个窗口里各自压缩。
 */
export async function maybeCompactIdle(
  store: LotStore,
  cfg: ModelConfig | null,
  opts: { isBusy?: () => boolean; now?: number; call?: CallFn } = {}
): Promise<LotCompactionResult[]> {
  const lotIds = store.listLots().map((lot) => lot.id)
  if (!cfg) return allSkipped(lotIds, 'model-not-configured')
  if (inFlight) return allSkipped(lotIds, 'in-flight')
  if (opts.isBusy?.()) return allSkipped(lotIds, 'busy')
  const now = opts.now ?? Date.now()
  const results: LotCompactionResult[] = []
  for (const lotId of lotIds) {
    const lastUser = lastUserActivityAt(store, lotId)
    if (lastUser === null) {
      results.push({ lotId, ran: false, reason: 'no-user-message' })
      continue
    }
    if (now - lastUser < IDLE_MS) {
      results.push({ lotId, ran: false, reason: 'user-active' })
      continue
    }
    const lastRun = store.getLotCompaction(lotId).last_run_at
    if (lastRun && now - Date.parse(lastRun) < MIN_COMPACT_GAP_MS) {
      results.push({ lotId, ran: false, reason: 'too-soon' })
      continue
    }
    if (store.listUnsummarizedTexts(lotId).length < MIN_UNSUMMARIZED) {
      results.push({ lotId, ran: false, reason: 'too-few' })
      continue
    }
    inFlight = true
    try {
      results.push({ lotId, ...(await runCompaction(store, cfg, lotId, opts.call)) })
    } finally {
      inFlight = false
    }
  }
  return results
}
