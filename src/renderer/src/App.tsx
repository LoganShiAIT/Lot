import { useEffect, useRef, useState } from 'react'
import Shell from './Shell'
import { type Surface, type TaskView } from './shellState'
import { SubmitDraft } from '../../shared/submit-draft'
import type { LotView, Memo, Msg, QqFormState } from './types'

function visibleHistory(list: Msg[]): Msg[] {
  // 旧数据里的任务卡片不再显示；其余用户/助手消息原样保留
  return list.filter((message) => (message.role === 'user' || message.role === 'assistant') && message.kind !== 'task-card')
}

export default function App() {
  const [lots, setLots] = useState<LotView[]>([])
  const [openLotId, setOpenLotId] = useState('default')
  const [messages, setMessages] = useState<Msg[]>([])
  const [tasks, setTasks] = useState<Record<string, TaskView>>({})
  const [memos, setMemos] = useState<Memo[]>([])
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [toolLine, setToolLine] = useState('')
  const [modelName, setModelName] = useState('')
  const [needsKey, setNeedsKey] = useState(false)
  const [surface, setSurface] = useState<Surface>({ kind: 'conversation' })
  const [createOpen, setCreateOpen] = useState(false)
  const [dataWarning, setDataWarning] = useState('')
  const chatDraft = useRef(new SubmitDraft())
  const chatRequest = useRef<number | null>(null)

  useEffect(() => {
    if (!window.lot) return
    void window.lot.listLots().then((list) => setLots(list))
    void window.lot.getHistory('default').then((history) => {
      setMessages(visibleHistory(history))
    })
    void window.lot.listTasks().then((list) => {
      const map: Record<string, TaskView> = {}
      for (const task of list) map[task.id] = task
      setTasks(map)
    })
    void window.lot.listMemos().then(setMemos)
    void window.lot.getAppInfo().then((info) => setDataWarning(info.dataWarning ?? ''))
    void window.lot.getSettings().then((settings) => {
      const ready = Boolean(settings.model?.baseUrl && settings.model.model && settings.model.apiKey)
      setModelName(settings.model?.model ?? '')
      setNeedsKey(!ready)
      if (!ready) setSurface({ kind: 'settings' })
    })
  }, [])

  const openLot = (lotId: string): void => {
    setOpenLotId(lotId)
    setCreateOpen(false)
    setSurface({ kind: 'conversation' })
    if (!window.lot) return
    void window.lot.getHistory(lotId).then((history) => setMessages(visibleHistory(history)))
  }

  useEffect(() => {
    if (!window.lot) return
    const offDelta = window.lot.onDelta((lotId, delta) => {
      if (lotId !== openLotId) return
      setToolLine('')
      setMessages((prev) => {
        const next = [...prev]
        const last = next[next.length - 1]
        if (last && last.role === 'assistant' && last.kind === 'text' && !last.done) {
          next[next.length - 1] = { ...last, content: last.content + delta }
        } else {
          next.push({ conversation_id: lotId, role: 'assistant', content: delta, kind: 'text', done: false })
        }
        return next
      })
    })
    const offTool = window.lot.onTool((ev) => {
      if (ev.lotId && ev.lotId !== openLotId) return
      if (ev.phase === 'start') setToolLine(`调用 ${ev.name} ${ev.args ?? ''}`.slice(0, 160))
      else setToolLine('')
    })
    const offTask = window.lot.onTaskUpdate((task) => {
      setTasks((prev) => ({ ...prev, [task.id]: task }))
      // 任务状态变了，所属 Lot 的对话里也多了一条普通消息；打开着他就读一次
      void window.lot?.getHistory(task.conversation_id ?? 'default').then((history) => {
        if ((task.conversation_id ?? 'default') === openLotId) setMessages(visibleHistory(history))
      })
    })
    const offMemo = window.lot.onMemoUpdate((list) => setMemos(list))
    const offLots = window.lot.onLotsUpdate((list) => setLots(list))
    const offUser = window.lot.onUser((message) => {
      const lotId = message.conversation_id ?? 'default'
      if (lotId !== openLotId) return
      setMessages((prev) =>
        prev.some((item) => item.id === message.id) ? prev : [...prev, { ...message, kind: 'text', done: true }]
      )
    })
    const settleChat = (kind: 'success' | 'failure'): void => {
      const id = chatRequest.current
      if (id === null) return
      if (kind === 'success') chatDraft.current.success(id)
      else chatDraft.current.failure(id)
      chatRequest.current = null
      setStreaming(chatDraft.current.isPending())
      setInput(chatDraft.current.getText())
    }
    const offDone = window.lot.onDone(() => {
      settleChat('success')
      setToolLine('')
      setMessages((prev) => prev.map((m) => (m.role === 'assistant' && m.kind === 'text' ? { ...m, done: true } : m)))
    })
    const offError = window.lot.onError((lotId, msg) => {
      settleChat('failure')
      if (lotId !== openLotId) return
      setMessages((prev) => [...prev, { conversation_id: lotId, role: 'assistant', content: `[错误] ${msg}`, kind: 'text', done: true }])
    })
    const offUi = window.lot.onUiOpen((target) => {
      if (target === 'settings') setSurface({ kind: 'settings' })
      if (target.startsWith('lot:')) openLot(target.slice('lot:'.length))
    })
    return () => {
      offUser()
      offDelta()
      offTool()
      offTask()
      offMemo()
      offLots()
      offDone()
      offError()
      offUi()
    }
  }, [openLotId])

  const taskList = Object.values(tasks)
  const send = (): void => {
    if (!chatDraft.current.getText().trim() || chatDraft.current.isPending()) return
    const snap = chatDraft.current.begin(() => crypto.randomUUID())
    chatRequest.current = snap.id
    setStreaming(true)
    setCreateOpen(false)
    setSurface({ kind: 'conversation' })
    window.lot.sendChat(snap.text.trim(), openLotId, snap.memoId ?? undefined, snap.clientKey)
  }

  const createLot = async (name: string, background: string): Promise<{ ok: boolean; detail?: string }> => {
    if (!window.lot) return { ok: false, detail: '未连接' }
    const result = await window.lot.createLot(name, background)
    if (result.ok && result.lot) {
      setCreateOpen(false)
      openLot(result.lot.id)
    }
    return result
  }

  return (
    <Shell
      lots={lots}
      openLotId={openLotId}
      messages={messages}
      tasks={taskList}
      memos={memos}
      modelName={modelName}
      input={input}
      streaming={streaming}
      toolLine={toolLine}
      surface={surface}
      createOpen={createOpen}
      needsKey={needsKey}
      dataWarning={dataWarning}
      settings={
        <SettingsPanel
          lots={lots}
          onClose={() => setSurface({ kind: 'conversation' })}
          onSaved={(name) => {
            setModelName(name)
            setNeedsKey(false)
          }}
        />
      }
      onInput={setInput}
      onSend={send}
      onOpenLot={openLot}
      onToggleCreate={() => setCreateOpen((value) => !value)}
      onCreateLot={createLot}
      onOpenSettings={() => {
        setCreateOpen(false)
        setSurface({ kind: 'settings' })
      }}
      onCompleteMemo={(id) => {
        void window.lot?.completeMemo(id)
      }}
      onStop={(taskId) => window.lot?.stopTask(taskId) ?? Promise.resolve({ ok: false, detail: '未连接' })}
    />
  )
}

