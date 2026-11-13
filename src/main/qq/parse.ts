import type { InboundEvent } from './types'

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

/** 官方网关事件。群只留下已经 @ 到机器人的那种；没有纯文本则不产生事件。 */
export function parseOfficial(payload: unknown): InboundEvent | null {
  const body = record(payload)
  if (!body) return null
  const kind = textOf(body.t) || textOf(body.event_type)
  const data = record(body.d) ?? record(body.data) ?? body
  const messageId = textOf(data.id) || textOf(data.message_id)
  const text = textOf(data.content)
  if (!messageId || !text) return null
  if (kind === 'C2C_MESSAGE_CREATE') {
    const author = record(data.author)
    const id = textOf(author?.user_openid)
    if (!id) return null
    return { adapter: 'official', session: { adapter: 'official', kind: 'user', id }, messageId, text, mentioned: false }
  }
  if (kind === 'GROUP_AT_MESSAGE_CREATE') {
    const id = textOf(data.group_openid)
    if (!id) return null
    return { adapter: 'official', session: { adapter: 'official', kind: 'group', id }, messageId, text, mentioned: true }
  }
  return null
}

function segments(message: unknown): { text: string; ats: string[] } {
  if (typeof message === 'string') {
    const ats = [...message.matchAll(/\[CQ:at,qq=([^\],]+)\]/g)].map((match) => match[1])
    const text = message.replace(/\[CQ:at,qq=[^\]]+\]/g, '').trim()
    return { text, ats }
  }
  if (!Array.isArray(message)) return { text: '', ats: [] }
  let text = ''
  const ats: string[] = []
  for (const item of message) {
    const seg = record(item)
    if (!seg) continue
    const data = record(seg.data)
    if (seg.type === 'text') text += textOf(data?.text)
    if (seg.type === 'at' && data?.qq !== undefined) ats.push(String(data.qq))
  }
  return { text: text.trim(), ats }
}

/**
 * OneBot v11。登录号未知时群消息整段丢掉。
 * 私聊不要求 @。没有纯文本则不产生事件。
 */
export function parseOneBot(payload: unknown, selfId: string | null): InboundEvent | null {
  const body = record(payload)
  if (!body) return null
  if (body.post_type !== undefined && body.post_type !== 'message') return null
  const messageType = textOf(body.message_type)
  const messageId = body.message_id === undefined || body.message_id === null ? '' : String(body.message_id)
  if (!messageId) return null
  const { text, ats } = segments(body.message ?? body.raw_message)
  if (!text) return null
  if (messageType === 'private') {
    const id = body.user_id === undefined || body.user_id === null ? '' : String(body.user_id)
    if (!id) return null
    return { adapter: 'napcat', session: { adapter: 'napcat', kind: 'user', id }, messageId, text, mentioned: false }
  }
  if (messageType === 'group') {
    if (!selfId) return null
    const id = body.group_id === undefined || body.group_id === null ? '' : String(body.group_id)
    if (!id) return null
    const mentioned = ats.includes(selfId) || ats.includes('all')
    if (!mentioned) return null
    return { adapter: 'napcat', session: { adapter: 'napcat', kind: 'group', id }, messageId, text, mentioned: true }
  }
  return null
}
