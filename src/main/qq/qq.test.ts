import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { LotStore } from '../store/store'
import { connectIfNapcatUrl } from './address'
import { deliverLotLine, outboundBody, publishExecutionResult, reportFailure, type QqSenders } from './egress'
import { acceptInbound } from './ingress'
import { NapCatClient } from './napcat'
import { OfficialGateway } from './official'
import { parseOfficial, parseOneBot } from './parse'
import { applyBinding, gateInbound, qqClientKey, resolveLotId } from './rules'
import type { QqSocket } from './socket'
import type { InboundEvent, QqSession } from './types'
import { QQ_FAILURE_TEXT } from './types'

function tempStore(): LotStore {
  return new LotStore(mkdtempSync(join(tmpdir(), 'lot-qq-')))
}

function session(adapter: 'official' | 'napcat', kind: 'user' | 'group', id: string): QqSession {
  return { adapter, kind, id }
}

function event(partial: Partial<InboundEvent> & Pick<InboundEvent, 'adapter' | 'session'>): InboundEvent {
  return { messageId: 'm1', text: '你好', mentioned: partial.session.kind === 'group', ...partial }
}

test('官方和 OneBot 事件收成同一种入站，无文本和未 @ 的群不产生事件', () => {
  const officialPrivate = parseOfficial({ t: 'C2C_MESSAGE_CREATE', d: { id: 'o1', content: '你好', author: { user_openid: '10001' } } })
  assert.equal(officialPrivate?.adapter, 'official')
  assert.equal(officialPrivate?.session.kind, 'user')
  assert.equal(officialPrivate?.text, '你好')
  assert.equal(parseOfficial({ t: 'C2C_MESSAGE_CREATE', d: { id: 'o2', author: { user_openid: '10001' }, attachments: [{}] } }), null)

  const officialGroup = parseOfficial({ t: 'GROUP_AT_MESSAGE_CREATE', d: { id: 'o3', content: '在吗', group_openid: 'g-1' } })
  assert.equal(officialGroup?.mentioned, true)
  assert.equal(officialGroup?.session.kind, 'group')
  assert.equal(parseOfficial({ t: 'GROUP_MESSAGE_CREATE', d: { id: 'o4', content: '没点名', group_openid: 'g-1' } }), null)

  const napcatPrivate = parseOneBot({ post_type: 'message', message_type: 'private', message_id: 7, user_id: 10001, message: [{ type: 'text', data: { text: '你好' } }] }, null)
  assert.equal(napcatPrivate?.adapter, 'napcat')
  assert.equal(napcatPrivate?.session.id, '10001')
  assert.notEqual(officialPrivate?.adapter, napcatPrivate?.adapter)
  assert.equal(parseOneBot({ post_type: 'message', message_type: 'private', message_id: 8, user_id: 10001, message: [{ type: 'image', data: { file: 'a.jpg' } }] }, '10086'), null)

  const mentioned = parseOneBot({
    post_type: 'message',
    message_type: 'group',
    message_id: 9,
    group_id: 200,
    message: [{ type: 'at', data: { qq: '10086' } }, { type: 'text', data: { text: ' 在吗' } }]
  }, '10086')
  assert.equal(mentioned?.session.id, '200')
  assert.equal(mentioned?.mentioned, true)
  assert.equal(parseOneBot({
    post_type: 'message',
    message_type: 'group',
    message_id: 10,
    group_id: 200,
    message: [{ type: 'text', data: { text: '没点名' } }]
  }, '10086'), null)
})

test('白名单按适配器放行，拒绝时不调用对话入口', () => {
  const allow = [session('official', 'user', 'u1'), session('official', 'group', 'g1')]
  let calls = 0
  const chat = (): void => { calls += 1 }
  assert.equal(gateInbound(event({ adapter: 'official', session: session('official', 'user', 'u1'), mentioned: false }), allow, chat), true)
  assert.equal(gateInbound(event({ adapter: 'official', session: session('official', 'user', 'stranger') }), allow, chat), false)
  assert.equal(gateInbound(event({ adapter: 'official', session: session('official', 'group', 'g1'), mentioned: false }), allow, chat), false)
  assert.equal(gateInbound(event({ adapter: 'official', session: session('official', 'user', 'u1') }), [], chat), false)
  assert.equal(gateInbound(event({ adapter: 'napcat', session: session('napcat', 'user', 'u1') }), allow, chat), false)
  assert.equal(calls, 1)
})

test('绑定默认用 default，不存在的 Lot 不改原绑定，同一消息编号得到同一个 clientKey', () => {
  const user = session('official', 'user', 'u1')
  assert.equal(resolveLotId(user, []), 'default')
  const rebound = applyBinding([], user, 'lot-2', (id) => id === 'lot-2')
  assert.equal(resolveLotId(user, rebound), 'lot-2')
  const kept = applyBinding(rebound, user, 'missing', () => false)
  assert.deepEqual(kept, rebound)
  assert.equal(qqClientKey('official', 'm1'), qqClientKey('official', 'm1'))
  assert.equal(qqClientKey('official', 'm1').startsWith('qq:'), true)
})

