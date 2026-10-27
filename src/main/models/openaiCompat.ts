// 模型适配层（W-04 最小实现）：OpenAI 兼容流式对话。
// 首版接一个云端 API；本地或其他模型服务通过同一适配边界接入（见 design.md）。
// TODO(W-03)：API Key 迁移到系统凭据存储（macOS Keychain / Windows 凭据管理器），当前仅从配置读取。
export interface ModelConfig {
  baseUrl: string
  apiKey: string
  model: string
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export function isConfigured(cfg: ModelConfig | null): boolean {
  return !!cfg && !!cfg.baseUrl && !!cfg.apiKey && !!cfg.model
}

/** 流式对话。yield 每个 delta 文本片段；错误原样抛出，由调用方展示真实状态。 */
export async function* streamChat(cfg: ModelConfig, messages: ChatMessage[]): AsyncGenerator<string> {
  const url = cfg.baseUrl.replace(/\/+$/, '') + '/chat/completions'
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`
    },
    body: JSON.stringify({
      model: cfg.model,
      messages,
      stream: true
    })
  })
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => '')
    throw new Error(`模型服务返回 ${res.status}: ${text.slice(0, 300)}`)
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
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
      if (data === '[DONE]') return
      try {
        const json = JSON.parse(data)
        const delta: string = json.choices?.[0]?.delta?.content ?? ''
        if (delta) yield delta
      } catch {
        // 忽略无法解析的行，流式容错
      }
    }
  }
}
