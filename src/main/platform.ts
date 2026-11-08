import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'

/** 未明确允许局域网时只监听本机回环，手机连不上。 */
export function remoteBindHost(allowLan: boolean): string {
  return allowLan ? '0.0.0.0' : '127.0.0.1'
}

/** 关窗驻留对 Mac 与 Windows 都成立：最后一扇窗关闭不退出进程。 */
export function quitWhenLastWindowCloses(_platform: NodeJS.Platform = process.platform): boolean {
  return false
}

export function usesMacAppMenu(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'darwin'
}

const VIRTUAL_IFACE = /^(lo|docker|br-|veth|vmnet|vboxnet|utun|awdl|llw|tun|tap|wg|zt|tailscale|vethernet|loopback)/i
const VIRTUAL_HINT = /wsl|hyper-v|virtualbox|vmware|docker/i

function skipIface(name: string): boolean {
  return VIRTUAL_IFACE.test(name) || VIRTUAL_HINT.test(name)
}

/** 规范的 IPv4。带前导零的写法拒绝，避免和证书里的地址对不上。 */
export function canonicalIPv4(value: string): string | null {
  const parts = value.trim().split('.')
  if (parts.length !== 4) return null
  const numbers: string[] = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    if (part.length > 1 && part.startsWith('0')) return null
    const n = Number(part)
    if (!Number.isInteger(n) || n > 255) return null
    numbers.push(String(n))
  }
  return numbers.join('.')
}

/** 可以写进配对链接的地址：单播，且不是本机回环。组播和 0.0.0.0 不行。 */
export function isPairableIPv4(ip: string): boolean {
  const canonical = canonicalIPv4(ip)
  if (!canonical || canonical !== ip) return false
  const first = Number(canonical.split('.')[0])
  return first >= 1 && first <= 223 && first !== 127
}

function isPrivateLan(address: string): boolean {
  const parts = address.split('.').map((n) => Number(n))
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false
  if (parts[0] === 10) return true
  if (parts[0] === 192 && parts[1] === 168) return true
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true
  return false
}

/** 给手机看的 IPv4。跳过 docker / 虚拟网卡，优先普通局域网地址。 */
export function lanIPv4(list: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): string | null {
  const found: { address: string; privateLan: boolean }[] = []
  for (const [name, entries] of Object.entries(list)) {
    if (skipIface(name)) continue
    for (const entry of entries ?? []) {
      const family = String(entry.family)
      if (family !== 'IPv4' && family !== '4') continue
      if (entry.internal) continue
      found.push({ address: entry.address, privateLan: isPrivateLan(entry.address) })
    }
  }
  return found.find((item) => item.privateLan)?.address ?? found[0]?.address ?? null
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '0.0.0.0', '::1'])

export type PhoneAddress =
  | { ok: true; host: string; port: number }
  | { ok: false; message: string }

/**
 * 手机端地址栏规则。Swift 的 interpretPhoneAddress 与这里保持同一组例子，
 * 见 src/main/platform.test.ts。
 */
export function interpretPhoneAddress(rawHost: string, rawPort: string): PhoneAddress {
  let host = rawHost.trim()
  let portText = rawPort.trim()
  if (!host) return { ok: false, message: '填写电脑上显示的局域网地址，例如 192.168.1.20' }
  const lower = host.toLowerCase()
  if (lower.startsWith('http://')) {
    return { ok: false, message: '手机连接只走 TLS。请填电脑上的地址，不要加 http://。' }
  }
  if (lower.startsWith('https://')) host = host.slice('https://'.length)
  host = (host.split('/')[0] ?? '').trim()
  const colon = host.lastIndexOf(':')
  if (colon > 0 && /^\d{1,5}$/.test(host.slice(colon + 1)) && !host.includes(']')) {
    const embedded = host.slice(colon + 1)
    const bare = host.slice(0, colon)
    if (!portText || portText === embedded) {
      host = bare
      portText = embedded
    } else {
      return { ok: false, message: `地址里已经有端口 ${embedded}。地址栏只填 ${bare}，端口栏填 ${embedded}。` }
    }
  }
  const name = host.toLowerCase().replace(/^\[|\]$/g, '')
  if (!host || LOOPBACK_HOSTS.has(name) || name.startsWith('127.')) {
    return { ok: false, message: '127.0.0.1 是手机自己，不是你的电脑。请在电脑上打开「允许局域网」，再填写那里显示的地址。' }
  }
  if (/\s/.test(host)) return { ok: false, message: '地址无法识别。请填电脑上显示的局域网地址，例如 192.168.1.20' }
  const port = Number(portText || '47321')
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, message: '端口应是 1 到 65535。电脑上的默认端口是 47321' }
  }
  return { ok: true, host, port }
}

/** 配对说明里给手机看的地址。回环模式不能从另一台设备访问。 */
export function pairHostForDisplay(allowLan: boolean): string {
  if (!allowLan) return '127.0.0.1'
  return lanIPv4() ?? '（未发现局域网 IPv4）'
}
