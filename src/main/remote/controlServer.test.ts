import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { request as httpsRequest } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { LotStore } from '../store/store'
import { ControlServer, statusAfterLocalStop, stopReceipt } from './controlServer'
import { fingerprintsEqual, loadOrCreateIdentity, normalizeFingerprint } from './tlsMaterial'

interface TlsTarget {
  listeningPort(): number
  certificatePem(): string
}

const SECRET = 'sk-test-SHOULD-NOT-LEAK'

function tlsRequest(
  port: number,
  path: string,
  opts: { method?: string; token?: string; body?: unknown; rawBody?: string; ca?: string; headers?: Record<string, string> } = {}
): Promise<{ status: number; text: string; headers: Record<string, string | string[] | undefined> }> {
  return new Promise((resolve, reject) => {
    const body = opts.rawBody !== undefined ? opts.rawBody : opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    const req = httpsRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method: opts.method ?? 'GET',
        ca: opts.ca,
        rejectUnauthorized: true,
        headers: {
          ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
          ...(body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}),
          ...opts.headers
        }
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8'), headers: res.headers })
        })
      }
    )
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

async function call(
  target: TlsTarget,
  path: string,
  opts: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {}
): Promise<{ status: number; text: string; json: Record<string, unknown> | null; headers: Record<string, string | string[] | undefined> }> {
  const result = await tlsRequest(target.listeningPort(), path, { ...opts, ca: target.certificatePem() })
  return { ...result, json: result.text ? (JSON.parse(result.text) as Record<string, unknown>) : null }
}

function boot(opts?: { chat?: boolean; delegate?: boolean; now?: () => number; onChat?: (text: string, memoId?: string) => Promise<void>; onStop?: (id: string) => Promise<void> }) {
  const dir = mkdtempSync(join(tmpdir(), 'lot-remote-'))
  const store = new LotStore(dir)
  store.saveSettings({
    model: { baseUrl: 'https://example.test/v1', model: 'demo', apiKey: SECRET },
    remote: {
      enabled: true,
      allowLan: false,
      port: 47321,
      allowPhoneChat: opts?.chat ?? false,
      allowPhoneDelegate: opts?.delegate ?? false
    }
  })
  store.addMessage('default', 'user', '桌面上的一句话', { source: 'desktop' })
  store.addMessage('default', 'tool', `工具输出里没有必要出现，但这里故意放 ${SECRET}`, { tool_name: 'read_file' })
  const server = new ControlServer({
    store,
    tlsDir: dir,
    host: '127.0.0.1',
    port: 0,
    allowPhoneChat: opts?.chat ?? false,
    allowPhoneDelegate: opts?.delegate ?? false,
    now: opts?.now,
    onChat: opts?.onChat,
    onStopTask: opts?.onStop
  })
  return { store, server, dir }
}

test('未配对不能读数据，配对后也看不到密钥和工具原文', async () => {
  const { store, server } = boot()
  await server.start()
  try {
    const port = server.listeningPort()
    const anon = await call(server, '/v1/memos')
    assert.equal(anon.status, 401)

    const missing = await call(server, '/v1/exec', { token: 'nope' })
    assert.equal(missing.status, 401)

    const issued = server.issuePairCode()
    const wrong = await call(server, '/v1/pair', { method: 'POST', body: { code: '00000000', deviceName: 'x' } })
    assert.equal(wrong.status, 401)
    const paired = await call(server, '/v1/pair', { method: 'POST', body: { code: issued.code, deviceName: '测试手机' } })
    assert.equal(paired.status, 200)
    const token = String(paired.json?.token)
    assert.equal(token.length > 20, true)
    const again = await call(server, '/v1/pair', { method: 'POST', body: { code: issued.code, deviceName: '第二次' } })
    assert.equal(again.status, 401)

    const status = await call(server, '/v1/status', { token })
    assert.equal(status.status, 200)
    assert.equal(status.json?.modelConfigured, true)
    assert.equal(status.text.includes(SECRET), false)
    assert.equal(status.text.includes('tokenHash'), false)

    const convo = await call(server, '/v1/conversation', { token })
    assert.equal(convo.text.includes('桌面上的一句话'), true)
    assert.equal(convo.text.includes(SECRET), false)

    const exec = await call(server, '/v1/exec', { method: 'POST', token, body: { cmd: 'id' } })
    assert.equal(exec.status, 404)

    const created = await call(server, '/v1/memos', { method: 'POST', token, body: { content: '从手机记下', dueAt: '2026-11-08T09:00:00+08:00' } })
    assert.equal(created.status, 200)
    const id = String((created.json?.memo as { id: string }).id)
    assert.equal(store.listMemos().some((m) => m.id === id && m.source === 'phone'), true)
    const done = await call(server, `/v1/memos/${id}/complete`, { method: 'POST', token })
    assert.equal((done.json?.memo as { status: string }).status, 'done')
    const back = await call(server, `/v1/memos/${id}/reopen`, { method: 'POST', token })
    assert.equal((back.json?.memo as { status: string }).status, 'active')
    assert.equal(back.text.includes(SECRET), false)

    store.revokeDevice(String(paired.json?.deviceId))
    const revoked = await call(server, '/v1/memos', { token })
    assert.equal(revoked.status, 401)
  } finally {
    await server.stop()
  }
})

