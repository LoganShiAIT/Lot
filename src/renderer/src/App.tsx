import { useEffect, useState } from 'react'
import Shell, { type ChatMessage } from './Shell'
import { activeTaskForResident, asksToSeeMemos, memosWereRequested, type MemoView, type ResidentView, type Surface, type TaskView } from './shellState'

interface LotApi {
  getHistory: () => Promise<ChatMessage[]>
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
  listTasks: () => Promise<TaskView[]>
  onTaskUpdate: (cb: (task: TaskView) => void) => () => void
  appendTask: (taskId: string, text: string) => Promise<{ ok: boolean; detail?: string }>
  stopTask: (taskId: string) => Promise<{ ok: boolean; detail?: string }>
  replyTask: (taskId: string, text: string) => Promise<{ ok: boolean; detail?: string }>
  listMemos: () => Promise<MemoView[]>
  addMemo: (content: string, dueAt?: string) => Promise<unknown>
  completeMemo: (id: string) => Promise<unknown>
  deleteMemo: (id: string) => Promise<boolean>
  onMemoUpdate: (cb: (memos: MemoView[]) => void) => () => void
  listBots: () => Promise<ResidentView[]>
  onBotUpdate: (cb: (bots: ResidentView[]) => void) => () => void
}

declare global {
  interface Window {
    lot?: LotApi
  }
}

export default function App() {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [tasks, setTasks] = useState<Record<string, TaskView>>({})
  const [residents, setResidents] = useState<ResidentView[]>([])
  const [memos, setMemos] = useState<MemoView[]>([])
  const [memoRequested, setMemoRequested] = useState(false)
  const [memoExpanded, setMemoExpanded] = useState(false)
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [toolLine, setToolLine] = useState('')
  const [modelName, setModelName] = useState('')
  const [needsKey, setNeedsKey] = useState(false)
  const [surface, setSurface] = useState<Surface>({ kind: 'conversation' })

  useEffect(() => {
    if (!window.lot) return
    void window.lot.getHistory().then((history) => {
      const visible = history.filter((message) => message.role === 'user' || message.role === 'assistant')
      setMessages(visible)
      setMemoRequested(memosWereRequested(visible))
    })
    void window.lot.listTasks().then((list) => {
      const map: Record<string, TaskView> = {}
      for (const task of list) map[task.id] = task
      setTasks(map)
    })
    void window.lot.listMemos().then(setMemos)
    void window.lot.listBots().then(setResidents)
    void window.lot.getSettings().then((settings) => {
      const ready = Boolean(settings.model?.baseUrl && settings.model.model && settings.model.apiKey)
      setModelName(settings.model?.model ?? '')
      setNeedsKey(!ready)
      if (!ready) setSurface({ kind: 'settings' })
    })
  }, [])

  useEffect(() => {
    if (!window.lot) return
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
      if (ev.phase === 'start') setToolLine(`${ev.name} ${ev.args ?? ''}`.slice(0, 160))
      else setToolLine('')
    })
    const offTask = window.lot.onTaskUpdate((task) => {
      setTasks((prev) => ({ ...prev, [task.id]: task }))
      setMessages((prev) => {
        if (prev.some((message) => message.task_id === task.id)) return prev
        const card: ChatMessage = { role: 'assistant', content: task.id, kind: 'task-card', task_id: task.id }
        const next = [...prev]
        const last = next[next.length - 1]
        if (last && last.role === 'assistant' && last.kind === 'text' && !last.done) next.splice(next.length - 1, 0, card)
        else next.push(card)
        return next
      })
    })
    const offMemo = window.lot.onMemoUpdate((list) => setMemos(list))
    const offBots = window.lot.onBotUpdate((list) => setResidents(list))
    const offDone = window.lot.onDone(() => {
      setStreaming(false)
      setToolLine('')
      setMessages((prev) => prev.map((message, index) => (index === prev.length - 1 && message.kind === 'text' ? { ...message, done: true } : message)))
    })
    const offError = window.lot.onError((msg) => {
      setMessages((prev) => [...prev, { role: 'assistant', content: msg, kind: 'text', done: true }])
      setStreaming(false)
    })
    return () => {
      offDelta()
      offTool()
      offTask()
      offMemo()
      offBots()
      offDone()
      offError()
    }
  }, [])

  const taskList = Object.values(tasks)
  const send = (): void => {
    const text = input.trim()
    if (!text || streaming) return
    setInput('')
    setSurface({ kind: 'conversation' })
    if (asksToSeeMemos(text)) setMemoRequested(true)
    setMessages((prev) => [
      ...prev.map((message) => (message.role === 'assistant' && message.kind === 'text' ? { ...message, done: true } : message)),
      { role: 'user', content: text, kind: 'text' },
      { role: 'assistant', content: '', kind: 'text', done: false }
    ])
    if (!window.lot) return
    setStreaming(true)
    window.lot.sendChat(text)
  }

  return (
    <Shell
      messages={messages}
      tasks={taskList}
      residents={residents}
      memos={memos}
      memoRequested={memoRequested}
      memoExpanded={memoExpanded}
      modelName={modelName}
      input={input}
      streaming={streaming}
      toolLine={toolLine}
      surface={surface}
      needsKey={needsKey}
      settings={
        <SettingsPanel
          onClose={() => setSurface({ kind: 'conversation' })}
          onSaved={(name) => {
            setModelName(name)
            setNeedsKey(false)
          }}
        />
      }
      onInput={setInput}
      onSend={send}
      onOpenPrimary={() => setSurface({ kind: 'conversation' })}
      onOpenTasks={() => setSurface({ kind: 'tasks' })}
      onOpenSettings={() => setSurface({ kind: 'settings' })}
      onOpenTask={(taskId) => setSurface({ kind: 'task', taskId })}
      onOpenResident={(residentId) => {
        const active = activeTaskForResident(taskList, residentId)
        setSurface(active ? { kind: 'task', taskId: active.id } : { kind: 'conversation' })
      }}
      onToggleMemo={() => setMemoExpanded((value) => !value)}
      onAddMemo={(content, due) => {
        void window.lot?.addMemo(content, due ? new Date(due).toISOString() : undefined)
      }}
      onCompleteMemo={(id) => {
        void window.lot?.completeMemo(id)
      }}
      onAppend={(taskId, text) => window.lot?.appendTask(taskId, text) ?? Promise.resolve({ ok: false, detail: '未连接' })}
      onStop={(taskId) => window.lot?.stopTask(taskId) ?? Promise.resolve({ ok: false, detail: '未连接' })}
      onReply={(taskId, text) => window.lot?.replyTask(taskId, text) ?? Promise.resolve({ ok: false, detail: '未连接' })}
    />
  )
}