test('NapCat 只接受 127.0.0.1 和 localhost，局域网地址不连接', () => {
  const connected: string[] = []
  const connect = (url: string): void => { connected.push(url) }
  assert.equal(connectIfNapcatUrl('ws://127.0.0.1', connect), true)
  assert.equal(connectIfNapcatUrl('ws://localhost', connect), true)
  assert.equal(connectIfNapcatUrl('ws://127.0.0.1:3001/onebot', connect), true)
  assert.equal(connectIfNapcatUrl('ws://192.168.1.20:3001', connect), false)
  assert.deepEqual(connected, ['ws://127.0.0.1/', 'ws://localhost/', 'ws://127.0.0.1:3001/onebot'])
})

interface FakeSocket extends QqSocket {
  url: string
  sent: string[]
  fireClose(): void
  feed(data: string): void
}

function fakeSockets(): { open: () => QqSocket; opened: FakeSocket[] } {
  const opened: FakeSocket[] = []
  return {
    opened,
    open() {
      let onClose = (): void => undefined
      let onMessage = (_data: string): void => undefined
      const sock: FakeSocket = {
        url: '',
        sent: [],
        connect(url: string) { this.url = url },
        send(data: string) { this.sent.push(data) },
        close() {},
        onMessage(cb: (data: string) => void) { onMessage = cb },
        onClose(cb: () => void) { onClose = cb },
        fireClose() { onClose() },
        feed(data: string) { onMessage(data) }
      }
      opened.push(sock)
      return sock
    }
  }
}

test('官方网关向外连接，不监听，断线后再次连接', async () => {
  const sockets = fakeSockets()
  let exchanges = 0
  const gateway = new OfficialGateway({
    settings: () => ({ enabled: true, appId: 'app-1', appSecret: 'official-secret' }),
    exchange: async (appId, appSecret) => {
      exchanges += 1
      assert.equal(appId, 'app-1')
      assert.equal(appSecret, 'official-secret')
      return { token: 'token-1', url: 'wss://gateway.example.test/websocket' }
    },
    open: () => sockets.open(),
    onEvent: () => undefined
  })
  await gateway.start()
  assert.equal(sockets.opened.length, 1)
  assert.equal(sockets.opened[0]?.url.startsWith('wss://'), true)
  assert.equal('listen' in sockets.opened[0]!, false)
  assert.equal(sockets.opened[0]?.sent.some((frame) => frame.includes('QQBot token-1')), true)
  sockets.opened[0]?.fireClose()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(sockets.opened.length, 2)
  assert.equal(sockets.opened[1]?.url.startsWith('wss://'), true)
  assert.equal('listen' in sockets.opened[1]!, false)
  assert.equal(exchanges, 2)
})

test('NapCat 不启动子进程，非回环不连接，登录号已知时未 @ 的群消息丢掉', () => {
  const source = readFileSync(new URL('./napcat.ts', import.meta.url), 'utf8')
  assert.equal(source.includes('child_process'), false)
  assert.equal(source.includes('spawn('), false)
  let launches = 0
  const blocked = fakeSockets()
  const blockedClient = new NapCatClient({
    settings: () => ({ enabled: true, napcat: { enabled: true, url: 'ws://192.168.1.8:3001', accessToken: '' } }),
    open: () => blocked.open(),
    onEvent: () => undefined,
    launch: () => { launches += 1 }
  })
  blockedClient.start()
  assert.equal(blocked.opened.length, 0)
  assert.equal(launches, 0)

  const sockets = fakeSockets()
  const seen: InboundEvent[] = []
  const client = new NapCatClient({
    settings: () => ({ enabled: true, napcat: { enabled: true, url: 'ws://127.0.0.1:3001', accessToken: '' } }),
    open: () => sockets.open(),
    onEvent: (item) => seen.push(item),
    launch: () => { launches += 1 }
  })
  client.start()
  assert.equal(launches, 0)
  assert.equal(sockets.opened.length, 1)
  assert.equal(sockets.opened[0]?.url.startsWith('ws://127.0.0.1:3001'), true)
  sockets.opened[0]?.feed(JSON.stringify({
    post_type: 'message',
    message_type: 'group',
    message_id: 1,
    group_id: 9,
    message: [{ type: 'at', data: { qq: '10086' } }, { type: 'text', data: { text: '早' } }]
  }))
  assert.equal(seen.length, 0)
  sockets.opened[0]?.feed(JSON.stringify({ echo: 'login', data: { user_id: 10086 } }))
  sockets.opened[0]?.feed(JSON.stringify({
    post_type: 'message',
    message_type: 'group',
    message_id: 2,
    group_id: 9,
    message: [{ type: 'text', data: { text: '没点名' } }]
  }))
  assert.equal(seen.length, 0)
  sockets.opened[0]?.feed(JSON.stringify({
    post_type: 'message',
    message_type: 'group',
    message_id: 3,
    group_id: 9,
    message: [{ type: 'at', data: { qq: '10086' } }, { type: 'text', data: { text: '在吗' } }]
  }))
  assert.equal(seen.length, 1)
  assert.equal(seen[0]?.text, '在吗')
})

