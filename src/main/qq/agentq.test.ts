import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { LotStore } from '../store/store'
import {
  AGENTQ_QUEUE_QQBOT,
  AGENTQ_TASK_ASYNC_MESSAGE,
  AGENTQ_TASK_DELAYED_REMINDER,
  AgentqApiError,
  AgentqClient,
  isDuplicateTaskError,
  isTaskNotCancellableError,
  isTaskNotFoundError
} from './agentqClient'
import type { QqSenders } from './egress'
import { acceptInbound } from './ingress'
import { buildReminderUniqueKey, parseReminderIntent } from './reminder'
import type { InboundEvent, QqSession } from './types'
import { QQ_FAILURE_TEXT } from './types'
import {
  AgentqWebhookServer,
  EVENT_TASK_ARCHIVED,
  EVENT_TASK_SUCCEEDED,
  HEADER_WEBHOOK_DELIVERY_ID,
  HEADER_WEBHOOK_EVENT,
  HEADER_WEBHOOK_SIGNATURE,
  HEADER_WEBHOOK_TIMESTAMP,
  signAgentqWebhookPayload
} from './webhook'

function tempStore(): LotStore {
  return new LotStore(mkdtempSync(join(tmpdir(), 'lot-agentq-')))
}

function session(adapter: 'official' | 'napcat', kind: 'user' | 'group', id: string): QqSession {
  return { adapter, kind, id }
}

function inboundEvent(partial: Partial<InboundEvent> & Pick<InboundEvent, 'adapter' | 'session'>): InboundEvent {
  return {
    messageId: 'm1',
    text: '你好',
    mentioned: partial.session.kind === 'group',
    ...partial
  }
}

interface RecordedRequest {
  method: string
  url: string
  headers: Record<string, string | string[] | undefined>
  bodyText: string
}

