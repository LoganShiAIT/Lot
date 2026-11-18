import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { defaultQq } from '../qq/settings'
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
    remote: { enabled: true, allowLan: false, port: 47321, allowPhoneChat: true, allowPhoneDelegate: false },
    qq: defaultQq()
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

// ---- each-lot-a-person：一个 Lot 一份记录 ----

function oldShapeDir(): string {
  return mkdtempSync(join(tmpdir(), 'lot-lots-'))
}

test('旧形状数据打开后，主对话变成第一个 Lot，消息和记忆水位都接过来', () => {
  const dir = oldShapeDir()
  writeFileSync(
    join(dir, 'lot-data.json'),
    JSON.stringify({
      conversations: [{ id: 'default', title: '主对话', created_at: '2026-11-01T00:00:00.000Z', updated_at: '2026-11-01T00:00:00.000Z' }],
      messages: [
        { id: 1, conversation_id: 'default', role: 'user', content: '旧消息还在', kind: 'text', created_at: '2026-11-01T00:00:00.000Z' },
        { id: 2, conversation_id: 'default', role: 'assistant', content: '在', kind: 'text', created_at: '2026-11-01T00:01:00.000Z' }
      ],
      memory: { facts: [{ id: 'f1', kind: 'fact', text: '用户口味清淡', importance: 4, created_at: '2026-11-01T00:00:00.000Z' }], events: [] },
      compaction: { summary: '旧的摘要', watermark: 1, last_run_at: '2026-11-02T00:00:00.000Z' },
      residents: [],
      settings: { model: null }
    })
  )
  const store = new LotStore(dir)
  const lots = store.listLots()
  assert.equal(lots.length, 1)
  assert.equal(lots[0]?.id, 'default')
  assert.equal(lots[0]?.name, 'Lot')
  assert.equal(lots[0]?.background, '')
  assert.equal(store.listMessages('default').some((m) => m.content === '旧消息还在'), true)
  assert.equal(store.getLotMemory('default').facts[0]?.text, '用户口味清淡')
  assert.equal(store.getLotCompaction('default').summary, '旧的摘要')
  assert.equal(store.getLotCompaction('default').watermark, 1)
  assert.equal(store.listUnsummarizedTexts('default').length, 1)
})

test('旧的 resident 收成 Lot：沿用 id 名字记忆，任务改指向他，对话为空', () => {
  const dir = oldShapeDir()
  writeFileSync(
    join(dir, 'lot-data.json'),
    JSON.stringify({
      messages: [{ id: 1, conversation_id: 'default', role: 'user', content: '主对话一句话', kind: 'text', created_at: '2026-11-01T00:00:00.000Z' }],
      residents: [
        {
          id: 'bot-proof',
          name: '校对',
          created_at: '2026-11-01T00:00:00.000Z',
          memory: { facts: [{ id: 'f', kind: 'fact', text: '校对只改标点', importance: 5, created_at: '2026-11-01T00:00:00.000Z' }], events: [] }
        }
      ],
      tasks: [
        {
          id: 'task-1',
          conversation_id: 'default',
          kind: 'harness',
          title: '交给校对的事',
          instruction: '把标点改对',
          cwd: '/tmp',
          status: 'running',
          resident_bot_id: 'bot-proof',
          created_at: '2026-11-01T00:00:00.000Z',
          updated_at: '2026-11-01T00:00:00.000Z'
        }
      ],
      settings: { model: null }
    })
  )
  const store = new LotStore(dir)
  const lots = store.listLots()
  assert.equal(lots.length, 2)
  const proof = store.getLot('bot-proof')
  assert.equal(proof?.name, '校对')
  assert.equal(proof?.background, '')
  assert.equal(proof?.memory.facts[0]?.text, '校对只改标点')
  assert.deepEqual(store.listMessages('bot-proof'), [])
  // 任务仍在，不重放会话，归属改到这个 Lot
  const task = store.getTask('task-1')
  assert.equal(task?.status, 'running')
  assert.equal(task?.conversation_id, 'bot-proof')
  // 主对话消息不动
  assert.equal(store.listMessages('default').length, 1)
})

test('创建 Lot 必须有名字和非空段落，成功后他有自己的空对话', () => {
  const store = tempStore()
  assert.throws(() => store.createLot('  ', '有段落'), /名字不能为空/)
  assert.throws(() => store.createLot('新助手', '   '), /背景段落不能为空/)
  const created = store.createLot('园丁', '负责阳台的植物，每周浇两次水。')
  assert.equal(created.name, '园丁')
  assert.equal(created.background, '负责阳台的植物，每周浇两次水。')
  assert.deepEqual(store.listMessages(created.id), [])
  assert.equal(store.getLotMemory(created.id).facts.length, 0)
  assert.equal(store.getLotCompaction(created.id).summary, null)
  // 段落只存在他身上；第一个 Lot 没有背景
  assert.equal(store.getLot('default')?.background, '')
  assert.equal(store.listLots().length, 2)
})