const PROVIDER_PRESETS: Record<string, { label: string; baseUrl: string; model: string; hint: string }> = {
  custom: { label: '自定义（OpenAI 兼容）', baseUrl: '', model: '', hint: '模型名' },
  deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', hint: 'deepseek-chat / deepseek-reasoner' },
  openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5.2', hint: '模型名' }
}

function SettingsPanel({ onClose, onSaved }: { onClose: () => void; onSaved: (modelName: string) => void }) {
  const [provider, setProvider] = useState('deepseek')
  const [baseUrl, setBaseUrl] = useState(PROVIDER_PRESETS.deepseek.baseUrl)
  const [model, setModel] = useState(PROVIDER_PRESETS.deepseek.model)
  const [apiKey, setApiKey] = useState('')
  const [harnessCommand, setHarnessCommand] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!window.lot) return
    void window.lot.getSettings().then((settings) => {
      if (settings.model) {
        setBaseUrl(settings.model.baseUrl)
        setModel(settings.model.model)
        setApiKey(settings.model.apiKey ?? '')
        const matched = Object.entries(PROVIDER_PRESETS).find(([, preset]) => preset.baseUrl && preset.baseUrl === settings.model!.baseUrl)
        setProvider(matched ? matched[0] : 'custom')
      }
      setHarnessCommand(settings.harness?.command ?? '')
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
      harness: { command: harnessCommand.trim() }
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
        <label>Base URL（OpenAI 兼容）</label>
        <input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://api.deepseek.com/v1" />
      </div>
      <div className="field">
        <label>模型名</label>
        <input value={model} onChange={(event) => setModel(event.target.value)} placeholder={PROVIDER_PRESETS[provider].hint} />
      </div>
      <div className="field">
        <label>API Key</label>
        <input type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="sk-…" autoComplete="off" />
        <p className="field-note">只留在这台电脑上。保存后下次打开会自动填上，不会写进执行宿主。</p>
      </div>
      <div className="field">
        <label>执行宿主命令（可选。留空则自动查找 dsh）</label>
        <input value={harnessCommand} onChange={(event) => setHarnessCommand(event.target.value)} placeholder="/绝对路径/dsh" />
      </div>
      <div className="settings-actions">
        <button type="button" className="send" onClick={() => void save()} disabled={saving || !baseUrl || !model || !apiKey}>
          {saving ? '保存中…' : '保存'}
        </button>
        <button type="button" className="ghost" onClick={onClose}>取消</button>
      </div>
    </div>
  )
}
