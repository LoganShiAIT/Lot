/** 只接受回环上的 NapCat。不是回环地址则不连接。 */
export function acceptNapcatUrl(input: string): string | null {
  let url: URL
  try {
    url = new URL(input.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:' && url.protocol !== 'http:' && url.protocol !== 'https:') return null
  const host = url.hostname.toLowerCase()
  if (host !== '127.0.0.1' && host !== 'localhost') return null
  return url.toString()
}

export function connectIfNapcatUrl(input: string, connect: (url: string) => void): boolean {
  const url = acceptNapcatUrl(input)
  if (!url) return false
  connect(url)
  return true
}
