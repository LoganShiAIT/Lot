// 与 ios/LotLogic/Sources/LotLogic/PairAdmission.swift 同一组规则。
// 解析结果不会发起访问。过期和重放在确认发送前再拦一次。
import { parsePairLink, type PairPayload } from './pairLink'

export const PAIR_CONFIRM_TTL_MS = 5 * 60 * 1000

export type PairAdmission =
  | { kind: 'show'; payload: PairPayload; replacesTrusted: boolean }
  | { kind: 'alreadyPending' }
  | { kind: 'reject'; message: string }

export type PairSend = { send: true } | { send: false; message: string }

export function admitPairLink(
  raw: string,
  state: {
    hasTrustedDevice: boolean
    trustedFingerprint: string | null
    pending: PairPayload | null
    usedCodes: readonly string[]
  }
): PairAdmission {
  const parsed = parsePairLink(raw)
  if (!parsed.ok) return { kind: 'reject', message: parsed.message }
  const payload = parsed.payload
  if (state.pending && samePayload(state.pending, payload)) return { kind: 'alreadyPending' }
  if (state.usedCodes.includes(payload.code)) {
    return { kind: 'reject', message: '这个配对码已经用过。请在电脑上重新生成，旧链接不会再发送。' }
  }
  // 已经信任一台电脑时，任何新链接都要走“替换当前配对”，不能用普通确认把旧设备换掉。
  void state.trustedFingerprint
  return { kind: 'show', payload, replacesTrusted: state.hasTrustedDevice }
}

export function stagedAtAfterAdmit(previous: number | null, admission: PairAdmission, now: number): number | null {
  if (admission.kind === 'alreadyPending') return previous
  if (admission.kind === 'show') return now
  return null
}

export function maySendPairing(input: {
  modeIsDemo: boolean
  replacesTrusted: boolean
  confirmedReplacement: boolean
  stagedAt: number
  now: number
  code: string
  usedCodes: readonly string[]
}): PairSend {
  if (input.modeIsDemo) return { send: false, message: '演示模式不会发送配对，也不会连接电脑。' }
  if (input.usedCodes.includes(input.code)) return { send: false, message: '这个配对码已经用过。请在电脑上重新生成。' }
  if (input.now - input.stagedAt >= PAIR_CONFIRM_TTL_MS) {
    return { send: false, message: '这个确认已经超过 5 分钟。请在电脑上重新生成配对码，这一步不会发送。' }
  }
  if (input.replacesTrusted && !input.confirmedReplacement) {
    return { send: false, message: '已经配对的手机不会被这个链接换掉。要换电脑，请点“替换当前配对”。' }
  }
  return { send: true }
}

function samePayload(left: PairPayload, right: PairPayload): boolean {
  return left.host === right.host && left.port === right.port && left.fingerprint === right.fingerprint && left.code === right.code
}

export function credentialAfterSystemTrust(pinMatches: boolean, systemEvaluationSucceeded: boolean): 'use' | 'cancel' {
  return pinMatches && systemEvaluationSucceeded ? 'use' : 'cancel'
}
