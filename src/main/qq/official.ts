import { assertClientSocket, type QqSocket } from './socket'
import type { QqSession } from './types'

export interface OfficialToken {
  token: string
  url: string
  /** access_token 有效期（毫秒）。生产实现从 expires_in 换算。 */
  expiresInMs?: number
}

export interface OfficialPostInput {
  token: string
  session: QqSession
  text: string
  msgId?: string
  msgSeq?: number
}

/** access_token 过期前留 60 秒余量刷新。 */
const TOKEN_REFRESH_LEAD_MS = 60_000
const TOKEN_REFRESH_RETRY_MS = 60_000
/** 被动回复记住的最近入站消息条数上限。 */
const INBOUND_MEMORY = 128

export interface OfficialGatewayOptions {
  settings: () => { enabled: boolean; appId: string; appSecret: string }
  exchange: (appId: string, appSecret: string) => Promise<OfficialToken>
  open: () => QqSocket
  onEvent: (payload: unknown) => void
  post?: (input: OfficialPostInput) => Promise<void>
  log?: (line: string) => void
  reconnectDelayMs?: number
}

/**
 * 官方机器人网关客户端：换令牌后由本机主动连接。
 * 完整实现 Hello/Identify/Resume、心跳、令牌刷新与断线重连。
 * 日志只打生命周期节点，绝不打 token/secret/Authorization。
 */
export class OfficialGateway {
  private stopped = false
  private token = ''
  private generation = 0
  private socket: QqSocket | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private refreshTimer: ReturnType<typeof setTimeout> | null = null
  private sessionId = ''
  private lastSeq: number | null = null
  private helloSeen = false
  /** 每个会话最近一条入站消息，被动回复带 msg_id 并递增 msg_seq。 */
  private inboundSeq = new Map<string, { msgId: string; seq: number }>()

  constructor(private options: OfficialGatewayOptions) {}

  private log(line: string): void {
    ;(this.options.log ?? ((item: string) => console.log(`[qq:official] ${item}`)))(line)
  }

  private get reconnectDelay(): number {
    return this.options.reconnectDelayMs ?? 3_000
  }

  async start(): Promise<void> {
    this.stopped = false
    await this.connect()
  }

  stop(): void {
    this.stopped = true
    this.generation += 1
    this.clearTimers()
    this.socket?.close()
    this.socket = null
  }

  /** 入站消息进来时记下 msg_id，之后的回复走被动回复。 */
  noteInbound(session: QqSession, messageId: string): void {
    const key = `${session.kind}:${session.id}`
    this.inboundSeq.delete(key)
    this.inboundSeq.set(key, { msgId: messageId, seq: 0 })
    while (this.inboundSeq.size > INBOUND_MEMORY) {
      const oldest = this.inboundSeq.keys().next().value
      if (oldest === undefined) break
      this.inboundSeq.delete(oldest)
    }
  }

  async send(session: QqSession, text: string): Promise<void> {
    if (!this.token || !this.options.post) return
    const entry = this.inboundSeq.get(`${session.kind}:${session.id}`)
    const input: OfficialPostInput = { token: this.token, session, text }
    if (entry) {
      entry.seq += 1
      input.msgId = entry.msgId
      input.msgSeq = entry.seq
    }
    await this.options.post(input)
  }

