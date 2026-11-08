import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  EMPTY_NOTE,
  EMPTY_QUESTION,
  activeTaskForResident,
  nearestUnfinished,
  rosterEntries,
  type MemoView,
  type ResidentView,
  type Surface,
  type TaskView
} from './shellState'

export interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
  kind: 'text' | 'task-card'
  task_id?: string
  source?: 'desktop' | 'phone'
  memo_id?: string
  done?: boolean
}

interface TaskResult {
  ok: boolean
  detail?: string
}

export interface ShellProps {
  messages: ChatMessage[]
  tasks: TaskView[]
  residents: ResidentView[]
  memos: MemoView[]
  needsKey?: boolean
  memoRequested: boolean
  memoExpanded: boolean
  modelName: string
  input: string
  streaming: boolean
  toolLine: string
  surface: Surface
  settings?: ReactNode
  /** 手机控制面板（cursor 线）。提供时渲染在舞台顶部。 */
  phone?: ReactNode
  onTogglePhone?: () => void
  /** 备忘侧栏（cursor 线）。提供时渲染在名册与舞台之间。 */
  rail?: ReactNode
  onToggleRail?: () => void
  /** 进行中任务条（cursor 线）。提供时渲染在舞台列顶部。 */
  taskStrip?: ReactNode
  /** 输入框上方的提示条（cursor 线：备忘关联提示等）。 */
  composerHint?: ReactNode
  dataWarning?: string
  onInput: (value: string) => void
  onSend: () => void
  onOpenPrimary: () => void
  onOpenTasks: () => void
  onOpenSettings: () => void
  onOpenTask: (taskId: string) => void
  onOpenResident: (residentId: string) => void
  onToggleMemo: () => void
  onAddMemo: (content: string, due?: string) => void
  onCompleteMemo: (id: string) => void
  onAppend: (taskId: string, text: string) => Promise<TaskResult>
  onStop: (taskId: string) => Promise<TaskResult>
  onReply: (taskId: string, text: string) => Promise<TaskResult>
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

export function FramedMark({ size = 22 }: { size?: number }) {
  return (
    <svg className="mark" data-mark="framed" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect x="2.5" y="2.5" width="27" height="27" rx="7" fill="none" stroke="currentColor" strokeWidth="2" />
      <rect x="9" y="15" width="14" height="11" rx="3" fill="currentColor" />
    </svg>
  )
}

export function InnerMark({ size = 14 }: { size?: number }) {
  return (
    <svg className="mark" data-mark="inner" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect x="6" y="12" width="20" height="14" rx="3.5" fill="currentColor" />
    </svg>
  )
}

export default function Shell(props: ShellProps) {
  const bottomRef = useRef<HTMLDivElement>(null)
  const entries = rosterEntries(props.tasks, props.residents)
  const showEmpty = props.surface.kind === 'conversation' && props.messages.length === 0
  const openTaskId = props.surface.kind === 'task' ? props.surface.taskId : ''
  const focusedTask = openTaskId ? props.tasks.find((task) => task.id === openTaskId) : undefined

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [props.messages, props.toolLine, props.surface])

