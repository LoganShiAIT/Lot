import { assertClientSocket, type QqSocket } from './socket'
import type { QqSession } from './types'

export interface OfficialToken {
  token: string
  url: string
}

export interface OfficialGatewayOptions {
  settings: () => { enabled: boolean; appId: string; appSecret: string }
  exchange: (appId: string, appSecret: string) => Promise<OfficialToken>
  open: () => QqSocket
  onEvent: (payload: unknown) => void
  post?: (input: { token: string; session: QqSession; text: string }) => Promise<void>
}

/**
 * 官方机器人：换令牌后由本机主动连接网关。不监听，也不做公网 webhook。
 * 通道仍开着时，连接断开就重新换令牌并再连。
 */
export class OfficialGateway {
  private stopped = false
  private token = ''
  private generation = 0

  constructor(private options: OfficialGatewayOptions) {}

  async start(): Promise<void> {
    this.stopped = false
    await this.connect()
  }

  stop(): void {
    this.stopped = true
    this.generation += 1
  }

  async send(session: QqSession, text: string): Promise<void> {
    if (!this.token || !this.options.post) return
    await this.options.post({ token: this.token, session, text })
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
      return
    }
    if (this.stopped || generation !== this.generation) return
    this.token = issued.token
    const socket = this.options.open()
    assertClientSocket(socket, 'official')
    socket.connect(issued.url)
    socket.send(JSON.stringify({ op: 2, d: { token: `QQBot ${issued.token}`, intents: 1 << 25, shard: [0, 1] } }))
    socket.onMessage((data) => {
      try {
        this.options.onEvent(JSON.parse(data) as unknown)
      } catch {
        // 不是 JSON 的帧不进对话
      }
    })
    socket.onClose(() => {
      if (this.stopped || !this.options.settings().enabled) return
      void this.connect()
    })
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
  const body = (await response.json()) as { access_token?: unknown }
  if (typeof body.access_token !== 'string' || !body.access_token) throw new Error('官方令牌没有换成')
  return { token: body.access_token, url: 'wss://api.sgroup.qq.com/websocket' }
}

/** 生产环境把一段正文 POST 回官方会话。测试不调用。 */
export async function postOfficialMessage(input: { token: string; session: QqSession; text: string }): Promise<void> {
  const path = input.session.kind === 'group' ? `groups/${encodeURIComponent(input.session.id)}` : `users/${encodeURIComponent(input.session.id)}`
  const response = await fetch(`https://api.sgroup.qq.com/v2/${path}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `QQBot ${input.token}` },
    body: JSON.stringify({ content: input.text, msg_type: 0 })
  })
  if (!response.ok) throw new Error('官方回复没有送出')
}
