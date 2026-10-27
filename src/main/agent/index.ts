// 个人 Agent（最小编排）。
// 当前职责：接续主对话 -> 调用模型流式回复 -> 持久化。
// TODO(W-06/W-07)：讨论/执行约束判定、本机工具调用、Codex 任务委派与卡片事件。
import { streamChat, isConfigured, type ChatMessage, type ModelConfig } from '../models/openaiCompat'
import type { JsonStore } from '../store/jsonStore'

const SYSTEM_PROMPT =
  '你是 Lot，用户的个人 Agent，运行在用户的 Mac 或 Windows 电脑上。' +
  '当前为最小闭环版本：先讨论、直接回答；涉及执行的任务（工具调用、Codex 委派）将在后续版本接入。' +
  '回答保持简洁、如实，不确定就说不确定。'

export interface AgentCallbacks {
  onDelta: (text: string) => void
}

export class Agent {
  constructor(readonly store: JsonStore) {}

  getModelConfig(): ModelConfig | null {
    const settings = this.store.loadSettings()
    const model = settings.model
    if (!model || !model.baseUrl || !model.model || !model.apiKey) return null
    return { baseUrl: model.baseUrl, model: model.model, apiKey: model.apiKey }
  }

  /** 处理一轮用户消息；流式回调 delta，返回完整回复文本。错误原样抛出。 */
  async chat(userText: string, cb: AgentCallbacks): Promise<string> {
    const conversation = this.store.loadConversation('default')
    const messages: ChatMessage[] = [
      { role: 'system', content: SYSTEM_PROMPT },
      ...conversation.messages,
      { role: 'user', content: userText }
    ]
    const cfg = this.getModelConfig()
    if (!isConfigured(cfg)) {
      const notice =
        '尚未配置模型服务。打开右上角「设置」，填写 OpenAI 兼容 API 的 baseUrl、模型名与 API Key 后重试。'
      cb.onDelta(notice)
      conversation.messages.push({ role: 'user', content: userText })
      conversation.messages.push({ role: 'assistant', content: notice })
      this.store.saveConversation(conversation)
      return notice
    }
    let full = ''
    for await (const delta of streamChat(cfg!, messages)) {
      full += delta
      cb.onDelta(delta)
    }
    conversation.messages.push({ role: 'user', content: userText })
    conversation.messages.push({ role: 'assistant', content: full })
    this.store.saveConversation(conversation)
    return full
  }

  getHistory(): ChatMessage[] {
    return this.store.loadConversation('default').messages
  }
}
