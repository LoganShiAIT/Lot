// 本地记录（W-03 前的最小实现）：JSON 文件持久化到 userData。
// W-03 将迁移为 SQLite 并补全任务/会话/轮次关联与恢复。
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { ChatMessage } from '../models/openaiCompat'

export interface Conversation {
  id: string
  title: string
  messages: ChatMessage[]
  updatedAt: string
}

export interface Settings {
  model: {
    baseUrl: string
    model: string
    apiKey?: string
  } | null
}

export class JsonStore {
  constructor(private dir: string) {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  }

  private conversationsPath(): string {
    return join(this.dir, 'conversations.json')
  }

  settingsPath(): string {
    return join(this.dir, 'settings.json')
  }

  loadSettings(): Settings {
    try {
      return JSON.parse(readFileSync(this.settingsPath(), 'utf-8'))
    } catch {
      return { model: null }
    }
  }

  saveSettings(settings: Settings): void {
    writeFileSync(this.settingsPath(), JSON.stringify(settings, null, 2), 'utf-8')
  }

  loadConversation(id = 'default'): Conversation {
    try {
      const all: Conversation[] = JSON.parse(readFileSync(this.conversationsPath(), 'utf-8'))
      const found = all.find((c) => c.id === id)
      if (found) return found
    } catch {
      // 文件不存在或损坏时返回新对话
    }
    return { id, title: '主对话', messages: [], updatedAt: new Date().toISOString() }
  }

  saveConversation(conversation: Conversation): void {
    let all: Conversation[] = []
    try {
      all = JSON.parse(readFileSync(this.conversationsPath(), 'utf-8'))
    } catch {
      // 首次写入
    }
    const idx = all.findIndex((c) => c.id === conversation.id)
    conversation.updatedAt = new Date().toISOString()
    if (idx >= 0) all[idx] = conversation
    else all.push(conversation)
    writeFileSync(this.conversationsPath(), JSON.stringify(all, null, 2), 'utf-8')
  }
}
