import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Agent } from './index'
import { LotStore } from '../store/store'

test('放到对话后的发送会记下关联，但不自动完成备忘，也不会自动重发', async () => {
  const store = new LotStore(mkdtempSync(join(tmpdir(), 'lot-handoff-')))
  store.saveSettings({ model: { baseUrl: 'https://example.test/v1', model: 'm', apiKey: 'sk-test-not-used' } })
  const memo = store.addMemo('把阳台的花浇了', { source: 'manual' })
  const agent = new Agent(store)
  let delegated = 0
  await agent.chat(
    '帮我做：把阳台的花浇了',
    () => undefined,
    (_instruction, cwd) => {
      delegated += 1
      return store.createTask({
        conversation_id: 'default',
        kind: 'codex',
        title: '浇花',
        instruction: '把阳台的花浇了',
        cwd
      })
    },
    { memoId: memo.id, allowDelegate: true, source: 'desktop' }
  )
  assert.equal(delegated, 1)
  assert.equal(store.getMemo(memo.id)?.status, 'active')
  const links = store.linksForMemo(memo.id)
  assert.equal(links.messages.length, 1)
  assert.equal(links.tasks.length, 1)
  assert.equal(links.tasks[0]?.status, 'queued')

  await agent.chat('帮我做：把阳台的花浇了', () => undefined, () => {
    delegated += 1
    return store.createTask({
      conversation_id: 'default',
      kind: 'codex',
      title: '浇花',
      instruction: '再浇一次',
      cwd: '/tmp'
    })
  }, { memoId: 'does-not-exist', allowDelegate: true })
  assert.equal(delegated, 2)
  assert.equal(store.linksForMemo(memo.id).tasks.length, 1)
})