async function startMockHttpServer(
  t: TestContext,
  handler: (req: IncomingMessage, res: ServerResponse, bodyText: string, index: number) => void
): Promise<{ baseUrl: string; requests: RecordedRequest[] }> {
  const requests: RecordedRequest[] = []
  let counter = 0
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const bodyText = Buffer.concat(chunks).toString('utf8')
      const idx = counter++
      requests.push({
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        headers: req.headers,
        bodyText
      })
      handler(req, res, bodyText, idx)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  t.after(async () => {
    server.closeAllConnections?.()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  const addr = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    requests
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

test('2.1 AgentqClient 四个端点（healthz、enqueue、getTask、cancelTask）路径、方法、鉴权头、载荷及 404 TASK_NOT_FOUND 解析', async (t) => {
  const fakeToken = 'fake-token-placeholder-201'
  const mock = await startMockHttpServer(t, (req, res, bodyText) => {
    if (req.method === 'GET' && (req.url === '/healthz' || req.url === '/health')) {
      sendJson(res, 200, { status: 'ok' })
      return
    }
    if (req.method === 'POST' && (req.url === '/api/v1/tasks' || req.url === '/api/v1/queues/qqbot/tasks')) {
      const parsed = JSON.parse(bodyText) as Record<string, unknown>
      sendJson(res, 201, {
        task_id: 't_1001',
        queue: parsed.queue,
        type: parsed.type,
        state: parsed.process_at ? 'scheduled' : 'pending',
        max_retry: 3,
        retried: 0,
        unique_key: parsed.unique_key,
        callback_url: parsed.callback_url,
        created_at: '2026-11-18T08:00:00Z',
        next_process_at: (parsed.process_at as string) ?? '2026-11-18T08:00:00Z'
      })
      return
    }
    if (req.method === 'GET' && req.url === '/api/v1/queues/qqbot/tasks/t_1001') {
      sendJson(res, 200, {
        id: 't_1001',
        queue: 'qqbot',
        type: AGENTQ_TASK_ASYNC_MESSAGE,
        payload: { text: '你好' },
        state: 'pending',
        max_retry: 3,
        retried: 0,
        last_err: '',
        progress: 0,
        lease_token: 0,
        created_at: '2026-11-18T08:00:00Z',
        updated_at: '2026-11-18T08:00:00Z',
        next_process_at: '2026-11-18T08:00:00Z'
      })
      return
    }
    if (req.method === 'GET' && req.url === '/api/v1/queues/qqbot/tasks/t_acked') {
      sendJson(res, 404, {
        code: 'TASK_NOT_FOUND',
        message: 'task not found (or already completed/removed)',
        request_id: 'req-404-test'
      })
      return
    }
    if (req.method === 'POST' && req.url === '/api/v1/queues/qqbot/tasks/t_1001/cancel') {
      sendJson(res, 200, {
        canceled: true,
        queue: 'qqbot',
        task_id: 't_1001',
        previous_state: 'scheduled'
      })
      return
    }
    if (req.method === 'POST' && req.url === '/api/v1/queues/qqbot/tasks/t_active/cancel') {
      sendJson(res, 409, {
        code: 'TASK_NOT_CANCELLABLE',
        message: 'task in active state cannot be canceled',
        request_id: 'req-409-cancel'
      })
      return
    }
    sendJson(res, 404, { code: 'ROUTE_NOT_FOUND', message: 'not found', request_id: 'req-0' })
  })

  const client = new AgentqClient({
    baseUrl: mock.baseUrl,
    apiToken: fakeToken,
    baseDelayMs: 1
  })

  // 1. GET /healthz 免鉴权
  const healthy = await client.checkHealth()
  assert.equal(healthy, true)
  assert.equal(mock.requests[0]?.method, 'GET')
  assert.equal(mock.requests[0]?.url, '/healthz')
  assert.equal(mock.requests[0]?.headers['authorization'], undefined)

  // 2. POST /api/v1/tasks 携带 Bearer Token 与载荷
  const enqueued = await client.enqueueTask({
    queue: AGENTQ_QUEUE_QQBOT,
    type: AGENTQ_TASK_ASYNC_MESSAGE,
    payload: {
      message_id: 'm1',
      chat_type: 'private',
      sender_id: '10001',
      text: '你好'
    },
    unique_key: 'lot:msg:qq:official:m1',
    unique_ttl_seconds: 600,
    callback_url: 'http://127.0.0.1:19090/webhook/agentq',
    max_retry: 3
  })
  assert.equal(enqueued.task_id, 't_1001')
  assert.equal(enqueued.queue, 'qqbot')
  assert.equal(enqueued.state, 'pending')
  assert.equal(mock.requests[1]?.method, 'POST')
  assert.equal(mock.requests[1]?.url, '/api/v1/tasks')
  assert.equal(mock.requests[1]?.headers['authorization'], `Bearer ${fakeToken}`)
  const sentPayload = JSON.parse(mock.requests[1]?.bodyText ?? '{}') as Record<string, unknown>
  assert.equal(sentPayload.queue, 'qqbot')
  assert.equal(sentPayload.type, 'qqbot:message:async')
  assert.equal(sentPayload.unique_key, 'lot:msg:qq:official:m1')
  assert.equal(sentPayload.callback_url, 'http://127.0.0.1:19090/webhook/agentq')

  // 3. GET /api/v1/queues/{queue}/tasks/{id} 在途与 404 TASK_NOT_FOUND
  const snap = await client.getTask('qqbot', 't_1001')
  assert.equal(snap.id, 't_1001')
  assert.equal(snap.state, 'pending')
  assert.equal(mock.requests[2]?.headers['authorization'], `Bearer ${fakeToken}`)

  await assert.rejects(
    () => client.getTask('qqbot', 't_acked'),
    (err: unknown) => {
      assert.equal(isTaskNotFoundError(err), true)
      assert.equal((err as AgentqApiError).status, 404)
      assert.equal((err as AgentqApiError).code, 'TASK_NOT_FOUND')
      assert.equal((err as AgentqApiError).requestId, 'req-404-test')
      return true
    }
  )

  // 4. POST /api/v1/queues/{queue}/tasks/{id}/cancel 成功与 409 TASK_NOT_CANCELLABLE
  const canceled = await client.cancelTask('qqbot', 't_1001')
  assert.equal(canceled.canceled, true)
  assert.equal(canceled.previous_state, 'scheduled')
  assert.equal(mock.requests[4]?.method, 'POST')
  assert.equal(mock.requests[4]?.url, '/api/v1/queues/qqbot/tasks/t_1001/cancel')

  await assert.rejects(
    () => client.cancelTask('qqbot', 't_active'),
    (err: unknown) => {
      assert.equal(isTaskNotCancellableError(err), true)
      assert.equal((err as AgentqApiError).status, 409)
      assert.equal((err as AgentqApiError).code, 'TASK_NOT_CANCELLABLE')
      return true
    }
  )
})

test('2.2 AgentqClient 重试策略：503/429 退避重试后成功，401/409/422 仅请求 1 次即失败，超时中断，且错误与日志绝不含 apiToken', async (t) => {
  const fakeToken = 'fake-secret-token-never-print-202'
  const logs: string[] = []
  let mode: 'flaky_503_429' | 'err_401' | 'err_409' | 'err_422' | 'slow_timeout' = 'flaky_503_429'
  let modeAttempts = 0

  const mock = await startMockHttpServer(t, (_req, res) => {
    modeAttempts += 1
    if (mode === 'flaky_503_429') {
      if (modeAttempts === 1) {
        sendJson(res, 503, { code: 'SERVICE_UNAVAILABLE', message: `redis busy ${fakeToken}`, request_id: 'req-503' })
        return
      }
      if (modeAttempts === 2) {
        sendJson(res, 429, { code: 'RATE_LIMITED', message: 'rate limit exceeded', request_id: 'req-429' })
        return
      }
      sendJson(res, 201, {
        task_id: 't_recovered',
        queue: 'qqbot',
        type: AGENTQ_TASK_ASYNC_MESSAGE,
        state: 'pending',
        max_retry: 3,
        retried: 0,
        created_at: '2026-11-18T08:00:00Z',
        next_process_at: '2026-11-18T08:00:00Z'
      })
      return
    }
    if (mode === 'err_401') {
      sendJson(res, 401, { code: 'UNAUTHORIZED', message: `invalid token ${fakeToken}`, request_id: 'req-401' })
      return
    }
    if (mode === 'err_409') {
      sendJson(res, 409, { code: 'DUPLICATE_TASK', message: 'duplicate task: unique_key already exists', request_id: 'req-409' })
      return
    }
    if (mode === 'err_422') {
      sendJson(res, 422, { code: 'INVALID_PARAMETER', message: 'process_at and process_in_seconds are mutually exclusive', request_id: 'req-422' })
      return
    }
    if (mode === 'slow_timeout') {
      // 超出客户端单次超时时间仍不响应
      setTimeout(() => {
        if (!res.writableEnded) sendJson(res, 200, { ok: true })
      }, 150)
    }
  })

  const client = new AgentqClient({
    baseUrl: mock.baseUrl,
    apiToken: fakeToken,
    timeoutMs: 30,
    maxRetries: 2,
    baseDelayMs: 1,
    log: (line) => logs.push(line)
  })

  // 1) 503 -> 429 -> 201 重试后成功（共 3 次尝试）
  mode = 'flaky_503_429'
  modeAttempts = 0
  const recovered = await client.enqueueTask({
    queue: 'qqbot',
    type: AGENTQ_TASK_ASYNC_MESSAGE,
    payload: { message_id: 'm1', chat_type: 'private', sender_id: 'u1', text: 'hi' }
  })
  assert.equal(recovered.task_id, 't_recovered')
  assert.equal(modeAttempts, 3)

  // 2) 401 仅请求 1 次立即失败，且异常文本脱敏不含 fakeToken
  mode = 'err_401'
  modeAttempts = 0
  await assert.rejects(
    () =>
      client.enqueueTask({
        queue: 'qqbot',
        type: AGENTQ_TASK_ASYNC_MESSAGE,
        payload: { message_id: 'm2', chat_type: 'private', sender_id: 'u1', text: 'hi' }
      }),
    (err: unknown) => {
      assert.ok(err instanceof AgentqApiError)
      assert.equal(err.status, 401)
      assert.equal(err.code, 'UNAUTHORIZED')
      assert.equal(err.requestId, 'req-401')
      assert.equal(err.message.includes(fakeToken), false, '异常文本不得包含 apiToken')
      return true
    }
  )
  assert.equal(modeAttempts, 1, '401 不得重试')

  // 3) 409 DUPLICATE_TASK 仅请求 1 次立即失败
  mode = 'err_409'
  modeAttempts = 0
  await assert.rejects(
    () =>
      client.enqueueTask({
        queue: 'qqbot',
        type: AGENTQ_TASK_ASYNC_MESSAGE,
        payload: { message_id: 'm3', chat_type: 'private', sender_id: 'u1', text: 'hi' }
      }),
    (err: unknown) => {
      assert.equal(isDuplicateTaskError(err), true)
      return true
    }
  )
  assert.equal(modeAttempts, 1, '409 不得重试')

  // 4) 422 INVALID_PARAMETER 仅请求 1 次立即失败
  mode = 'err_422'
  modeAttempts = 0
  await assert.rejects(
    () =>
      client.enqueueTask({
        queue: 'qqbot',
        type: AGENTQ_TASK_ASYNC_MESSAGE,
        payload: { message_id: 'm4', chat_type: 'private', sender_id: 'u1', text: 'hi' }
      }),
    (err: unknown) => {
      assert.ok(err instanceof AgentqApiError)
      assert.equal(err.status, 422)
      assert.equal(err.code, 'INVALID_PARAMETER')
      return true
    }
  )
  assert.equal(modeAttempts, 1, '422 不得重试')

  // 5) 单次请求超时中断，重试 2 次后（共 3 次）抛出超时错误
  mode = 'slow_timeout'
  modeAttempts = 0
  await assert.rejects(
    () =>
      client.enqueueTask({
        queue: 'qqbot',
        type: AGENTQ_TASK_ASYNC_MESSAGE,
        payload: { message_id: 'm5', chat_type: 'private', sender_id: 'u1', text: 'hi' }
      }),
    /timeout/i
  )
  assert.equal(modeAttempts, 3, '超时应按 maxRetries=2 共尝试 3 次')

  // 6) 日志与客户端字符串绝不含 fakeToken
  assert.equal(logs.join('\n').includes(fakeToken), false, '日志绝不泄露 apiToken')
  assert.equal(String(client).includes(fakeToken), false)
})

test('3.1 parseReminderIntent 与 buildReminderUniqueKey：相对与日历时间解析、取消提醒意图及幂等键对齐', () => {
  const now = new Date('2026-11-18T16:12:00+08:00')

  // 1) 明早 8 点提醒我交周报
  const morning = parseReminderIntent('明早 8 点提醒我交周报', now)
  assert.ok(morning && morning.kind === 'schedule')
  assert.equal(morning.content, '交周报')
  assert.equal(Date.parse(morning.process_at), Date.parse('2026-11-19T08:00:00+08:00'))

  // 2) 明天下午 3 点半提醒我开评审会
  const afternoon = parseReminderIntent('明天下午 3 点半提醒我开评审会', now)
  assert.ok(afternoon && afternoon.kind === 'schedule')
  assert.equal(afternoon.content, '开评审会')
  assert.equal(Date.parse(afternoon.process_at), Date.parse('2026-11-19T15:30:00+08:00'))

  // 3) 30 分钟后提醒我关火
  const nowRel = new Date('2026-11-18T16:00:00+08:00')
  const rel = parseReminderIntent('30 分钟后提醒我关火', nowRel)
  assert.ok(rel && rel.kind === 'schedule')
  assert.equal(rel.content, '关火')
  assert.equal(rel.process_in_seconds, 1800)
  assert.equal(Date.parse(rel.process_at), Date.parse('2026-11-18T16:30:00+08:00'))

  // 4) 取消提醒意图
  const cancelByContent = parseReminderIntent('取消提醒 交周报', now)
  assert.ok(cancelByContent && cancelByContent.kind === 'cancel')
  assert.equal(cancelByContent.content, '交周报')

  const cancelById = parseReminderIntent('帮我取消提醒 t_202', now)
  assert.ok(cancelById && cancelById.kind === 'cancel')
  assert.equal(cancelById.taskId, 't_202')

  // 5) 普通对话不误判为提醒
  assert.equal(parseReminderIntent('你好，今天天气怎么样', now), null)
  assert.equal(parseReminderIntent('提醒我   ', now), null)

  // 6) buildReminderUniqueKey 幂等性与区分度
  const key1 = buildReminderUniqueKey({
    chatType: 'private',
    userId: '10001',
    processAt: '2026-11-19T08:00:00+08:00',
    content: '交周报'
  })
  const key2 = buildReminderUniqueKey({
    chatType: 'private',
    userId: '10001',
    processAt: '2026-11-19T00:00:00Z',
    content: '  交周报  '
  })
  assert.equal(key1, key2, '同一目标 UTC 秒与去空白正文生成完全相同的 unique_key')
  assert.match(key1, /^lot:reminder:[0-9a-f]{24}$/)

  const diffContentKey = buildReminderUniqueKey({
    chatType: 'private',
    userId: '10001',
    processAt: '2026-11-19T08:00:00+08:00',
    content: '买牛奶'
  })
  assert.notEqual(key1, diffContentKey)
})

test('3.2 延迟提醒入队返回 201 scheduled、重复提醒命中 409 DUPLICATE_TASK 不回退、取消 scheduled 任务释放 unique_key 后可重设', async (t) => {
  const activeUniqueKeys = new Map<string, string>()
  const tasksById = new Map<string, { uniqueKey: string; state: string }>()
  let seq = 200

  const mock = await startMockHttpServer(t, (req, res, bodyText) => {
    if (req.method === 'GET' && req.url === '/healthz') {
      sendJson(res, 200, { status: 'ok' })
      return
    }
    if (req.method === 'POST' && req.url === '/api/v1/tasks') {
      const body = JSON.parse(bodyText) as Record<string, unknown>
      const uk = String(body.unique_key ?? '')
      if (uk && activeUniqueKeys.has(uk)) {
        sendJson(res, 409, {
          code: 'DUPLICATE_TASK',
          message: 'duplicate task: unique_key already exists',
          request_id: 'req-dup-rem'
        })
        return
      }
      const taskId = `t_${++seq}`
      if (uk) activeUniqueKeys.set(uk, taskId)
      tasksById.set(taskId, { uniqueKey: uk, state: 'scheduled' })
      sendJson(res, 201, {
        task_id: taskId,
        queue: body.queue,
        type: body.type,
        state: 'scheduled',
        max_retry: 3,
        retried: 0,
        unique_key: uk,
        callback_url: body.callback_url,
        created_at: '2026-11-18T08:12:00Z',
        next_process_at: body.process_at
      })
      return
    }
    const cancelMatch = /^\/api\/v1\/queues\/qqbot\/tasks\/([^/]+)\/cancel$/.exec(req.url ?? '')
    if (req.method === 'POST' && cancelMatch) {
      const taskId = cancelMatch[1]!
      const found = tasksById.get(taskId)
      if (!found) {
        sendJson(res, 404, { code: 'TASK_NOT_FOUND', message: 'not found', request_id: 'req-404' })
        return
      }
      if (found.uniqueKey) activeUniqueKeys.delete(found.uniqueKey)
      tasksById.delete(taskId)
      sendJson(res, 200, {
        canceled: true,
        queue: 'qqbot',
        task_id: taskId,
        previous_state: 'scheduled'
      })
      return
    }
    sendJson(res, 404, { code: 'ROUTE_NOT_FOUND', message: 'not found', request_id: 'req-0' })
  })

  const store = tempStore()
  const userSession = session('official', 'user', '10001')
  store.saveSettings({
    ...store.getSettings(),
    qq: {
      ...store.getSettings().qq,
      enabled: true,
      allow: [userSession],
      agentq: {
        enabled: true,
        baseUrl: mock.baseUrl,
        apiToken: 'fake-token-302',
        webhookSecret: 'fake-secret-302',
        callbackPort: 19090,
        ackOnEnqueue: false
      }
    }
  })

  const sent: string[] = []
  const senders: QqSenders = {
    official: { send: (_s, text) => sent.push(text) },
    napcat: { send: () => undefined }
  }
  let syncRunCalls = 0
  const runChat = async (): Promise<void> => {
    syncRunCalls += 1
  }
  const fixedNow = new Date('2026-11-18T16:12:00+08:00')

  // 1) 首次设置提醒 -> 201 scheduled
  const ok1 = await acceptInbound(
    store,
    inboundEvent({ adapter: 'official', session: userSession, messageId: 'rem-1', text: '明早 8 点提醒我交周报' }),
    runChat,
    senders,
    { now: () => fixedNow }
  )
  assert.equal(ok1, true)
  assert.equal(syncRunCalls, 0, '不触发同步 runChat')
  assert.equal(sent.length, 1)
  assert.match(sent[0]!, /已设置提醒：交周报/)
  assert.ok(store.qqReturnByTask('t_201'))

  const enqueueReqBody = JSON.parse(mock.requests[1]!.bodyText) as Record<string, unknown>
  assert.equal(enqueueReqBody.queue, 'qqbot')
  assert.equal(enqueueReqBody.type, AGENTQ_TASK_DELAYED_REMINDER)
  assert.match(String(enqueueReqBody.unique_key), /^lot:reminder:[0-9a-f]{24}$/)

  // 2) 同一用户重复设置相同提醒 -> 409 DUPLICATE_TASK 幂等回复，不触发同步回退
  const ok2 = await acceptInbound(
    store,
    inboundEvent({ adapter: 'official', session: userSession, messageId: 'rem-2', text: '明早 8 点提醒我交周报' }),
    runChat,
    senders,
    { now: () => fixedNow }
  )
  assert.equal(ok2, true)
  assert.equal(syncRunCalls, 0, '409 DUPLICATE_TASK 不得触发同步 runChat 回退')
  assert.equal(sent.length, 2)
  assert.match(sent[1]!, /提醒已存在：交周报/)

  // 3) 取消未到期提醒 -> cancelTask 释放 unique_key 锁，随后可重新设置相同提醒
  const okCancel = await acceptInbound(
    store,
    inboundEvent({ adapter: 'official', session: userSession, messageId: 'rem-3', text: '取消提醒 交周报' }),
    runChat,
    senders,
    { now: () => fixedNow }
  )
  assert.equal(okCancel, true)
  assert.equal(syncRunCalls, 0)
  assert.match(sent[2]!, /已取消提醒：交周报/)

  const okReAdd = await acceptInbound(
    store,
    inboundEvent({ adapter: 'official', session: userSession, messageId: 'rem-4', text: '明早 8 点提醒我交周报' }),
    runChat,
    senders,
    { now: () => fixedNow }
  )
  assert.equal(okReAdd, true)
  assert.equal(syncRunCalls, 0)
  assert.match(sent[3]!, /已设置提醒：交周报/)
  assert.ok(store.qqReturnByTask('t_202'))
})

test('4.1 Webhook 接收端：仅绑定 127.0.0.1，HMAC 恒定时间验签、篡改/过期返回 401、Delivery-ID 重放返回 409、event_id 幂等去重', async (t) => {
  const store = tempStore()
  const fakeWebhookSecret = 'fake-webhook-secret-401-test'
  const userSession = session('official', 'user', '10001')
  store.rememberQqReturn({
    clientKey: 'qq:official:m-webhook-1',
    taskId: 't_w1',
    adapter: 'official',
    session: userSession
  })

  const sent: string[] = []
  const senders: QqSenders = {
    official: { send: (_s, text) => sent.push(text) },
    napcat: { send: () => undefined }
  }
  const fixedNow = new Date('2026-11-18T16:30:00Z')
  const nowSec = Math.floor(fixedNow.getTime() / 1000)

  const webhook = new AgentqWebhookServer({
    store,
    senders: () => senders,
    secret: () => fakeWebhookSecret,
    port: 0,
    now: () => fixedNow
  })
  const port = await webhook.start()
  t.after(async () => {
    await webhook.stop()
  })

  assert.equal(webhook.host, '127.0.0.1')
  assert.ok(port > 0)
  assert.equal(webhook.callbackUrl(), `http://127.0.0.1:${port}/webhook/agentq`)

  const validBody = JSON.stringify({
    event_id: 'evt_qqbot_t_w1_task.succeeded',
    event: EVENT_TASK_SUCCEEDED,
    task_id: 't_w1',
    queue: 'qqbot',
    type: AGENTQ_TASK_ASYNC_MESSAGE,
    state: 'completed',
    payload: {
      message_id: 'm-webhook-1',
      chat_type: 'private',
      sender_id: '10001',
      text: '你好',
      metadata: {
        lot_id: 'default',
        client_key: 'qq:official:m-webhook-1'
      }
    },
    result: {
      reply_text: '来自 AgentQ 的异步回复'
    }
  })

  // 1) 篡改请求体或错误签名 -> 401
  const badSig = signAgentqWebhookPayload(fakeWebhookSecret, String(nowSec), 'dlv-bad-1', '{"tampered":true}')
  const resTampered = await fetch(webhook.callbackUrl(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      [HEADER_WEBHOOK_EVENT]: EVENT_TASK_SUCCEEDED,
      [HEADER_WEBHOOK_TIMESTAMP]: String(nowSec),
      [HEADER_WEBHOOK_DELIVERY_ID]: 'dlv-bad-1',
      [HEADER_WEBHOOK_SIGNATURE]: badSig
    },
    body: validBody
  })
  assert.equal(resTampered.status, 401)
  assert.equal(sent.length, 0)

  // 2) 时间戳过期（超出 ±300s 窗口）-> 401
  const expiredTs = String(nowSec - 301)
  const expiredSig = signAgentqWebhookPayload(fakeWebhookSecret, expiredTs, 'dlv-expired-1', validBody)
  const resExpired = await fetch(webhook.callbackUrl(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      [HEADER_WEBHOOK_EVENT]: EVENT_TASK_SUCCEEDED,
      [HEADER_WEBHOOK_TIMESTAMP]: expiredTs,
      [HEADER_WEBHOOK_DELIVERY_ID]: 'dlv-expired-1',
      [HEADER_WEBHOOK_SIGNATURE]: expiredSig
    },
    body: validBody
  })
  assert.equal(resExpired.status, 401)
  assert.equal(sent.length, 0)

  // 3) 合法签名首次回调 -> 200 OK 且触发业务分发
  const validTs = String(nowSec)
  const validSig1 = signAgentqWebhookPayload(fakeWebhookSecret, validTs, 'dlv-ok-1', validBody)
  const resOk = await fetch(webhook.callbackUrl(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      [HEADER_WEBHOOK_EVENT]: EVENT_TASK_SUCCEEDED,
      [HEADER_WEBHOOK_TIMESTAMP]: validTs,
      [HEADER_WEBHOOK_DELIVERY_ID]: 'dlv-ok-1',
      [HEADER_WEBHOOK_SIGNATURE]: validSig1
    },
    body: validBody
  })
  assert.equal(resOk.status, 200)
  assert.deepEqual(sent, ['来自 AgentQ 的异步回复'])

  // 4) 窗口期内重放相同 Delivery-ID -> 409 Conflict 拦截
  const resReplay = await fetch(webhook.callbackUrl(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      [HEADER_WEBHOOK_EVENT]: EVENT_TASK_SUCCEEDED,
      [HEADER_WEBHOOK_TIMESTAMP]: validTs,
      [HEADER_WEBHOOK_DELIVERY_ID]: 'dlv-ok-1',
      [HEADER_WEBHOOK_SIGNATURE]: validSig1
    },
    body: validBody
  })
  assert.equal(resReplay.status, 409)
  assert.equal(sent.length, 1, 'Delivery-ID 重放不得再次发送消息')

  // 5) 新 Delivery-ID 重投相同 event_id -> 200 幂等跳过，业务仅执行 1 次
  const validSig2 = signAgentqWebhookPayload(fakeWebhookSecret, validTs, 'dlv-ok-2', validBody)
  const resIdempotent = await fetch(webhook.callbackUrl(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      [HEADER_WEBHOOK_EVENT]: EVENT_TASK_SUCCEEDED,
      [HEADER_WEBHOOK_TIMESTAMP]: validTs,
      [HEADER_WEBHOOK_DELIVERY_ID]: 'dlv-ok-2',
      [HEADER_WEBHOOK_SIGNATURE]: validSig2
    },
    body: validBody
  })
  assert.equal(resIdempotent.status, 200)
  assert.equal(sent.length, 1, '相同 event_id 重投仅触发一次业务处理')
})