const PROVIDER_PRESETS: Record<string, { label: string; baseUrl: string; model: string; hint: string }> = {
  custom: { label: '自定义（OpenAI 兼容）', baseUrl: '', model: '', hint: '模型名' },
  deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', hint: 'deepseek-chat / deepseek-reasoner' },
  openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5.2', hint: '模型名' }
}

function SettingsPanel({ lots, onClose, onSaved }: { lots: LotView[]; onClose: () => void; onSaved: (modelName: string) => void }) {
  const [provider, setProvider] = useState('deepseek')
  const [baseUrl, setBaseUrl] = useState(PROVIDER_PRESETS.deepseek.baseUrl)
  const [model, setModel] = useState(PROVIDER_PRESETS.deepseek.model)
  const [apiKey, setApiKey] = useState('')
  const [harnessCommand, setHarnessCommand] = useState('')
  const [qq, setQq] = useState<QqFormState>(emptyQqForm())
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (typeof window === 'undefined' || !window.lot) return
    void window.lot.getSettings().then((settings) => {
      if (settings.model) {
        setBaseUrl(settings.model.baseUrl)
        setModel(settings.model.model)
        setApiKey(settings.model.apiKey ?? '')
        const matched = Object.entries(PROVIDER_PRESETS).find(([, preset]) => preset.baseUrl && preset.baseUrl === settings.model!.baseUrl)
        setProvider(matched ? matched[0] : 'custom')
      }
      setHarnessCommand(settings.harness?.command ?? '')
      if (settings.qq) setQq(qqFormFromSettings(settings.qq))
    })
  }, [])

  const applyPreset = (key: string): void => {
    setProvider(key)
    const preset = PROVIDER_PRESETS[key]
    if (preset.baseUrl) {
      setBaseUrl(preset.baseUrl)
      setModel(preset.model)
    }
  }

  const save = async (): Promise<void> => {
    if (!window.lot) return
    setSaving(true)
    await window.lot.saveSettings({
      model: { baseUrl, model, apiKey },
      harness: { command: harnessCommand.trim() },
      qq: qqFormToSettings(qq)
    })
    setSaving(false)
    onSaved(model)
    onClose()
  }

  return (
    <div className="settings">
      <div className="field">
        <label>服务商</label>
        <select value={provider} onChange={(event) => applyPreset(event.target.value)}>
          {Object.entries(PROVIDER_PRESETS).map(([key, preset]) => (
            <option key={key} value={key}>{preset.label}</option>
          ))}
        </select>
      </div>
      <div className="field">
        <label>Base URL</label>
        <input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://api.deepseek.com/v1" />
      </div>
      <div className="field">
        <label>模型名</label>
        <input value={model} onChange={(event) => setModel(event.target.value)} placeholder={PROVIDER_PRESETS[provider].hint} />
      </div>
      <div className="field">
        <label>API Key</label>
        <input type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="sk-…" autoComplete="off" />
      </div>
      <div className="field">
        <label>执行宿主命令</label>
        <input value={harnessCommand} onChange={(event) => setHarnessCommand(event.target.value)} placeholder="/绝对路径/dsh" />
      </div>
      <QqSettingsFields value={qq} lots={lots} onChange={setQq} />
      <div className="settings-actions">
        <button type="button" className="send" onClick={() => void save()} disabled={saving || !baseUrl || !model || !apiKey}>
          {saving ? '保存中…' : '保存'}
        </button>
        <button type="button" className="ghost" onClick={onClose}>取消</button>
      </div>
    </div>
  )
}

export function isLoopbackAgentqBaseUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim()
  if (!trimmed) return true
  try {
    const parsed = new URL(trimmed)
    const host = parsed.hostname.toLowerCase()
    return host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1'
  } catch {
    return false
  }
}

export function emptyQqForm(): QqFormState {
  return {
    enabled: false,
    appId: '',
    appSecret: '',
    napcatEnabled: false,
    napcatUrl: '',
    napcatToken: '',
    allow: [],
    bindings: [],
    agentqEnabled: false,
    agentqBaseUrl: 'http://127.0.0.1:18081',
    agentqApiToken: '',
    agentqWebhookSecret: '',
    agentqCallbackPort: 19090,
    agentqAckOnEnqueue: false
  }
}

export function qqFormFromSettings(qq: NonNullable<QqFormState['stored']>): QqFormState {
  return {
    enabled: qq.enabled,
    appId: qq.official.appId,
    appSecret: qq.official.appSecret ? '********' : '',
    napcatEnabled: qq.napcat.enabled,
    napcatUrl: qq.napcat.url,
    napcatToken: qq.napcat.accessToken ? '********' : '',
    allow: qq.allow,
    bindings: qq.bindings,
    agentqEnabled: qq.agentq?.enabled ?? false,
    agentqBaseUrl: qq.agentq?.baseUrl || 'http://127.0.0.1:18081',
    agentqApiToken: qq.agentq?.apiToken ? '********' : '',
    agentqWebhookSecret: qq.agentq?.webhookSecret ? '********' : '',
    agentqCallbackPort: qq.agentq?.callbackPort ?? 19090,
    agentqAckOnEnqueue: qq.agentq?.ackOnEnqueue ?? false
  }
}

export function qqFormToSettings(form: QqFormState): NonNullable<QqFormState['stored']> {
  return {
    enabled: form.enabled,
    official: { appId: form.appId, appSecret: form.appSecret },
    napcat: { enabled: form.napcatEnabled, url: form.napcatUrl, accessToken: form.napcatToken },
    allow: form.allow,
    bindings: form.bindings,
    agentq: {
      enabled: form.agentqEnabled,
      baseUrl: form.agentqBaseUrl.trim() || 'http://127.0.0.1:18081',
      apiToken: form.agentqApiToken,
      webhookSecret: form.agentqWebhookSecret,
      callbackPort: form.agentqCallbackPort,
      ackOnEnqueue: form.agentqAckOnEnqueue
    }
  }
}

