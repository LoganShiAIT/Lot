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
  // dispatch-policy：指名常驻 Bot 且主对话判定做不完时才派发。judge 注入，不碰网络。
  store.createResident('园丁')
  const agent = new Agent(store, {
    judge: async () => ({ explicitCollaboration: false, canFinishAlone: false })
  })
  let delegated = 0
  await agent.chat(
    '让园丁去把阳台的花浇了',
    () => undefined,
    (_instruction, cwd) => {
      delegated += 1
      return store.createTask({
        conversation_id: 'default',
        kind: 'harness',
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

  await agent.chat('让园丁再去把阳台的花浇一遍', () => undefined, () => {
    delegated += 1
    return store.createTask({
      conversation_id: 'default',
      kind: 'harness',
      title: '浇花',
      instruction: '再浇一次',
      cwd: '/tmp'
    })
  }, { memoId: 'does-not-exist', allowDelegate: true })
  assert.equal(delegated, 2)
  assert.equal(store.linksForMemo(memo.id).tasks.length, 1)
})

test('模型返回 500 时用户消息只留下一条，同一把钥匙再发不会重复', async () => {
  const store = new LotStore(mkdtempSync(join(tmpdir(), 'lot-chat-fail-')))
  store.saveSettings({ model: { baseUrl: 'http://127.0.0.1:9/v1', model: 'm', apiKey: 'sk-test-not-used' } })
  const agent = new Agent(store)
  const original = globalThis.fetch
  globalThis.fetch = async () => new Response('upstream down', { status: 500 })
  const seen: number[] = []
  try {
    await assert.rejects(agent.chat('今晚吃什么', (event) => {
      if (event.type === 'user') seen.push(event.message.id)
    }, () => {
      throw new Error('不应该委派')
    }, { clientKey: 'chat-key-01', source: 'phone' }))
    await assert.rejects(agent.chat('今晚吃什么', (event) => {
      if (event.type === 'user') seen.push(event.message.id)
    }, () => {
      throw new Error('不应该委派')
    }, { clientKey: 'chat-key-01', source: 'phone' }))
  } finally {
    globalThis.fetch = original
  }
  const users = store.listMessages('default').filter((item) => item.role === 'user' && item.content === '今晚吃什么')
  assert.equal(users.length, 1)
  assert.equal(seen.length, 2)
  assert.equal(seen[0], seen[1])
  assert.equal(store.listMessages('default').some((item) => item.role === 'assistant'), false)
})