test('手机发消息和发起执行都要电脑端单独允许', async () => {
  let seen = ''
  const { server } = boot({
    chat: true,
    delegate: false,
    onChat: async (text) => {
      seen = text
    }
  })
  await server.start()
  try {
    const port = server.listeningPort()
    const token = String((await call(server, '/v1/pair', { method: 'POST', body: { code: server.issuePairCode().code } })).json?.token)
    const blocked = await call(server, '/v1/chat', { method: 'POST', token, body: { text: '帮我做：删除文件' } })
    assert.equal(blocked.status, 403)
    assert.equal(blocked.json?.error, 'phone_delegate_disabled')
    assert.equal(seen, '')
    const ok = await call(server, '/v1/chat', { method: 'POST', token, body: { text: '先讨论一下晚餐' } })
    assert.equal(ok.status, 202)
    assert.equal(seen, '先讨论一下晚餐')
  } finally {
    await server.stop()
  }
})

test('未允许手机发消息时不会调用对话处理', async () => {
  let calls = 0
  const { server } = boot({
    chat: false,
    onChat: async () => {
      calls += 1
    }
  })
  await server.start()
  try {
    const port = server.listeningPort()
    const token = String((await call(server, '/v1/pair', { method: 'POST', body: { code: server.issuePairCode().code } })).json?.token)
    const res = await call(server, '/v1/chat', { method: 'POST', token, body: { text: '在吗' } })
    assert.equal(res.status, 403)
    assert.equal(calls, 0)
  } finally {
    await server.stop()
  }
})

