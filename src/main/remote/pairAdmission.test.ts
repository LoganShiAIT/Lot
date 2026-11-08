import assert from 'node:assert/strict'
import { test } from 'node:test'
import { admitPairLink, credentialAfterSystemTrust, maySendPairing, PAIR_CONFIRM_TTL_MS, stagedAtAfterAdmit } from './pairAdmission'

const FP = 'ab'.repeat(32)
const OTHER = 'cd'.repeat(32)
const CODE = '12345678'
const link = `lot://pair?v=1&host=192.168.1.20&port=47321&fp=${FP}&code=${CODE}`

test('配对链接只进入确认，重复打开不重置计时，用过的码和替换都不会静默发送', () => {
  const first = admitPairLink(link, { hasTrustedDevice: false, trustedFingerprint: null, pending: null, usedCodes: [] })
  assert.equal(first.kind, 'show')
  if (first.kind !== 'show') return
  assert.equal(first.replacesTrusted, false)
  const staged = stagedAtAfterAdmit(null, first, 1_000)
  const again = admitPairLink(link, { hasTrustedDevice: false, trustedFingerprint: null, pending: first.payload, usedCodes: [] })
  assert.equal(again.kind, 'alreadyPending')
  assert.equal(stagedAtAfterAdmit(staged, again, 1_000 + PAIR_CONFIRM_TTL_MS), staged)
  assert.equal(maySendPairing({
    modeIsDemo: false,
    replacesTrusted: false,
    confirmedReplacement: false,
    stagedAt: staged ?? 0,
    now: (staged ?? 0) + PAIR_CONFIRM_TTL_MS,
    code: CODE,
    usedCodes: []
  }).send, false)

  const trusted = admitPairLink(link.replace(FP, OTHER), {
    hasTrustedDevice: true,
    trustedFingerprint: FP,
    pending: null,
    usedCodes: []
  })
  assert.equal(trusted.kind, 'show')
  if (trusted.kind === 'show') {
    assert.equal(trusted.replacesTrusted, true)
    assert.equal(maySendPairing({
      modeIsDemo: false,
      replacesTrusted: true,
      confirmedReplacement: false,
      stagedAt: 0,
      now: 1,
      code: trusted.payload.code,
      usedCodes: []
    }).send, false)
    assert.equal(maySendPairing({
      modeIsDemo: false,
      replacesTrusted: true,
      confirmedReplacement: true,
      stagedAt: 0,
      now: 1,
      code: trusted.payload.code,
      usedCodes: []
    }).send, true)
  }
  const sameCert = admitPairLink(link, { hasTrustedDevice: true, trustedFingerprint: FP, pending: null, usedCodes: [] })
  assert.equal(sameCert.kind, 'show')
  if (sameCert.kind === 'show') {
    assert.equal(sameCert.replacesTrusted, true)
    assert.equal(maySendPairing({
      modeIsDemo: false,
      replacesTrusted: true,
      confirmedReplacement: false,
      stagedAt: 0,
      now: 1,
      code: CODE,
      usedCodes: []
    }).send, false)
  }
  assert.equal(admitPairLink(link, { hasTrustedDevice: true, trustedFingerprint: FP, pending: null, usedCodes: [CODE] }).kind, 'reject')
  assert.equal(maySendPairing({
    modeIsDemo: true,
    replacesTrusted: false,
    confirmedReplacement: true,
    stagedAt: 0,
    now: 1,
    code: CODE,
    usedCodes: []
  }).send, false)
  assert.equal(credentialAfterSystemTrust(true, false), 'cancel')
  assert.equal(credentialAfterSystemTrust(false, true), 'cancel')
  assert.equal(credentialAfterSystemTrust(true, true), 'use')
})
