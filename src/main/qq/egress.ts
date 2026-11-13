import type { LotStore } from '../store/store'
import { QQ_FAILURE_TEXT, type QqAdapter, type QqSession } from './types'

const LIMIT: Record<QqAdapter, number> = { official: 2000, napcat: 4500 }
const TRUNCATED = '（已截断）'
const sentMessageIds = new Set<number>()

export interface QqSender {
  send(session: QqSession, text: string): void
}

export interface QqSenders {
  official: QqSender
  napcat: QqSender
}

export function outboundBody(text: string, adapter: QqAdapter): string {
  const limit = LIMIT[adapter]
  if (text.length <= limit) return text
  const room = Math.max(0, limit - TRUNCATED.length)
  return `${text.slice(0, room)}${TRUNCATED}`
}

export function deliverLotLine(
  store: LotStore,
  key: { clientKey?: string; taskId?: string },
  line: { role: 'assistant' | 'tool' | 'user' | 'system'; content: string },
  senders: QqSenders,
  messageId?: number
): void {
  if (line.role !== 'assistant') return
  if (messageId !== undefined && sentMessageIds.has(messageId)) return
  const row = key.clientKey ? store.qqReturnByClientKey(key.clientKey) : key.taskId ? store.qqReturnByTask(key.taskId) : null
  if (!row) return
  if (messageId !== undefined) sentMessageIds.add(messageId)
  senders[row.adapter].send(row.session, outboundBody(line.content, row.adapter))
}

/** 失败通知是固定短句。上游错误原文，包括里面的密钥，不转发。 */
export function reportFailure(store: LotStore, clientKey: string, senders: QqSenders, _error?: unknown): void {
  const row = store.qqReturnByClientKey(clientKey)
  if (!row) return
  senders[row.adapter].send(row.session, QQ_FAILURE_TEXT)
}

export function publishExecutionResult(store: LotStore, taskId: string, text: string, senders: QqSenders, messageId?: number): void {
  deliverLotLine(store, { taskId }, { role: 'assistant', content: text }, senders, messageId)
}
