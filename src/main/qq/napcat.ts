import { acceptNapcatUrl } from './address'
import { parseOneBot } from './parse'
import { assertClientSocket, type QqSocket } from './socket'
import { outboundBody } from './egress'
import type { InboundEvent, QqSession } from './types'

export interface NapcatOptions {
  settings: () => { enabled: boolean; napcat: { enabled: boolean; url: string; accessToken: string } }
  open: () => QqSocket
  onEvent: (event: InboundEvent) => void
  /** 测试用来确认没有人去启动 NapCat。实现本身不调用它。 */
  launch?: () => void
}

/** 只作为 OneBot v11 的 WebSocket 客户端。不下载、不启动 NapCat。 */
export class NapCatClient {
  private socket: QqSocket | null = null
  private selfId: string | null = null
  private stopped = false

  constructor(private options: NapcatOptions) {}

  start(): void {
    this.stopped = false
    this.selfId = null
    const current = this.options.settings()
    if (!current.enabled || !current.napcat.enabled) return
    const url = acceptNapcatUrl(current.napcat.url)
    if (!url) return
    const socket = this.options.open()
    assertClientSocket(socket, 'napcat')
    this.socket = socket
    const token = current.napcat.accessToken
    const target = token ? `${url}${url.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}` : url
    socket.connect(target)
    socket.send(JSON.stringify({ action: 'get_login_info', params: {}, echo: 'login' }))
    socket.onMessage((data) => this.onFrame(data))
  }

  stop(): void {
    this.stopped = true
    this.socket?.close()
    this.socket = null
  }

  send(session: QqSession, text: string): void {
    if (!this.socket || this.stopped) return
    const message = outboundBody(text, 'napcat')
    const numeric = /^\d+$/.test(session.id) ? Number(session.id) : session.id
    const body = session.kind === 'group'
      ? { action: 'send_group_msg', params: { group_id: numeric, message } }
      : { action: 'send_private_msg', params: { user_id: numeric, message } }
    this.socket.send(JSON.stringify(body))
  }

  private onFrame(data: string): void {
    let payload: unknown
    try {
      payload = JSON.parse(data) as unknown
    } catch {
      return
    }
    if (!payload || typeof payload !== 'object') return
    const record = payload as { echo?: unknown; data?: { user_id?: unknown } }
    if (record.echo === 'login') {
      const userId = record.data?.user_id
      if (userId !== undefined && userId !== null) this.selfId = String(userId)
      return
    }
    const event = parseOneBot(payload, this.selfId)
    if (event) this.options.onEvent(event)
  }
}
