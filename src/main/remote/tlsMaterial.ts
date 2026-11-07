// 本机控制用的证书。密钥由 Node 的 WebCrypto 生成，证书由 selfsigned 按标准 X.509 签出，
// 连接本身走 Node 的 TLS。指纹是证书 DER 的 SHA-256，给手机对照，不从网络下发。
import { createHash, timingSafeEqual, X509Certificate } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import selfsigned from 'selfsigned'

export interface TlsIdentity {
  certPem: string
  keyPem: string
  fingerprint: string
}

const CERT = 'lot-tls.crt'
const KEY = 'lot-tls.key'

export function fingerprintOfPem(certPem: string): string {
  const cert = new X509Certificate(certPem)
  return createHash('sha256').update(cert.raw).digest('hex')
}

export function formatFingerprint(hex: string): string {
  return hex.toUpperCase().replace(/(..)/g, '$1:').replace(/:$/, '')
}

/** 去掉空格和冒号。不是 64 位十六进制就拒绝，避免把空输入当成“先连上再记”。 */
export function normalizeFingerprint(input: string): string | null {
  const hex = input.trim().toLowerCase().replace(/[\s:]/g, '')
  return /^[0-9a-f]{64}$/.test(hex) ? hex : null
}

export function fingerprintsEqual(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

export async function loadOrCreateIdentity(dir: string): Promise<TlsIdentity> {
  const certPath = join(dir, CERT)
  const keyPath = join(dir, KEY)
  if (existsSync(certPath) && existsSync(keyPath)) {
    return identityFrom(readFileSync(certPath, 'utf8'), readFileSync(keyPath, 'utf8'))
  }
  return createIdentity(dir)
}

export async function rotateIdentity(dir: string): Promise<TlsIdentity> {
  rmSync(join(dir, CERT), { force: true })
  rmSync(join(dir, KEY), { force: true })
  return createIdentity(dir)
}

async function createIdentity(dir: string): Promise<TlsIdentity> {
  const notBefore = new Date()
  const notAfter = new Date(notBefore.getTime() + 1000 * 60 * 60 * 24 * 825)
  const generated = await selfsigned.generate([{ name: 'commonName', value: 'lot.local' }], {
    keyType: 'ec',
    curve: 'P-256',
    algorithm: 'sha256',
    notBeforeDate: notBefore,
    notAfterDate: notAfter,
    extensions: [
      { name: 'basicConstraints', cA: false, critical: true },
      { name: 'keyUsage', digitalSignature: true, critical: true },
      { name: 'extKeyUsage', serverAuth: true },
      {
        name: 'subjectAltName',
        altNames: [
          { type: 2, value: 'lot.local' },
          { type: 7, ip: '127.0.0.1' }
        ]
      }
    ]
  })
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, CERT), generated.cert, { encoding: 'utf8', mode: 0o600 })
  writeFileSync(join(dir, KEY), generated.private, { encoding: 'utf8', mode: 0o600 })
  return identityFrom(generated.cert, generated.private)
}

function identityFrom(certPem: string, keyPem: string): TlsIdentity {
  return { certPem, keyPem, fingerprint: fingerprintOfPem(certPem) }
}
