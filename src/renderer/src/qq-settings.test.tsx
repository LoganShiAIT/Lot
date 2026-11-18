import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { mergeSettings } from '../../main/store/store'
import { QqSettingsFields, emptyQqForm, qqFormFromSettings, qqFormToSettings } from './App'

test('设置里看得到 QQ，NapCat 关闭时警告仍在开关旁，空对话不新增说明', () => {
  const html = renderToStaticMarkup(
    <QqSettingsFields
      value={{ ...emptyQqForm(), allow: [{ adapter: 'official', kind: 'user', id: 'u1' }] }}
      lots={[{ id: 'default', name: 'Lot' }, { id: 'lot-2', name: '第二位' }]}
      onChange={() => undefined}
    />
  )
  assert.equal(html.includes('官方 AppID'), true)
  assert.equal(html.includes('官方 AppSecret'), true)
  assert.equal(html.includes('type="password"'), true)
  assert.equal(html.includes('NapCat 不是官方客户端，账号可能被封，只应使用专用小号。'), true)
  assert.equal(html.includes('checked'), false)
  assert.equal(html.includes('>Lot<'), true)
  assert.equal(html.includes('>第二位<'), true)
  assert.equal(html.includes('value="lot-2"'), true)
  const shell = readFileSync(new URL('./Shell.tsx', import.meta.url), 'utf8')
  assert.equal(shell.includes('NapCat'), false)
  assert.equal(shell.includes('写给 Lot'), true)
  assert.equal(shell.includes('想先讨论'), false)
})

test('渲染侧保存时，密码框里的占位符不覆盖原密钥，非回环 AgentQ 地址展示本地回调限制提示', () => {
  const prev = mergeSettings({ model: null }, {
    qq: {
      enabled: true,
      official: { appId: 'app-1', appSecret: 'official-secret' },
      napcat: { enabled: false, url: 'ws://127.0.0.1:3001', accessToken: 'napcat-token' },
      allow: [],
      bindings: [],
      agentq: {
        enabled: true,
        baseUrl: 'http://127.0.0.1:18081',
        apiToken: 'fake-agentq-token-ui',
        webhookSecret: 'fake-webhook-secret-ui',
        callbackPort: 19090,
        ackOnEnqueue: false
      }
    }
  })
  const loadedForm = qqFormFromSettings(prev.qq!)
  assert.equal(loadedForm.appSecret, '********')
  assert.equal(loadedForm.napcatToken, '********')
  assert.equal(loadedForm.agentqApiToken, '********')
  assert.equal(loadedForm.agentqWebhookSecret, '********')
  const next = mergeSettings(prev, { qq: qqFormToSettings(loadedForm) })
  assert.equal(next.qq?.official.appSecret, 'official-secret')
  assert.equal(next.qq?.napcat.accessToken, 'napcat-token')
  assert.equal(next.qq?.agentq.apiToken, 'fake-agentq-token-ui')
  assert.equal(next.qq?.agentq.webhookSecret, 'fake-webhook-secret-ui')
  assert.equal(next.remote?.allowPhoneChat, false)

  const loopbackHtml = renderToStaticMarkup(
    <QqSettingsFields
      value={{ ...emptyQqForm(), agentqBaseUrl: 'http://127.0.0.1:18081' }}
      lots={[{ id: 'default', name: 'Lot' }]}
      onChange={() => undefined}
    />
  )
  assert.equal(loopbackHtml.includes('AgentQ 异步队列'), true)
  assert.equal(loopbackHtml.includes('AgentQ API Token'), true)
  assert.equal(loopbackHtml.includes('AgentQ Webhook 签名密钥'), true)
  assert.equal(loopbackHtml.includes('无法被远程 AgentQ 直接回调'), false)

  const remoteHtml = renderToStaticMarkup(
    <QqSettingsFields
      value={{ ...emptyQqForm(), agentqBaseUrl: 'http://10.0.0.8:18081' }}
      lots={[{ id: 'default', name: 'Lot' }]}
      onChange={() => undefined}
    />
  )
  assert.equal(remoteHtml.includes('无法被远程 AgentQ 直接回调'), true)
})
