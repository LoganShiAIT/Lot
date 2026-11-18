import type { LotStore } from '../store/store'
import {
  AGENTQ_QUEUE_QQBOT,
  AGENTQ_TASK_ASYNC_MESSAGE,
  AGENTQ_TASK_DELAYED_REMINDER,
  AgentqClient,
  isDuplicateTaskError,
  isTaskNotCancellableError,
  isTaskNotFoundError,
  redactSecretText
} from './agentqClient'
import { deliverLotLine, outboundBody, publishExecutionResult, reportFailure, type QqSenders } from './egress'
import { buildReminderUniqueKey, parseReminderIntent } from './reminder'
import { isAllowed, qqClientKey, resolveLotId, sameSession } from './rules'
import { DEFAULT_AGENTQ_CALLBACK_PORT, isLoopbackAgentqUrl } from './settings'
import type { InboundEvent, QqSession } from './types'

export { publishExecutionResult }

export interface QqChatOptions {
  lotId: string
  allowDelegate: true
  source: 'qq'
  clientKey: string
}

export type QqRunChat = (text: string, opts: QqChatOptions) => Promise<void>

export interface AcceptInboundAgentqOptions {
  client?: AgentqClient
  callbackUrl?: string
  now?: () => Date
  log?: (line: string) => void
}

interface ScheduledReminderRecord {
  taskId: string
  session: QqSession
  content: string
  processAt: string
}

const scheduledReminders: ScheduledReminderRecord[] = []

function registerScheduledReminder(record: ScheduledReminderRecord): void {
  const existingIdx = scheduledReminders.findIndex((item) => item.taskId === record.taskId)
  if (existingIdx >= 0) {
    scheduledReminders.splice(existingIdx, 1)
  }
  scheduledReminders.push(record)
}

function findScheduledReminder(session: QqSession, query: string): ScheduledReminderRecord | null {
  const q = query.trim()
  for (let i = scheduledReminders.length - 1; i >= 0; i--) {
    const item = scheduledReminders[i]!
    if (!sameSession(item.session, session)) continue
    if (!q || item.content === q || item.content.includes(q) || item.taskId === q) {
      return item
    }
  }
  return null
}

function removeScheduledReminder(taskId: string): void {
  const idx = scheduledReminders.findIndex((item) => item.taskId === taskId)
  if (idx >= 0) {
    scheduledReminders.splice(idx, 1)
  }
}

async function runSyncChat(
  store: LotStore,
  event: InboundEvent,
  lotId: string,
  clientKey: string,
  runChat: QqRunChat,
  senders: QqSenders
): Promise<boolean> {
  const beforeMessages = new Set(store.listMessages(lotId).map((item) => item.id))
  const beforeTasks = new Set(store.listTasks().map((item) => item.id))
  try {
    await runChat(event.text, { lotId, allowDelegate: true, source: 'qq', clientKey })
  } catch (error) {
    reportFailure(store, clientKey, senders, error)
    return true
  }
  let createdTask = false
  for (const task of store.listTasks()) {
    if (beforeTasks.has(task.id) || task.conversation_id !== lotId) continue
    createdTask = true
    store.rememberQqReturn({ clientKey, taskId: task.id, adapter: event.adapter, session: event.session })
  }
  for (const message of store.listMessages(lotId)) {
    if (beforeMessages.has(message.id)) continue
    deliverLotLine(store, { clientKey }, message, senders, createdTask ? message.id : undefined)
  }
  return true
}

/**
 * 白名单通过后：当 AgentQ 已启用且探活正常时，异步入队至 AgentQ（或调度延迟提醒/取消提醒）；
 * 当 AgentQ 未启用、探活失败或入队报错（非 409 DUPLICATE_TASK）时，自动回退现有的同步 runChat。
 */
