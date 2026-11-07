// 模型适配层（W-04）：OpenAI 兼容流式对话 + 工具调用往返。
// TODO(W-03 后续)：API Key 迁移到系统凭据存储（macOS Keychain / Windows 凭据管理器）。
export interface ModelConfig {
  baseUrl: string
  apiKey: string
  model: string
}

export interface ToolCall {
  id: string
  name: string
  arguments: string
}

/** 发给服务的标准 tool_calls 线格式 */
export interface WireToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export function toWireToolCalls(calls: ToolCall[]): WireToolCall[] {
  return calls.map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: c.arguments } }))
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  tool_calls?: WireToolCall[]
  tool_call_id?: string
  name?: string
}

export interface ToolSchema {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

export type StreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'tool_calls'; calls: ToolCall[] }

export function isConfigured(cfg: ModelConfig | null): boolean {
  return !!cfg && !!cfg.baseUrl && !!cfg.apiKey && !!cfg.model
}

/** 流式对话（含工具调用）。yield delta / tool_calls 事件；错误原样抛出。 */
export async function* streamChat(
  cfg: ModelConfig,
  messages: ChatMessage[],
  tools?: ToolSchema[]
): AsyncGenerator<StreamEvent> {
  const url = cfg.baseUrl.replace(/\/+$/, '') + '/chat/completions'
  const body: Record<string, unknown> = { model: cfg.model, messages, stream: true }
  if (tools && tools.length > 0) {
    body.tools = tools
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
    body: JSON.stringify(body)
  })
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => '')
    throw new Error(`模型服务返回 ${res.status}: ${text.slice(0, 300)}`)
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const acc = new Map<number, { id: string; name: string; args: string }>()
  let sawToolCall = false
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let idx: number
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const raw = buffer.slice(0, idx).trim()
      buffer = buffer.slice(idx + 1)
      if (!raw.startsWith('data:')) continue
      const data = raw.slice(5).trim()
      if (data === '[DONE]') {
        if (sawToolCall) {
          yield { type: 'tool_calls', calls: [...acc.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => ({ id: v.id, name: v.name, arguments: v.args })) }
        }
        return
      }
      try {
        const json = JSON.parse(data)
        const delta = json.choices?.[0]?.delta
        if (!delta) continue
        const text: string = delta.content ?? ''
        if (text) yield { type: 'delta', text }
        if (Array.isArray(delta.tool_calls)) {
          sawToolCall = true
          for (const tc of delta.tool_calls) {
            const i: number = tc.index ?? 0
            const cur = acc.get(i) ?? { id: '', name: '', args: '' }
            if (tc.id) cur.id = tc.id
            if (tc.function?.name) cur.name += tc.function.name
            if (tc.function?.arguments) cur.args += tc.function.arguments
            acc.set(i, cur)
          }
        }
      } catch {
        // 忽略不可解析行
      }
    }
  }
  if (sawToolCall) {
    yield { type: 'tool_calls', calls: [...acc.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => ({ id: v.id, name: v.name, arguments: v.args })) }
  }
}

/** 非流式收集。判断派发时不带工具。失败由调用方处理。 */
export async function completeChat(cfg: ModelConfig, messages: ChatMessage[]): Promise<string> {
  let text = ''
  for await (const ev of streamChat(cfg, messages)) {
    if (ev.type === 'delta') text += ev.text
  }
  return text
}
