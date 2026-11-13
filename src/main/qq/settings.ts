import { SECRET_MASK, type QqAdapter, type QqBinding, type QqSession, type QqSessionKind, type QqSettings } from './types'

export function defaultQq(): QqSettings {
  return {
    enabled: false,
    official: { appId: '', appSecret: '' },
    napcat: { enabled: false, url: '', accessToken: '' },
    allow: [],
    bindings: []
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

export function normalizeQq(input?: Partial<QqSettings> | null): QqSettings {
  const base = defaultQq()
  const official = input?.official
  const napcat = input?.napcat
  const allow = Array.isArray(input?.allow) ? input.allow.flatMap((item) => {
    const session = sessionOf(item)
    return session ? [session] : []
  }) : []
  const bindings = Array.isArray(input?.bindings) ? input.bindings.flatMap((item) => {
    const session = sessionOf(item)
    const lotId = item && typeof item === 'object' && typeof (item as QqBinding).lotId === 'string' ? (item as QqBinding).lotId.trim() : ''
    return session && lotId ? [{ ...session, lotId }] : []
  }) : []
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
    bindings
  }
}

/** 密码框回传占位符时保留原来的密钥，和模型 API Key 同一条规矩。 */
export function mergeQq(prev: QqSettings, patch: Partial<QqSettings>): QqSettings {
  const official = patch.official
  const napcat = patch.napcat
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
    bindings: patch.bindings ?? prev.bindings
  })
}
