import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { LotStore, mergeSettings, type Settings } from './store'

function tempStore(): LotStore {
  return new LotStore(mkdtempSync(join(tmpdir(), 'lot-store-')))
}

test('旧数据缺少 memos 与 devices 时仍能打开，并补上默认远程开关', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lot-legacy-'))
  writeFileSync(
    join(dir, 'lot-data.json'),
    JSON.stringify({ messages: [], settings: { model: { baseUrl: 'https://example.test/v1', model: 'm', apiKey: 'sk-legacy' } } })
  )
  const store = new LotStore(dir)
  assert.deepEqual(store.listMemos(), [])
  assert.deepEqual(store.listDeviceSummaries(), [])
  assert.equal(store.getSettings().model?.apiKey, 'sk-legacy')
  assert.equal(store.getSettings().remote?.enabled, false)
  assert.equal(store.getSettings().remote?.allowLan, false)
})

test('读取设置返回副本，掩码不会写回密钥', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lot-store-'))
  const store = new LotStore(dir)
  store.saveSettings({ model: { baseUrl: 'https://example.test/v1', model: 'm', apiKey: 'sk-real' } })
  store.addMessage('default', 'user', '触发一次落盘')
  const view = store.getSettings()
  if (view.model) view.model.apiKey = '********'
  assert.equal(store.getSettings().model?.apiKey, 'sk-real')
  const raw = readFileSync(join(dir, 'lot-data.json'), 'utf8')
  assert.equal(raw.includes('********'), false)
  assert.equal(raw.includes('sk-real'), true)
})

test('只保存模型时保留远程开关，掩码密钥沿用旧值', () => {
  const prev: Settings = {
    model: { baseUrl: 'https://example.test/v1', model: 'm', apiKey: 'sk-real' },
    remote: { enabled: true, allowLan: false, port: 47321, allowPhoneChat: true, allowPhoneDelegate: false }
  }
  const next = mergeSettings(prev, { model: { baseUrl: 'https://example.test/v1', model: 'm2', apiKey: '********' } })
  assert.equal(next.model?.apiKey, 'sk-real')
  assert.equal(next.model?.model, 'm2')
  assert.equal(next.remote?.enabled, true)
  assert.equal(next.remote?.allowPhoneChat, true)
})

test('未允许手机发消息时，不能单独打开手机执行', () => {
  const next = mergeSettings(
    { model: null },
    { remote: { enabled: true, allowLan: true, port: 80, allowPhoneChat: false, allowPhoneDelegate: true } }
  )
  assert.equal(next.remote?.allowPhoneDelegate, false)
  assert.equal(next.remote?.port, 47321)
})

test('备忘完成可以撤销，设备摘要不含令牌哈希', () => {
  const store = tempStore()
  const memo = store.addMemo('买牛奶', { source: 'manual' })
  assert.equal(store.completeMemo(memo.id)?.status, 'done')
  const again = store.reopenMemo(memo.id)
  assert.equal(again?.status, 'active')
  assert.equal(again?.reminded, false)
  const device = store.addDevice('我的手机', 'deadbeef')
  const summary = JSON.stringify(store.listDeviceSummaries())
  assert.equal(summary.includes('deadbeef'), false)
  assert.equal(summary.includes(device.id), true)
  assert.equal(store.revokeDevice(device.id), true)
  assert.equal(store.findDeviceByHash('deadbeef'), null)
})
