import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  EMPTY_NOTE,
  EMPTY_QUESTION,
  activeTaskForLot,
  asksToSeeMemos,
  type MemoView,
  type Surface,
  type TaskView
} from './shellState'
import type { LotView } from './types'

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
  lots: LotView[]
  openLotId: string
  messages: ChatMessage[]
  tasks: TaskView[]
  memos: MemoView[]
  needsKey?: boolean
  memoRequested: boolean
  memoExpanded: boolean
  modelName: string
  input: string
  streaming: boolean
  toolLine: string
  surface: Surface
  /** 新建 Lot 的浮层是否打开。打开时对话留在原处。 */
  createOpen: boolean
  settings?: ReactNode
  /** 输入框上方的提示条（备忘关联提示等）。 */
  composerHint?: ReactNode
  dataWarning?: string
  onInput: (value: string) => void
  onSend: () => void
  onOpenLot: (lotId: string) => void
  onToggleCreate: () => void
  onCreateLot: (name: string, background: string) => Promise<{ ok: boolean; detail?: string }>
  onOpenSettings: () => void
  onToggleMemo: () => void
  onAddMemo: (content: string, due?: string) => void
  onCompleteMemo: (id: string) => void
  onStop: (taskId: string) => Promise<TaskResult>
}

export const STATUS_LABEL: Record<string, string> = {
  queued: '等待执行',
  running: '执行中',
  needs_input: '需要回答',
  completed: '完成',
  failed: '失败',
  stopped: '已停止',
  pending_check: '待核对'
}

function PlusMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 3v10M3 8h10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  )
}

/** 应用标志：两枚交叠的环。名册上每一行都是这一枚。 */
export function PrimaryMark({ size = 22 }: { size?: number }) {
  return (
    <svg className="mark" data-mark="primary" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="3.6">
        <ellipse cx="13" cy="16" rx="7" ry="11" transform="rotate(-22 13 16)" />
        <ellipse cx="20.5" cy="17" rx="5.6" ry="8.6" transform="rotate(18 20.5 17)" />
      </g>
    </svg>
  )
}

export default function Shell(props: ShellProps) {
  const bottomRef = useRef<HTMLDivElement>(null)
  const openLot = props.lots.find((lot) => lot.id === props.openLotId) ?? props.lots[0]
  const activeTask = activeTaskForLot(props.tasks, openLot?.id ?? 'default')
  const showEmpty = props.surface.kind === 'conversation' && props.messages.length === 0
  const addSlotRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!props.createOpen) return
    const closeIfOutside = (event: PointerEvent): void => {
      if (addSlotRef.current?.contains(event.target as Node)) return
      props.onToggleCreate()
    }
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') props.onToggleCreate()
    }
    document.addEventListener('pointerdown', closeIfOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeIfOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [props.createOpen, props.onToggleCreate])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [props.messages, props.toolLine, props.surface, props.openLotId])

  return (
    <div className="shell">
      <aside className="roster">
        <div className="roster-top">
          <div className="roster-list">
            {props.lots.map((lot) => (
              <button
                key={lot.id}
                type="button"
                className={`roster-row${lot.id === openLot?.id && props.surface.kind === 'conversation' ? ' selected' : ''}`}
                onClick={() => props.onOpenLot(lot.id)}
              >
                <PrimaryMark />
                <span className="roster-name">{lot.name}</span>
              </button>
            ))}
          </div>
          <div className="roster-add-slot" ref={addSlotRef}>
            <button
              type="button"
              className="roster-add"
              data-add="lot"
              aria-label="新建 Lot"
              aria-expanded={props.createOpen}
              onClick={props.onToggleCreate}
            >
              <PlusMark />
            </button>
            {props.createOpen && (
              <div className="lot-popover" role="dialog" aria-label="新建一个 Lot" data-popover="lot">
                <CreateForm onCreate={props.onCreateLot} />
              </div>
            )}
          </div>
        </div>
        <div className="roster-foot">
          <button type="button" className={`roster-row${props.surface.kind === 'settings' ? ' selected' : ''}`} onClick={props.onOpenSettings}>
            设置
          </button>
        </div>
      </aside>
      <div className="stage">
        {props.dataWarning && <p className="data-warning" role="alert">{props.dataWarning}</p>}
        <div className="column" data-column={props.surface.kind}>
          {props.surface.kind === 'settings' ? (
            <div className="column-body">{props.settings}</div>
          ) : showEmpty ? (
            <div className="column-body center">
              {openLot?.background ? (
                <p className="ask-note background">{openLot.background}</p>
              ) : (
                <>
                  <h1 className="ask">{EMPTY_QUESTION}</h1>
                  <p className="ask-note">{EMPTY_NOTE}</p>
                </>
              )}
              {props.needsKey && (
                <button type="button" className="key-entry" onClick={props.onOpenSettings}>填写 API Key</button>
              )}
              <Composer {...props} dock="center" />
            </div>
          ) : (
            <>
              {activeTask && (
                <ExecutionLine task={activeTask} onStop={props.onStop} />
              )}
              {props.composerHint && <div className="composer-hint-host">{props.composerHint}</div>}
              <div className="column-body transcript reading">
                {props.messages.map((message, index) => (
                  <Fragment key={`${message.kind}-${message.task_id ?? index}`}>
                    <MessageRow
                      message={message}
                      streaming={props.streaming}
                      last={index === props.messages.length - 1}
                    />
                    {message.role === 'user' && asksToSeeMemos(message.content) && index === lastMemoAsk(props.messages) && (
                      <MemoReply memos={props.memos} onComplete={props.onCompleteMemo} />
                    )}
                  </Fragment>
                ))}
                {props.toolLine && <div className="tool-line">{props.toolLine}</div>}
                <div ref={bottomRef} />
              </div>
              <Composer {...props} dock="bottom" />
            </>
          )}
        </div>
      </div>
    </div>
  )
}

