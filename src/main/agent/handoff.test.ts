import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Agent, type TaskExecutor } from './index'
import { LotStore, type Task } from '../store/store'

function configuredStore(): LotStore {
  const store = new LotStore(mkdtempSync(join(tmpdir(), 'lot-handoff-')))
  store.saveSettings({ model: { baseUrl: 'http://127.0.0.1:9/v1', model: 'lot-test', apiKey: 'sk-test-not-used' } })
  return store
}

/** 派发测试一律用临时项目目录，不点名真实仓库，也不在仓库里留 workspace/。 */
function tempProject(): string {
  return mkdtempSync(join(tmpdir(), 'lot-handoff-project-'))
}

function savedProjectStore(harnessCwds: { harness?: string; codex?: string }): LotStore {
  const store = configuredStore()
  store.saveSettings({
    model: { baseUrl: 'http://127.0.0.1:9/v1', model: 'lot-test', apiKey: 'sk-test-not-used' },
    harness: harnessCwds.harness ? { cwd: harnessCwds.harness } : undefined,
    codex: harnessCwds.codex ? { cwd: harnessCwds.codex } : undefined
  })
  return store
}

interface Recorder extends TaskExecutor {
  started: { instruction: string; cwd: string; lotId?: string; memoId?: string }[]
  appended: { taskId: string; text: string }[]
  replied: { taskId: string; text: string }[]
}

function recorder(store: LotStore, onCreate?: (task: Task) => void): Recorder {
  const rec: Recorder = {
    started: []
    , appended: []
    , replied: []
    , start(instruction, cwd, meta) {
      rec.started.push({ instruction, cwd, lotId: meta?.lotId, memoId: meta?.memoId })
      const task = store.createTask({
        conversation_id: meta?.lotId ?? 'default',
        kind: 'harness',
        title: instruction.slice(0, 60),
        instruction,
        cwd,
        memo_id: meta?.memoId
      })
      onCreate?.(task)
      return task
    },
    append(taskId, text) {
      rec.appended.push({ taskId, text })
      return Promise.resolve()
    },
    reply(taskId, text) {
      rec.replied.push({ taskId, text })
      return Promise.resolve()
    }
  }
  return rec
}

test('2.1 用户消息只进入当前打开的 Lot，一句话不新建 Lot', async () => {
  const store = configuredStore()
  const second = store.createLot('整理助手', '负责整理下载文件夹。')
  const before = store.listMessages('default').length
  const agent = new Agent(store, { converse: async () => {} })
  await agent.chat('帮我做：把下载文件夹清一遍', () => undefined, recorder(store), { lotId: second.id })
  await agent.chat('今天天气怎么样', () => undefined, recorder(store), { lotId: second.id })
  // 两句都只落在第二个 Lot 里；default 不变，Lot 数量不变
  assert.equal(store.listMessages('default').length, before)
  const secondMessages = store.listMessages(second.id)
  assert.equal(secondMessages.filter((m) => m.role === 'user').length, 2)
  assert.equal(store.listLots().length, 2)
})

