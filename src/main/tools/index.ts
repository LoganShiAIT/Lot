// 首批本机工具（W-06）：只读批——list_dir / read_file。
// 约定范围（首批，可在设置中扩展）：用户主目录下 Documents / Desktop / Downloads。
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import type { LotStore } from '../store/store'

export interface ToolDef {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

export interface ToolResult {
  ok: boolean
  output: string
}

/** 工具执行上下文：备忘录工具操作 Lot 自身数据，不触碰文件系统 */
export interface ToolContext {
  store: LotStore
}

export function allowedRoots(): string[] {
  const home = homedir()
  return [join(home, 'Documents'), join(home, 'Desktop'), join(home, 'Downloads')].map((p) => resolve(p))
}

function guardPath(input: string): string {
  const p = resolve(input.replace(/^~(?=[/\\])/, homedir()))
  const ok = allowedRoots().some((root) => p === root || p.startsWith(root + sep))
  if (!ok) throw new Error(`路径超出约定范围（首批：Documents / Desktop / Downloads）：${p}`)
  return p
}

export const TOOL_DEFS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'list_dir',
      description: '列出目录内容。返回名称与是否目录。',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: '目录绝对路径' } },
        required: ['path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: '读取文本文件内容（最多 64KB）。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '文件绝对路径' },
          max_bytes: { type: 'number', description: '最多读取字节数，默认 65536' }
        },
        required: ['path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_memo',
      description: '创建一条备忘录。用户说「记一下/备忘/别忘了/提醒我…」时使用；自然语言时间须换算为 ISO 8601 绝对时间（含时区偏移）。',
      parameters: {
        type: 'object',
        properties: {
          content: { type: 'string', description: '备忘内容（简洁、保留关键信息）' },
          due_at: { type: 'string', description: '到期时间，ISO 8601，如 2026-10-28T09:00:00+08:00；无时间则省略' }
        },
        required: ['content']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_memos',
      description: '按关键词检索备忘录（含已完成）。用户问「我记过什么…/什么时候…」时使用。',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: '关键词' } },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_memos',
      description: '列出备忘录。默认只列未完成的。',
      parameters: {
        type: 'object',
        properties: { status: { type: 'string', enum: ['active', 'done'], description: '默认 active' } },
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'complete_memo',
      description: '把一条备忘标记为已完成。',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string', description: '备忘 id（来自 list/search 结果）' } },
        required: ['id']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_tasks',
      description:
        '按状态列出任务，只返回 id、标题和状态。默认列未完成的（queued/running/needs_input/pending_check）；completed/failed/stopped 需显式指定状态查询。',
      parameters: {
        type: 'object',
        properties: {
          status: {
            type: 'string',
            enum: ['queued', 'running', 'needs_input', 'pending_check', 'completed', 'failed', 'stopped'],
            description: '要查询的状态；省略则列全部未完成任务'
          }
        },
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'read_task',
      description: '按 id 读取一个任务已保存的指令、状态、进度和结果。任务正文只存在任务表里，需要时用这个工具查看。',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string', description: '任务 id（来自 list_tasks 或系统提示里的任务索引）' } },
        required: ['id']
      }
    }
  }
]

function fmtMemo(m: { id: string; content: string; due_at?: string; status: string }): string {
  return `[${m.status === 'done' ? '已完成' : '未完成'}] ${m.id} ${m.content}${m.due_at ? `（到期 ${m.due_at}）` : ''}`
}

export function executeTool(name: string, argsJson: string, ctx: ToolContext): ToolResult {
  let args: Record<string, unknown>
  try {
    args = JSON.parse(argsJson || '{}')
  } catch {
    return { ok: false, output: `参数不是合法 JSON：${argsJson.slice(0, 100)}` }
  }
  try {
    if (name === 'list_dir') {
      const p = guardPath(String(args.path))
      const entries = readdirSync(p).map((e) => {
        const isDir = statSync(join(p, e)).isDirectory()
        return `${isDir ? '[D] ' : '    '}${e}`
      })
      return { ok: true, output: entries.slice(0, 500).join('\n') || '(空目录)' }
    }
    if (name === 'read_file') {
      const p = guardPath(String(args.path))
      const max = Math.min(Number(args.max_bytes) || 65536, 262144)
      const buf = readFileSync(p)
      const text = buf.subarray(0, max).toString('utf-8')
      return { ok: true, output: buf.length > max ? text + `\n…(截断，共 ${buf.length} 字节)` : text }
    }
    if (name === 'create_memo') {
      const content = String(args.content ?? '').trim()
      if (!content) return { ok: false, output: 'content 不能为空' }
      let due = args.due_at ? String(args.due_at) : undefined
      if (due && Number.isNaN(Date.parse(due))) return { ok: false, output: `due_at 不是合法时间：${due}` }
      const m = ctx.store.addMemo(content, { due_at: due, source: 'chat' })
      return { ok: true, output: `已创建备忘 ${m.id}：${m.content}${m.due_at ? `（到期 ${m.due_at}）` : ''}` }
    }
    if (name === 'search_memos') {
      const hits = ctx.store.searchMemos(String(args.query ?? ''))
      return { ok: true, output: hits.length === 0 ? '（无匹配）' : hits.map(fmtMemo).join('\n') }
    }
    if (name === 'list_memos') {
      const status = args.status === 'done' ? 'done' : 'active'
      const list = ctx.store.listMemos(status)
      return { ok: true, output: list.length === 0 ? '（无）' : list.map(fmtMemo).join('\n') }
    }
    if (name === 'complete_memo') {
      const m = ctx.store.completeMemo(String(args.id ?? ''))
      return m ? { ok: true, output: `备忘 ${m.id} 已完成：${m.content}` } : { ok: false, output: '未找到该 id' }
    }
    if (name === 'list_tasks') {
      const all = ctx.store.listTasks()
      const status = args.status ? String(args.status) : null
      const unfinished = ['queued', 'running', 'needs_input', 'pending_check']
      const list = status ? all.filter((t) => t.status === status) : all.filter((t) => unfinished.includes(t.status))
      const lines = list.map((t) => `[${t.status}] ${t.id} ${t.title}`)
      return { ok: true, output: lines.length === 0 ? '（无）' : lines.join('\n') }
    }
    if (name === 'read_task') {
      const t = ctx.store.getTask(String(args.id ?? ''))
      if (!t) return { ok: false, output: '未找到该任务 id' }
      const lines = [
        `id：${t.id}`,
        `标题：${t.title}`,
        `状态：${t.status}`,
        `指令：${t.instruction}`,
        `进度：${t.progress ?? '（暂无）'}`,
        `结果：${t.summary ?? '（暂无）'}`,
        t.error ? `错误：${t.error}` : null
      ].filter((x): x is string => !!x)
      return { ok: true, output: lines.join('\n') }
    }
    return { ok: false, output: `未知工具：${name}` }
  } catch (err) {
    return { ok: false, output: `工具执行失败：${(err as Error).message}` }
  }
}

const this_ = {
  fmtMemo(m: { id: string; content: string; due_at?: string; status: string }): string {
    return `[${m.status === 'done' ? '已完成' : '未完成'}] ${m.id} ${m.content}${m.due_at ? `（到期 ${m.due_at}）` : ''}`
  }
}