test('畸形输入、越权、断线重连，以及关掉开关后旧令牌不能继续发消息或执行', async () => {
  const secret = SECRET
  let chats: string[] = []
  let now = Date.parse('2026-11-07T12:00:00Z')
  const { store, server, dir } = boot({
    chat: true,
    delegate: true,
    now: () => now,
    onChat: async (text) => {
      chats.push(text)
      if (text.includes('炸一下')) throw new Error(secret)
    }
  })
  await server.start()
  const port = server.listeningPort()
  let tokenB = ''
  try {
    assert.match(server.boundAddress() ?? '', /127\.0\.0\.1/)
    const code = server.issuePairCode().code
    const badShape = await call(server, '/v1/pair', { method: 'POST', body: { code: 12345678, allowPhoneDelegate: true } })
    assert.equal(badShape.status, 401)
    const first = await call(server, '/v1/pair', { method: 'POST', body: { code, deviceName: '甲' } })
    const tokenA = String(first.json?.token)
    const again = await call(server, '/v1/pair', { method: 'POST', body: { code } })
    assert.equal(again.status, 401)

    const status = await call(server, '/v1/status', { token: tokenA })
    assert.equal(status.text.includes(code), false)
    assert.equal(status.text.includes(secret), false)
    const byQuery = await call(server, `/v1/memos?access_token=${encodeURIComponent(tokenA)}`)
    assert.equal(byQuery.status, 401)

    const broken = await tlsRequest(port, '/v1/memos', { method: 'POST', ca: server.certificatePem(), token: tokenA, rawBody: '{' })
    assert.equal(broken.status, 400)
    assert.equal(broken.text.includes(secret), false)
    const arrayBody = await tlsRequest(port, '/v1/memos', { method: 'POST', ca: server.certificatePem(), token: tokenA, rawBody: '[1]' })
    assert.equal(arrayBody.status, 400)
    const huge = await tlsRequest(port, '/v1/memos', {
      method: 'POST',
      ca: server.certificatePem(),
      token: tokenA,
      body: { content: 'x'.repeat(40_000) }
    })
    assert.equal(huge.status, 413)

    const empty = await call(server, '/v1/memos', { method: 'POST', token: tokenA, body: { content: '  ' } })
    assert.equal(empty.status, 400)
    const badDue = await call(server, '/v1/memos', { method: 'POST', token: tokenA, body: { content: '不会写入', dueAt: '明天' } })
    assert.equal(badDue.status, 400)
    assert.equal(store.listMemos().some((m) => m.content === '不会写入'), false)
    const created = await call(server, '/v1/memos', { method: 'POST', token: tokenA, body: { content: '带钥匙' } })
    const memoId = String((created.json?.memo as { id: string }).id)
    assert.equal((await call(server, `/v1/memos/${memoId}/complete`, { method: 'POST', token: tokenA })).status, 200)
    assert.equal((await call(server, `/v1/memos/${memoId}/reopen`, { method: 'POST', token: tokenA })).status, 200)
    assert.equal(store.listMemos().find((m) => m.id === memoId)?.status, 'active')
    assert.equal((await call(server, '/v1/memos/no-such/complete', { method: 'POST', token: tokenA })).status, 404)
    assert.equal((await call(server, '/v1/memos/..%2F..%2Fetc/complete', { method: 'POST', token: tokenA })).status, 404)
    assert.equal((await call(server, '/v1/exec', { method: 'POST', token: tokenA, body: { cmd: 'id' } })).status, 404)
    assert.equal((await call(server, '/v1/settings', { token: tokenA })).status, 404)

    const listed = await call(server, '/v1/memos', { token: tokenA })
    assert.equal(listed.text.includes('带钥匙'), true)
    assert.equal(listed.text.includes(secret), false)

    const delegated = await call(server, '/v1/chat', { method: 'POST', token: tokenA, body: { text: '  帮我做：列目录' } })
    assert.equal(delegated.status, 202)
    assert.deepEqual(chats, ['帮我做：列目录'])
    const leaked = await call(server, '/v1/chat', { method: 'POST', token: tokenA, body: { text: '炸一下' } })
    assert.equal(leaked.status, 500)
    assert.equal(leaked.text.includes(secret), false)

    const codeB = server.issuePairCode().code
    const second = await call(server, '/v1/pair', { method: 'POST', body: { code: codeB, deviceName: '乙' } })
    tokenB = String(second.json?.token)
    assert.equal((await call(server, '/v1/memos', { token: tokenB })).status, 200)
    store.revokeDevice(String(first.json?.deviceId))
    assert.equal((await call(server, '/v1/memos', { token: tokenA })).status, 401)
    assert.equal((await call(server, '/v1/memos', { token: tokenB })).status, 200)
  } finally {
    await server.stop()
  }

  await assert.rejects(tlsRequest(port, '/v1/memos', { ca: server.certificatePem(), token: 'after-stop' }))
  chats.length = 0
  const restarted = new ControlServer({
    store,
    tlsDir: dir,
    host: '127.0.0.1',
    port,
    allowPhoneChat: false,
    allowPhoneDelegate: false,
    now: () => now,
    onChat: async (text) => {
      chats.push(text)
    }
  })
  await restarted.start()
  try {
    const still = await call(restarted, '/v1/memos', { token: tokenB })
    assert.equal(still.status, 200)
    assert.equal(still.text.includes('带钥匙'), true)
    const chat = await call(restarted, '/v1/chat', { method: 'POST', token: tokenB, body: { text: '帮我做：删掉' } })
    assert.equal(chat.status, 403)
    assert.equal(chat.json?.error, 'phone_chat_disabled')
    assert.equal(chats.length, 0)
  } finally {
    await restarted.stop()
  }

  const chatOnly = new ControlServer({
    store,
    tlsDir: dir,
    host: '127.0.0.1',
    port: 0,
    allowPhoneChat: true,
    allowPhoneDelegate: false,
    onChat: async (text) => {
      chats.push(text)
    }
  })
  await chatOnly.start()
  try {
    const token = tokenB
    const blocked = await call(chatOnly, '/v1/chat', {
      method: 'POST',
      token,
      body: { text: '帮我做：写文件' }
    })
    assert.equal(blocked.status, 403)
    assert.equal(blocked.json?.error, 'phone_delegate_disabled')
    const allowed = await call(chatOnly, '/v1/chat', {
      method: 'POST',
      token,
      body: { text: '只是问一句' }
    })
    assert.equal(allowed.status, 202)
    assert.deepEqual(chats, ['只是问一句'])
  } finally {
    await chatOnly.stop()
  }
})

