import { createHmac, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { LotStore } from '../store/store'
import { AGENTQ_TASK_ASYNC_MESSAGE, AGENTQ_TASK_DELAYED_REMINDER, redactSecretText } from './agentqClient'
import { deliverLotLine, reportFailure, type QqSenders } from './egress'
import type { QqRunChat } from './ingress'
import { resolveLotId } from './rules'
import { DEFAULT_AGENTQ_CALLBACK_PORT } from './settings'
import { QQ_FAILURE_TEXT } from './types'

export const HEADER_WEBHOOK_EVENT = 'x-agentq-event'
export const HEADER_WEBHOOK_TIMESTAMP = 'x-agentq-timestamp'
export const HEADER_WEBHOOK_DELIVERY_ID = 'x-agentq-delivery-id'
export const HEADER_WEBHOOK_SIGNATURE = 'x-agentq-signature'

export const EVENT_TASK_SUCCEEDED = 'task.succeeded'
export const EVENT_TASK_ARCHIVED = 'task.archived'
export const DEFAULT_REPLAY_WINDOW_SECONDS = 300
const MAX_WEBHOOK_BODY_BYTES = 1 << 20

export interface AgentqWebhookEventPayload {
  event_id: string
  event: string
  timestamp?: string
  task_id: string
  queue: string
  type: string
  state: string
  unique_key?: string
  retried?: number
  max_retry?: number
  payload?: {
    message_id?: string
    chat_type?: string
    sender_id?: string
    user_id?: string
    group_id?: string
    text?: string
    content?: string
    process_at?: string
    metadata?: {
      lot_id?: string
      client_key?: string
      adapter?: string
      session_kind?: string
      session_id?: string
    }
  } | null
  result?: {
    delivered?: boolean
    reply_text?: string
    text?: string
    [key: string]: unknown
  } | null
  error?: string
  completed_at?: string
}

/**
 * 按 AgentQ pkg/ingest/webhook.go 的签名公式计算 HMAC-SHA256：
 * signing_string = `${timestamp}.${deliveryId}.${rawBody}`
 * 返回格式：`sha256=<hex>`
 */
export function signAgentqWebhookPayload(
  secret: string,
  timestamp: string,
  deliveryId: string,
  rawBody: Buffer | string
): string {
  const mac = createHmac('sha256', secret)
  mac.update(timestamp.trim(), 'utf8')
  mac.update('.', 'utf8')
  mac.update(deliveryId.trim(), 'utf8')
  mac.update('.', 'utf8')
  if (typeof rawBody === 'string') {
    mac.update(rawBody, 'utf8')
  } else {
    mac.update(rawBody)
  }
  return `sha256=${mac.digest('hex')}`
}

export function verifyAgentqWebhookSignature(opts: {
  secret: string
  timestamp: string
  deliveryId: string
  signature: string
  rawBody: Buffer | string
  nowMs?: number
  windowSeconds?: number
}): { ok: true } | { ok: false; reason: 'missing_secret' | 'missing_headers' | 'timestamp_expired' | 'signature_mismatch' } {
  const secret = opts.secret.trim()
  if (!secret) {
    return { ok: false, reason: 'missing_secret' }
  }
  const timestamp = opts.timestamp.trim()
  const deliveryId = opts.deliveryId.trim()
  const signature = opts.signature.trim()
  if (!timestamp || !deliveryId || !signature) {
    return { ok: false, reason: 'missing_headers' }
  }
  if (!/^-?\d+$/.test(timestamp)) {
    return { ok: false, reason: 'timestamp_expired' }
  }
  const tsSec = Number.parseInt(timestamp, 10)
  if (!Number.isFinite(tsSec)) {
    return { ok: false, reason: 'timestamp_expired' }
  }
  const windowSec = opts.windowSeconds && opts.windowSeconds > 0 ? opts.windowSeconds : DEFAULT_REPLAY_WINDOW_SECONDS
  const nowSec = Math.floor((opts.nowMs ?? Date.now()) / 1000)
  if (Math.abs(nowSec - tsSec) > windowSec) {
    return { ok: false, reason: 'timestamp_expired' }
  }

  const expected = signAgentqWebhookPayload(secret, timestamp, deliveryId, opts.rawBody)
  const actualBuf = Buffer.from(signature, 'utf8')
  const expectedBuf = Buffer.from(expected, 'utf8')
  if (actualBuf.byteLength !== expectedBuf.byteLength || !timingSafeEqual(actualBuf, expectedBuf)) {
    return { ok: false, reason: 'signature_mismatch' }
  }
  return { ok: true }
}

export interface AgentqWebhookServerOptions {
  store: LotStore
  senders: () => QqSenders
  runChat?: QqRunChat
  secret: () => string
  port?: number
  windowSeconds?: number
  now?: () => Date
  log?: (line: string) => void
}

function headerString(value: string | string[] | undefined): string {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value) && value.length > 0) return (value[0] ?? '').trim()
  return ''
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