  return (
    <div className="shell">
      <aside className="roster">
        <button
          type="button"
          className={`roster-row primary${props.surface.kind === 'conversation' ? ' selected' : ''}`}
          onClick={props.onOpenPrimary}
        >
          <FramedMark />
          <span className="roster-name">Lot</span>
        </button>
        <div className="roster-list">
          {entries.map((entry) => {
            const selected =
              props.surface.kind === 'task' &&
              (entry.taskId === props.surface.taskId ||
                (!!entry.residentId && activeTaskForResident(props.tasks, entry.residentId)?.id === props.surface.taskId))
            return (
              <button
                key={entry.key}
                type="button"
                className={`roster-row${selected ? ' selected' : ''}`}
                data-bot-kind={entry.kind}
                onClick={() => (entry.kind === 'temporary' ? props.onOpenTask(entry.taskId!) : props.onOpenResident(entry.residentId!))}
              >
                <InnerMark />
                <span className="roster-name">{entry.name}</span>
              </button>
            )
          })}
        </div>
        <div className="roster-foot">
          {props.onTogglePhone && (
            <button type="button" className="roster-row" onClick={props.onTogglePhone}>
              手机
            </button>
          )}
          {props.onToggleRail && (
            <button type="button" className="roster-row" onClick={props.onToggleRail}>
              备忘
            </button>
          )}
          <button type="button" className={`roster-row${props.surface.kind === 'tasks' ? ' selected' : ''}`} onClick={props.onOpenTasks}>
            任务
          </button>
          <button type="button" className={`roster-row${props.surface.kind === 'settings' ? ' selected' : ''}`} onClick={props.onOpenSettings}>
            设置
          </button>
        </div>
      </aside>
      {props.rail}
      <div className="stage">
        {props.dataWarning && <p className="data-warning" role="alert">{props.dataWarning}</p>}
        {props.phone}
        <div className="column" data-column={props.surface.kind}>
          {props.taskStrip}
          {props.surface.kind === 'settings' ? (
            <div className="column-body">{props.settings}</div>
          ) : showEmpty ? (
            <div className="column-body center">
              <h1 className="ask">{EMPTY_QUESTION}</h1>
              <p className="ask-note">{EMPTY_NOTE}</p>
              {props.needsKey && (
                <button type="button" className="key-entry" onClick={props.onOpenSettings}>填写 API Key</button>
              )}
              <Composer {...props} dock="center" />
            </div>
          ) : (
            <>
              {props.composerHint && <div className="composer-hint-host">{props.composerHint}</div>}
              <div className="column-body transcript reading">
                {props.surface.kind === 'tasks' && <TaskIndex tasks={props.tasks} onOpen={props.onOpenTask} />}
                {props.surface.kind === 'task' && (
                  <TaskCard task={focusedTask} onAppend={props.onAppend} onStop={props.onStop} onReply={props.onReply} />
                )}
                {props.surface.kind === 'conversation' &&
                  props.messages.map((message, index) => (
                    <MessageRow
                      key={`${message.kind}-${message.task_id ?? index}`}
                      message={message}
                      tasks={props.tasks}
                      streaming={props.streaming}
                      last={index === props.messages.length - 1}
                      onAppend={props.onAppend}
                      onStop={props.onStop}
                      onReply={props.onReply}
                    />
                  ))}
                {props.toolLine && <div className="tool-line">{props.toolLine}</div>}
                <div ref={bottomRef} />
              </div>
              <Composer {...props} dock="bottom" />
            </>
          )}
          {props.memoRequested && props.surface.kind !== 'settings' && (
            <MemoBanner
              memos={props.memos}
              expanded={props.memoExpanded}
              onToggle={props.onToggleMemo}
              onAdd={props.onAddMemo}
              onComplete={props.onCompleteMemo}
            />
          )}
        </div>
      </div>
    </div>
  )
}

function Composer({
  input,
  modelName,
  streaming,
  dock,
  onInput,
  onSend
}: ShellProps & { dock: 'center' | 'bottom' }) {
  return (
    <form
      className={`composer dock-${dock}`}
      data-composer={dock}
      onSubmit={(event) => {
        event.preventDefault()
        onSend()
      }}
    >
      <div className="composer-capsule">
        <textarea
          value={input}
          rows={2}
          placeholder="写给 Lot"
          onChange={(event) => onInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              onSend()
            }
          }}
        />
        <div className="composer-meta">
          <span className="model-name">{modelName || '未配置'}</span>
          {input.trim() && (
            <button type="submit" className="send" disabled={streaming}>
              发送
            </button>
          )}
        </div>
      </div>
    </form>
  )
}

function MessageRow({
  message,
  tasks,
  streaming,
  last,
  onAppend,
  onStop,
  onReply
}: {
  message: ChatMessage
  tasks: TaskView[]
  streaming: boolean
  last: boolean
  onAppend: ShellProps['onAppend']
  onStop: ShellProps['onStop']
  onReply: ShellProps['onReply']
}) {
  if (message.kind === 'task-card' && message.task_id) {
    return <TaskCard task={tasks.find((task) => task.id === message.task_id)} onAppend={onAppend} onStop={onStop} onReply={onReply} />
  }
  if (message.role === 'assistant' && !message.content && !(streaming && last)) return null
  if (message.role === 'user') {
    return (
      <div className="msg user">
        <div className="user-text">
          {message.source === 'phone' && <span className="from-phone">手机</span>}
          {message.content}
        </div>
      </div>
    )
  }
  return (
    <div className="msg assistant">
      <FramedMark size={16} />
      <div className="assistant-text">{message.content || '…'}</div>
    </div>
  )
}

function TaskIndex({ tasks, onOpen }: { tasks: TaskView[]; onOpen: (id: string) => void }) {
  const ordered = [...tasks].sort((a, b) => b.updated_at.localeCompare(a.updated_at))
  return (
    <div className="task-index">
      <h2>任务</h2>
      {ordered.length === 0 && <p className="ask-note">还没有任务。</p>}
      {ordered.map((task) => (
        <button key={task.id} type="button" className="task-index-row" onClick={() => onOpen(task.id)}>
          <span>{task.title || task.instruction.slice(0, 48)}</span>
          <span className="task-index-status">{STATUS_LABEL[task.status] ?? task.status}</span>
        </button>
      ))}
    </div>
  )
}

