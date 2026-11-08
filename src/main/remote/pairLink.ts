// 配对链接只在本机拼出来。解析结果是一组字段，不会据此发起访问。
import { canonicalIPv4, isPairableIPv4 } from '../platform'
import { normalizeFingerprint } from './tlsMaterial'

export interface PairPayload {
  host: string
  port: number
  fingerprint: string
  code: string
}

const MAX_LINK = 512
const FIELDS = ['v', 'host', 'port', 'fp', 'code'] as const

export function explainPhoneTarget(input: {
  allowLan: boolean
  lanIp: string | null
  certificateIps: string[]
  expired: boolean
}): { host: string | null; message: string } {
  if (!input.allowLan) {
    return {
      host: null,
      message: '还没有打开局域网。二维码不会写出 127.0.0.1，那个地址在手机上是手机自己。'
    }
  }
  const lan = input.lanIp ? canonicalIPv4(input.lanIp) : null
  if (!lan || !isPairableIPv4(lan)) {
    return {
      host: null,
      message: '没有找到可以给手机填写的局域网 IPv4。请确认电脑连着 Wi-Fi。虚拟网卡上的地址不会拿来做二维码。'
    }
  }
  if (input.expired) {
    return {
      host: null,
      message: '证书已过期。手机会拒绝这张证书。请更换证书，然后重新核对指纹并配对。已配对的手机会保持拒绝，直到你确认新指纹。'
    }
  }
  if (!input.certificateIps.includes(lan)) {
    return {
      host: null,
      message: `现在的局域网地址 ${lan} 不在这张证书里。系统按主机名检查会拒绝，这里不会改成信任所有证书。请更换证书。新证书会写上这个地址，旧手机需要重新核对指纹。`
    }
  }
  return {
    host: lan,
    message: `手机应连接 ${lan}。二维码和链接里只有这个地址、端口、证书指纹和一次性配对码，没有设备令牌，也没有模型密钥。手机扫到以后还要再点确认，才会发出配对。`
  }
}

export function buildPairLink(input: { host: string; port: number; fingerprint: string; code: string }): string | null {
  const host = canonicalIPv4(input.host)
  const fingerprint = normalizeFingerprint(input.fingerprint)
  if (!host || !isPairableIPv4(host) || !fingerprint) return null
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) return null
  if (!/^\d{8}$/.test(input.code)) return null
  return `lot://pair?v=1&host=${host}&port=${input.port}&fp=${fingerprint}&code=${input.code}`
}

export function parsePairLink(raw: string): { ok: true; payload: PairPayload } | { ok: false; message: string } {
  const text = raw.trim()
  if (!text || text.length > MAX_LINK) return { ok: false, message: '链接无法识别。请用电脑上刚生成的配对链接。' }
  const lower = text.toLowerCase()
  if (lower.includes('http://') || lower.includes('https://') || lower.includes('javascript:') || text.includes('@') || text.includes('\\')) {
    return { ok: false, message: '这个链接不是 Lot 的配对链接。明文地址和普通网址都不会打开。' }
  }
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return { ok: false, message: '链接无法识别。请用电脑上刚生成的配对链接。' }
  }
  if (url.protocol !== 'lot:' || url.hostname !== 'pair' || url.username || url.password || url.hash) {
    return { ok: false, message: '这个链接不是 Lot 的配对链接。' }
  }
  if (url.pathname !== '' && url.pathname !== '/') {
    return { ok: false, message: '这个链接不是 Lot 的配对链接。' }
  }
  const keys = [...url.searchParams.keys()]
  if (keys.length !== FIELDS.length || new Set(keys).size !== keys.length || FIELDS.some((key) => !keys.includes(key))) {
    return { ok: false, message: '链接里的字段不对。请重新从电脑上生成，不要自行加参数。' }
  }
  if (url.searchParams.get('v') !== '1') return { ok: false, message: '这是旧格式的配对链接。请在电脑上重新生成。' }
  const host = canonicalIPv4(url.searchParams.get('host') ?? '')
  if (!host || !isPairableIPv4(host)) {
    return { ok: false, message: '链接里的地址不能用。需要电脑上的局域网 IPv4，不能是网址、127.0.0.1 或带前导零的写法。' }
  }
  const portText = url.searchParams.get('port') ?? ''
  if (!/^[1-9]\d{0,4}$/.test(portText)) return { ok: false, message: '链接里的端口无法识别。' }
  const port = Number(portText)
  if (port < 1 || port > 65535) return { ok: false, message: '链接里的端口无法识别。' }
  const fingerprint = normalizeFingerprint(url.searchParams.get('fp') ?? '')
  if (!fingerprint) return { ok: false, message: '链接里的证书指纹不是 64 位。请重新生成，不要改其中一段。' }
  const code = url.searchParams.get('code') ?? ''
  if (!/^\d{8}$/.test(code)) return { ok: false, message: '链接里的配对码不是 8 位数字。过期以后要在电脑上重新生成。' }
  return { ok: true, payload: { host, port, fingerprint, code } }
}