export function QqSettingsFields({
  value,
  lots,
  onChange
}: {
  value: QqFormState
  lots: { id: string; name: string }[]
  onChange: (next: QqFormState) => void
}) {
  const [draftAdapter, setDraftAdapter] = useState<QqFormState['allow'][number]['adapter']>('official')
  const [draftKind, setDraftKind] = useState<QqFormState['allow'][number]['kind']>('user')
  const [draftId, setDraftId] = useState('')

  const addAllow = (): void => {
    const id = draftId.trim()
    if (!id) return
    onChange({ ...value, allow: [...value.allow, { adapter: draftAdapter, kind: draftKind, id }] })
    setDraftId('')
  }

  return (
    <div className="field" data-qq-settings="true">
      <label>
        <input type="checkbox" checked={value.enabled} onChange={(event) => onChange({ ...value, enabled: event.target.checked })} />
        QQ
      </label>
      <label>官方 AppID</label>
      <input value={value.appId} onChange={(event) => onChange({ ...value, appId: event.target.value })} autoComplete="off" />
      <label>官方 AppSecret</label>
      <input type="password" value={value.appSecret} onChange={(event) => onChange({ ...value, appSecret: event.target.value })} placeholder="********" autoComplete="off" />
      <label>
        <input type="checkbox" checked={value.napcatEnabled} onChange={(event) => onChange({ ...value, napcatEnabled: event.target.checked })} />
        NapCat
      </label>
      <p className="task-feedback">NapCat 不是官方客户端，账号可能被封，只应使用专用小号。</p>
      <label>NapCat 地址</label>
      <input value={value.napcatUrl} onChange={(event) => onChange({ ...value, napcatUrl: event.target.value })} placeholder="ws://127.0.0.1:3001" autoComplete="off" />
      <label>NapCat 访问令牌</label>
      <input type="password" value={value.napcatToken} onChange={(event) => onChange({ ...value, napcatToken: event.target.value })} placeholder="********" autoComplete="off" />
      <label>
        <input type="checkbox" checked={value.agentqEnabled} onChange={(event) => onChange({ ...value, agentqEnabled: event.target.checked })} />
        AgentQ 异步队列
      </label>
      <label>AgentQ 服务地址</label>
      <input
        value={value.agentqBaseUrl}
        onChange={(event) => onChange({ ...value, agentqBaseUrl: event.target.value })}
        placeholder="http://127.0.0.1:18081"
        autoComplete="off"
      />
      {!isLoopbackAgentqBaseUrl(value.agentqBaseUrl) && (
        <p className="task-feedback">
          桌面端本地 Webhook 仅监听 127.0.0.1 回环地址，位于私有网络时无法被远程 AgentQ 直接回调，需配置受控内网穿透隧道。
        </p>
      )}
      <label>AgentQ API Token</label>
      <input
        type="password"
        value={value.agentqApiToken}
        onChange={(event) => onChange({ ...value, agentqApiToken: event.target.value })}
        placeholder="********"
        autoComplete="off"
      />
      <label>AgentQ Webhook 签名密钥</label>
      <input
        type="password"
        value={value.agentqWebhookSecret}
        onChange={(event) => onChange({ ...value, agentqWebhookSecret: event.target.value })}
        placeholder="********"
        autoComplete="off"
      />
      <label>AgentQ 本地回调端口</label>
      <input
        type="number"
        value={value.agentqCallbackPort}
        onChange={(event) => {
          const parsed = Number.parseInt(event.target.value, 10)
          onChange({
            ...value,
            agentqCallbackPort: Number.isInteger(parsed) && parsed > 0 && parsed <= 65535 ? parsed : 19090
          })
        }}
        placeholder="19090"
      />
      <label>
        <input
          type="checkbox"
          checked={value.agentqAckOnEnqueue}
          onChange={(event) => onChange({ ...value, agentqAckOnEnqueue: event.target.checked })}
        />
        AgentQ 入队即时回执
      </label>
      <label>白名单</label>
      <div className="settings-actions">
        <select value={draftAdapter} onChange={(event) => setDraftAdapter(event.target.value as QqFormState['allow'][number]['adapter'])}>
          <option value="official">官方</option>
          <option value="napcat">NapCat</option>
        </select>
        <select value={draftKind} onChange={(event) => setDraftKind(event.target.value as QqFormState['allow'][number]['kind'])}>
          <option value="user">用户</option>
          <option value="group">群</option>
        </select>
        <input value={draftId} onChange={(event) => setDraftId(event.target.value)} placeholder="标识" />
        <button type="button" className="ghost" onClick={addAllow}>加入</button>
      </div>
      {value.allow.map((item, index) => (
        <div key={`${item.adapter}-${item.kind}-${item.id}-${index}`}>
          <span>{item.adapter} {item.kind} {item.id}</span>
          <button type="button" className="ghost" onClick={() => onChange({ ...value, allow: value.allow.filter((_, at) => at !== index) })}>移除</button>
        </div>
      ))}
      <label>会话绑定</label>
      {value.allow.map((item, index) => {
        const binding = value.bindings.find((row) => row.adapter === item.adapter && row.kind === item.kind && row.id === item.id)
        return (
          <div key={`bind-${item.adapter}-${item.kind}-${item.id}-${index}`}>
            <span>{item.adapter} {item.kind} {item.id}</span>
            <select
              value={binding?.lotId ?? 'default'}
              onChange={(event) => {
                const lotId = event.target.value
                const rest = value.bindings.filter((row) => !(row.adapter === item.adapter && row.kind === item.kind && row.id === item.id))
                onChange({ ...value, bindings: [...rest, { ...item, lotId }] })
              }}
            >
              {lots.map((lot) => (
                <option key={lot.id} value={lot.id}>{lot.name}</option>
              ))}
            </select>
          </div>
        )
      })}
    </div>
  )
}
