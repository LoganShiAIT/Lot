import { useEffect, useRef, useState } from 'react'

interface LotApi {
  getHistory: () => Promise<{ role: string; content: string }[]>
  sendChat: (text: string) => void
  onDelta: (cb: (delta: string) => void) => () => void
  onDone: (cb: () => void) => () => void
  onError: (cb: (msg: string) => void) => () => void
  getSettings: () => Promise<{ model: { baseUrl: string; model: string; apiKey?: string } | null }>
  saveSettings: (settings: { model: { baseUrl: string; model: string; apiKey?: string } | null }) => Promise<boolean>
  isModelConfigured: () => Promise<boolean>
  probeCodex: () => Promise<{ ok: boolean; detail: string }>
}

declare global {
  interface Window {
    lot: LotApi
  }
}

interface Msg {
  role: 'user' | 'assistant'
  content: string
  done?: boolean
}

export default function App() {
  const [messages, setMessages] = useState<Msg[]>([])
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [modelReady, setModelReady] = useState(false)
  const [codexStatus, setCodexStatus] = useState<string>('')
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void window.lot.getHistory().then((history) => {
      setMessages(
        history
          .filter((m): m is { role: 'user' | 'assistant'; content: string } => m.role === 'user' || m.role === 'assistant')
          .map((m) => ({ role: m.role, content: m.content }))
      )
    })
    void window.lot.isModelConfigured().then(setModelReady)
  }, [])

  useEffect(() => {
    const offDelta = window.lot.onDelta((delta) => {
      setMessages((prev) => {
        const next = [...prev]
        const last = next[next.length - 1]
        if (last && last.role === 'assistant' && !last.done) {
          next[next.length - 1] = { ...last, content: last.content + delta }
        } else {
          next.push({ role: 'assistant', content: delta, done: false } as Msg)
        }
        return next
      })
    })
    const offDone = window.lot.onDone(() => setStreaming(false))
    const offError = window.lot.onError((msg) => {
      setMessages((prev) => [...prev, { role: 'assistant', content: `[错误] ${msg}` }])
      setStreaming(false)
    })
    return () => {
      offDelta()
      offDone()
      offError()
    }
  }, [])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  const send = (): void => {
    const text = input.trim()
    if (!text || streaming) return
    setInput('')
    setStreaming(true)
    setMessages((prev) => [...prev, { role: 'user', content: text }, { role: 'assistant', content: '', done: false } as Msg])
    window.lot.sendChat(text)
  }

  const probeCodex = async (): Promise<void> => {
    setCodexStatus('验证中…')
    const result = await window.lot.probeCodex()
    setCodexStatus(result.ok ? `app-server 握手成功：${result.detail.slice(0, 120)}` : `失败：${result.detail}`)
  }

  return (
    <div className="app">
      <header className="header">
        <div className="title">Lot <span className="sub">双端首版 · 最小闭环</span></div>
        <div className="actions">
          <span className={`dot ${modelReady ? 'ok' : 'warn'}`} />
          <span className="status-text">{modelReady ? '模型已配置' : '模型未配置'}</span>
          <button className="ghost" onClick={() => setShowSettings(!showSettings)}>设置</button>
        </div>
      </header>

      {showSettings && <SettingsPanel onClose={() => setShowSettings(false)} onSaved={() => setModelReady(true)} />}

      <main className="messages">
        {messages.length === 0 && (
          <div className="empty">开始对话。当前版本先讨论、直接回答；工具调用与 Codex 委派在后续工作项接入。</div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`msg ${m.role}`}>
            <div className="bubble">{m.content || (streaming && i === messages.length - 1 ? '…' : '')}</div>
          </div>
        ))}
        <div ref={bottomRef} />
      </main>

      <div className="codex-bar">
        <button className="ghost" onClick={probeCodex} disabled={codexStatus === '验证中…'}>
          验证 Codex app-server（W-02）
        </button>
        {codexStatus && <span className="codex-status">{codexStatus}</span>}
      </div>

      <footer className="composer">
        <textarea
          value={input}
          placeholder={streaming ? '回复中…' : '输入消息，Enter 发送，Shift+Enter 换行'}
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

const PROVIDER_PRESETS: Record<string, { label: string; baseUrl: string; model: string; hint: string }> = {
  custom: { label: '自定义（OpenAI 兼容）', baseUrl: '', model: '', hint: 'gpt-5.2 / glm-4.7 / …' },
  deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', hint: 'deepseek-chat / deepseek-reasoner' },
  openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5.2', hint: 'gpt-5.2 / …' }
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
        <label>API Key（保存于本机 userData；后续迁移系统凭据存储）</label>
        <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="sk-…" />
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
