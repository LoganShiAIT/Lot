import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { request as httpsRequest } from 'node:https'
import { checkServerIdentity, connect, type PeerCertificate } from 'node:tls'
import { loadOrCreateIdentity, rotateIdentity } from './tlsMaterial'

const LAN = '192.0.2.20'
const OTHER = '192.0.2.21'

function dir(): string {
  return mkdtempSync(join(tmpdir(), 'lot-tls-'))
}

function handshake(host: string, port: number, ca?: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest({
      host,
      port,
      path: '/',
      method: 'GET',
      ca,
      rejectUnauthorized: true,
      lookup: (_hostname, options, callback) => {
        if (options.all) callback(null, [{ address: '127.0.0.1', family: 4 }])
        else callback(null, '127.0.0.1', 4)
      }
    }, (res) => {
      res.resume()
      resolve(res.statusCode ?? 0)
    })
    req.on('error', reject)
    req.end()
  })
}

function presented(port: number, ca: string): Promise<PeerCertificate> {
  return new Promise((resolve, reject) => {
    const socket = connect({
      host: '127.0.0.1',
      port,
      ca,
      rejectUnauthorized: true
    }, () => {
      const peer = socket.getPeerCertificate()
      socket.end()
      resolve(peer)
    })
    socket.on('error', reject)
  })
}

async function listen(identity: { keyPem: string; certPem: string }): Promise<{ port: number; close: () => Promise<void> }> {
  const server = createServer({ key: identity.keyPem, cert: identity.certPem }, (_req, res) => {
    res.writeHead(204)
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = address && typeof address === 'object' ? address.port : 0
  return { port, close: () => new Promise((resolve) => server.close(() => resolve())) }
}

test('证书身份和主机名政策是两件事：非回环地址写进 SAN 才能通过系统检查', async () => {
  const identity = await loadOrCreateIdentity(dir(), { sanIps: [LAN] })
  assert.equal(identity.ipAddresses.includes(LAN), true)
  assert.equal(identity.dnsNames.includes('lot.local'), true)
  const running = await listen(identity)
  try {
    assert.equal(await handshake('127.0.0.1', running.port, identity.certPem), 204)
    assert.equal(await handshake('lot.local', running.port, identity.certPem), 204)
    await assert.rejects(handshake('not-this-host.lot.test', running.port, identity.certPem), /ALTNAME|hostname|altname/i)
    await assert.rejects(handshake('127.0.0.1', running.port), /UNABLE_TO_VERIFY|self-signed|SELF_SIGNED|unable to verify/i)
    const peer = await presented(running.port, identity.certPem)
    assert.equal(checkServerIdentity(LAN, peer), undefined)
    assert.equal(checkServerIdentity('127.0.0.1', peer), undefined)
    assert.ok(checkServerIdentity(OTHER, peer))
  } finally {
    await running.close()
  }
})

test('过期证书会被系统拒绝，损坏的文件会换新身份而不是照单接受', async () => {
  const expiredDir = dir()
  const expired = await loadOrCreateIdentity(expiredDir, {
    sanIps: [LAN],
    notBefore: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000),
    notAfter: new Date(Date.now() - 24 * 60 * 60 * 1000)
  })
  assert.ok(expired.validTo.getTime() < Date.now())
  const running = await listen(expired)
  try {
    await assert.rejects(handshake('127.0.0.1', running.port, expired.certPem), /expired|CERT_HAS_EXPIRED/i)
  } finally {
    await running.close()
  }
  const again = await loadOrCreateIdentity(expiredDir)
  assert.equal(again.fingerprint, expired.fingerprint)
  assert.equal(again.replacedCorrupt, false)

  const broken = dir()
  const first = await loadOrCreateIdentity(broken, { sanIps: [LAN] })
  writeFileSync(join(broken, 'lot-tls.crt'), 'not a certificate')
  const recovered = await loadOrCreateIdentity(broken, { sanIps: [LAN] })
  assert.equal(recovered.replacedCorrupt, true)
  assert.notEqual(recovered.fingerprint, first.fingerprint)
  assert.equal(recovered.ipAddresses.includes(LAN), true)

  const half = dir()
  writeFileSync(join(half, 'lot-tls.key'), 'only-key')
  const replaced = await loadOrCreateIdentity(half)
  assert.equal(replaced.replacedCorrupt, true)
  assert.equal(replaced.ipAddresses.includes('127.0.0.1'), true)
})

test('更换证书会换指纹；清不掉旧文件时不会假装已经换过', async () => {
  const folder = dir()
  const first = await loadOrCreateIdentity(folder, { sanIps: [LAN] })
  const next = await rotateIdentity(folder, { sanIps: [OTHER] })
  assert.notEqual(next.fingerprint, first.fingerprint)
  assert.equal(next.ipAddresses.includes(OTHER), true)
  assert.equal(next.ipAddresses.includes(LAN), false)
  const kept = await loadOrCreateIdentity(folder)
  assert.equal(kept.fingerprint, next.fingerprint)
  assert.equal(kept.replacedCorrupt, false)
  const running = await listen(next)
  try {
    await assert.rejects(handshake('127.0.0.1', running.port, first.certPem))
    assert.equal(await handshake('127.0.0.1', running.port, next.certPem), 204)
    const peer = await presented(running.port, next.certPem)
    assert.equal(checkServerIdentity(OTHER, peer), undefined)
    assert.ok(checkServerIdentity(LAN, peer))
  } finally {
    await running.close()
  }

  const blocked = dir()
  mkdirSync(join(blocked, 'lot-tls.crt'))
  await assert.rejects(rotateIdentity(blocked, { sanIps: [LAN] }))
})
