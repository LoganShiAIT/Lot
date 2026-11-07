import { useEffect, useRef, useState } from 'react'

interface Task {
  id: string
  title: string
  instruction: string
  cwd: string
  status: string
  progress?: string
  summary?: string
  error?: string
  pending_kind?: 'question' | 'approval'
  pending_prompt?: string
  updated_at: string
}

interface Msg {
  role: 'user' | 'assistant'
  content: string
  kind: 'text' | 'task-card'
  task_id?: string
  done?: boolean
}

interface Memo {
  id: string
  content: string
  due_at?: string
  status: 'active' | 'done'
  created_at: string
}

interface LotApi {
  getHistory: () => Promise<Msg[]>
  sendChat: (text: string) => void
  onDelta: (cb: (delta: string) => void) => () => void
  onTool: (cb: (ev: { phase: string; name: string; args?: string; output?: string; ok?: boolean }) => void) => () => void
  onDone: (cb: () => void) => () => void
  onError: (cb: (msg: string) => void) => () => void
  getSettings: () => Promise<{
    model: { baseUrl: string; model: string; apiKey?: string } | null
    codex?: { cwd?: string }
    harness?: { command?: string; cwd?: string }
  }>
  saveSettings: (settings: unknown) => Promise<boolean>
  isModelConfigured: () => Promise<boolean>
  listTasks: () => Promise<Task[]>
  onTaskUpdate: (cb: (task: Task) => void) => () => void
  appendTask: (taskId: string, text: string) => Promise<{ ok: boolean; detail?: string }>
  stopTask: (taskId: string) => Promise<{ ok: boolean; detail?: string }>
  replyTask: (taskId: string, text: string) => Promise<{ ok: boolean; detail?: string }>
  listMemos: () => Promise<Memo[]>
  addMemo: (content: string, dueAt?: string) => Promise<unknown>
  completeMemo: (id: string) => Promise<unknown>
  deleteMemo: (id: string) => Promise<boolean>
  onMemoUpdate: (cb: (memos: Memo[]) => void) => () => void
}

declare global {
  interface Window {
    lot: LotApi
  }
}

const STATUS_LABEL: Record<string, string> = {
  queued: '等待执行',
  running: '执行中',
  needs_input: '需要回答',
  completed: '完成',
  failed: '失败',
  stopped: '已停止',
  pending_check: '待核对'
}

