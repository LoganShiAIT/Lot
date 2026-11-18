export type QqAdapter = 'official' | 'napcat'
export type QqSessionKind = 'user' | 'group'

export interface QqSession {
  adapter: QqAdapter
  kind: QqSessionKind
  id: string
}

export interface QqBinding extends QqSession {
  lotId: string
}

export interface AgentqSettings {
  enabled: boolean
  baseUrl: string
  apiToken: string
  webhookSecret: string
  callbackPort: number
  ackOnEnqueue: boolean
}

export interface QqSettings {
  enabled: boolean
  official: { appId: string; appSecret: string }
  napcat: { enabled: boolean; url: string; accessToken: string }
  allow: QqSession[]
  bindings: QqBinding[]
  agentq: AgentqSettings
}

/** 出线地址。不进消息正文，也不进 Task。 */
export interface QqReturn {
  clientKey?: string
  taskId?: string
  adapter: QqAdapter
  session: QqSession
}

/** 两条适配器译完之后的同一种入站事件。 */
export interface InboundEvent {
  adapter: QqAdapter
  session: QqSession
  messageId: string
  text: string
  mentioned: boolean
}

export const QQ_FAILURE_TEXT = '这句话没有得到回复。'
export const SECRET_MASK = '********'
