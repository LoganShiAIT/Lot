import { useEffect, useRef, useState } from 'react'
import { SubmitDraft } from '../../shared/submit-draft'
import { MemoRail } from './MemoRail'
import { PhonePanel } from './PhonePanel'
import { TaskStrip } from './TaskStrip'
import { platformLabel, STATUS_LABEL, type Memo, type Msg, type Task } from './types'

export default function App() {
  const [messages, setMessages] = useState<Msg[]>([])
  const [tasks, setTasks] = useState<Record<string, Task>>({})
  const [memos, setMemos] = useState<Memo[]>([])
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [toolLine, setToolLine] = useState('')
  const [showSettings, setShowSettings] = useState(false)
  const [showPhone, setShowPhone] = useState(false)
  const [railOpen, setRailOpen] = useState(true)
  const [modelReady, setModelReady] = useState(false)
  const [platform, setPlatform] = useState('')
  const [pendingMemoId, setPendingMemoId] = useState<string | null>(null)
  const [dataWarning, setDataWarning] = useState('')
  const [memoFocus, setMemoFocus] = useState(0)
  const chatDraft = useRef(new SubmitDraft())
  const chatRequest = useRef<number | null>(null)
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void window.lot.getHistory().then((history) => {
      setMessages(history.filter((m) => m.role === 'user' || m.role === 'assistant').map((m) => ({ ...m, done: true })))
    })
    void window.lot.listTasks().then((list) => {
      const map: Record<string, Task> = {}
      for (const t of list) map[t.id] = t
      setTasks(map)
    })
    void window.lot.listMemos().then(setMemos)
    void window.lot.isModelConfigured().then(setModelReady)
    void window.lot.getAppInfo().then((info) => {
      setPlatform(info.platform)
      setDataWarning(info.dataWarning ?? '')
    })
  }, [])

  useEffect(() => {
    const offDelta = window.lot.onDelta((delta) => {
      setToolLine('')
      setMessages((prev) => {
        const next = [...prev]
        const last = next[next.length - 1]
        if (last && last.role === 'assistant' && last.kind === 'text' && !last.done) {
          next[next.length - 1] = { ...last, content: last.content + delta }
        } else {
          next.push({ role: 'assistant', content: delta, kind: 'text', done: false })
        }
        return next
      })
    })
    const offTool = window.lot.onTool((ev) => {
      if (ev.phase === 'start') setToolLine(`调用 ${ev.name} ${ev.args ?? ''}`.slice(0, 160))
      else setToolLine('')
    })
    const offTask = window.lot.onTaskUpdate((t) => setTasks((prev) => ({ ...prev, [t.id]: t })))
    const offMemo = window.lot.onMemoUpdate((list) => setMemos(list))
    const offUser = window.lot.onUser((message) => {
      setMessages((prev) => (prev.some((item) => item.id === message.id) ? prev : [...prev, { ...message, kind: 'text', done: true }]))
    })
    const settleChat = (kind: 'success' | 'failure'): void => {
      const id = chatRequest.current
      if (id === null) return
      if (kind === 'success') chatDraft.current.success(id)
      else chatDraft.current.failure(id)
      chatRequest.current = null
      setStreaming(chatDraft.current.isPending())
      setInput(chatDraft.current.getText())
      setPendingMemoId(chatDraft.current.getMemoId())
    }
    const offDone = window.lot.onDone(() => {
      settleChat('success')
      setToolLine('')
      setMessages((prev) => prev.map((m) => (m.role === 'assistant' && m.kind === 'text' ? { ...m, done: true } : m)))
    })
    const offError = window.lot.onError((msg) => {
      settleChat('failure')
      setMessages((prev) => [...prev, { role: 'assistant', content: `[错误] ${msg}`, kind: 'text' }])
    })
    const offUi = window.lot.onUiOpen((target) => {
      if (target === 'settings') setShowSettings(true)
      if (target === 'phone') setShowPhone(true)
      if (target === 'memo') {
        setRailOpen(true)
        setMemoFocus((n) => n + 1)
      }
    })
    return () => {
      offUser()
      offDelta()
      offTool()
      offTask()
      offMemo()
      offDone()
      offError()
      offUi()
    }
  }, [])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, toolLine])

  const send = (): void => {
    if (!chatDraft.current.getText().trim() || chatDraft.current.isPending()) return
    const snap = chatDraft.current.begin(() => crypto.randomUUID())
    chatRequest.current = snap.id
    setStreaming(true)
    window.lot.sendChat(snap.text.trim(), snap.memoId ?? undefined, snap.clientKey)
  }

  const stageMemo = (memo: Memo): void => {
    chatDraft.current.setFields(memo.content)
    chatDraft.current.setMemoId(memo.id)
    setInput(chatDraft.current.getText())
    setPendingMemoId(chatDraft.current.getMemoId())
  }

  const openCount = memos.filter((m) => m.status === 'active').length

  return (
    <div className={`app platform-${platform || 'unknown'}`}>
      <header className="header">
        <div className="title">
          Lot <span className="sub">{platformLabel(platform)} · 主对话</span>
        </div>
        <div className="actions">
          <span className={`dot ${modelReady ? 'ok' : 'warn'}`} />
          <span className="status-text">{modelReady ? '模型已配置' : '模型未配置'}</span>
          {!railOpen && (
            <button className="ghost" onClick={() => setRailOpen(true)}>备忘{openCount > 0 ? ` ${openCount}` : ''}</button>
          )}
          <button className="ghost" onClick={() => setShowPhone((v) => !v)}>手机</button>
          <button className="ghost" onClick={() => setShowSettings((v) => !v)}>设置</button>
        </div>
      </header>

      {dataWarning && <p className="data-warning" role="alert">{dataWarning}</p>}
      {showSettings && <SettingsPanel onClose={() => setShowSettings(false)} onSaved={() => setModelReady(true)} />}
      {showPhone && <PhonePanel onClose={() => setShowPhone(false)} />}
      <TaskStrip tasks={Object.values(tasks)} />

      <div className="workspace">
        {railOpen && <MemoRail memos={memos} focusToken={memoFocus} onCollapse={() => setRailOpen(false)} onStage={stageMemo} />}
        <main className="messages">
          {messages.length === 0 && (
            <div className="empty">
              左边可以直接记下备忘。对话默认先讨论；说「帮我做：…」才把任务交给 Codex。进行中的任务会停在顶上。
            </div>
          )}
          {messages.map((m, i) =>
            m.kind === 'task-card' && m.task_id ? (
              <TaskCard key={`${m.task_id}-${i}`} task={tasks[m.task_id]} />
            ) : (
              <div key={i} className={`msg ${m.role}`}>
                <div className="bubble">
                  {m.source === 'phone' && m.role === 'user' && <span className="from-phone">手机</span>}
                  {m.content || (streaming && i === messages.length - 1 ? '…' : '')}
                </div>
              </div>
            )
          )}
          {toolLine && <div className="tool-line">{toolLine}</div>}
          <div ref={bottomRef} />
        </main>
      </div>

      <footer className="composer">
        {pendingMemoId && (
          <div className="stage-hint">
            已放入输入框，还没发送，也不会执行。点发送后才关联这条备忘，备忘不会因此自动完成。
            <button className="texty" onClick={() => {
              chatDraft.current.setMemoId(null)
              setPendingMemoId(chatDraft.current.getMemoId())
            }}>取消关联</button>
          </div>
        )}
        <textarea
          value={input}
          placeholder={streaming ? '回复中…可以改草稿，失败不会自动再发' : '输入消息，Enter 发送；「帮我做：…」委派 Codex'}
          onChange={(e) => {
            chatDraft.current.setFields(e.target.value)
            setInput(chatDraft.current.getText())
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              send()
            }
          }}
          rows={2}
        />
        <button className="primary" onClick={send} disabled={!input.trim() || streaming}>
          发送
        </button>
      </footer>
    </div>
  )
}