export class AgentqWebhookServer {
  readonly host = '127.0.0.1'
  private server: Server | null = null
  private boundPort: number | null = null
  private readonly seenDeliveryIds = new Map<string, number>()
  private readonly processedEventIds = new Set<string>()
  private readonly opts: AgentqWebhookServerOptions

  constructor(opts: AgentqWebhookServerOptions) {
    this.opts = opts
  }

  private nowMs(): number {
    return (this.opts.now ? this.opts.now() : new Date()).getTime()
  }

  private windowSeconds(): number {
    return this.opts.windowSeconds && this.opts.windowSeconds > 0
      ? this.opts.windowSeconds
      : DEFAULT_REPLAY_WINDOW_SECONDS
  }

  private log(line: string): void {
    if (!this.opts.log) return
    const qq = this.opts.store.getSettings().qq
    const safe = redactSecretText(line, [
      this.opts.secret(),
      qq.agentq.apiToken,
      qq.agentq.webhookSecret,
      qq.official.appSecret,
      qq.napcat.accessToken
    ])
    this.opts.log(safe)
  }

  listeningPort(): number | null {
    return this.boundPort
  }

  callbackUrl(): string {
    const port = this.boundPort ?? this.opts.port ?? DEFAULT_AGENTQ_CALLBACK_PORT
    return `http://127.0.0.1:${port}/webhook/agentq`
  }

