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

export function lanIPv4(list: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): string | null {
  for (const entries of Object.values(list)) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) return entry.address
    }
  }
  return null
}

/** 配对说明里给手机看的地址。回环模式不能从另一台设备访问。 */
export function pairHostForDisplay(allowLan: boolean): string {
  if (!allowLan) return '127.0.0.1'
  return lanIPv4() ?? '（未发现局域网 IPv4）'
}
