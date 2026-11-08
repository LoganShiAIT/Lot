import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { LotStore, MemoConflict, mergeSettings, type Settings } from './store'

function tempStore(): LotStore {
  return new LotStore(mkdtempSync(join(tmpdir(), 'lot-store-')))
}

test('坏掉的记录和序号不会让下一次写入崩掉，删除备忘不删已经写下的对话', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lot-corrupt-'))
  writeFileSync(
    join(dir, 'lot-data.json'),
    JSON.stringify({
      memos: [null, { id: 'keep', content: '还在', status: 'active', source: 'manual', reminded: false, created_at: '2026-11-01T00:00:00.000Z', updated_at: '2026-11-01T00:00:00.000Z' }],
      messages: [null, { id: 3, conversation_id: 'default', role: 'user', content: '旧对话', kind: 'text', memo_id: 'keep', created_at: '2026-11-01T00:00:00.000Z' }],
      seq: { message: 'nope', event: -1 }
    })
  )
  const store = new LotStore(dir)
  assert.equal(store.listMemos().length, 1)
  assert.equal(store.addMemo('新的', { source: 'manual' }).content, '新的')
  const added = store.addMessage('default', 'user', '序号恢复后的消息')
  assert.equal(Number.isInteger(added.id), true)
  assert.ok(added.id > 0)
  assert.equal(store.deleteMemo('keep'), true)
  assert.equal(store.getMemo('keep'), null)
  assert.equal(store.linksForMemo('keep').messages[0]?.excerpt, '旧对话')
  assert.equal(store.listMemos().some((m) => m.id === 'keep'), false)
})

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

test('同一个 clientKey 不会重复创建备忘，关联只来自真实消息和任务', () => {
  const store = tempStore()
  const first = store.addMemo('买菜', { source: 'manual', clientKey: 'memo-key-001' })
  const again = store.addMemo('买菜的另一句', { source: 'manual', clientKey: 'memo-key-001' })
  assert.equal(again.id, first.id)
  assert.equal(store.listMemos().length, 1)
  assert.equal(again.content, '买菜')
  const other = store.addMemo('另一件', { source: 'manual' })
  const plain = store.addMemo('没有钥匙', { source: 'manual' })
  assert.notEqual(other.id, plain.id)
  assert.equal(store.listMemos().length, 3)
  store.addMessage('default', 'user', '帮我看看买菜', { memo_id: first.id })
  const task = store.createTask({
    conversation_id: 'default',
    kind: 'codex',
    title: '买菜',
    instruction: '帮我看看买菜',
    cwd: '/tmp',
    memo_id: first.id
  })
  const links = store.linksForMemo(first.id)
  assert.equal(links.messages.length, 1)
  assert.equal(links.tasks[0]?.id, task.id)
  assert.equal(store.getMemo(first.id)?.status, 'active')
  assert.deepEqual(store.linksForMemo('missing'), { messages: [], tasks: [] })
})

test('编辑备忘只改正文和日期，失败时原来的记录还在', () => {
  const store = tempStore()
  const memo = store.addMemo('买菜', { source: 'manual', due_at: '2026-11-08T01:00:00.000Z', clientKey: 'edit-key' })
  store.addMessage('default', 'user', '和买菜有关', { memo_id: memo.id })
  const saved = store.updateMemo(memo.id, { content: '买菜和水果', due_at: '2026-11-09T01:30:00.000Z' })
  assert.equal(saved?.content, '买菜和水果')
  assert.equal(saved?.status, 'active')
  assert.equal(saved?.client_key, 'edit-key')
  assert.equal(saved?.source, 'manual')
  assert.equal(store.linksForMemo(memo.id).messages.length, 1)
  assert.throws(() => store.updateMemo(memo.id, { content: '   ' }), /不能为空/)
  assert.throws(() => store.updateMemo(memo.id, { content: 'x'.repeat(4001) }), /4000/)
  assert.throws(() => store.updateMemo(memo.id, { due_at: '明天' }), /无法识别/)
  assert.equal(store.getMemo(memo.id)?.content, '买菜和水果')
  assert.equal(store.updateMemo(memo.id, { due_at: null })?.due_at, undefined)
  assert.equal(store.updateMemo('missing', { content: '不存在' }), null)
})