test('4.2 Webhook 终态分发：task.succeeded 双模回复与到期提醒送回原会话，task.archived 死信只发固定短句且绝不泄露密钥', async (t) => {
  const store = tempStore()
  const customLot = store.createLot('专员', '负责跟进群提醒')
  const fakeWebhookSecret = 'fake-webhook-secret-402-never-leak'
  const fakeUpstreamSecret = 'sk-upstream-secret-402-never-leak'
  const groupSession = session('napcat', 'group', '88001')
  const privateSession = session('official', 'user', '10002')

  store.saveSettings({
    ...store.getSettings(),
    qq: {
      ...store.getSettings().qq,
      enabled: true,
      allow: [groupSession, privateSession],
      bindings: [{ ...groupSession, lotId: customLot.id }],
      agentq: {
        enabled: true,
        baseUrl: 'http://127.0.0.1:18081',
        apiToken: 'fake-api-token-402-never-leak',
        webhookSecret: fakeWebhookSecret,
        callbackPort: 0,
        ackOnEnqueue: false
      }
    }
  })

  store.rememberQqReturn({
    clientKey: 'qq:napcat:m-rem-1',
    taskId: 't_rem_1',
    adapter: 'napcat',
    session: groupSession
  })
  store.rememberQqReturn({
    clientKey: 'qq:official:m-dlq-1',
    taskId: 't_dlq_1',
    adapter: 'official',
    session: privateSession
  })
  store.rememberQqReturn({
    clientKey: 'qq:official:m-local-chat-1',
    taskId: 't_local_1',
    adapter: 'official',
    session: privateSession
  })

  const officialSent: Array<{ session: QqSession; text: string }> = []
  const napcatSent: Array<{ session: QqSession; text: string }> = []
  const logs: string[] = []
  const senders: QqSenders = {
    official: { send: (s, text) => officialSent.push({ session: s, text }) },
    napcat: { send: (s, text) => napcatSent.push({ session: s, text }) }
  }

  const fixedNow = new Date('2026-11-18T16:40:00Z')
  const nowSec = String(Math.floor(fixedNow.getTime() / 1000))

  const webhook = new AgentqWebhookServer({
    store,
    senders: () => senders,
    secret: () => fakeWebhookSecret,
    runChat: async (text, opts) => {
      store.addMessage(opts.lotId, 'user', text, { source: 'qq', client_key: opts.clientKey })
      store.addMessage(opts.lotId, 'assistant', `本地执行回复：${text}`)
    },
    port: 0,
    now: () => fixedNow,
    log: (line) => logs.push(line)
  })
  await webhook.start()
  t.after(async () => {
    await webhook.stop()
  })

  const postWebhook = async (eventName: string, deliveryId: string, payloadObj: unknown): Promise<Response> => {
    const raw = JSON.stringify(payloadObj)
    const sig = signAgentqWebhookPayload(fakeWebhookSecret, nowSec, deliveryId, raw)
    return fetch(webhook.callbackUrl(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [HEADER_WEBHOOK_EVENT]: eventName,
        [HEADER_WEBHOOK_TIMESTAMP]: nowSec,
        [HEADER_WEBHOOK_DELIVERY_ID]: deliveryId,
        [HEADER_WEBHOOK_SIGNATURE]: sig
      },
      body: raw
    })
  }

  // 1) 延迟提醒到期成功 -> 写入绑定 Lot 并发送 `⏰ 定时提醒：<content>` 到原 napcat 群会话
  const resRem = await postWebhook(EVENT_TASK_SUCCEEDED, 'dlv-402-1', {
    event_id: 'evt_qqbot_t_rem_1_task.succeeded',
    event: EVENT_TASK_SUCCEEDED,
    task_id: 't_rem_1',
    queue: 'qqbot',
    type: AGENTQ_TASK_DELAYED_REMINDER,
    state: 'completed',
    payload: {
      chat_type: 'group',
      user_id: '88001',
      group_id: '88001',
      content: '交周报',
      metadata: {
        lot_id: customLot.id,
        client_key: 'qq:napcat:m-rem-1'
      }
    },
    result: { delivered: true }
  })
  assert.equal(resRem.status, 200)
  assert.equal(napcatSent.length, 1)
  assert.deepEqual(napcatSent[0], { session: groupSession, text: '⏰ 定时提醒：交周报' })
  assert.equal(store.listMessages(customLot.id).some((m) => m.content === '⏰ 定时提醒：交周报'), true)

  // 2) 普通消息回调仅含 {"delivered": true} -> 双模触发本地 runChat 并回传
  const resLocal = await postWebhook(EVENT_TASK_SUCCEEDED, 'dlv-402-2', {
    event_id: 'evt_qqbot_t_local_1_task.succeeded',
    event: EVENT_TASK_SUCCEEDED,
    task_id: 't_local_1',
    queue: 'qqbot',
    type: AGENTQ_TASK_ASYNC_MESSAGE,
    state: 'completed',
    payload: {
      message_id: 'm-local-chat-1',
      chat_type: 'private',
      sender_id: '10002',
      text: '查一下进度',
      metadata: {
        lot_id: 'default',
        client_key: 'qq:official:m-local-chat-1'
      }
    },
    result: { delivered: true }
  })
  assert.equal(resLocal.status, 200)
  assert.equal(officialSent.length, 1)
  assert.deepEqual(officialSent[0], { session: privateSession, text: '本地执行回复：查一下进度' })

  // 3) 死信失败回调 task.archived 夹带上游敏感凭据 -> 仅发送 QQ_FAILURE_TEXT 固定短句，绝不泄露 error 或密钥
  const resDlq = await postWebhook(EVENT_TASK_ARCHIVED, 'dlv-402-3', {
    event_id: 'evt_qqbot_t_dlq_1_task.archived',
    event: EVENT_TASK_ARCHIVED,
    task_id: 't_dlq_1',
    queue: 'qqbot',
    type: AGENTQ_TASK_ASYNC_MESSAGE,
    state: 'archived',
    payload: {
      message_id: 'm-dlq-1',
      chat_type: 'private',
      sender_id: '10002',
      text: '这句会失败',
      metadata: {
        lot_id: 'default',
        client_key: 'qq:official:m-dlq-1'
      }
    },
    error: `upstream LLM failed with key=${fakeUpstreamSecret} webhook=${fakeWebhookSecret}`
  })
  assert.equal(resDlq.status, 200)
  assert.equal(officialSent.length, 2)
  assert.deepEqual(officialSent[1], { session: privateSession, text: QQ_FAILURE_TEXT })

  const allOutbound = [...officialSent.map((x) => x.text), ...napcatSent.map((x) => x.text)].join('\n')
  const allLogs = logs.join('\n')
  assert.equal(allOutbound.includes(fakeUpstreamSecret), false)
  assert.equal(allOutbound.includes(fakeWebhookSecret), false)
  assert.equal(allLogs.includes(fakeUpstreamSecret), false)
  assert.equal(allLogs.includes(fakeWebhookSecret), false)
})

