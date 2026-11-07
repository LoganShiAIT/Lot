import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function hashesEqual(storedHex: string, presentedHex: string): boolean {
  if (storedHex.length !== presentedHex.length) return false
  return timingSafeEqual(Buffer.from(storedHex), Buffer.from(presentedHex))
}

export function newDeviceToken(): string {
  return randomBytes(32).toString('base64url')
}

/** 8 位数字配对码，一次性，调用方负责过期。 */
export function newPairCode(): string {
  return String(randomInt(0, 100_000_000)).padStart(8, '0')
}