  private clearTimers(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.refreshTimer !== null) {
      clearTimeout(this.refreshTimer)
      this.refreshTimer = null
    }
  }

  private sendFrame(payload: unknown): void {
    this.socket?.send(JSON.stringify(payload))
  }

  private identifyOrResume(): void {
    if (this.sessionId) {
      this.sendFrame({ op: 6, d: { token: `QQBot ${this.token}`, session_id: this.sessionId, seq: this.lastSeq } })
      this.log(`resume 发出 session_id=${this.sessionId} seq=${this.lastSeq ?? '-'} 重连=${true}`)
    } else {
      this.sendFrame({ op: 2, d: { token: `QQBot ${this.token}`, intents: 1 << 25, shard: [0, 1] } })
      this.log(`identify 发出 intents=${1 << 25} 重连=${false}`)
    }
  }

  private startHeartbeat(intervalMs: number, generation: number): void {
    const beat = (): void => {
      if (this.stopped || generation !== this.generation) return
      this.sendFrame({ op: 1, d: this.lastSeq })
    }
    beat()
    this.heartbeatTimer = setInterval(beat, intervalMs)
    this.heartbeatTimer.unref?.()
  }

  private teardownSocket(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    this.socket = null
  }

  private scheduleReconnect(delayMs: number): void {
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      void this.connect()
    }, delayMs)
    this.reconnectTimer.unref?.()
  }

  /** 上一条连接留下的刷新计时器必须先清掉，否则重连几次后会累积孤儿计时器。 */
  private scheduleRefresh(expiresInMs: number | undefined, generation: number): void {
    if (this.refreshTimer !== null) {
      clearTimeout(this.refreshTimer)
      this.refreshTimer = null
    }
    if (typeof expiresInMs !== 'number' || !Number.isFinite(expiresInMs)) return
    const delay = Math.max(expiresInMs - TOKEN_REFRESH_LEAD_MS, 0)
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null
      void this.refreshToken(generation)
    }, delay)
    this.refreshTimer.unref?.()
  }

  private async refreshToken(generation: number): Promise<void> {
    if (this.stopped || generation !== this.generation) return
    const current = this.options.settings()
    if (!current.enabled || !current.appId || !current.appSecret) return
    try {
      const issued = await this.options.exchange(current.appId, current.appSecret)
      if (this.stopped || generation !== this.generation) return
      this.token = issued.token
      this.log('access_token 已刷新')
      this.scheduleRefresh(issued.expiresInMs, generation)
    } catch {
      this.log('access_token 刷新失败，稍后重试')
      this.scheduleRefresh(TOKEN_REFRESH_LEAD_MS + TOKEN_REFRESH_RETRY_MS, generation)
    }
  }

  private onFrame(data: string, generation: number): void {
    if (this.stopped || generation !== this.generation) return
    let payload: unknown
    try {
      payload = JSON.parse(data) as unknown
    } catch {
      return
    }
    if (!payload || typeof payload !== 'object') return
    const frame = payload as { op?: unknown; s?: unknown; t?: unknown; d?: unknown }
    const op = typeof frame.op === 'number' ? frame.op : null
    if (op === 10) {
      const body = frame.d as { heartbeat_interval?: unknown } | null
      const interval = typeof body?.heartbeat_interval === 'number' ? body.heartbeat_interval : 0
      this.log(`hello 收到 heartbeat_interval=${interval || '未知'}`)
      if (this.helloSeen) return
      this.helloSeen = true
      this.identifyOrResume()
      if (interval > 0) this.startHeartbeat(interval, generation)
      return
    }
    if (op === 11) {
      this.log('心跳已确认 (op 11)')
      return
    }
    if (op === 7) {
      this.log('网关要求重连 (op 7)')
      const closing = this.socket
      this.teardownSocket()
      closing?.close()
      this.scheduleReconnect(0)
      return
    }
    if (op === 9) {
      const resumable = frame.d === true
      this.log(`会话失效 (op 9) 可恢复=${resumable}`)
      if (!resumable) {
        this.sessionId = ''
        this.lastSeq = null
      }
      const closing = this.socket
      this.teardownSocket()
      closing?.close()
      this.scheduleReconnect(0)
      return
    }
    if (op === 0) {
      if (typeof frame.s === 'number') this.lastSeq = frame.s
      const type = typeof frame.t === 'string' ? frame.t : ''
      const body = frame.d as { session_id?: unknown } | null
      if (type === 'READY' || type === 'RESUMED') {
        if (typeof body?.session_id === 'string') {
          this.sessionId = body.session_id
          this.log(`${type === 'READY' ? 'ready' : 'resumed'} session_id=${this.sessionId} seq=${this.lastSeq ?? '-'}`)
        }
        return
      }
      this.options.onEvent(payload)
    }
  }

  private onClose(code: number | undefined, generation: number): void {
    if (this.stopped || generation !== this.generation) return
    this.log(`连接关闭 code=${code ?? '未知'} 将重连=${Boolean(this.sessionId)}`)
    this.teardownSocket()
    this.helloSeen = false
    if (!this.options.settings().enabled) return
    this.scheduleReconnect(this.reconnectDelay)
  }

  private async connect(): Promise<void> {
    if (this.stopped) return
    const current = this.options.settings()
    if (!current.enabled || !current.appId || !current.appSecret) return
    const generation = ++this.generation
    let issued: OfficialToken
    try {
      issued = await this.options.exchange(current.appId, current.appSecret)
    } catch {
      this.log('连接前换令牌失败，稍后重试')
      this.scheduleReconnect(this.reconnectDelay)
      return
    }
    if (this.stopped || generation !== this.generation) return
    this.token = issued.token
    this.helloSeen = false
    this.scheduleRefresh(issued.expiresInMs, generation)
    const socket = this.options.open()
    assertClientSocket(socket, 'official')
    this.socket = socket
    const target = new URL(issued.url)
    this.log(`connecting ${target.host}${target.pathname} 重连=${Boolean(this.sessionId)}`)
    socket.connect(issued.url)
    socket.onOpen(() => {
      if (this.stopped || generation !== this.generation) return
      this.log('连接已建立，等待 hello')
    })
    socket.onMessage((data) => this.onFrame(data, generation))
    socket.onClose((code) => this.onClose(code, generation))
  }
}

/** 生产环境换令牌。错误信息不带密钥。测试注入替身，不调用这里。 */
export async function exchangeOfficialToken(appId: string, appSecret: string): Promise<OfficialToken> {
  const response = await fetch('https://bots.qq.com/app/getAppAccessToken', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ appId, clientSecret: appSecret })
  })
  if (!response.ok) throw new Error('官方令牌没有换成')
  const body = (await response.json()) as { access_token?: unknown; expires_in?: unknown }
  if (typeof body.access_token !== 'string' || !body.access_token) throw new Error('官方令牌没有换成')
  const seconds = Number(body.expires_in)
  return {
    token: body.access_token,
    url: 'wss://api.sgroup.qq.com/websocket',
    expiresInMs: Number.isFinite(seconds) ? seconds * 1000 : undefined
  }
}

/** 生产环境把一段正文 POST 回官方会话。测试不调用。 */
export async function postOfficialMessage(input: OfficialPostInput): Promise<void> {
  const path = input.session.kind === 'group' ? `groups/${encodeURIComponent(input.session.id)}` : `users/${encodeURIComponent(input.session.id)}`
  const body: Record<string, unknown> = { content: input.text, msg_type: 0 }
  if (input.msgId) {
    body.msg_id = input.msgId
    body.msg_seq = input.msgSeq ?? 1
  }
  const response = await fetch(`https://api.sgroup.qq.com/v2/${path}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `QQBot ${input.token}` },
    body: JSON.stringify(body)
  })
  if (!response.ok) throw new Error('官方回复没有送出')
}