function TaskCard({ task }: { task?: Task }) {
  const [appendText, setAppendText] = useState('')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState('')
  if (!task) return <div className="task-card">任务卡片（加载中…）</div>
  const active = task.status === 'running' || task.status === 'queued'

  const doAppend = async (): Promise<void> => {
    if (!appendText.trim()) return
    setBusy(true)
    const r = await window.lot.appendTask(task.id, appendText.trim())
    setFeedback(r.ok ? '已追加到该任务' : `追加失败：${r.detail}`)
    if (r.ok) setAppendText('')
    setBusy(false)
  }

  const doStop = async (): Promise<void> => {
    setBusy(true)
    const r = await window.lot.stopTask(task.id)
    setFeedback(r.ok ? '已请求停止，等待执行端确认' : `停止失败：${r.detail}`)
    setBusy(false)
  }

  return (
    <div className={`task-card st-${task.status}`}>
      <div className="task-head">
        <span className={`task-status ${active ? 'running' : ''}`}>{STATUS_LABEL[task.status] ?? task.status}</span>
        <span className="task-cwd" title={task.cwd}>{task.cwd}</span>
      </div>
      <div className="task-instruction">{task.instruction.slice(0, 200)}</div>
      {active && task.progress && <div className="task-progress">{task.progress.slice(-400)}</div>}
      {task.summary && <div className="task-summary">{task.summary.slice(0, 1200)}</div>}
      {task.error && <div className="task-error">{task.error.slice(0, 500)}</div>}
      <div className="task-actions">
        <input
          value={appendText}
          placeholder="追加要求到该任务…"
          onChange={(e) => setAppendText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void doAppend()}
          disabled={!active || busy}
        />
        <button className="ghost" onClick={() => void doAppend()} disabled={!active || busy || !appendText.trim()}>追加</button>
        {active && (
          <button className="ghost danger" onClick={() => void doStop()} disabled={busy}>停止</button>
        )}
      </div>
      {feedback && <div className="task-feedback">{feedback}</div>}
    </div>
  )
}