test('2.2 已有未结束执行时追加到原会话，没有时才新建，pending_check 不追加也不重放', async () => {
  const project = tempProject()
  const store = configuredStore()
  const agent = new Agent(store, { converse: async () => {} })
  const rec = recorder(store)

  // 没有未结束执行：明确动手请求点名临时项目目录，新建一条任务并建好 workspace
  await agent.chat(`帮我做 ${project} 里的重构`, () => undefined, rec)
  assert.equal(rec.started.length, 1)
  assert.equal(rec.started[0]?.lotId, 'default')
  const first = store.listTasks()[0] as Task
  assert.equal(first.conversation_id, 'default')
  assert.equal(first.cwd, project)
  assert.equal(statSync(join(project, 'workspace'), { throwIfNoEntry: false })?.isDirectory(), true)

  // running 时再来一句明确的动手请求：追加到原任务，不建第二条，会话 id 不变
  store.updateTask(first.id, { status: 'running', session_id: 'session-1' })
  await agent.chat('帮我做：顺便把测试也跑了', () => undefined, rec)
  assert.equal(rec.appended.length, 1)
  assert.equal(rec.appended[0]?.taskId, first.id)
  assert.equal(rec.appended[0]?.text, '帮我做：顺便把测试也跑了')
  assert.equal(rec.started.length, 1)
  assert.equal(store.listTasks().length, 1)

  // needs_input 时这句话作为回答送回原会话，回答保持用户原句
  store.updateTask(first.id, { status: 'needs_input' })
  await agent.chat('就用当前分支', () => undefined, rec)
  assert.equal(rec.replied.length, 1)
  assert.equal(rec.replied[0]?.taskId, first.id)
  assert.equal(rec.replied[0]?.text, '就用当前分支')
  assert.equal(store.listTasks().length, 1)

  // pending_check：不接受追加，也不自动重放；再明确要求动手时另开一条
  store.updateTask(first.id, { status: 'pending_check' })
  await agent.chat('先聊聊别的', () => undefined, rec)
  assert.equal(rec.appended.length, 1)
  await agent.chat(`帮我做：重新跑一遍刚才 ${project} 的重构`, () => undefined, rec)
  assert.equal(rec.started.length, 2)
  assert.equal(store.listTasks().length, 2)
  assert.equal(store.listTasks().filter((t) => t.status === 'queued').length, 1)
})

test('2.3 派发与进度都是所属 Lot 的普通消息，kind 不是 task-card，会话 id 不变', async () => {
  const project = tempProject()
  const store = savedProjectStore({ harness: project })
  const deltas: { lotId: string; text: string }[] = []
  const agent = new Agent(store, {
    converse: async (text, emit) => {
      emit({ type: 'delta', lotId: 'default', text: `收到：${text}` })
      store.addMessage('default', 'assistant', `收到：${text}`)
    }
  })
  const rec = recorder(store)
  await agent.chat('帮我做：整理桌面', (ev) => {
    if (ev.type === 'delta') deltas.push({ lotId: ev.lotId, text: ev.text })
  }, rec)
  const messages = store.listMessages('default')
  // 派发说明是普通 assistant 文本消息，不是任务卡片
  assert.equal(messages.some((m) => m.kind === 'task-card'), false)
  assert.equal(messages.some((m) => m.role === 'assistant' && m.kind === 'text' && m.content.includes('开始做')), true)
  assert.ok(deltas.every((d) => d.lotId === 'default'))

  // 第二个 Lot 的执行进度写成他自己的普通消息，不碰别人的对话
  const second = store.createLot('整理助手', '负责整理。')
  const task = store.createTask({
    conversation_id: second.id,
    kind: 'harness',
    title: '整理下载',
    instruction: '整理下载文件夹',
    cwd: '/tmp',
    status: 'running',
    session_id: 'session-2'
  })
  const before = store.listMessages('default').length
  store.updateTask(task.id, { progress: '已清出 2GB' })
  store.addMessage(second.id, 'assistant', '已清出 2GB')
  assert.equal(store.listMessages(second.id).some((m) => m.content === '已清出 2GB' && m.kind === 'text'), true)
  assert.equal(store.listMessages('default').length, before)
  // 追加后仍是同一个会话
  store.updateTask(task.id, { status: 'running' })
  await agent.chat('帮我做：继续清', () => undefined, rec, { lotId: second.id })
  assert.equal(rec.appended.length, 1)
  assert.equal(rec.appended[0]?.taskId, task.id)
  assert.equal(store.getTask(task.id)?.session_id, 'session-2')
})

