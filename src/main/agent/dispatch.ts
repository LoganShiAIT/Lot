import { completeChat, type ModelConfig } from '../models/openaiCompat'

export interface DispatchJudgment {
  explicitCollaboration: boolean
  canFinishAlone: boolean
  unclear?: boolean
  jobs?: unknown
}

export interface DispatchJob {
  title: string
  instruction: string
  residentBotId?: string
}

export type DispatchDecision =
  | { kind: 'primary' }
  | { kind: 'create-resident'; name: string }
  | { kind: 'dispatch'; jobs: DispatchJob[] }

export interface ResidentRef {
  id: string
  name: string
}

const EXEC_RE = /(帮我做|请执行|执行以下|执行任务|委派|交给\s?codex|去完成|跑一下这个任务)/i
const COLL_RE =
  /(一起做|一起完成|协作|分工|分头|多个\s*(?:Bot|bot|机器人)|几个\s*(?:Bot|bot|机器人)|多位\s*(?:Bot|bot|机器人)|几位\s*(?:Bot|bot|机器人)|别的\s*(?:Bot|bot|机器人)|其他\s*(?:Bot|bot|机器人)|各自.{0,8}(?:Bot|bot|机器人)|(?:Bot|bot|机器人).{0,12}一起)/i
const CREATE_RE = /(?:新建|创建)(?:一[个只])?/
const BOT_RE = /Bot|bot|机器人/i
const HANDOFF_RE = /交给|派给|让|叫|由|负责/

function judgeSystem(residents: ResidentRef[]): string {
  const names = residents.length > 0 ? residents.map((bot) => bot.name).join('、') : '（无）'
  return [
    '你只判断这一句要不要分给别的 Bot，只输出一个 JSON 对象，不要写别的字。',
    '字段：',
    '- explicitCollaboration：布尔。用户有没有明确要求多个 Bot 一起做。只说「帮我做」「请执行」「委派」而没有要求协作，就是 false。',
    '- canFinishAlone：布尔。主 Lot 能不能一个人做完。能做完是 true；复杂到一个人做不完是 false。拿不准时不要填 false。',
    '- unclear：布尔。缺信息或无法判断时为 true。',
    '- jobs：数组。只有 explicitCollaboration 为 true 且 canFinishAlone 为 false 时才填写，否则 []。每项含 title、instruction，可选 residentName。',
    'residentName 必须是已有常驻 Bot 的名字，不能新造一个。新建 Bot 不是派发，jobs 保持 []。',
    `已有常驻 Bot：${names}`
  ].join('\n')
}

export function parseJudgment(text: string): DispatchJudgment | null {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const raw = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>
    if (typeof raw.explicitCollaboration !== 'boolean') return null
    if (typeof raw.canFinishAlone !== 'boolean') return null
    return {
      explicitCollaboration: raw.explicitCollaboration,
      canFinishAlone: raw.canFinishAlone,
      unclear: raw.unclear === true,
      jobs: raw.jobs
    }
  } catch {
    return null
  }
}

export async function judgeDispatch(
  cfg: ModelConfig,
  userText: string,
  residents: ResidentRef[]
): Promise<DispatchJudgment | null> {
  try {
    const text = await completeChat(cfg, [
      { role: 'system', content: judgeSystem(residents) },
      { role: 'user', content: userText }
    ])
    return parseJudgment(text)
  } catch {
    return null
  }
}

/** 用户明确说要新建 Bot 时返回名字。不是新建则返回 null。 */
export function explicitResidentName(text: string): string | null {
  if (/不(?:要|是|用).{0,8}(?:Bot|bot|机器人)/.test(text)) return null
  const createAt = text.search(CREATE_RE)
  const botAt = text.search(BOT_RE)
  if (createAt < 0 || botAt < createAt || botAt - createAt > 40) return null
  const named = text.match(
    /(?:叫做|名字是|名为|起名|叫)\s*[「『"']?(.{1,24}?)[」』"']?(?=的|\s|，|。|,|\.|！|!|？|\?|Bot|bot|机器人|$)/
  )
  const raw = named?.[1]?.trim().replace(/的$/, '')
  if (!raw || /^(?:Bot|bot|机器人|常驻|一个|一只)$/.test(raw)) return 'Bot'
  return raw.slice(0, 24)
}

export function namedHandoff(text: string, residents: ResidentRef[]): ResidentRef | null {
  const hits = residents.filter((bot) => bot.name.length > 0 && text.includes(bot.name))
  if (hits.length !== 1) return null
  if (!HANDOFF_RE.test(text)) return null
  return hits[0]
}

function bareExecution(text: string): boolean {
  return EXEC_RE.test(text) && !COLL_RE.test(text)
}

function collaborationGranted(text: string, residents: ResidentRef[], judgment: DispatchJudgment): boolean {
  if (namedHandoff(text, residents)) return true
  if (judgment.explicitCollaboration !== true) return false
  if (bareExecution(text)) return false
  return true
}

function asJobs(raw: unknown): { title?: string; instruction?: string; residentName?: string }[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((item) => item && typeof item === 'object') as { title?: string; instruction?: string; residentName?: string }[]
}

function normalizeJobs(userText: string, judgment: DispatchJudgment, residents: ResidentRef[], named: ResidentRef | null): DispatchJob[] {
  const jobs: DispatchJob[] = []
  for (const item of asJobs(judgment.jobs).slice(0, 8)) {
    const instruction = typeof item.instruction === 'string' ? item.instruction.trim() : ''
    if (!instruction) continue
    const title = typeof item.title === 'string' && item.title.trim() ? item.title.trim().slice(0, 60) : instruction.slice(0, 60)
    const residentName = typeof item.residentName === 'string' ? item.residentName.trim() : ''
    const resident = residents.find((bot) => bot.name === residentName)
    jobs.push({ title, instruction, residentBotId: resident?.id })
  }
  if (jobs.length === 0) {
    jobs.push({ title: userText.slice(0, 60), instruction: userText })
  }
  if (named && !jobs.some((job) => job.residentBotId === named.id)) {
    const open = jobs.find((job) => !job.residentBotId)
    if (open) open.residentBotId = named.id
  }
  return jobs
}

export function decideDispatch(userText: string, judgment: DispatchJudgment | null, residents: ResidentRef[]): DispatchDecision {
  const residentName = explicitResidentName(userText)
  if (residentName) return { kind: 'create-resident', name: residentName }
  if (!judgment || judgment.unclear === true) return { kind: 'primary' }
  if (typeof judgment.explicitCollaboration !== 'boolean' || typeof judgment.canFinishAlone !== 'boolean') {
    return { kind: 'primary' }
  }
  if (!collaborationGranted(userText, residents, judgment) || judgment.canFinishAlone) return { kind: 'primary' }
  return { kind: 'dispatch', jobs: normalizeJobs(userText, judgment, residents, namedHandoff(userText, residents)) }
}