const PROVIDER_PRESETS: Record<string, { label: string; baseUrl: string; model: string; hint: string }> = {
  custom: { label: '自定义（OpenAI 兼容）', baseUrl: '', model: '', hint: '模型名' },
  deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', hint: 'deepseek-chat / deepseek-reasoner' },
  openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5.2', hint: '模型名' }
}

function SettingsPanel({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [provider, setProvider] = useState('custom')
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    void window.lot.getSettings().then((s) => {
      if (s.model) {
        setBaseUrl(s.model.baseUrl)
        setModel(s.model.model)
        setApiKey(s.model.apiKey ?? '')
        const matched = Object.entries(PROVIDER_PRESETS).find(([, p]) => p.baseUrl && p.baseUrl === s.model!.baseUrl)
        setProvider(matched ? matched[0] : 'custom')
      }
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
    setSaving(true)
    await window.lot.saveSettings({ model: { baseUrl, model, apiKey } })
    setSaving(false)
    onSaved()
    onClose()
  }

  return (
    <div className="settings">
      <div className="field">
        <label>服务商</label>
        <select value={provider} onChange={(e) => applyPreset(e.target.value)}>
          {Object.entries(PROVIDER_PRESETS).map(([key, p]) => (
            <option key={key} value={key}>{p.label}</option>
          ))}
        </select>
      </div>
      <div className="field">
        <label>Base URL（OpenAI 兼容）</label>
        <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.deepseek.com/v1" />
      </div>
      <div className="field">
        <label>模型名</label>
        <input value={model} onChange={(e) => setModel(e.target.value)} placeholder={PROVIDER_PRESETS[provider].hint} />
      </div>
      <div className="field">
        <label>API Key（只留在这台电脑上，不会发给手机）</label>
        <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="留在本机" />
      </div>
      <div className="settings-actions">
        <button className="primary" onClick={() => void save()} disabled={saving || !baseUrl || !model || !apiKey}>
          {saving ? '保存中…' : '保存'}
        </button>
        <button className="ghost" onClick={onClose}>取消</button>
      </div>
    </div>
  )
}