test('出站失败只用固定短句，工具输出和密钥都不送出，超长正文会截断', () => {
  const store = tempStore()
  const secret = 'sk-real-SHOULD-NOT-LEAK'
  const appSecret = 'official-secret-SHOULD-NOT-LEAK'
  const napcatToken = 'napcat-token-SHOULD-NOT-LEAK'
  const sent: string[] = []
  const senders: QqSenders = {
    official: { send: (_session, text) => sent.push(text) },
    napcat: { send: () => undefined }
  }
  store.rememberQqReturn({
    clientKey: 'qq:official:m1',
    adapter: 'official',
    session: session('official', 'user', 'u1')
  })
  deliverLotLine(store, { clientKey: 'qq:official:m1' }, { role: 'tool', content: `工具输出 ${secret}` }, senders)
  assert.deepEqual(sent, [])
  reportFailure(store, 'qq:official:m1', senders, new Error(`${secret} ${appSecret} ${napcatToken} 工具输出`))
  assert.deepEqual(sent, [QQ_FAILURE_TEXT])
  const outbound = sent.join('\n')
  assert.equal(outbound.includes(secret), false)
  assert.equal(outbound.includes(appSecret), false)
  assert.equal(outbound.includes(napcatToken), false)
  const long = '啊'.repeat(2001)
  const body = outboundBody(long, 'official')
  assert.equal(body.endsWith('（已截断）'), true)
  assert.equal(body.length <= 2000, true)
})

test('白名单文本进入绑定的 Lot，重复投递不增加第二条，也不改当前打开的 Lot', async () => {
  const store = tempStore()
  const second = store.createLot('第二位', '负责窗边的事')
  const openLot = { id: 'default' }
  store.saveSettings({
    ...store.getSettings(),
    qq: {
      ...store.getSettings().qq,
      enabled: true,
      allow: [session('official', 'user', 'u1')],
      bindings: [{ ...session('official', 'user', 'u1'), lotId: second.id }]
    }
  })
  const lotsBefore = store.listLots().length
  const senders: QqSenders = { official: { send: () => undefined }, napcat: { send: () => undefined } }
  const inbound = event({ adapter: 'official', session: session('official', 'user', 'u1'), messageId: 'm9', text: '窗边那句' })
  const run = async (text: string, opts: { lotId: string; allowDelegate: true; source: 'qq'; clientKey: string }): Promise<void> => {
    assert.equal(opts.allowDelegate, true)
    assert.equal(opts.source, 'qq')
    assert.equal(opts.clientKey, qqClientKey('official', 'm9'))
    store.addMessage(opts.lotId, 'user', text, { source: opts.source, client_key: opts.clientKey })
  }
  assert.equal(await acceptInbound(store, inbound, run, senders), true)
  assert.equal(await acceptInbound(store, inbound, run, senders), true)
  const copied = store.listMessages(second.id).filter((item) => item.content === '窗边那句')
  assert.equal(copied.length, 1)
  assert.equal(copied[0]?.source, 'qq')
  assert.equal(store.listMessages('default').some((item) => item.content === '窗边那句'), false)
  assert.equal(store.listLots().length, lotsBefore)
  assert.equal(openLot.id, 'default')
})

test('QQ 开出的助手正文和执行结果送回原会话，桌面执行结果不送', async () => {
  const store = tempStore()
  store.saveSettings({
    ...store.getSettings(),
    qq: { ...store.getSettings().qq, enabled: true, allow: [session('official', 'user', 'u1')] }
  })
  const sent: string[] = []
  const senders: QqSenders = {
    official: { send: (_session, text) => sent.push(text) },
    napcat: { send: () => { throw new Error('送错适配器') } }
  }
  let qqTask = ''
  await acceptInbound(
    store,
    event({ adapter: 'official', session: session('official', 'user', 'u1'), messageId: 'm2', text: '帮我做' }),
    async (text, opts) => {
      store.addMessage(opts.lotId, 'user', text, { source: 'qq', client_key: opts.clientKey })
      store.addMessage(opts.lotId, 'tool', '工具原文不该出去', { tool_name: 'read_file' })
      store.addMessage(opts.lotId, 'assistant', '开始了')
      qqTask = store.createTask({ conversation_id: opts.lotId, kind: 'harness', title: '做', instruction: text, cwd: '/tmp' }).id
    },
    senders
  )
  publishExecutionResult(store, qqTask, '做完了', senders)
  const desktop = store.createTask({ conversation_id: 'default', kind: 'harness', title: '桌面', instruction: '桌面来的', cwd: '/tmp' })
  publishExecutionResult(store, desktop.id, '桌面结果', senders)
  assert.deepEqual(sent, ['开始了', '做完了'])
})
