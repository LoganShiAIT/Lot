// 应用标志：圆角方框里偏下坐一块实心圆角方块。不用字母 L、风车或星星。
import { deflateSync } from 'node:zlib'

export const MARK_COLOR: readonly [number, number, number] = [0xf4, 0xf4, 0xf1]

function crc32(buf: Buffer): number {
  let c = ~0
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return ~c >>> 0
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

function roundRectSdf(x: number, y: number, left: number, top: number, width: number, height: number, radius: number): number {
  const cx = left + width / 2
  const cy = top + height / 2
  const r = Math.min(radius, width / 2, height / 2)
  const dx = Math.abs(x - cx) - (width / 2 - r)
  const dy = Math.abs(y - cy) - (height / 2 - r)
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r
}

/** 每像素 0–255 的覆盖。外框是描边，内块坐在下半。 */
export function markAlpha(size: number): Uint8Array {
  const alpha = new Uint8Array(size * size)
  const outer = { x: size * 0.08, y: size * 0.08, w: size * 0.84, h: size * 0.84, r: size * 0.22 }
  const stroke = Math.max(1, size * 0.075)
  const inner = { x: size * 0.28, y: size * 0.54, w: size * 0.44, h: size * 0.3, r: size * 0.1 }
  const samples = 2
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let covered = 0
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const px = x + (sx + 0.5) / samples
          const py = y + (sy + 0.5) / samples
          const frame = roundRectSdf(px, py, outer.x, outer.y, outer.w, outer.h, outer.r)
          const block = roundRectSdf(px, py, inner.x, inner.y, inner.w, inner.h, inner.r)
          if ((frame <= 0 && frame >= -stroke) || block <= 0) covered += 1
        }
      }
      alpha[y * size + x] = Math.round((covered / (samples * samples)) * 255)
    }
  }
  return alpha
}

export function markIconPng(size = 16): Buffer {
  const alpha = markAlpha(size)
  const raw = Buffer.alloc(size * (1 + size * 4))
  for (let y = 0; y < size; y++) {
    const row = y * (1 + size * 4)
    raw[row] = 0
    for (let x = 0; x < size; x++) {
      const o = row + 1 + x * 4
      const a = alpha[y * size + x]
      raw[o] = MARK_COLOR[0]
      raw[o + 1] = MARK_COLOR[1]
      raw[o + 2] = MARK_COLOR[2]
      raw[o + 3] = a
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

export function trayIconPng(): Buffer {
  return markIconPng(16)
}