test('执行中的停止在状态变掉之前不能叫已停止', async () => {
  assert.equal(stopReceipt('running', 'running').confirmed, false)
  assert.match(stopReceipt('running', 'running').message, /原来的状态/)
  assert.match(stopReceipt('running', 'stopped').message, /不会自动撤销/)
  const { store, server } = boot({
    onStop: async (id) => {
      const task = store.getTask(id)
      if (task) store.updateTask(id, { status: task.status })
    }
  })
  const task = store.createTask({
    conversation_id: 'default',
    kind: 'codex',
    title: '仍在跑',
    instruction: '不要连接外部模型',
    cwd: '/tmp/lot-work',
    status: 'running'
  })
  await server.start()
  try {
    const port = server.listeningPort()
    const token = String((await call(server, '/v1/pair', { method: 'POST', body: { code: server.issuePairCode().code } })).json?.token)
    const stop = await call(server, `/v1/tasks/${task.id}/stop`, { method: 'POST', token })
    assert.equal(stop.status, 202)
    assert.equal(stop.json?.confirmed, false)
    assert.equal((stop.json?.task as { status: string }).status, 'running')
    assert.match(String(stop.json?.message), /不会撤销/)
  } finally {
    await server.stop()
  }
})

test('备忘重复提交不新增，关联发送不自动完成，聊天失败不重试', async () => {
  let calls = 0
  let seen = 'unset'
  const { store, server } = boot({
    chat: true,
    delegate: false,
    onChat: async (text, memoId) => {
      calls += 1
      seen = memoId ?? ''
      if (text === '失败一次') throw new Error('stop')
    }
  })
  await server.start()
  try {
    const port = server.listeningPort()
    const anon = await call(server, '/v1/memos', { method: 'POST', body: { content: '未授权', clientKey: 'memo-key-01' } })
    assert.equal(anon.status, 401)
    const token = String((await call(server, '/v1/pair', { method: 'POST', body: { code: server.issuePairCode().code } })).json?.token)
    const badKey = await call(server, '/v1/memos', { method: 'POST', token, body: { content: '坏钥匙', clientKey: '!!!' } })
    assert.equal(badKey.status, 400)
    const created = await call(server, '/v1/memos', { method: 'POST', token, body: { content: '浇花', clientKey: 'memo-key-01' } })
    const id = String((created.json?.memo as { id: string }).id)
    const again = await call(server, '/v1/memos', { method: 'POST', token, body: { content: '浇花第二遍', clientKey: 'memo-key-01' } })
    assert.equal(String((again.json?.memo as { id: string }).id), id)
    assert.equal(store.listMemos().length, 1)
    const chat = await call(server, '/v1/chat', { method: 'POST', token, body: { text: '先讨论怎么浇花', memoId: id } })
    assert.equal(chat.status, 202)
    assert.equal(chat.json?.memoId, id)
    assert.equal(seen, id)
    assert.equal(calls, 1)
    assert.equal(store.getMemo(id)?.status, 'active')
    const failed = await call(server, '/v1/chat', { method: 'POST', token, body: { text: '失败一次', memoId: id } })
    assert.equal(failed.status, 500)
    assert.equal(calls, 2)
    const missing = await call(server, '/v1/chat', { method: 'POST', token, body: { text: '先讨论', memoId: 'missing-memo' } })
    assert.equal(missing.status, 202)
    assert.equal(missing.json?.memoId, null)
    assert.equal(seen, '')
  } finally {
    await server.stop()
  }
})