test('写回时第一个 Lot 的记忆和水位同步到旧字段，旧读取路径仍能打开主对话', () => {
  const dir = oldShapeDir()
  const store = new LotStore(dir)
  store.addMessage('default', 'user', '主对话的一句话')
  store.createLot('整理助手', '整理下载文件夹的助手。')
  store.addMessage('default', 'assistant', '收到')
  const through = store.listMessages('default')[1]!
  store.applyCompaction({
    lotId: 'default',
    summary: '主对话的摘要',
    throughMessageId: through.id,
    facts: [{ text: '用户在整理下载文件夹', importance: 3 }],
    events: []
  })
  // 只认识旧字段的读取路径：messages 数组、全局 memory 和 compaction
  const raw = JSON.parse(readFileSync(join(dir, 'lot-data.json'), 'utf-8')) as {
    messages: { conversation_id: string; content: string }[]
    memory: { facts: { text: string }[] }
    compaction: { summary: string | null; watermark: number | null }
    residents: unknown[]
  }
  assert.equal(raw.messages.some((m) => m.conversation_id === 'default' && m.content === '主对话的一句话'), true)
  assert.equal(raw.memory.facts.some((f) => f.text === '用户在整理下载文件夹'), true)
  assert.equal(raw.compaction.summary, '主对话的摘要')
  assert.equal(raw.compaction.watermark, through.id)
  assert.deepEqual(raw.residents, [])
  // 再开一次：Lot 和旧字段一致
  const reopened = new LotStore(dir)
  assert.equal(reopened.listLots().length, 2)
  assert.equal(reopened.getLotMemory('default').facts[0]?.text, '用户在整理下载文件夹')
  assert.equal(reopened.listMessages('default').some((m) => m.content === '主对话的一句话'), true)
})

test('执行正文：三行项目说明在用户原句前面，事实、事件和创建背景不进入', () => {
  const store = tempStore()
  const lot = store.createLot('研究员', '创建时给的背景段落：这个 Lot 负责长期研究。')
  store.applyCompaction({
    lotId: lot.id,
    summary: '这个 Lot 的摘要',
    throughMessageId: 1,
    facts: [{ text: '事实一：用户偏好中文回复', importance: 5 }],
    events: ['上个月用户去京都出差，聊过清水寺']
  })
  const project = '/tmp/lot-exec-project'
  const task = store.createTask({
    conversation_id: lot.id,
    kind: 'harness',
    title: '改 README',
    instruction: '帮我把 README 改好',
    cwd: project
  })
  // 新建正文的形状：三行说明 + 空行 + 用户原句
  assert.equal(
    store.executionPrompt(task),
    `项目目录：${project}\n可以阅读这个项目目录里的文件。\n` +
      `要保存的文件只写在 ${project}/workspace 里，项目目录里的其他文件只读。\n\n帮我把 README 改好`
  )
  // 任务上保存的指令仍是用户原句
  assert.equal(store.getTask(task.id)?.instruction, '帮我把 README 改好')
  // Lot 的事实、事件、创建背景都找不到
  const body = store.executionPrompt(task)
  assert.equal(
    [body.includes('事实一'), body.includes('京都'), body.includes('背景段落'), body.includes('摘要')].some(Boolean),
    false
  )
})

test('追加正文共用三行说明：写了别的绝对路径也不换项目，任务 cwd 不变', () => {
  const store = tempStore()
  const project = '/tmp/lot-original-project'
  const other = '/tmp/lot-other-project'
  const task = store.createTask({
    conversation_id: 'default',
    kind: 'harness',
    title: '改文档',
    instruction: '改一下文档',
    cwd: project,
    status: 'running',
    session_id: 'session-1'
  })
  const appended = store.appendPrompt(task, `顺便改 ${other} 里的文档`)
  assert.ok(appended.startsWith(`项目目录：${project}\n可以阅读这个项目目录里的文件。\n`))
  assert.ok(appended.endsWith(`顺便改 ${other} 里的文档`))
  assert.equal(appended.includes(`项目目录：${other}`), false)
  assert.equal(store.getTask(task.id)?.cwd, project)
})