/** 新建 Lot：一个名字，一段话。这段话整段成为他的背景。 */
function CreateForm({ onCreate }: { onCreate: (name: string, background: string) => Promise<{ ok: boolean; detail?: string }> }) {
  const [name, setName] = useState('')
  const [background, setBackground] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async (): Promise<void> => {
    if (!name.trim() || !background.trim() || busy) return
    setBusy(true)
    const result = await onCreate(name.trim(), background.trim())
    setBusy(false)
    if (!result.ok) setError(result.detail ?? '没有建成，请再试一次。')
  }

  return (
    <div className="lot-create" data-create="lot">
      <h2>新建一个 Lot</h2>
      <p>给他一个名字，再写一段话。这是一个人设，或者是这件事的背景。</p>
      <div className="field">
        <label>名字</label>
        <input autoFocus value={name} placeholder="比如：整理助手" onChange={(event) => setName(event.target.value)} />
      </div>
      <div className="field">
        <label>一段话</label>
        <textarea
          value={background}
          rows={5}
          placeholder="他是谁，或者这件事的来龙去脉……"
          onChange={(event) => setBackground(event.target.value)}
        />
      </div>
      <div className="settings-actions">
        <button type="button" className="send" onClick={() => void submit()} disabled={busy || !name.trim() || !background.trim()}>
          {busy ? '创建中…' : '创建'}
        </button>
      </div>
      {error && <p className="task-error">{error}</p>}
    </div>
  )
}

/** 未结束的执行在这一条对话里：给一个停止控件；提问也用这个输入框回答。 */
function ExecutionLine({ task, onStop }: { task: TaskView; onStop: (taskId: string) => Promise<TaskResult> }) {
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState('')
  const canStop = task.status === 'queued' || task.status === 'running'

  const doStop = async (): Promise<void> => {
    setBusy(true)
    const result = await onStop(task.id)
    setFeedback(result.ok ? '已请求停止，等执行端确认' : `停止失败：${result.detail}`)
    setBusy(false)
  }

  return (
    <div className="execution-line" data-execution={task.status}>
      <span className={`task-status${task.status === 'running' ? ' running' : ''}`}>{STATUS_LABEL[task.status] ?? task.status}</span>
      <span className="execution-title">{task.status === 'needs_input' ? '在等你的回答：用下面的输入框回复' : task.title}</span>
      {canStop && (
        <button type="button" className="ghost danger" onClick={() => void doStop()} disabled={busy}>
          停止
        </button>
      )}
      {feedback && <span className="execution-feedback">{feedback}</span>}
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
  streaming,
  last
}: {
  message: ChatMessage
  streaming: boolean
  last: boolean
}) {
  // 旧数据里的任务卡片不再渲染：进度和结果如今是对话里的普通消息
  if (message.kind === 'task-card') return null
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
      <PrimaryMark size={16} />
      <div className="assistant-text">{message.content || '…'}</div>
    </div>
  )
}

function lastMemoAsk(messages: ChatMessage[]): number {
  let found = -1
  messages.forEach((message, index) => {
    if (message.role === 'user' && asksToSeeMemos(message.content)) found = index
  })
  return found
}

/** Lot 被问到备忘时，把未完成的备忘当作这句回复里的卡片。 */
function MemoReply({ memos, onComplete }: { memos: MemoView[]; onComplete: (id: string) => void }) {
  const active = memos
    .filter((memo) => memo.status === 'active')
    .sort((a, b) => Date.parse(a.due_at || a.created_at) - Date.parse(b.due_at || b.created_at))
  return (
    <div className="memo-reply" data-memo="reply">
      {active.length === 0 && <p className="memo-empty">没有未完成的备忘。</p>}
      {active.map((memo) => {
        const overdue = !!memo.due_at && !Number.isNaN(Date.parse(memo.due_at)) && Date.parse(memo.due_at) < Date.now()
        const due = memo.due_at
          ? new Date(memo.due_at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
          : '无到期'
        return (
          <article key={memo.id} className={`memo-card${overdue ? ' overdue' : ''}`}>
            <div className="memo-card-top">
              <span className={`due-pill${overdue ? ' overdue' : ''}`}>{overdue ? `逾期 ${due}` : due}</span>
            </div>
            <p>{memo.content}</p>
            <div className="memo-card-actions">
              <button type="button" className="primary slim" onClick={() => onComplete(memo.id)}>完成</button>
            </div>
          </article>
        )
      })}
    </div>
  )
}