test('系统默认不信任自签证书，钉错证书会被拒绝', async () => {
  const { server } = boot()
  await server.start()
  try {
    const port = server.listeningPort()
    await assert.rejects(tlsRequest(port, '/v1/status'))
    const otherDir = mkdtempSync(join(tmpdir(), 'lot-other-'))
    const other = await loadOrCreateIdentity(otherDir)
    await assert.rejects(tlsRequest(port, '/v1/status', { ca: other.certPem }))
    const ok = await tlsRequest(port, '/v1/status', { ca: server.certificatePem() })
    assert.equal(ok.status, 401)
    assert.equal(ok.text.includes('Bearer'), false)
    const pinned = server.fingerprint()
    assert.equal(fingerprintsEqual(pinned, pinned), true)
    assert.equal(fingerprintsEqual(pinned, normalizeFingerprint('ab'.repeat(32)) ?? ''), false)
    assert.equal(normalizeFingerprint(''), null)
    const logs: string[] = []
    const originalLog = console.log
    const originalError = console.error
    console.log = (...args: unknown[]) => { logs.push(args.map(String).join(' ')) }
    console.error = (...args: unknown[]) => { logs.push(args.map(String).join(' ')) }
    try {
      const code = server.issuePairCode().code
      const paired = await tlsRequest(port, '/v1/pair', { method: 'POST', ca: server.certificatePem(), body: { code, deviceName: 'pin' } })
      const token = String((JSON.parse(paired.text) as { token: string }).token)
      const authed = await tlsRequest(port, '/v1/status', { ca: server.certificatePem(), token })
      assert.equal(authed.status, 200)
      assert.equal(authed.text.includes(token), false)
      assert.equal(logs.join('\n').includes(token), false)
    } finally {
      console.log = originalLog
      console.error = originalError
    }
  } finally {
    await server.stop()
  }
})

test('配对失败有次数上限，浏览器拿不到跨站读取头，完成的任务不会被无回合停止改写', async () => {
  assert.equal(statusAfterLocalStop('completed'), 'completed')
  assert.equal(statusAfterLocalStop('failed'), 'failed')
  assert.equal(statusAfterLocalStop('queued'), 'stopped')
  let now = Date.parse('2026-11-07T12:00:00Z')
  const { server } = boot({ now: () => now })
  await server.start()
  try {
    const port = server.listeningPort()
    const code = server.issuePairCode().code
    for (let i = 0; i < 8; i++) {
      const wrong = await call(server, '/v1/pair', { method: 'POST', body: { code: '00000000' } })
      assert.equal(wrong.status, 401)
      assert.equal(wrong.text.includes(code), false)
    }
    const blocked = await call(server, '/v1/pair', { method: 'POST', body: { code } })
    assert.equal(blocked.status, 429)
    now += 60_000
    const paired = await tlsRequest(port, '/v1/pair', {
      method: 'POST',
      ca: server.certificatePem(),
      headers: { origin: 'https://evil.example' },
      body: { code }
    })
    assert.equal(paired.status, 200)
    assert.equal(paired.headers['access-control-allow-origin'], undefined)
    const token = String((JSON.parse(paired.text) as { token: string }).token)
    const status = await tlsRequest(port, `/v1/status?token=${encodeURIComponent(token)}`, { ca: server.certificatePem(), token })
    assert.equal(status.status, 200)
    assert.equal(status.text.includes(token), false)
  } finally {
    await server.stop()
  }
})

test('配对码过期、停止任务只走注入的处理函数', async () => {
  let now = Date.parse('2026-11-07T00:00:00Z')
  let stopped = ''
  const { store, server } = boot({
    now: () => now,
    onStop: async (id) => {
      stopped = id
      store.updateTask(id, { status: 'stopped' })
    }
  })
  const task = store.createTask({
    conversation_id: 'default',
    kind: 'codex',
    title: '跑测试',
    instruction: '不要连接外部模型',
    cwd: '/tmp/lot-work'
  })
  await server.start()
  try {
    const port = server.listeningPort()
    const code = server.issuePairCode().code
    now += 5 * 60 * 1000 + 1
    const expired = await call(server, '/v1/pair', { method: 'POST', body: { code } })
    assert.equal(expired.status, 401)
    now = Date.parse('2026-11-07T00:00:00Z')
    const token = String((await call(server, '/v1/pair', { method: 'POST', body: { code: server.issuePairCode().code } })).json?.token)
    const stop = await call(server, `/v1/tasks/${task.id}/stop`, { method: 'POST', token })
    assert.equal(stop.status, 202)
    assert.equal(stop.json?.confirmed, true)
    assert.match(String(stop.json?.message), /还没有在执行端跑起来/)
    assert.equal(stopped, task.id)
    assert.equal(store.getTask(task.id)?.status, 'stopped')
  } finally {
    await server.stop()
  }
})

