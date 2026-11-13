import type { InboundEvent, QqAdapter, QqBinding, QqSession } from './types'

export function sameSession(a: QqSession, b: QqSession): boolean {
  return a.adapter === b.adapter && a.kind === b.kind && a.id === b.id
}

export function qqClientKey(adapter: QqAdapter, messageId: string): string {
  return `qq:${adapter}:${messageId}`
}

/** 私聊看用户，群要已经确认 @ 并且群在这份适配器的名单上。名单为空则全部拒绝。 */
export function isAllowed(event: InboundEvent, allow: QqSession[]): boolean {
  if (allow.length === 0) return false
  if (event.session.kind === 'group' && !event.mentioned) return false
  return allow.some((item) => sameSession(item, event.session))
}

/** 拒绝时不调用对话入口。 */
export function gateInbound(event: InboundEvent, allow: QqSession[], chat: (event: InboundEvent) => void): boolean {
  if (!isAllowed(event, allow)) return false
  chat(event)
  return true
}

/** 没有单独保存的绑定就用 default。 */
export function resolveLotId(session: QqSession, bindings: QqBinding[]): string {
  return bindings.find((item) => sameSession(item, session))?.lotId ?? 'default'
}

/** 保存前 Lot 必须已存在；不存在则原绑定不动。 */
export function applyBinding(bindings: QqBinding[], session: QqSession, lotId: string, exists: (id: string) => boolean): QqBinding[] {
  if (!exists(lotId)) return bindings
  return [...bindings.filter((item) => !sameSession(item, session)), { ...session, lotId }]
}

export function sanitizeBindings(next: QqBinding[], prev: QqBinding[], exists: (lotId: string) => boolean): QqBinding[] {
  return next.flatMap((binding) => {
    if (exists(binding.lotId)) return [binding]
    const kept = prev.find((item) => sameSession(item, binding))
    return kept ? [kept] : []
  })
}