  async start(): Promise<number> {
    if (this.server && this.boundPort !== null) {
      return this.boundPort
    }
    const targetPort = this.opts.port ?? DEFAULT_AGENTQ_CALLBACK_PORT
    const srv = createServer((req, res) => {
      void this.handleRequest(req, res)
    })
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error): void => {
        srv.removeListener('listening', onListening)
        reject(err)
      }
      const onListening = (): void => {
        srv.removeListener('error', onError)
        resolve()
      }
      srv.once('error', onError)
      srv.once('listening', onListening)
      // 强制仅绑定 127.0.0.1 本地回环地址，绝不绑定 0.0.0.0
      srv.listen(targetPort, this.host)
    })
    this.server = srv
    const addr = srv.address() as AddressInfo
    this.boundPort = addr.port
    return this.boundPort
  }

  async stop(): Promise<void> {
    const srv = this.server
    this.server = null
    this.boundPort = null
    if (!srv) return
    srv.closeAllConnections?.()
    await new Promise<void>((resolve) => {
      srv.close(() => resolve())
    })
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const reqUrl = (req.url ?? '/').split('?')[0]
    if (reqUrl !== '/webhook/agentq') {
      sendJson(res, 404, { code: 'ROUTE_NOT_FOUND', message: 'route not found' })
      return
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { code: 'METHOD_NOT_ALLOWED', message: 'method not allowed' })
      return
    }

    const eventHeader = headerString(req.headers[HEADER_WEBHOOK_EVENT])
    const timestampHeader = headerString(req.headers[HEADER_WEBHOOK_TIMESTAMP])
    const deliveryIdHeader = headerString(req.headers[HEADER_WEBHOOK_DELIVERY_ID])
    const signatureHeader = headerString(req.headers[HEADER_WEBHOOK_SIGNATURE])

    if (!eventHeader || !timestampHeader || !deliveryIdHeader || !signatureHeader) {
      this.log('[agentq-webhook] missing signature headers')
      sendJson(res, 401, { code: 'UNAUTHORIZED', message: 'missing required webhook signature headers' })
      return
    }

    let rawBody: Buffer
    try {
      rawBody = await readBodyLimited(req, MAX_WEBHOOK_BODY_BYTES)
    } catch {
      sendJson(res, 400, { code: 'BAD_REQUEST', message: 'failed to read webhook body' })
      return
    }

    const nowMs = this.nowMs()
    const windowSec = this.windowSeconds()
    const verified = verifyAgentqWebhookSignature({
      secret: this.opts.secret(),
      timestamp: timestampHeader,
      deliveryId: deliveryIdHeader,
      signature: signatureHeader,
      rawBody,
      nowMs,
      windowSeconds: windowSec
    })

    if (!verified.ok) {
      this.log(`[agentq-webhook] signature verification failed reason=${verified.reason}`)
      sendJson(res, 401, { code: 'UNAUTHORIZED', message: verified.reason })
      return
    }

    // 清理窗口期外的 Delivery-ID 并检查重放
    for (const [key, expMs] of this.seenDeliveryIds.entries()) {
      if (nowMs > expMs) {
        this.seenDeliveryIds.delete(key)
      }
    }
    const existingExp = this.seenDeliveryIds.get(deliveryIdHeader)
    if (existingExp !== undefined && nowMs <= existingExp) {
      this.log(`[agentq-webhook] duplicate delivery_id replay rejected delivery_id=${deliveryIdHeader}`)
      sendJson(res, 409, { code: 'REPLAY_DETECTED', message: 'duplicate delivery_id replay detected' })
      return
    }
    this.seenDeliveryIds.set(deliveryIdHeader, nowMs + windowSec * 1000)

    let payload: AgentqWebhookEventPayload
    try {
      payload = JSON.parse(rawBody.toString('utf8')) as AgentqWebhookEventPayload
    } catch {
      sendJson(res, 400, { code: 'INVALID_JSON', message: 'invalid webhook json body' })
      return
    }

    const eventId = typeof payload.event_id === 'string' ? payload.event_id.trim() : ''
    if (eventId && this.processedEventIds.has(eventId)) {
      this.log(`[agentq-webhook] duplicate event_id skipped idempotently event_id=${eventId}`)
      sendJson(res, 200, { ok: true, idempotent: true })
      return
    }
    if (eventId) {
      this.processedEventIds.add(eventId)
    }

    const eventType = eventHeader || payload.event
    await this.dispatchTerminalEvent(eventType, payload)
    sendJson(res, 200, { ok: true })
  }

  private async dispatchTerminalEvent(eventType: string, eventPayload: AgentqWebhookEventPayload): Promise<void> {
    const store = this.opts.store
    const senders = this.opts.senders()
    const taskId = typeof eventPayload.task_id === 'string' ? eventPayload.task_id.trim() : ''
    const metaClientKey =
      typeof eventPayload.payload?.metadata?.client_key === 'string'
        ? eventPayload.payload.metadata.client_key.trim()
        : typeof eventPayload.unique_key === 'string' && eventPayload.unique_key.startsWith('lot:msg:')
          ? eventPayload.unique_key.slice('lot:msg:'.length)
          : ''

    let qqReturn =
      (taskId ? store.qqReturnByTask(taskId) : null) ??
      (metaClientKey ? store.qqReturnByClientKey(metaClientKey) : null)

    if (!qqReturn) {
      this.log(`[agentq-webhook] no qqReturn found for task_id=${taskId}`)
      return
    }

    const clientKey = qqReturn.clientKey ?? (metaClientKey || `qq:${qqReturn.adapter}:task:${taskId}`)
    if (!qqReturn.clientKey || (taskId && qqReturn.taskId !== taskId)) {
      qqReturn = store.rememberQqReturn({
        clientKey,
        taskId: taskId || qqReturn.taskId,
        adapter: qqReturn.adapter,
        session: qqReturn.session
      })
    }

    const metaLotId = eventPayload.payload?.metadata?.lot_id?.trim()
    const lotId =
      metaLotId && store.getLot(metaLotId)
        ? metaLotId
        : resolveLotId(qqReturn.session, store.getSettings().qq.bindings)

    if (eventType === EVENT_TASK_ARCHIVED) {
      // 死信队列终态：仅打脱敏告警并调用 reportFailure 发送固定短句，严禁泄露 error 原文或密钥
      this.log(`[agentq-webhook] task archived task_id=${taskId} queue=${eventPayload.queue} type=${eventPayload.type}`)
      if (store.qqReturnByClientKey(clientKey)) {
        reportFailure(store, clientKey, senders, eventPayload.error)
      } else {
        senders[qqReturn.adapter].send(qqReturn.session, QQ_FAILURE_TEXT)
      }
      return
    }

    if (eventType !== EVENT_TASK_SUCCEEDED) {
      return
    }

    // 1. 延迟提醒任务到期回调
    if (eventPayload.type === AGENTQ_TASK_DELAYED_REMINDER) {
      const resultText =
        typeof eventPayload.result?.reply_text === 'string' && eventPayload.result.reply_text.trim()
          ? eventPayload.result.reply_text.trim()
          : typeof eventPayload.result?.text === 'string' && eventPayload.result.text.trim()
            ? eventPayload.result.text.trim()
            : ''
      const content = typeof eventPayload.payload?.content === 'string' ? eventPayload.payload.content.trim() : ''
      const lineText = resultText
        ? (resultText.startsWith('⏰') ? resultText : `⏰ 定时提醒：${resultText}`)
        : `⏰ 定时提醒：${content}`
      const msg = store.addMessage(lotId, 'assistant', lineText)
      deliverLotLine(store, { taskId: taskId || undefined, clientKey }, msg, senders)
      return
    }

    // 2. 普通异步 QQ 消息回调（双模兼容）
    if (eventPayload.type === AGENTQ_TASK_ASYNC_MESSAGE || !eventPayload.type) {
      const userText = typeof eventPayload.payload?.text === 'string' ? eventPayload.payload.text : ''
      const replyText =
        typeof eventPayload.result?.reply_text === 'string' && eventPayload.result.reply_text.trim()
          ? eventPayload.result.reply_text.trim()
          : typeof eventPayload.result?.text === 'string' && eventPayload.result.text.trim()
            ? eventPayload.result.text.trim()
            : ''

      if (replyText) {
        if (userText) {
          store.addMessage(lotId, 'user', userText, { source: 'qq', client_key: clientKey })
        }
        const assistantMsg = store.addMessage(lotId, 'assistant', replyText)
        deliverLotLine(store, { taskId: taskId || undefined, clientKey }, assistantMsg, senders)
        return
      }

      if (this.opts.runChat && userText) {
        const beforeMessages = new Set(store.listMessages(lotId).map((item) => item.id))
        const beforeTasks = new Set(store.listTasks().map((item) => item.id))
        try {
          await this.opts.runChat(userText, {
            lotId,
            allowDelegate: true,
            source: 'qq',
            clientKey
          })
        } catch (err) {
          reportFailure(store, clientKey, senders, err)
          return
        }
        let createdTask = false
        for (const task of store.listTasks()) {
          if (beforeTasks.has(task.id) || task.conversation_id !== lotId) continue
          createdTask = true
          store.rememberQqReturn({
            clientKey,
            taskId: task.id,
            adapter: qqReturn.adapter,
            session: qqReturn.session
          })
        }
        for (const message of store.listMessages(lotId)) {
          if (beforeMessages.has(message.id)) continue
          deliverLotLine(store, { clientKey }, message, senders, createdTask ? message.id : undefined)
        }
      }
    }
  }
}

function readBodyLimited(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (chunk: Buffer) => {
      total += chunk.byteLength
      if (total > maxBytes) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', (err) => reject(err))
  })
}