function TaskCard({
  task,
  onAppend,
  onStop,
  onReply
}: {
  task?: TaskView
  onAppend: ShellProps['onAppend']
  onStop: ShellProps['onStop']
  onReply: ShellProps['onReply']
}) {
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
    const result = await onAppend(task.id, appendText.trim())
    setFeedback(result.ok ? '已提交到该任务' : `追加失败：${result.detail}`)
    if (result.ok) setAppendText('')
    setBusy(false)
  }

  const doStop = async (): Promise<void> => {
    setBusy(true)
    const result = await onStop(task.id)
    setFeedback(result.ok ? '已请求停止，等待执行端确认' : `停止失败：${result.detail}`)
    setBusy(false)
  }

  const doReply = async (text: string): Promise<void> => {
    if (!text.trim()) return
    setBusy(true)
    const result = await onReply(task.id, text.trim())
    setFeedback(result.ok ? '已送回该任务' : `回复失败：${result.detail}`)
    if (result.ok) setReplyText('')
    setBusy(false)
  }

  return (
    <div className={`task-card st-${task.status}`}>
      <div className="task-head">
        <span className={`task-status${active ? ' running' : ''}`}>{STATUS_LABEL[task.status] ?? task.status}</span>
        <span className="task-cwd" title={task.cwd}>{task.cwd}</span>
      </div>
      <div className="task-instruction">{task.instruction.slice(0, 200)}</div>
      {task.pending_prompt && <div className="task-prompt">{task.pending_prompt}</div>}
      {active && task.progress && <div className="task-progress">{task.progress.slice(-400)}</div>}
      {task.summary && <div className="task-summary">{task.summary.slice(0, 1200)}</div>}
      {task.error && <div className="task-error">{task.error.slice(0, 500)}</div>}
      {task.status === 'needs_input' && task.pending_kind === 'approval' && (
        <div className="task-actions">
          <button type="button" className="send" onClick={() => void doReply('allowed-once')} disabled={busy}>允许一次</button>
          <button type="button" className="ghost danger" onClick={() => void doReply('rejected')} disabled={busy}>拒绝</button>
        </div>
      )}
      {task.status === 'needs_input' && task.pending_kind === 'question' && (
        <div className="task-actions">
          <input
            value={replyText}
            placeholder="回复这个提问…"
            onChange={(event) => setReplyText(event.target.value)}
            onKeyDown={(event) => event.key === 'Enter' && void doReply(replyText)}
            disabled={busy}
          />
          <button type="button" className="send" onClick={() => void doReply(replyText)} disabled={busy || !replyText.trim()}>回复</button>
        </div>
      )}
      <div className="task-actions">
        <input
          value={appendText}
          placeholder="追加要求到该任务…"
          onChange={(event) => setAppendText(event.target.value)}
          onKeyDown={(event) => event.key === 'Enter' && void doAppend()}
          disabled={!canAppend || busy}
        />
        <button type="button" className="ghost" onClick={() => void doAppend()} disabled={!canAppend || busy || !appendText.trim()}>追加</button>
        {active && (
          <button type="button" className="ghost danger" onClick={() => void doStop()} disabled={busy}>停止</button>
        )}
      </div>
      {feedback && <div className="task-feedback">{feedback}</div>}
    </div>
  )
}

function MemoBanner({
  memos,
  expanded,
  onToggle,
  onAdd,
  onComplete
}: {
  memos: MemoView[]
  expanded: boolean
  onToggle: () => void
  onAdd: (content: string, due?: string) => void
  onComplete: (id: string) => void
}) {
  const [text, setText] = useState('')
  const [due, setDue] = useState('')
  const active = memos.filter((memo) => memo.status === 'active')
  const nearest = nearestUnfinished(memos)
  const fmtDue = (iso?: string): string => {
    if (!iso) return ''
    return new Date(iso).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  }

  return (
    <aside className={`memo-banner${expanded ? ' expanded' : ''}`} data-memo="banner" aria-label="备忘">
      <button type="button" className="memo-summary" onClick={onToggle}>
        {active.length} 条未完成{nearest ? ` · ${nearest.content}` : ''}
      </button>
      {expanded && (
        <div className="memo-body">
          <div className="memo-add">
            <input
              value={text}
              placeholder="新备忘内容"
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => event.key === 'Enter' && text.trim() && onAdd(text.trim(), due || undefined)}
            />
            <input className="due" type="datetime-local" value={due} onChange={(event) => setDue(event.target.value)} />
            <button
              type="button"
              className="send"
              onClick={() => {
                if (!text.trim()) return
                onAdd(text.trim(), due || undefined)
                setText('')
                setDue('')
              }}
            >
              添加
            </button>
          </div>
          {active.length === 0 && <div className="memo-empty">没有未完成备忘。</div>}
          {active.map((memo) => (
            <div key={memo.id} className="memo-row">
              <span className="memo-content">{memo.content}</span>
              {memo.due_at && <span className="memo-due">{fmtDue(memo.due_at)}</span>}
              <button type="button" className="ghost" onClick={() => onComplete(memo.id)}>完成</button>
            </div>
          ))}
        </div>
      )}
    </aside>
  )
}