test('5.1 普通白名单消息异步入队：关联 task_id、非白名单不入队、网关重投 409 DUPLICATE_TASK 不写重复消息、ackOnEnqueue 默认静默与可选开启', async (t) => {
  const seenUniqueKeys = new Set<string>()
  let seq = 500
  const mock = await startMockHttpServer(t, (req, res, bodyText) => {
    if (req.method === 'GET' && req.url === '/healthz') {
      sendJson(res, 200, { status: 'ok' })
      return
    }
    if (req.method === 'POST' && req.url === '/api/v1/tasks') {
      const body = JSON.parse(bodyText) as Record<string, unknown>
      const uk = String(body.unique_key ?? '')
      if (uk && seenUniqueKeys.has(uk)) {
        sendJson(res, 409, {
          code: 'DUPLICATE_TASK',
          message: 'duplicate task: unique_key already exists',
          request_id: 'req-dup-msg'
        })
        return
      }
      if (uk) seenUniqueKeys.add(uk)
      const taskId = `t_${++seq}`
      sendJson(res, 201, {
        task_id: taskId,
        queue: body.queue,
        type: body.type,
        state: 'pending',
        max_retry: 3,
        retried: 0,
        unique_key: uk,
        callback_url: body.callback_url,
        created_at: '2026-11-18T09:00:00Z',
        next_process_at: '2026-11-18T09:00:00Z'
      })
      return
    }
    sendJson(res, 404, { code: 'ROUTE_NOT_FOUND', message: 'not found', request_id: 'req-0' })
  })

  const store = tempStore()
  const allowUser = session('official', 'user', '10001')
  const allowGroup = session('napcat', 'group', '90001')
  store.saveSettings({
    ...store.getSettings(),
    qq: {
      ...store.getSettings().qq,
      enabled: true,
      allow: [allowUser, allowGroup],
      agentq: {
        enabled: true,
        baseUrl: mock.baseUrl,
        apiToken: 'fake-token-501',
        webhookSecret: 'fake-secret-501',
        callbackPort: 19090,
        ackOnEnqueue: false
      }
    }
  })

  const sent: string[] = []
  const senders: QqSenders = {
    official: { send: (_s, text) => sent.push(text) },
    napcat: { send: (_s, text) => sent.push(text) }
  }
  let syncRunCalls = 0
  const runChat = async (): Promise<void> => {
    syncRunCalls += 1
  }

  // 1) 非白名单用户或未 @ 群消息被拒绝，不向 AgentQ 发送任何请求
  const strangerOk = await acceptInbound(
    store,
    inboundEvent({ adapter: 'official', session: session('official', 'user', 'stranger'), messageId: 'm-stranger', text: '陌生人' }),
    runChat,
    senders
  )
  assert.equal(strangerOk, false)
  const unmentionedGroupOk = await acceptInbound(
    store,
    inboundEvent({ adapter: 'napcat', session: allowGroup, messageId: 'm-unmentioned', text: '没@', mentioned: false }),
    runChat,
    senders
  )
  assert.equal(unmentionedGroupOk, false)
  assert.equal(mock.requests.length, 0, '非白名单消息不得调用 AgentQ 接口')

  // 2) 白名单私聊消息异步入队，ackOnEnqueue=false 默认静默不发额外占位回复
  const msgEvent = inboundEvent({ adapter: 'official', session: allowUser, messageId: 'm-async-1', text: '帮我查一下今天日程' })
  const accepted1 = await acceptInbound(store, msgEvent, runChat, senders)
  assert.equal(accepted1, true)
  assert.equal(syncRunCalls, 0)
  assert.deepEqual(sent, [], '默认 ackOnEnqueue=false 不发送额外占位回复')

  const byTask = store.qqReturnByTask('t_501')
  const byKey = store.qqReturnByClientKey('qq:official:m-async-1')
  assert.ok(byTask)
  assert.deepEqual(byTask, byKey)

  const enqueueCalls = mock.requests.filter((r) => r.method === 'POST' && r.url === '/api/v1/tasks')
  assert.equal(enqueueCalls.length, 1)
  const body1 = JSON.parse(enqueueCalls[0]!.bodyText) as Record<string, unknown>
  assert.equal(body1.queue, 'qqbot')
  assert.equal(body1.type, AGENTQ_TASK_ASYNC_MESSAGE)
  assert.equal(body1.unique_key, 'lot:msg:qq:official:m-async-1')
  assert.equal(body1.callback_url, 'http://127.0.0.1:19090/webhook/agentq')

  // 3) 网关重复投递同一 messageId -> 409 DUPLICATE_TASK 幂等吸收，不重复写用户消息，也不回退同步 runChat
  const acceptedDup = await acceptInbound(store, msgEvent, runChat, senders)
  assert.equal(acceptedDup, true)
  assert.equal(syncRunCalls, 0)
  const userMsgs = store.listMessages('default').filter((m) => m.content === '帮我查一下今天日程')
  assert.equal(userMsgs.length, 1, '同一 clientKey 只写一条用户消息')

  // 4) 开启 ackOnEnqueue=true 时，新入站消息入队成功后发送简短确认
  store.saveSettings({
    ...store.getSettings(),
    qq: {
      ...store.getSettings().qq,
      agentq: {
        ...store.getSettings().qq.agentq,
        ackOnEnqueue: true
      }
    }
  })
  const acceptedAck = await acceptInbound(
    store,
    inboundEvent({ adapter: 'napcat', session: allowGroup, messageId: 'm-async-2', text: '群里问一句', mentioned: true }),
    runChat,
    senders
  )
  assert.equal(acceptedAck, true)
  assert.deepEqual(sent, ['已收到，正在处理。'])
})