export async function acceptInbound(
  store: LotStore,
  event: InboundEvent,
  runChat: QqRunChat,
  senders: QqSenders,
  agentqOpts?: AcceptInboundAgentqOptions
): Promise<boolean> {
  const settings = store.getSettings().qq
  if (!isAllowed(event, settings.allow)) {
    // 不在 allow 列表的发送者只打 info 级日志，方便拿 openid 自己加白名单。不含任何密钥。
    console.info(`[qq] 未放行的发送者 adapter=${event.adapter} kind=${event.session.kind} id=${event.session.id}`)
    return false
  }
  const lotId = resolveLotId(event.session, settings.bindings)
  const clientKey = qqClientKey(event.adapter, event.messageId)
  store.rememberQqReturn({ clientKey, adapter: event.adapter, session: event.session })

  const agentqCfg = settings.agentq
  const secrets = [
    agentqCfg?.apiToken,
    agentqCfg?.webhookSecret,
    settings.official.appSecret,
    settings.napcat.accessToken
  ]
  const log = (line: string): void => {
    const safe = redactSecretText(line, secrets)
    if (agentqOpts?.log) agentqOpts.log(safe)
    else console.info(safe)
  }

  const agentqReady = Boolean(agentqCfg?.enabled && (agentqCfg.apiToken.trim() || agentqOpts?.client))
  if (!agentqReady) {
    return runSyncChat(store, event, lotId, clientKey, runChat, senders)
  }

  if (!isLoopbackAgentqUrl(agentqCfg.baseUrl) && !agentqOpts?.callbackUrl) {
    log(
      `[qq-agentq] 桌面端本地 Webhook 仅绑定 127.0.0.1，远程 AgentQ (${agentqCfg.baseUrl}) 在无内网穿透回调地址时无法直接回调桌面端口`
    )
  }

  const client =
    agentqOpts?.client ??
    new AgentqClient({
      baseUrl: agentqCfg.baseUrl,
      apiToken: agentqCfg.apiToken,
      log
    })

  let healthy = false
  try {
    healthy = await client.checkHealth()
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    log(`[qq-agentq] /healthz 探活异常，回退同步 runChat: ${msg}`)
    healthy = false
  }

  if (!healthy) {
    log('[qq-agentq] AgentQ /healthz 不可用，回退同步 runChat')
    return runSyncChat(store, event, lotId, clientKey, runChat, senders)
  }

  const callbackPort = agentqCfg.callbackPort || DEFAULT_AGENTQ_CALLBACK_PORT
  const callbackUrl = agentqOpts?.callbackUrl ?? `http://127.0.0.1:${callbackPort}/webhook/agentq`
  const now = agentqOpts?.now ? agentqOpts.now() : new Date()
  const reminderIntent = parseReminderIntent(event.text, now)

  // 1. 取消未到期延迟提醒
  if (reminderIntent?.kind === 'cancel') {
    const matched = findScheduledReminder(event.session, reminderIntent.content)
    const targetTaskId = reminderIntent.taskId ?? matched?.taskId
    if (!targetTaskId) {
      senders[event.adapter].send(event.session, outboundBody('未找到待取消的定时提醒。', event.adapter))
      return true
    }
    try {
      const canceled = await client.cancelTask(AGENTQ_QUEUE_QQBOT, targetTaskId)
      removeScheduledReminder(targetTaskId)
      const label = matched?.content || canceled.task_id
      senders[event.adapter].send(event.session, outboundBody(`已取消提醒：${label}`, event.adapter))
      return true
    } catch (err) {
      if (isTaskNotCancellableError(err) || isTaskNotFoundError(err)) {
        removeScheduledReminder(targetTaskId)
        senders[event.adapter].send(event.session, outboundBody('该提醒已触发或不存在，无法取消。', event.adapter))
        return true
      }
      const msg = err instanceof Error ? err.message : String(err)
      log(`[qq-agentq] 取消提醒失败，回退同步 runChat: ${msg}`)
      return runSyncChat(store, event, lotId, clientKey, runChat, senders)
    }
  }

  const chatType: 'private' | 'group' = event.session.kind === 'group' ? 'group' : 'private'
  const groupId = event.session.kind === 'group' ? event.session.id : ''

  // 2. 延迟提醒入队（qqbot:reminder:delayed）
  if (reminderIntent?.kind === 'schedule') {
    const uniqueKey = buildReminderUniqueKey({
      chatType,
      userId: event.session.id,
      groupId,
      processAt: reminderIntent.process_at,
      content: reminderIntent.content
    })
    const uniqueTtlSeconds = Math.max(600, reminderIntent.process_in_seconds + 3600)
    try {
      const enqueued = await client.enqueueTask({
        queue: AGENTQ_QUEUE_QQBOT,
        type: AGENTQ_TASK_DELAYED_REMINDER,
        payload: {
          chat_type: chatType,
          user_id: event.session.id,
          group_id: groupId,
          content: reminderIntent.content,
          process_at: reminderIntent.process_at,
          metadata: {
            lot_id: lotId,
            client_key: clientKey,
            adapter: event.adapter,
            session_kind: event.session.kind,
            session_id: event.session.id
          }
        },
        unique_key: uniqueKey,
        unique_ttl_seconds: uniqueTtlSeconds,
        process_at: reminderIntent.process_at,
        callback_url: callbackUrl,
        max_retry: 3
      })
      store.rememberQqReturn({
        clientKey,
        taskId: enqueued.task_id,
        adapter: event.adapter,
        session: event.session
      })
      registerScheduledReminder({
        taskId: enqueued.task_id,
        session: event.session,
        content: reminderIntent.content,
        processAt: reminderIntent.process_at
      })
      store.addMessage(lotId, 'user', event.text, { source: 'qq', client_key: clientKey })
      const confirmMsg = store.addMessage(lotId, 'assistant', `已设置提醒：${reminderIntent.content}（${reminderIntent.process_at}）`)
      deliverLotLine(store, { clientKey, taskId: enqueued.task_id }, confirmMsg, senders)
      return true
    } catch (err) {
      if (isDuplicateTaskError(err)) {
        // 409 DUPLICATE_TASK 幂等去重命中，不触发同步回退
        senders[event.adapter].send(
          event.session,
          outboundBody(`提醒已存在：${reminderIntent.content}（${reminderIntent.process_at}）`, event.adapter)
        )
        return true
      }
      const msg = err instanceof Error ? err.message : String(err)
      log(`[qq-agentq] 延迟提醒入队失败，回退同步 runChat: ${msg}`)
      return runSyncChat(store, event, lotId, clientKey, runChat, senders)
    }
  }

  // 3. 普通白名单消息异步入队（qqbot:message:async）
  const uniqueKey = `lot:msg:${clientKey}`
  try {
    const enqueued = await client.enqueueTask({
      queue: AGENTQ_QUEUE_QQBOT,
      type: AGENTQ_TASK_ASYNC_MESSAGE,
      payload: {
        message_id: event.messageId,
        chat_type: chatType,
        sender_id: event.session.id,
        group_id: groupId,
        text: event.text,
        metadata: {
          lot_id: lotId,
          client_key: clientKey,
          adapter: event.adapter,
          session_kind: event.session.kind,
          session_id: event.session.id
        }
      },
      unique_key: uniqueKey,
      unique_ttl_seconds: 600,
      callback_url: callbackUrl,
      max_retry: 3
    })
    store.rememberQqReturn({
      clientKey,
      taskId: enqueued.task_id,
      adapter: event.adapter,
      session: event.session
    })
    store.addMessage(lotId, 'user', event.text, { source: 'qq', client_key: clientKey })
    if (agentqCfg.ackOnEnqueue) {
      senders[event.adapter].send(event.session, outboundBody('已收到，正在处理。', event.adapter))
    }
    return true
  } catch (err) {
    if (isDuplicateTaskError(err)) {
      // 网关重投同一入站消息编号，409 DUPLICATE_TASK 幂等吸收，不重复写用户消息，也不回退同步 runChat
      log(`[qq-agentq] 命中 unique_key 幂等去重 clientKey=${clientKey}`)
      return true
    }
    const msg = err instanceof Error ? err.message : String(err)
    log(`[qq-agentq] 异步入队失败，回退同步 runChat: ${msg}`)
    return runSyncChat(store, event, lotId, clientKey, runChat, senders)
  }
}
