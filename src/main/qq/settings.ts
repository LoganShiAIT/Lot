import {
  SECRET_MASK,
  type AgentqSettings,
  type QqAdapter,
  type QqBinding,
  type QqSession,
  type QqSessionKind,
  type QqSettings
} from './types'

export const DEFAULT_AGENTQ_BASE_URL = 'http://127.0.0.1:18081'
export const DEFAULT_AGENTQ_CALLBACK_PORT = 19090

export type QqSettingsPatch = Omit<Partial<QqSettings>, 'official' | 'napcat' | 'agentq'> & {
  official?: Partial<QqSettings['official']>
  napcat?: Partial<QqSettings['napcat']>
  agentq?: Partial<AgentqSettings>
}

export function defaultAgentq(): AgentqSettings {
  return {
    enabled: false,
    baseUrl: DEFAULT_AGENTQ_BASE_URL,
    apiToken: '',
    webhookSecret: '',
    callbackPort: DEFAULT_AGENTQ_CALLBACK_PORT,
    ackOnEnqueue: false
  }
}

export function defaultQq(): QqSettings {
  return {
    enabled: false,
    official: { appId: '', appSecret: '' },
    napcat: { enabled: false, url: '', accessToken: '' },
    allow: [],
    bindings: [],
    agentq: defaultAgentq()
  }
}

function adapterOf(value: unknown): QqAdapter | null {
  return value === 'official' || value === 'napcat' ? value : null
}

function kindOf(value: unknown): QqSessionKind | null {
  return value === 'user' || value === 'group' ? value : null
}

export function sessionOf(value: unknown): QqSession | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Partial<QqSession>
  const adapter = adapterOf(record.adapter)
  const kind = kindOf(record.kind)
  const id = typeof record.id === 'string' ? record.id.trim() : ''
  if (!adapter || !kind || !id) return null
  return { adapter, kind, id }
}

function normalizeCallbackPort(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 65535) {
    return value
  }
  return fallback
}

export function isLoopbackAgentqUrl(input: string): boolean {
  const trimmed = input.trim()
  if (!trimmed) return true
  try {
    const parsed = new URL(trimmed)
    const host = parsed.hostname.toLowerCase()
    return host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1'
  } catch {
    return false
  }
}

export function normalizeQq(input?: QqSettingsPatch | null): QqSettings {
  const base = defaultQq()
  const official = input?.official
  const napcat = input?.napcat
  const agentq = input?.agentq
  const allow = Array.isArray(input?.allow) ? input.allow.flatMap((item) => {
    const session = sessionOf(item)
    return session ? [session] : []
  }) : []
  const bindings = Array.isArray(input?.bindings) ? input.bindings.flatMap((item) => {
    const session = sessionOf(item)
    const lotId = item && typeof item === 'object' && typeof (item as QqBinding).lotId === 'string' ? (item as QqBinding).lotId.trim() : ''
    return session && lotId ? [{ ...session, lotId }] : []
  }) : []
  const rawBaseUrl = typeof agentq?.baseUrl === 'string' ? agentq.baseUrl.trim() : ''
  return {
    enabled: input?.enabled === true,
    official: {
      appId: typeof official?.appId === 'string' ? official.appId.trim() : base.official.appId,
      appSecret: typeof official?.appSecret === 'string' ? official.appSecret : base.official.appSecret
    },
    napcat: {
      enabled: napcat?.enabled === true,
      url: typeof napcat?.url === 'string' ? napcat.url.trim() : base.napcat.url,
      accessToken: typeof napcat?.accessToken === 'string' ? napcat.accessToken : base.napcat.accessToken
    },
    allow,
    bindings,
    agentq: {
      enabled: agentq?.enabled === true,
      baseUrl: rawBaseUrl || base.agentq.baseUrl,
      apiToken: typeof agentq?.apiToken === 'string' ? agentq.apiToken : base.agentq.apiToken,
      webhookSecret: typeof agentq?.webhookSecret === 'string' ? agentq.webhookSecret : base.agentq.webhookSecret,
      callbackPort: normalizeCallbackPort(agentq?.callbackPort, base.agentq.callbackPort),
      ackOnEnqueue: agentq?.ackOnEnqueue === true
    }
  }
}

/** 密码框回传占位符时保留原来的密钥，和模型 API Key 同一条规矩。 */
export function mergeQq(prev: QqSettings, patch: QqSettingsPatch): QqSettings {
  const official = patch.official
  const napcat = patch.napcat
  const agentq = patch.agentq
  const prevAgentq = prev.agentq ?? defaultAgentq()
  return normalizeQq({
    enabled: patch.enabled ?? prev.enabled,
    official: {
      appId: official?.appId ?? prev.official.appId,
      appSecret: official?.appSecret === SECRET_MASK ? prev.official.appSecret : (official?.appSecret ?? prev.official.appSecret)
    },
    napcat: {
      enabled: napcat?.enabled ?? prev.napcat.enabled,
      url: napcat?.url ?? prev.napcat.url,
      accessToken: napcat?.accessToken === SECRET_MASK ? prev.napcat.accessToken : (napcat?.accessToken ?? prev.napcat.accessToken)
    },
    allow: patch.allow ?? prev.allow,
    bindings: patch.bindings ?? prev.bindings,
    agentq: {
      enabled: agentq?.enabled ?? prevAgentq.enabled,
      baseUrl: agentq?.baseUrl ?? prevAgentq.baseUrl,
      apiToken: agentq?.apiToken === SECRET_MASK ? prevAgentq.apiToken : (agentq?.apiToken ?? prevAgentq.apiToken),
      webhookSecret: agentq?.webhookSecret === SECRET_MASK ? prevAgentq.webhookSecret : (agentq?.webhookSecret ?? prevAgentq.webhookSecret),
      callbackPort: agentq?.callbackPort ?? prevAgentq.callbackPort,
      ackOnEnqueue: agentq?.ackOnEnqueue ?? prevAgentq.ackOnEnqueue
    }
  })
}
