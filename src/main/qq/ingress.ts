import type { LotStore } from '../store/store'
import { deliverLotLine, publishExecutionResult, reportFailure, type QqSenders } from './egress'
import { isAllowed, qqClientKey, resolveLotId } from './rules'
import type { InboundEvent } from './types'

export { publishExecutionResult }

export interface QqChatOptions {
  lotId: string
  allowDelegate: true
  source: 'qq'
  clientKey: string
}

export type QqRunChat = (text: string, opts: QqChatOptions) => Promise<void>

/**
 * 白名单通过后调用现有的 runChat。不新建 Lot，也不改窗口当前打开的是哪一个。
 */
export async function acceptInbound(store: LotStore, event: InboundEvent, runChat: QqRunChat, senders: QqSenders): Promise<boolean> {
  const settings = store.getSettings().qq
  if (!isAllowed(event, settings.allow)) {
    // 不在 allow 列表的发送者只打 info 级日志，方便拿 openid 自己加白名单。不含任何密钥。
    console.info(`[qq] 未放行的发送者 adapter=${event.adapter} kind=${event.session.kind} id=${event.session.id}`)
    return false
  }
  const lotId = resolveLotId(event.session, settings.bindings)
  const clientKey = qqClientKey(event.adapter, event.messageId)
  const beforeMessages = new Set(store.listMessages(lotId).map((item) => item.id))
  const beforeTasks = new Set(store.listTasks().map((item) => item.id))
  store.rememberQqReturn({ clientKey, adapter: event.adapter, session: event.session })
  try {
    await runChat(event.text, { lotId, allowDelegate: true, source: 'qq', clientKey })
  } catch (error) {
    reportFailure(store, clientKey, senders, error)
    return true
  }
  for (const task of store.listTasks()) {
    if (beforeTasks.has(task.id) || task.conversation_id !== lotId) continue
    store.rememberQqReturn({ clientKey, taskId: task.id, adapter: event.adapter, session: event.session })
  }
  for (const message of store.listMessages(lotId)) {
    if (beforeMessages.has(message.id)) continue
    deliverLotLine(store, { clientKey }, message, senders, message.id)
  }
  return true
}