test('半截 JSON 和写入失败都不会盖掉原来的备忘', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lot-torn-'))
  const file = join(dir, 'lot-data.json')
  const torn = '{"memos":[{"id":"keep","content":"还在"'
  writeFileSync(file, torn)
  const blocked = new LotStore(dir)
  assert.match(blocked.readError() ?? '', /没有被覆盖/)
  assert.throws(() => blocked.addMemo('新的', { source: 'manual', clientKey: 'torn-key-01' }), /没有被覆盖/)
  assert.equal(blocked.listMemos().some((item) => item.client_key === 'torn-key-01' || item.content === '新的'), false)
  assert.throws(() => blocked.addMemo('同钥匙', { source: 'manual', clientKey: 'torn-key-01' }), /没有被覆盖/)
  assert.equal(blocked.listMemos().length, 0)
  assert.equal(blocked.updateMemo('keep', { content: '改半截' }, 0), null)
  assert.equal(blocked.listMemos().some((item) => item.content === '改半截'), false)
  assert.throws(() => blocked.addDevice('幽灵手机', 'abc'), /没有被覆盖/)
  assert.equal(blocked.listDeviceSummaries().length, 0)
  assert.equal(readFileSync(file, 'utf8'), torn)
  const logs: string[] = []
  const original = console.log
  console.log = (...args: unknown[]) => { logs.push(args.map(String).join(' ')) }
  try {
    const fresh = tempStore()
    fresh.saveSettings({ model: { baseUrl: 'https://example.test/v1', model: 'demo', apiKey: 'sk-SECRET-SHOULD-NOT-LOG' } })
  } finally {
    console.log = original
  }
  assert.equal(logs.join('\n').includes('sk-SECRET-SHOULD-NOT-LOG'), false)

  const liveDir = mkdtempSync(join(tmpdir(), 'lot-live-'))
  const live = new LotStore(liveDir)
  live.addMemo('还在', { source: 'manual' })
  mkdirSync(join(liveDir, 'lot-data.json.tmp'))
  assert.throws(() => live.addMemo('不会写入', { source: 'manual', clientKey: 'retry-key-01' }), /已撤销/)
  assert.equal(live.listMemos().some((item) => item.content === '不会写入'), false)
  assert.throws(() => live.addMemo('第二次也失败', { source: 'manual', clientKey: 'retry-key-01' }))
  assert.equal(live.listMemos().filter((item) => item.client_key === 'retry-key-01').length, 0)
  const kept = live.listMemos().find((item) => item.content === '还在')
  assert.ok(kept)
  const revisionBefore = kept.revision
  assert.throws(() => live.updateMemo(kept.id, { content: '改失败' }, revisionBefore), /已撤销/)
  assert.equal(live.getMemo(kept.id)?.content, '还在')
  assert.equal(live.getMemo(kept.id)?.revision, revisionBefore)
  rmSync(join(liveDir, 'lot-data.json.tmp'), { recursive: true })
  const written = live.addMemo('补记成功', { source: 'manual', clientKey: 'retry-key-01' })
  assert.equal(written.content, '补记成功')
  assert.equal(live.listMemos().filter((item) => item.client_key === 'retry-key-01').length, 1)
  const after = readFileSync(join(liveDir, 'lot-data.json'), 'utf8')
  assert.equal(after.includes('还在'), true)
  assert.equal(after.includes('不会写入'), false)
  assert.equal(after.includes('补记成功'), true)
  assert.equal(after.includes(liveDir), false)
})

test('同一毫秒里的连续修改各自有版本，旧版本不能覆盖新内容', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lot-rev-'))
  const store = new LotStore(dir, () => new Date('2026-11-08T00:00:00.000Z'))
  const memo = store.addMemo('起点', { source: 'manual' })
  const originalRevision = memo.revision
  let revision = originalRevision
  let latest = memo.content
  for (let i = 0; i < 30; i++) {
    const next = store.updateMemo(memo.id, { content: `第${i}次` }, revision)
    assert.ok(next)
    assert.equal(next?.updated_at, memo.updated_at)
    assert.notEqual(next?.revision, revision)
    revision = next?.revision ?? revision
    latest = next?.content ?? latest
  }
  assert.equal(latest, '第29次')
  assert.throws(() => store.updateMemo(memo.id, { content: '用最初版本覆盖' }, originalRevision), MemoConflict)
  assert.equal(store.getMemo(memo.id)?.content, '第29次')
  assert.equal(store.getMemo(memo.id)?.revision, revision)
})

test('旧文件缺少备忘字段时仍保留对话，版本不对就不会覆盖', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lot-old-'))
  writeFileSync(join(dir, 'lot-data.json'), JSON.stringify({
    messages: [{ id: 1, conversation_id: 'default', role: 'user', content: '旧对话', kind: 'text', created_at: '2026-11-01T00:00:00.000Z' }]
  }))
  const store = new LotStore(dir)
  assert.equal(store.readError(), null)
  assert.equal(store.listMessages('default').some((m) => m.content === '旧对话'), true)
  const memo = store.addMemo('后来记下', { source: 'manual' })
  assert.equal(store.listMessages('default').some((m) => m.content === '旧对话'), true)
  assert.throws(() => store.updateMemo(memo.id, { content: '别人的修改' }, 0), MemoConflict)
  assert.equal(store.getMemo(memo.id)?.content, '后来记下')
  assert.equal(store.updateMemo(memo.id, { content: '自己的修改' }, memo.revision)?.content, '自己的修改')
  assert.equal(store.getMemo(memo.id)?.status, 'active')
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