test('4.1 解析不到目录或建不了 workspace 时不新建执行；只讨论不建目录；已保存目录兜底', async () => {
  const store = configuredStore()
  const agent = new Agent(store, {
    converse: async (text, emit) => {
      emit({ type: 'delta', lotId: 'default', text: `收到：${text}` })
      store.addMessage('default', 'assistant', `收到：${text}`)
    }
  })
  const rec = recorder(store)
  const said = (): string[] => store.listMessages('default').filter((m) => m.role === 'assistant').map((m) => m.content)

  // 没有点名路径、也没有已保存目录：不新建，对话说明需要项目目录
  await agent.chat('帮我做：整理桌面', () => undefined, rec)
  assert.equal(rec.started.length, 0)
  assert.equal(store.listTasks().length, 0)
  assert.ok(said().some((t) => t.includes('需要项目目录')))

  // 点名的路径不存在：不新建，对话说明没找到项目目录
  const missing = join(tmpdir(), 'lot-handoff-not-there')
  await agent.chat(`帮我做 ${missing} 里的事`, () => undefined, rec)
  assert.equal(rec.started.length, 0)
  assert.equal(store.listTasks().length, 0)
  assert.ok(said().some((t) => t.includes('没找到项目目录')))

  // workspace 是文件：不新建任务，对话写明原因
  const blocked = tempProject()
  writeFileSync(join(blocked, 'workspace'), '不是目录')
  await agent.chat(`帮我做 ${blocked} 里的事`, () => undefined, rec)
  assert.equal(rec.started.length, 0)
  assert.equal(store.listTasks().length, 0)
  assert.ok(said().some((t) => t.includes('workspace')))

  // 先讨论：句子里有存在的目录也不建 workspace、不建会话，走对话
  const talk = tempProject()
  await agent.chat(`先讨论再帮我做 ${talk} 的重构`, () => undefined, rec)
  assert.equal(rec.started.length, 0)
  assert.equal(store.listTasks().length, 0)
  assert.equal(existsSync(join(talk, 'workspace')), false)
  assert.ok(said().some((t) => t.startsWith('收到')))

  // 已保存的 harness.cwd 优先；harness 不可用时退 codex.cwd；两者都要是存在的目录
  const harnessDir = tempProject()
  const codexDir = tempProject()
  const harnessStore = savedProjectStore({ harness: harnessDir, codex: codexDir })
  await new Agent(harnessStore, { converse: async () => {} }).chat('帮我做：整理桌面', () => undefined, recorder(harnessStore))
  assert.equal(store.listTasks().length, 0)
  const harnessTask = harnessStore.listTasks()[0] as Task
  assert.equal(harnessTask.cwd, harnessDir)
  const codexStore = savedProjectStore({ codex: codexDir })
  await new Agent(codexStore, { converse: async () => {} }).chat('帮我做：整理桌面', () => undefined, recorder(codexStore))
  assert.equal((codexStore.listTasks()[0] as Task).cwd, codexDir)
})

test('放到对话后的发送会记下关联，但不自动完成备忘', async () => {
  const store = savedProjectStore({ harness: tempProject() })
  const memo = store.addMemo('把阳台的花浇了', { source: 'manual' })
  const agent = new Agent(store, { converse: async () => {} })
  const rec = recorder(store)
  await agent.chat('帮我做：把阳台的花浇了', () => undefined, rec, { memoId: memo.id, allowDelegate: true, source: 'desktop' })
  assert.equal(rec.started.length, 1)
  assert.equal(rec.started[0]?.memoId, memo.id)
  assert.equal(store.getMemo(memo.id)?.status, 'active')
  const links = store.linksForMemo(memo.id)
  assert.equal(links.messages.length, 1)
  assert.equal(links.tasks.length, 1)
})

test('模型返回 500 时用户消息只留下一条，同一把钥匙再发不会重复', async () => {
  const store = configuredStore()
  const agent = new Agent(store)
  const original = globalThis.fetch
  globalThis.fetch = async () => new Response('upstream down', { status: 500 })
  const seen: number[] = []
  try {
    await assert.rejects(agent.chat('今晚吃什么', (event) => {
      if (event.type === 'user') seen.push(event.message.id)
    }, recorder(store), { clientKey: 'chat-key-01', source: 'phone' }))
    await assert.rejects(agent.chat('今晚吃什么', (event) => {
      if (event.type === 'user') seen.push(event.message.id)
    }, recorder(store), { clientKey: 'chat-key-01', source: 'phone' }))
  } finally {
    globalThis.fetch = original
  }
  const users = store.listMessages('default').filter((item) => item.role === 'user' && item.content === '今晚吃什么')
  assert.equal(users.length, 1)
  assert.equal(seen.length, 2)
  assert.equal(seen[0], seen[1])
  assert.equal(store.listMessages('default').some((item) => item.role === 'assistant'), false)
})
