// 本机控制用的证书。密钥由 Node 的 WebCrypto 生成，证书由 selfsigned 按标准 X.509 签出，
// 连接走 Node 的 TLS。指纹是证书 DER 的 SHA-256，对应苹果 TN2232 里“对照同一张证书数据”。
// 它不代替主机名策略：手机要连的 IP 必须写在使用者可选名称里。
import { createHash, createPrivateKey, timingSafeEqual, X509Certificate } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import selfsigned from 'selfsigned'
import { canonicalIPv4 } from '../platform'

export interface TlsIdentity {
  certPem: string
  keyPem: string
  fingerprint: string
  dnsNames: string[]
  ipAddresses: string[]
  validFrom: Date
  validTo: Date
  /** 原来的文件损坏或不成对，已经删掉并另生成一张。旧指纹不再有效。 */
  replacedCorrupt: boolean
}

export interface IdentityOptions {
  sanIps?: string[]
  notBefore?: Date
  notAfter?: Date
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
  const hex = input.trim().toLowerCase().replace(/[\s:-]/g, '')
  return /^[0-9a-f]{64}$/.test(hex) ? hex : null
}

export function fingerprintsEqual(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  if (a.length !== b.length || a.length === 0) return false
  return timingSafeEqual(a, b)
}

export function parseSubjectAltNames(subjectAltName: string): { dnsNames: string[]; ipAddresses: string[] } {
  const dnsNames: string[] = []
  const ipAddresses: string[] = []
  for (const part of subjectAltName.split(',')) {
    const text = part.trim()
    if (text.startsWith('DNS:')) dnsNames.push(text.slice(4).trim().toLowerCase())
    if (text.startsWith('IP Address:')) {
      const ip = canonicalIPv4(text.slice('IP Address:'.length))
      if (ip) ipAddresses.push(ip)
    }
  }
  return { dnsNames, ipAddresses }
}

export async function loadOrCreateIdentity(dir: string, options: IdentityOptions = {}): Promise<TlsIdentity> {
  const certPath = join(dir, CERT)
  const keyPath = join(dir, KEY)
  const certThere = existsSync(certPath)
  const keyThere = existsSync(keyPath)
  if (certThere && keyThere) {
    try {
      return identityFrom(readFileSync(certPath, 'utf8'), readFileSync(keyPath, 'utf8'), false)
    } catch {
      removeMaterial(dir)
      return createIdentity(dir, options, true)
    }
  }
  if (certThere || keyThere) {
    removeMaterial(dir)
    return createIdentity(dir, options, true)
  }
  return createIdentity(dir, options, false)
}

export async function rotateIdentity(dir: string, options: IdentityOptions = {}): Promise<TlsIdentity> {
  removeMaterial(dir)
  return createIdentity(dir, options, false)
}

function removeMaterial(dir: string): void {
  rmSync(join(dir, CERT), { force: true })
  rmSync(join(dir, KEY), { force: true })
}

async function createIdentity(dir: string, options: IdentityOptions, replacedCorrupt: boolean): Promise<TlsIdentity> {
  const notBefore = options.notBefore ?? new Date(Date.now() - 5 * 60 * 1000)
  const notAfter = options.notAfter ?? new Date(notBefore.getTime() + 1000 * 60 * 60 * 24 * 825)
  const ips = ['127.0.0.1']
  for (const raw of options.sanIps ?? []) {
    const ip = canonicalIPv4(raw)
    if (ip && !ips.includes(ip)) ips.push(ip)
  }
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
          { type: 2 as const, value: 'lot.local' },
          ...ips.map((ip) => ({ type: 7 as const, ip }))
        ]
      }
    ]
  })
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, CERT), generated.cert, { encoding: 'utf8', mode: 0o600 })
  writeFileSync(join(dir, KEY), generated.private, { encoding: 'utf8', mode: 0o600 })
  return identityFrom(generated.cert, generated.private, replacedCorrupt)
}

function identityFrom(certPem: string, keyPem: string, replacedCorrupt: boolean): TlsIdentity {
  const cert = new X509Certificate(certPem)
  if (!cert.checkPrivateKey(createPrivateKey(keyPem))) throw new Error('证书和私钥不匹配')
  const names = parseSubjectAltNames(cert.subjectAltName ?? '')
  return {
    certPem,
    keyPem,
    fingerprint: createHash('sha256').update(cert.raw).digest('hex'),
    dnsNames: names.dnsNames,
    ipAddresses: names.ipAddresses,
    validFrom: new Date(cert.validFrom),
    validTo: new Date(cert.validTo),
    replacedCorrupt
  }
}