test('缺省 QQ 与 AgentQ 通道关闭，保存后密钥落在 settings，占位符不覆盖，手机配对与模型设置不变', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lot-qq-settings-'))
  writeFileSync(
    join(dir, 'lot-data.json'),
    JSON.stringify({ messages: [], settings: { model: { baseUrl: 'https://example.test/v1', model: 'm-keep', apiKey: 'fake-model-key-test' } } })
  )
  const store = new LotStore(dir)
  const fresh = store.getSettings().qq
  assert.equal(fresh.enabled, false)
  assert.equal(fresh.napcat.enabled, false)
  assert.deepEqual(fresh.allow, [])
  assert.deepEqual(fresh.bindings, [])
  assert.equal(fresh.official.appSecret, '')
  assert.deepEqual(fresh.agentq, {
    enabled: false,
    baseUrl: 'http://127.0.0.1:18081',
    apiToken: '',
    webhookSecret: '',
    callbackPort: 19090,
    ackOnEnqueue: false
  })
  const phone = store.getSettings().remote
  const modelBefore = store.getSettings().model
  store.saveSettings({
    ...store.getSettings(),
    qq: {
      ...fresh,
      enabled: true,
      official: { appId: 'app-1', appSecret: 'official-secret' },
      napcat: { enabled: false, url: 'ws://127.0.0.1:3001', accessToken: 'napcat-token' },
      agentq: {
        enabled: true,
        baseUrl: 'http://127.0.0.1:18081',
        apiToken: 'fake-agentq-token-test',
        webhookSecret: 'fake-webhook-secret-test',
        callbackPort: 19090,
        ackOnEnqueue: false
      }
    }
  })
  assert.equal(store.getSettings().qq.official.appSecret, 'official-secret')
  assert.equal(store.getSettings().qq.napcat.accessToken, 'napcat-token')
  assert.equal(store.getSettings().qq.agentq.apiToken, 'fake-agentq-token-test')
  assert.equal(store.getSettings().qq.agentq.webhookSecret, 'fake-webhook-secret-test')
  assert.deepEqual(store.getSettings().remote, phone)
  assert.deepEqual(store.getSettings().model, modelBefore)
  const masked = mergeSettings(store.getSettings(), {
    model: { baseUrl: 'https://example.test/v1', model: 'm-keep', apiKey: '********' },
    qq: {
      ...store.getSettings().qq,
      official: { appId: 'app-1', appSecret: '********' },
      napcat: { enabled: false, url: 'ws://127.0.0.1:3001', accessToken: '********' },
      agentq: {
        ...store.getSettings().qq.agentq,
        apiToken: '********',
        webhookSecret: '********'
      }
    }
  })
  assert.equal(masked.qq?.official.appSecret, 'official-secret')
  assert.equal(masked.qq?.napcat.accessToken, 'napcat-token')
  assert.equal(masked.qq?.agentq.apiToken, 'fake-agentq-token-test')
  assert.equal(masked.qq?.agentq.webhookSecret, 'fake-webhook-secret-test')
  assert.deepEqual(masked.model, modelBefore)
  assert.equal(masked.remote?.enabled, phone?.enabled)
  assert.equal(masked.remote?.allowPhoneChat, phone?.allowPhoneChat)
  store.saveSettings(masked)
  const raw = readFileSync(join(dir, 'lot-data.json'), 'utf8')
  assert.equal(raw.includes('official-secret'), true)
  assert.equal(raw.includes('napcat-token'), true)
  assert.equal(raw.includes('fake-agentq-token-test'), true)
  assert.equal(raw.includes('fake-webhook-secret-test'), true)
  assert.equal(raw.includes('********'), false)
})

test('出线记录能按 clientKey 和任务 id 取回，且不进任务对象和消息正文', () => {
  const store = tempStore()
  const secret = 'qq-app-secret-should-stay-out'
  const sessionId = 'openid-session-9'
  store.saveSettings({
    ...store.getSettings(),
    qq: {
      ...store.getSettings().qq,
      official: { appId: 'app-1', appSecret: secret }
    }
  })
  store.addMessage('default', 'user', '你好')
  const task = store.createTask({
    conversation_id: 'default',
    kind: 'harness',
    title: '买菜',
    instruction: '帮我看看买菜',
    cwd: '/tmp'
  })
  store.rememberQqReturn({
    clientKey: 'qq:official:m1',
    taskId: task.id,
    adapter: 'official',
    session: { adapter: 'official', kind: 'user', id: sessionId }
  })
  const byKey = store.qqReturnByClientKey('qq:official:m1')
  const byTask = store.qqReturnByTask(task.id)
  assert.equal(byKey?.session.id, sessionId)
  assert.deepEqual(byKey, byTask)
  const taskJson = JSON.stringify(store.getTask(task.id))
  assert.equal(taskJson.includes(sessionId), false)
  assert.equal(taskJson.includes(secret), false)
  assert.equal(store.listMessages('default').some((item) => item.content.includes(sessionId) || item.content.includes(secret)), false)
})