export default function App() {
  const [messages, setMessages] = useState<Msg[]>([])
  const [tasks, setTasks] = useState<Record<string, Task>>({})
  const [memos, setMemos] = useState<Memo[]>([])
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [toolLine, setToolLine] = useState('')
  const [showSettings, setShowSettings] = useState(false)
  const [showMemos, setShowMemos] = useState(false)
  const [modelReady, setModelReady] = useState(false)
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void window.lot.getHistory().then((history) => {
      setMessages(history.filter((m) => m.role === 'user' || m.role === 'assistant'))
    })
    void window.lot.listTasks().then((list) => {
      const map: Record<string, Task> = {}
      for (const t of list) map[t.id] = t
      setTasks(map)
    })
    void window.lot.listMemos().then(setMemos)
    void window.lot.isModelConfigured().then(setModelReady)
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
          next.push({ role: 'assistant', content: delta, kind: 'text', done: false } as Msg & { done: boolean })
        }
        return next
      })
    })
    const offTool = window.lot.onTool((ev) => {
      if (ev.phase === 'start') setToolLine(`🔧 ${ev.name} ${ev.args ?? ''}`.slice(0, 160))
      else setToolLine('')
    })
    const offTask = window.lot.onTaskUpdate((t) => setTasks((prev) => ({ ...prev, [t.id]: t })))
    const offMemo = window.lot.onMemoUpdate((list) => setMemos(list))
    const offDone = window.lot.onDone(() => {
      setStreaming(false)
      setToolLine('')
    })
    const offError = window.lot.onError((msg) => {
      setMessages((prev) => [...prev, { role: 'assistant', content: `[错误] ${msg}`, kind: 'text' }])
      setStreaming(false)
    })
    return () => {
      offDelta()
      offTool()
      offTask()
      offMemo()
      offDone()
      offError()
    }
  }, [])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, toolLine])

  const send = (): void => {
    const text = input.trim()
    if (!text || streaming) return
    setInput('')
    setStreaming(true)
    setMessages((prev) => [
      ...prev,
      { role: 'user', content: text, kind: 'text' },
      { role: 'assistant', content: '', kind: 'text', done: false } as Msg & { done: boolean }
    ])
    window.lot.sendChat(text)
  }

  return (
    <div className="app">
      <header className="header">
        <div className="title">Lot <span className="sub">主对话 + 执行模块</span></div>
        <div className="actions">
          <span className={`dot ${modelReady ? 'ok' : 'warn'}`} />
          <span className="status-text">{modelReady ? '模型已配置' : '模型未配置'}</span>
          <button className="ghost" onClick={() => setShowMemos(!showMemos)}>备忘{memos.filter((m) => m.status === 'active').length > 0 ? `（${memos.filter((m) => m.status === 'active').length}）` : ''}</button>
          <button className="ghost" onClick={() => setShowSettings(!showSettings)}>设置</button>
        </div>
      </header>

      {showSettings && <SettingsPanel onClose={() => setShowSettings(false)} onSaved={() => setModelReady(true)} />}

      {showMemos && <MemoPanel memos={memos} />}

      <main className="messages">
        {messages.length === 0 && (
          <div className="empty">
            开始对话。默认先讨论；说「帮我做：…」会把任务交给执行模块，并在这里显示任务卡片。
          </div>
        )}
        {messages.map((m, i) =>
          m.kind === 'task-card' && m.task_id ? (
            <TaskCard key={i} task={tasks[m.task_id]} />
          ) : (
            <div key={i} className={`msg ${m.role}`}>
              <div className="bubble">{m.content || (streaming && i === messages.length - 1 ? '…' : '')}</div>
            </div>
          )
        )}
        {toolLine && <div className="tool-line">{toolLine}</div>}
        <div ref={bottomRef} />
      </main>

      <footer className="composer">
        <textarea
          value={input}
          placeholder={streaming ? '回复中…（执行期间仍可继续发送）' : '输入消息，Enter 发送；「帮我做：…」交给执行模块'}
          onChange={(e) => setInput(e.target.value)}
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
  const [replyText, setReplyText] = useState('')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState('')
  if (!task) return <div className="task-card">任务卡片（加载中…）</div>
  const active = task.status === 'running' || task.status === 'queued' || task.status === 'needs_input'
  const canAppend = task.status !== 'pending_check'

  const doAppend = async (): Promise<void> => {
    if (!appendText.trim()) return
    setBusy(true)
    const r = await window.lot.appendTask(task.id, appendText.trim())
    setFeedback(r.ok ? '已提交到该任务' : `追加失败：${r.detail}`)
    if (r.ok) setAppendText('')
    setBusy(false)
  }

  const doStop = async (): Promise<void> => {
    setBusy(true)
    const r = await window.lot.stopTask(task.id)
    setFeedback(r.ok ? '已请求停止，等待执行端确认' : `停止失败：${r.detail}`)
    setBusy(false)
  }

  const doReply = async (text: string): Promise<void> => {
    if (!text.trim()) return
    setBusy(true)
    const r = await window.lot.replyTask(task.id, text.trim())
    setFeedback(r.ok ? '已送回该任务' : `回复失败：${r.detail}`)
    if (r.ok) setReplyText('')
    setBusy(false)
  }

  return (
    <div className={`task-card st-${task.status}`}>
      <div className="task-head">
        <span className={`task-status ${active ? 'running' : ''}`}>{STATUS_LABEL[task.status] ?? task.status}</span>
        <span className="task-cwd" title={task.cwd}>{task.cwd}</span>
      </div>
      <div className="task-instruction">{task.instruction.slice(0, 200)}</div>
      {task.pending_prompt && <div className="task-prompt">{task.pending_prompt}</div>}
      {active && task.progress && <div className="task-progress">{task.progress.slice(-400)}</div>}
      {task.summary && <div className="task-summary">{task.summary.slice(0, 1200)}</div>}
      {task.error && <div className="task-error">{task.error.slice(0, 500)}</div>}
      {task.status === 'needs_input' && task.pending_kind === 'approval' && (
        <div className="task-actions">
          <button className="primary" onClick={() => void doReply('allowed-once')} disabled={busy}>允许一次</button>
          <button className="ghost danger" onClick={() => void doReply('rejected')} disabled={busy}>拒绝</button>
        </div>
      )}
      {task.status === 'needs_input' && task.pending_kind === 'question' && (
        <div className="task-actions">
          <input
            value={replyText}
            placeholder="回复这个提问…"
            onChange={(e) => setReplyText(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void doReply(replyText)}
            disabled={busy}
          />
          <button className="primary" onClick={() => void doReply(replyText)} disabled={busy || !replyText.trim()}>回复</button>
        </div>
      )}
      <div className="task-actions">
        <input
          value={appendText}
          placeholder="追加要求到该任务…"
          onChange={(e) => setAppendText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void doAppend()}
          disabled={!canAppend || busy}
        />
        <button className="ghost" onClick={doAppend} disabled={!canAppend || busy || !appendText.trim()}>追加</button>
        {active && (
          <button className="ghost danger" onClick={doStop} disabled={busy}>停止</button>
        )}
      </div>
      {feedback && <div className="task-feedback">{feedback}</div>}
    </div>
  )
}

function MemoPanel({ memos }: { memos: Memo[] }) {
  const [text, setText] = useState('')
  const [due, setDue] = useState('')
  const active = memos.filter((m) => m.status === 'active')
  const done = memos.filter((m) => m.status === 'done').slice(-5)

  const add = (): void => {
    if (!text.trim()) return
    void window.lot.addMemo(text.trim(), due ? new Date(due).toISOString() : undefined)
    setText('')
    setDue('')
  }

  const fmtDue = (iso?: string): string => {
    if (!iso) return ''
    const d = new Date(iso)
    return d.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  }

  return (
    <div className="memo-panel">
      <div className="memo-add">
        <input value={text} placeholder="新备忘内容…" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <input className="due" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
        <button className="primary" onClick={add}>添加</button>
      </div>
      {active.length === 0 && <div className="memo-empty">没有未完成备忘。对话里说「记一下：…」也可以创建。</div>}
      {active.map((m) => (
        <div key={m.id} className={`memo-row ${m.due_at && Date.parse(m.due_at) < Date.now() ? 'overdue' : ''}`}>
          <span className="memo-content">{m.content}</span>
          {m.due_at && <span className="memo-due">{fmtDue(m.due_at)}</span>}
          <button className="ghost" onClick={() => void window.lot.completeMemo(m.id)}>完成</button>
          <button className="ghost danger" onClick={() => void window.lot.deleteMemo(m.id)}>删</button>
        </div>
      ))}
      {done.length > 0 && (
        <div className="memo-done-list">
          {done.map((m) => (
            <div key={m.id} className="memo-row done">
              <span className="memo-content">{m.content}</span>
              <button className="ghost danger" onClick={() => void window.lot.deleteMemo(m.id)}>删</button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

const PROVIDER_PRESETS: Record<string, { label: string; baseUrl: string; model: string; hint: string }> = {  custom: { label: '自定义（OpenAI 兼容）', baseUrl: '', model: '', hint: 'gpt-5.2 / glm-4.7 / …' },
  deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', hint: 'deepseek-chat / deepseek-reasoner' },
  openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5.2', hint: 'gpt-5.2 / …' }
}

function SettingsPanel({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [provider, setProvider] = useState('custom')
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [harnessCommand, setHarnessCommand] = useState('')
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
      setHarnessCommand(s.harness?.command ?? '')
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
    await window.lot.saveSettings({
      model: { baseUrl, model, apiKey },
      harness: { command: harnessCommand.trim() }
    })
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
        <label>API Key（只用于主对话，不会写入执行宿主的凭据）</label>
        <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="sk-…" />
      </div>
      <div className="field">
        <label>执行宿主命令（可选。留空则自动查找 dsh）</label>
        <input value={harnessCommand} onChange={(e) => setHarnessCommand(e.target.value)} placeholder="/绝对路径/dsh" />
      </div>
      <div className="settings-actions">
        <button className="primary" onClick={save} disabled={saving || !baseUrl || !model || !apiKey}>
          {saving ? '保存中…' : '保存'}
        </button>
        <button className="ghost" onClick={onClose}>取消</button>
      </div>
    </div>
  )
}
