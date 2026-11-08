import assert from 'node:assert/strict'
import { test } from 'node:test'
import QRCode from 'qrcode'
import { buildPairLink, explainPhoneTarget, parsePairLink } from './pairLink'

const FP = 'ab'.repeat(32)
const CODE = '12345678'

test('配对链接只携带地址、端口、指纹和一次性配对码', () => {
  const link = buildPairLink({ host: '192.168.1.20', port: 47321, fingerprint: FP, code: CODE })
  assert.equal(link, `lot://pair?v=1&host=192.168.1.20&port=47321&fp=${FP}&code=${CODE}`)
  assert.equal(link?.includes('token'), false)
  assert.equal(link?.includes('apiKey'), false)
  assert.equal(link?.includes('sk-'), false)
  const parsed = parsePairLink(link ?? '')
  assert.equal(parsed.ok, true)
  if (parsed.ok) {
    assert.deepEqual(parsed.payload, { host: '192.168.1.20', port: 47321, fingerprint: FP, code: CODE })
    assert.equal('token' in parsed.payload, false)
  }
})

test('没有局域网地址、地址不在证书里、或证书过期时不给手机可用目标', () => {
  assert.equal(explainPhoneTarget({ allowLan: false, lanIp: '192.168.1.20', certificateIps: ['192.168.1.20'], expired: false }).host, null)
  assert.match(explainPhoneTarget({ allowLan: false, lanIp: '192.168.1.20', certificateIps: [], expired: false }).message, /127\.0\.0\.1/)
  assert.equal(explainPhoneTarget({ allowLan: true, lanIp: null, certificateIps: [], expired: false }).host, null)
  assert.equal(explainPhoneTarget({ allowLan: true, lanIp: '127.0.0.1', certificateIps: ['127.0.0.1'], expired: false }).host, null)
  const missing = explainPhoneTarget({ allowLan: true, lanIp: '192.168.1.20', certificateIps: ['127.0.0.1'], expired: false })
  assert.equal(missing.host, null)
  assert.match(missing.message, /不在这张证书里/)
  const expired = explainPhoneTarget({ allowLan: true, lanIp: '192.168.1.20', certificateIps: ['192.168.1.20', '127.0.0.1'], expired: true })
  assert.equal(expired.host, null)
  assert.match(expired.message, /过期/)
  const ready = explainPhoneTarget({ allowLan: true, lanIp: '192.168.1.20', certificateIps: ['127.0.0.1', '192.168.1.20'], expired: false })
  assert.equal(ready.host, '192.168.1.20')
})

test('明文、畸形、错指纹和多出来的字段都不会变成连接参数', () => {
  const good = buildPairLink({ host: '10.1.2.3', port: 47321, fingerprint: `AA:${FP.slice(0, 4)}`, code: CODE })
  assert.equal(good, null)
  assert.equal(buildPairLink({ host: '127.0.0.1', port: 47321, fingerprint: FP, code: CODE }), null)
  assert.equal(buildPairLink({ host: '192.168.1.20', port: 47321, fingerprint: FP, code: '1234' }), null)
  assert.equal(buildPairLink({ host: 'evil.example', port: 47321, fingerprint: FP, code: CODE }), null)
  assert.equal(parsePairLink('http://192.168.1.20:47321').ok, false)
  assert.equal(parsePairLink('https://192.168.1.20/pair').ok, false)
  assert.equal(parsePairLink('javascript:alert(1)').ok, false)
  const extra = `lot://pair?v=1&host=192.168.1.20&port=47321&fp=${FP}&code=${CODE}&token=secret`
  const rejected = parsePairLink(extra)
  assert.equal(rejected.ok, false)
  if (!rejected.ok) assert.equal(rejected.message.includes('secret'), false)
  assert.equal(parsePairLink(`lot://pair?v=1&host=evil.example&port=47321&fp=${FP}&code=${CODE}`).ok, false)
  assert.equal(parsePairLink(`lot://pair?v=1&host=127.0.0.1&port=47321&fp=${FP}&code=${CODE}`).ok, false)
  assert.equal(parsePairLink(`lot://pair?v=1&host=192.168.001.020&port=47321&fp=${FP}&code=${CODE}`).ok, false)
  assert.equal(parsePairLink(`lot://pair?v=1&host=192.168.1.20&port=047321&fp=${FP}&code=${CODE}`).ok, false)
  assert.equal(parsePairLink(`lot://pair?v=1&host=192.168.1.20&port=47321&fp=${'ab'.repeat(31)}&code=${CODE}`).ok, false)
  assert.equal(parsePairLink(`lot://pair?v=1&host=192.168.1.20&port=47321&fp=${FP}&code=1234567`).ok, false)
  assert.equal(parsePairLink('lot://user:pass@pair?v=1').ok, false)
  assert.equal(parsePairLink(`lot://pair/fetch?v=1&host=192.168.1.20&port=47321&fp=${FP}&code=${CODE}`).ok, false)
  assert.equal(parsePairLink('x'.repeat(600)).ok, false)
})

test('本机生成二维码时不把配对链接写进日志', async () => {
  const link = buildPairLink({ host: '192.168.1.20', port: 47321, fingerprint: FP, code: CODE })
  assert.ok(link)
  const logs: string[] = []
  const original = console.log
  console.log = (...args: unknown[]) => { logs.push(args.map(String).join(' ')) }
  try {
    const image = await QRCode.toDataURL(link, { errorCorrectionLevel: 'M', margin: 1, width: 120 })
    assert.match(image, /^data:image\/png;base64,/)
    assert.equal(logs.join('\n').includes(link), false)
    assert.equal(logs.join('\n').includes(CODE), false)
  } finally {
    console.log = original
  }
})
