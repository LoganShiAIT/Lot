import { randomUUID } from 'node:crypto'

export interface MemoryFact {
  id: string
  kind: 'fact'
  text: string
  importance: number
  created_at: string
}

export interface MemoryEvent {
  id: string
  kind: 'event'
  text: string
  created_at: string
}

/** 常驻 Bot 的长期记忆。形状与主对话那套相同：少量事实常驻，事件按证据召回。 */
export interface BotMemory {
  facts: MemoryFact[]
  events: MemoryEvent[]
}

const FACT_CAP = 12
const FACTS_PER_TURN = 2
const EVENTS_PER_TURN = 6
const EVENT_CHARS = 800
const HALF_LIFE_DAYS = 30
/** 一次压缩最多新增的记忆条数（事实 + 事件合计） */
export const MEMORY_WRITE_CAP = 8

export function emptyMemory(): BotMemory {
  return { facts: [], events: [] }
}

export function withFact(memory: BotMemory, text: string, importance: number, nowIso: string): BotMemory {
  const facts = [
    ...memory.facts,
    { id: randomUUID(), kind: 'fact' as const, text, importance, created_at: nowIso }
  ]
  facts.sort((a, b) => b.importance - a.importance || b.created_at.localeCompare(a.created_at))
  return { facts: facts.slice(0, FACT_CAP), events: memory.events }
}

export function withEvent(memory: BotMemory, text: string, nowIso: string): BotMemory {
  return {
    facts: memory.facts,
    events: [...memory.events, { id: randomUUID(), kind: 'event', text, created_at: nowIso }]
  }
}

export function selectFacts(memory: BotMemory, limit = FACTS_PER_TURN): MemoryFact[] {
  return [...memory.facts]
    .sort((a, b) => b.importance - a.importance || b.created_at.localeCompare(a.created_at))
    .slice(0, limit)
}

function cjkCount(text: string): number {
  return text.match(/[\u4e00-\u9fff]/g)?.length ?? 0
}

/** 太短的话没有足够证据，不召回事件。 */
export function hasRecallEvidence(text: string): boolean {
  const words = text.match(/[A-Za-z0-9_]{3,}/g)?.length ?? 0
  const cjk = cjkCount(text)
  return cjk >= 4 || words >= 2 || (cjk >= 2 && words >= 1)
}

function bigrams(text: string): Set<string> {
  const grams = new Set<string>()
  const cjk = text.match(/[\u4e00-\u9fff]+/g) ?? []
  for (const run of cjk) {
    for (let i = 0; i < run.length - 1; i++) grams.add(run.slice(i, i + 2))
  }
  for (const word of text.toLowerCase().match(/[a-z0-9_]{3,}/g) ?? []) grams.add(word)
  return grams
}

function freshness(iso: string, now: number): number {
  const ageDays = Math.max(0, (now - Date.parse(iso)) / 86_400_000)
  return Math.pow(0.5, ageDays / HALF_LIFE_DAYS)
}

export function selectEvents(memory: BotMemory, evidence: string, now = Date.now()): MemoryEvent[] {
  if (!hasRecallEvidence(evidence)) return []
  const needles = bigrams(evidence)
  if (needles.size === 0) return []
  const ranked = memory.events
    .map((event) => {
      let score = 0
      for (const gram of bigrams(event.text)) if (needles.has(gram)) score += 1
      return { event, score }
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || freshness(b.event.created_at, now) - freshness(a.event.created_at, now))
  const picked: MemoryEvent[] = []
  let used = 0
  for (const item of ranked) {
    if (picked.length >= EVENTS_PER_TURN || used >= EVENT_CHARS) break
    const text = item.event.text.slice(0, EVENT_CHARS - used)
    if (!text) break
    picked.push({ ...item.event, text })
    used += text.length
  }
  return picked
}

/** 只注入这个 Bot 自己的记忆。调用方不要把主对话记忆传进来。 */
export function composeResidentInstruction(instruction: string, memory: BotMemory | null, now = Date.now()): string {
  if (!memory) return instruction
  const facts = selectFacts(memory)
  const events = selectEvents(memory, instruction, now)
  if (facts.length === 0 && events.length === 0) return instruction
  const lines = ['以下只属于这个常驻 Bot 的记忆。']
  if (facts.length > 0) {
    lines.push('事实：')
    for (const fact of facts) lines.push(`- ${fact.text}`)
  }
  if (events.length > 0) {
    lines.push('事件：')
    for (const event of events) lines.push(`- ${event.text}`)
  }
  return `${lines.join('\n')}\n\n${instruction}`
}
