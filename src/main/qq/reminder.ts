import { createHash } from 'node:crypto'

export interface ScheduleReminderIntent {
  kind: 'schedule'
  content: string
  process_at: string
  processAt: string
  process_in_seconds: number
  processInSeconds: number
  targetDate: Date
}

export interface CancelReminderIntent {
  kind: 'cancel'
  content: string
  taskId?: string
  process_at: ''
  processAt: ''
}

export type ReminderIntent = ScheduleReminderIntent | CancelReminderIntent

export function formatRfc3339(date: Date): string {
  const pad = (n: number): string => String(Math.trunc(Math.abs(n))).padStart(2, '0')
  const offsetMin = -date.getTimezoneOffset()
  const sign = offsetMin >= 0 ? '+' : '-'
  const absMin = Math.abs(offsetMin)
  const offH = pad(Math.floor(absMin / 60))
  const offM = pad(absMin % 60)
  const year = date.getFullYear()
  const month = pad(date.getMonth() + 1)
  const day = pad(date.getDate())
  const hour = pad(date.getHours())
  const minute = pad(date.getMinutes())
  const second = pad(date.getSeconds())
  return `${year}-${month}-${day}T${hour}:${minute}:${second}${sign}${offH}:${offM}`
}

const CANCEL_REMINDER_RE = /^(?:请|帮我)?取消(?:定时)?提醒(?:[:：，,\s]*(.*))?$/
const RELATIVE_REMINDER_RE = /^(?:请|帮我)?在?\s*(?:(\d+)\s*(秒|秒钟|分钟|分|小时|个小时)|(半)\s*(?:个小时|小时))后\s*提醒我[:：，,\s]*(.+)$/
const CALENDAR_REMINDER_RE =
  /^(?:请|帮我)?在?\s*(今天|今晚|明天|明早|明晚|次日|后天)?\s*(早上|上午|中午|下午|晚上|凌晨|傍晚)?\s*(\d{1,2})\s*(?:点|时|:|：)\s*(?:(\d{1,2})\s*分?|(半))?\s*提醒我[:：，,\s]*(.+)$/

/**
 * 解析自然语言延迟提醒意图与取消提醒指令。
 * 不匹配提醒语法或缺失提醒正文时返回 null，作为普通对话消息处理。
 */
export function parseReminderIntent(text: string, now: Date = new Date()): ReminderIntent | null {
  const trimmed = text.trim()
  if (!trimmed) return null

  const cancelMatch = CANCEL_REMINDER_RE.exec(trimmed)
  if (cancelMatch) {
    const rawTarget = (cancelMatch[1] ?? '').trim()
    const isTaskId = /^t_[A-Za-z0-9_-]+$/.test(rawTarget) || /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(rawTarget)
    return {
      kind: 'cancel',
      content: rawTarget,
      taskId: isTaskId ? rawTarget : undefined,
      process_at: '',
      processAt: ''
    }
  }

  const relMatch = RELATIVE_REMINDER_RE.exec(trimmed)
  if (relMatch) {
    const content = (relMatch[4] ?? '').trim()
    if (!content) return null
    let deltaSeconds = 0
    if (relMatch[3] === '半') {
      deltaSeconds = 1800
    } else {
      const amount = Number.parseInt(relMatch[1] ?? '0', 10)
      if (!Number.isFinite(amount) || amount <= 0) return null
      const unit = relMatch[2]
      if (unit === '秒' || unit === '秒钟') deltaSeconds = amount
      else if (unit === '分' || unit === '分钟') deltaSeconds = amount * 60
      else if (unit === '小时' || unit === '个小时') deltaSeconds = amount * 3600
    }
    if (deltaSeconds <= 0) return null
    const targetDate = new Date(now.getTime() + deltaSeconds * 1000)
    const processAt = formatRfc3339(targetDate)
    return {
      kind: 'schedule',
      content,
      process_at: processAt,
      processAt,
      process_in_seconds: deltaSeconds,
      processInSeconds: deltaSeconds,
      targetDate
    }
  }

  const calMatch = CALENDAR_REMINDER_RE.exec(trimmed)
  if (calMatch) {
    const dayWord = calMatch[1] ?? ''
    const periodWord = calMatch[2] ?? ''
    let hour = Number.parseInt(calMatch[3] ?? '', 10)
    const minute = calMatch[5] === '半' ? 30 : calMatch[4] ? Number.parseInt(calMatch[4], 10) : 0
    const content = (calMatch[6] ?? '').trim()

    if (!content) return null
    if (!Number.isFinite(hour) || hour < 0 || hour > 23) return null
    if (!Number.isFinite(minute) || minute < 0 || minute > 59) return null

    const isEvening =
      periodWord === '下午' ||
      periodWord === '晚上' ||
      periodWord === '傍晚' ||
      dayWord === '今晚' ||
      dayWord === '明晚'
    if (isEvening && hour < 12) {
      hour += 12
    } else if (periodWord === '中午' && hour >= 1 && hour <= 10) {
      hour += 12
    } else if (periodWord === '凌晨' && hour === 12) {
      hour = 0
    }

    const targetDate = new Date(now.getTime())
    targetDate.setHours(hour, minute, 0, 0)

    if (dayWord === '明天' || dayWord === '明早' || dayWord === '明晚' || dayWord === '次日') {
      targetDate.setDate(targetDate.getDate() + 1)
    } else if (dayWord === '后天') {
      targetDate.setDate(targetDate.getDate() + 2)
    } else if (targetDate.getTime() <= now.getTime()) {
      targetDate.setDate(targetDate.getDate() + 1)
    }

    const deltaSeconds = Math.max(1, Math.floor((targetDate.getTime() - now.getTime()) / 1000))
    const processAt = formatRfc3339(targetDate)
    return {
      kind: 'schedule',
      content,
      process_at: processAt,
      processAt,
      process_in_seconds: deltaSeconds,
      processInSeconds: deltaSeconds,
      targetDate
    }
  }

  return null
}

export interface BuildReminderUniqueKeyInput {
  chatType: 'private' | 'group'
  userId: string
  groupId?: string
  processAt: string | Date
  content: string
}

/**
 * 与 AgentQ DelayedReminderPayload.BuildUniqueKey 完全对齐的幂等键算法：
 * sha256(`${chatType}|${userId}|${groupId}|${unixSec}|${content.trim()}`) 前 12 字节（24 位 hex）。
 */
export function buildReminderUniqueKey(input: BuildReminderUniqueKeyInput): string {
  const targetMs = input.processAt instanceof Date ? input.processAt.getTime() : Date.parse(input.processAt)
  const unixSec = Math.floor(targetMs / 1000)
  const normContent = input.content.trim()
  const groupId = input.chatType === 'group' ? (input.groupId ?? '') : ''
  const raw = `${input.chatType}|${input.userId}|${groupId}|${unixSec}|${normContent}`
  const hex = createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 24)
  return `lot:reminder:${hex}`
}