test('手机改正备忘必须带上原来的更新时间，超长和冲突都不会改掉原文', async () => {
  const { store, server } = boot()
  await server.start()
  try {
    const paired = await call(server, '/v1/pair', { method: 'POST', body: { code: server.issuePairCode().code, deviceName: '编辑' } })
    const token = String(paired.json?.token)
    const created = await call(server, '/v1/memos', { method: 'POST', token, body: { content: '原文' } })
    const memo = created.json?.memo as { id: string; revision: number }
    const tooLong = await call(server, `/v1/memos/${memo.id}`, { method: 'POST', token, body: { content: 'x'.repeat(4001), baseRevision: memo.revision } })
    assert.equal(tooLong.status, 400)
    assert.equal(store.getMemo(memo.id)?.content, '原文')
    const clash = await call(server, `/v1/memos/${memo.id}`, { method: 'POST', token, body: { content: '别人的', baseRevision: memo.revision - 1 } })
    assert.equal(clash.status, 409)
    assert.equal(store.getMemo(memo.id)?.content, '原文')
    assert.equal(store.getMemo(memo.id)?.source, 'phone')
    const saved = await call(server, `/v1/memos/${memo.id}`, { method: 'POST', token, body: { content: '改好了', baseRevision: memo.revision } })
    assert.equal(saved.status, 200)
    assert.equal(store.getMemo(memo.id)?.content, '改好了')
    assert.equal(store.getMemo(memo.id)?.status, 'active')
  } finally {
    await server.stop()
  }
})

test('已配对设备不受匿名次数限制，写失败的配对不消耗配对码也不留下设备', async () => {
  const { store, server, dir } = boot()
  await server.start()
  try {
    const code = server.issuePairCode().code
    const { mkdirSync, rmSync } = await import('node:fs')
    const { join } = await import('node:path')
    mkdirSync(join(dir, 'lot-data.json.tmp'))
    const failed = await call(server, '/v1/pair', { method: 'POST', body: { code, deviceName: '写失败' } })
    assert.equal(failed.status, 503)
    assert.equal(failed.text.includes(dir), false)
    assert.equal(failed.text.includes('lot-data'), false)
    assert.equal(store.listDeviceSummaries().length, 0)
    rmSync(join(dir, 'lot-data.json.tmp'), { recursive: true })
    const paired = await call(server, '/v1/pair', { method: 'POST', body: { code, deviceName: '写成功' } })
    assert.equal(paired.status, 200)
    const token = String(paired.json?.token)
    for (let i = 0; i < 31; i++) {
      const status = await call(server, '/v1/status', { token })
      assert.equal(status.status, 200)
    }
    let anonymous = 0
    for (let i = 0; i < 31; i++) {
      const status = await call(server, '/v1/status')
      anonymous = status.status
    }
    assert.equal(anonymous, 429)
  } finally {
    await server.stop()
  }
})

test('绑到 default 的 QQ 正文从现有对话回放，AppSecret 不出现', async () => {
  const { store, server } = boot()
  const appSecret = 'qq-app-secret-SHOULD-NOT-LEAK'
  store.saveSettings({
    ...store.getSettings(),
    qq: {
      ...store.getSettings().qq,
      official: { appId: 'app-1', appSecret }
    }
  })
  store.addMessage('default', 'user', '从 QQ 来的一句', { source: 'qq' })
  store.addMessage('default', 'assistant', '回到 QQ 的一句')
  await server.start()
  try {
    const issued = server.issuePairCode()
    const paired = await call(server, '/v1/pair', { method: 'POST', body: { code: issued.code, deviceName: '测试手机' } })
    const token = String(paired.json?.token)
    const convo = await call(server, '/v1/conversation', { token })
    assert.equal(convo.status, 200)
    assert.equal(convo.text.includes('从 QQ 来的一句'), true)
    assert.equal(convo.text.includes('"source":"qq"'), true)
    assert.equal(convo.text.includes(appSecret), false)
    assert.equal(convo.text.includes('/v1/pair'), false)
  } finally {
    await server.stop()
  }
})
