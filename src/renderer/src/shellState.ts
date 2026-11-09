export const READING_COLUMN_MAX = 720
export const ROSTER_WIDTH = 212

export const ROSTER_ACTIVE = new Set(['queued', 'running', 'needs_input', 'pending_check'])

export interface TaskView {
  id: string
  title: string
  instruction: string
  cwd: string
  status: string
  resident_bot_id?: string
  progress?: string
  summary?: string
  error?: string
  pending_kind?: 'question' | 'approval'
  pending_prompt?: string
  updated_at: string
}

export interface ResidentView {
  id: string
  name: string
}

export interface MemoView {
  id: string
  content: string
  due_at?: string
  status: 'active' | 'done'
  created_at: string
}

export type Surface =
  | { kind: 'conversation' }
  | { kind: 'tasks' }
  | { kind: 'task'; taskId: string }
  | { kind: 'settings' }

export interface RosterEntry {
  key: string
  name: string
  kind: 'temporary' | 'resident'
  taskId?: string
  residentId?: string
}

export function asksToSeeMemos(text: string): boolean {
  if (/(记一下|记到|别忘了|提醒我|添加备忘|新建备忘|建一条备忘|完成这件备忘)/.test(text)) return false
  return /(看[\u4e00-\u9fff]{0,4}备忘|查[\u4e00-\u9fff]{0,4}备忘|显示备忘|打开备忘|备忘列表|我的备忘|有哪些备忘|未完成的备忘|备忘里|备忘录里)/.test(text)
}

export function memosWereRequested(messages: { role: string; content: string }[]): boolean {
  return messages.some((message) => message.role === 'user' && asksToSeeMemos(message.content))
}

export function nearestUnfinished(memos: MemoView[]): MemoView | null {
  const active = memos.filter((memo) => memo.status === 'active')
  if (active.length === 0) return null
  const withDue = active.filter((memo) => memo.due_at && !Number.isNaN(Date.parse(memo.due_at)))
  if (withDue.length > 0) {
    return [...withDue].sort((a, b) => Date.parse(a.due_at!) - Date.parse(b.due_at!))[0]
  }
  return [...active].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0]
}

/** 浮层清单顺序：有到期的未完成（早的在前），无到期的未完成，已完成。同组保持原序。 */
export function memoSheetOrder(memos: MemoView[]): MemoView[] {
  const due = (memo: MemoView): number => (memo.due_at ? Date.parse(memo.due_at) : Number.NaN)
  const group = (memo: MemoView): number => {
    if (memo.status === 'done') return 2
    return Number.isNaN(due(memo)) ? 1 : 0
  }
  return [...memos].sort((a, b) => {
    const byGroup = group(a) - group(b)
    if (byGroup !== 0) return byGroup
    return group(a) === 0 ? due(a) - due(b) : 0
  })
}

export function rosterEntries(tasks: TaskView[], residents: ResidentView[]): RosterEntry[] {
  const temporary = tasks
    .filter((task) => !task.resident_bot_id && ROSTER_ACTIVE.has(task.status))
    .map((task) => ({
      key: `task:${task.id}`,
      name: task.title || '任务',
      kind: 'temporary' as const,
      taskId: task.id
    }))
  const residentRows = residents.map((bot) => ({
    key: `resident:${bot.id}`,
    name: bot.name,
    kind: 'resident' as const,
    residentId: bot.id
  }))
  return [...temporary, ...residentRows]
}

export function activeTaskForResident(tasks: TaskView[], residentId: string): TaskView | null {
  const active = tasks.filter((task) => task.resident_bot_id === residentId && ROSTER_ACTIVE.has(task.status))
  return active[active.length - 1] ?? null
}