test('5.2 AgentQ 不可用或入队异常时自动同步回退：未启用、/healthz 503/连接拒绝/超时、POST /api/v1/tasks 非 409 异常回退同步 runChat 并成功回复原会话，日志脱敏不含密钥', async (t) => {
  const fakeApiToken = 'fake-api-token-502-never-leak'
  const fakeWebhookSecret = 'fake-webhook-secret-502-never-leak'
  const logs: string[] = []

  let serverMode: 'health_503' | 'health_timeout' | 'enqueue_500' | 'enqueue_409' = 'health_503'

  const mock = await startMockHttpServer(t, (req, res) => {
    if (req.method === 'GET' && req.url === '/healthz') {
      if (serverMode === 'health_503') {
        sendJson(res, 503, {
          code: 'SERVICE_UNAVAILABLE',
          message: `redis down token=${fakeApiToken} secret=${fakeWebhookSecret}`,
          request_id: 'req-503-health'
        })
        return
      }
      if (serverMode === 'health_timeout') {
        setTimeout(() => {
          if (!res.writableEnded) sendJson(res, 200, { status: 'ok' })
        }, 120)
        return
      }
      sendJson(res, 200, { status: 'ok' })
      return
    }
    if (req.method === 'POST' && req.url === '/api/v1/tasks') {
      if (serverMode === 'enqueue_500') {
        sendJson(res, 500, {
          code: 'INTERNAL_ERROR',
          message: `enqueue failed token=${fakeApiToken} secret=${fakeWebhookSecret}`,
          request_id: 'req-500-enqueue'
        })
        return
      }
      if (serverMode === 'enqueue_409') {
        sendJson(res, 409, {
          code: 'DUPLICATE_TASK',
          message: 'duplicate task: unique_key already exists',
          request_id: 'req-409-enqueue'
        })
        return
      }
    }
    sendJson(res, 404, { code: 'ROUTE_NOT_FOUND', message: 'not found', request_id: 'req-0' })
  })

  // 准备一个已关闭的本地回环端口用于模拟连接被拒绝 (ECONNREFUSED)
  const closedServer = createServer()
  await new Promise<void>((resolve) => closedServer.listen(0, '127.0.0.1', () => resolve()))
  const closedPort = (closedServer.address() as AddressInfo).port
  await new Promise<void>((resolve) => closedServer.close(() => resolve()))
  const refusedBaseUrl = `http://127.0.0.1:${closedPort}`

  const store = tempStore()
  const allowUser = session('official', 'user', '10001')
  store.saveSettings({
    ...store.getSettings(),
    qq: {
      ...store.getSettings().qq,
      enabled: true,
      allow: [allowUser],
      agentq: {
        enabled: false,
        baseUrl: mock.baseUrl,
        apiToken: fakeApiToken,
        webhookSecret: fakeWebhookSecret,
        callbackPort: 19090,
        ackOnEnqueue: false
      }
    }
  })

  const sent: Array<{ session: QqSession; text: string }> = []
  const senders: QqSenders = {
    official: { send: (s, text) => sent.push({ session: s, text }) },
    napcat: { send: () => undefined }
  }

  let syncRunCalls = 0
  let shouldThrowInSync = false
  const runChat = async (text: string, opts: { lotId: string; allowDelegate: true; source: 'qq'; clientKey: string }): Promise<void> => {
    syncRunCalls += 1
    store.addMessage(opts.lotId, 'user', text, { source: 'qq', client_key: opts.clientKey })
    if (shouldThrowInSync) {
      throw new Error(`local model failed token=${fakeApiToken} secret=${fakeWebhookSecret}`)
    }
    store.addMessage(opts.lotId, 'assistant', `同步回退回复：${text}`)
  }

  const makeFastClient = (baseUrl: string): AgentqClient =>
    new AgentqClient({
      baseUrl,
      apiToken: fakeApiToken,
      healthTimeoutMs: 25,
      timeoutMs: 30,
      maxRetries: 1,
      baseDelayMs: 1,
      log: (line) => logs.push(line)
    })

  // 1) AgentQ 未启用 (enabled=false) -> 直接走同步 runChat 并成功回复原会话
  const reqCountBefore1 = mock.requests.length
  const ok1 = await acceptInbound(
    store,
    inboundEvent({ adapter: 'official', session: allowUser, messageId: 'm-fb-disabled', text: '未启用时的消息' }),
    runChat,
    senders,
    { log: (line) => logs.push(line) }
  )
  assert.equal(ok1, true)
  assert.equal(mock.requests.length, reqCountBefore1, 'AgentQ 未启用时不发起 HTTP 请求')
  assert.equal(syncRunCalls, 1)
  assert.deepEqual(sent.at(-1), { session: allowUser, text: '同步回退回复：未启用时的消息' })

  // 启用 AgentQ 进行后续故障回退验证
  store.saveSettings({
    ...store.getSettings(),
    qq: {
      ...store.getSettings().qq,
      agentq: {
        ...store.getSettings().qq.agentq,
        enabled: true
      }
    }
  })

  // 2) /healthz 返回 503 -> 自动回退同步 runChat 并成功回复原会话
  serverMode = 'health_503'
  const ok2 = await acceptInbound(
    store,
    inboundEvent({ adapter: 'official', session: allowUser, messageId: 'm-fb-503', text: '健康检查 503 的消息' }),
    runChat,
    senders,
    { client: makeFastClient(mock.baseUrl), log: (line) => logs.push(line) }
  )
  assert.equal(ok2, true)
  assert.equal(syncRunCalls, 2)
  assert.deepEqual(sent.at(-1), { session: allowUser, text: '同步回退回复：健康检查 503 的消息' })

  // 3) /healthz 连接被拒绝 (ECONNREFUSED) -> 自动回退同步 runChat 并成功回复原会话
  const ok3 = await acceptInbound(
    store,
    inboundEvent({ adapter: 'official', session: allowUser, messageId: 'm-fb-refused', text: '连接拒绝的消息' }),
    runChat,
    senders,
    { client: makeFastClient(refusedBaseUrl), log: (line) => logs.push(line) }
  )
  assert.equal(ok3, true)
  assert.equal(syncRunCalls, 3)
  assert.deepEqual(sent.at(-1), { session: allowUser, text: '同步回退回复：连接拒绝的消息' })

  // 4) /healthz 探活超时 -> 自动回退同步 runChat 并成功回复原会话
  serverMode = 'health_timeout'
  const ok4 = await acceptInbound(
    store,
    inboundEvent({ adapter: 'official', session: allowUser, messageId: 'm-fb-timeout', text: '探活超时的消息' }),
    runChat,
    senders,
    { client: makeFastClient(mock.baseUrl), log: (line) => logs.push(line) }
  )
  assert.equal(ok4, true)
  assert.equal(syncRunCalls, 4)
  assert.deepEqual(sent.at(-1), { session: allowUser, text: '同步回退回复：探活超时的消息' })

  // 5) /healthz 正常 (200)，但 POST /api/v1/tasks 抛出非 409 异常 (500) -> 自动回退同步 runChat 并成功回复原会话，且同一 clientKey 只留一条用户消息
  serverMode = 'enqueue_500'
  const ok5 = await acceptInbound(
    store,
    inboundEvent({ adapter: 'official', session: allowUser, messageId: 'm-fb-enqueue-500', text: '入队 500 的消息' }),
    runChat,
    senders,
    { client: makeFastClient(mock.baseUrl), log: (line) => logs.push(line) }
  )
  assert.equal(ok5, true)
  assert.equal(syncRunCalls, 5)
  assert.deepEqual(sent.at(-1), { session: allowUser, text: '同步回退回复：入队 500 的消息' })
  const userMsgs5 = store.listMessages('default').filter((m) => m.content === '入队 500 的消息')
  assert.equal(userMsgs5.length, 1, '回退同步路径后同一 clientKey 只保存一条用户消息')

  // 6) 409 DUPLICATE_TASK 幂等去重命中，不得触发同步 runChat 回退
  serverMode = 'enqueue_409'
  const sentBefore409 = sent.length
  const ok6 = await acceptInbound(
    store,
    inboundEvent({ adapter: 'official', session: allowUser, messageId: 'm-fb-dup-409', text: '重复投递 409 的消息' }),
    runChat,
    senders,
    { client: makeFastClient(mock.baseUrl), log: (line) => logs.push(line) }
  )
  assert.equal(ok6, true)
  assert.equal(syncRunCalls, 5, '409 DUPLICATE_TASK 不得触发同步回退')
  assert.equal(sent.length, sentBefore409)

  // 7) 回退至同步 runChat 后若本地模型也抛错（夹带敏感凭据），发送固定失败短句 QQ_FAILURE_TEXT 且不泄露密钥
  serverMode = 'enqueue_500'
  shouldThrowInSync = true
  const ok7 = await acceptInbound(
    store,
    inboundEvent({ adapter: 'official', session: allowUser, messageId: 'm-fb-sync-fail', text: '同步也失败的消息' }),
    runChat,
    senders,
    { client: makeFastClient(mock.baseUrl), log: (line) => logs.push(line) }
  )
  assert.equal(ok7, true)
  assert.equal(syncRunCalls, 6)
  assert.deepEqual(sent.at(-1), { session: allowUser, text: QQ_FAILURE_TEXT })

  // 8) 全程日志与出站文本脱敏校验：绝不含 apiToken 或 webhookSecret
  const allLogs = logs.join('\n')
  const allSent = sent.map((item) => item.text).join('\n')
  assert.ok(logs.some((line) => line.includes('回退同步 runChat')), '应记录回退同步 runChat 日志')
  assert.equal(allLogs.includes(fakeApiToken), false, '日志不得包含 apiToken')
  assert.equal(allLogs.includes(fakeWebhookSecret), false, '日志不得包含 webhookSecret')
  assert.equal(allSent.includes(fakeApiToken), false, '出站消息不得包含 apiToken')
  assert.equal(allSent.includes(fakeWebhookSecret), false, '出站消息不得包含 webhookSecret')
})





