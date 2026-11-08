import { useEffect, useMemo, useRef, useState } from 'react'
import { baseRevisionAfterSave, SubmitDraft } from '../../shared/submit-draft'
import { STATUS_LABEL, type Memo } from './types'

type Filter = 'open' | 'overdue' | 'done'
type DueKind = 'none' | 'overdue' | 'today' | 'upcoming'

function dueKind(iso?: string): DueKind {
  if (!iso) return 'none'
  const time = Date.parse(iso)
  if (Number.isNaN(time)) return 'none'
  if (time < Date.now()) return 'overdue'
  const due = new Date(time)
  const now = new Date()
  if (due.getFullYear() === now.getFullYear() && due.getMonth() === now.getMonth() && due.getDate() === now.getDate()) return 'today'
  return 'upcoming'
}

function dueLabel(iso: string | undefined, kind: DueKind): string {
  if (!iso || kind === 'none') return '无到期'
  const text = new Date(iso).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  if (kind === 'overdue') return `逾期 ${text}`
  if (kind === 'today') return `今天 ${text}`
  return text
}

const SOURCE: Record<string, string> = { chat: '对话', manual: '手记', phone: '手机' }

function toLocalInput(iso?: string): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function MemoRail({ memos, onCollapse, onStage, focusToken = 0 }: { memos: Memo[]; onCollapse: () => void; onStage: (memo: Memo) => void; focusToken?: number }) {
  const [text, setText] = useState('')
  const [due, setDue] = useState('')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('open')
  const [saving, setSaving] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [draftDue, setDraftDue] = useState('')
  const [editError, setEditError] = useState('')
  const [editSaving, setEditSaving] = useState(false)
  const [captureError, setCaptureError] = useState('')
  const [baseRevision, setBaseRevision] = useState(0)
  const captureDraft = useRef(new SubmitDraft())
  const editDraft = useRef(new SubmitDraft())
  const editRequest = useRef<number | null>(null)
  const captureRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'm') {
        event.preventDefault()
        captureRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (focusToken > 0) captureRef.current?.focus()
  }, [focusToken])

  const counts = useMemo(() => {
    const active = memos.filter((m) => m.status === 'active')
    return {
      open: active.length,
      overdue: active.filter((m) => dueKind(m.due_at) === 'overdue').length,
      done: memos.filter((m) => m.status === 'done').length
    }
  }, [memos])

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    const rank: Record<DueKind, number> = { overdue: 0, today: 1, upcoming: 2, none: 3 }
    return memos
      .filter((m) => {
        if (filter === 'done') return m.status === 'done'
        if (m.status !== 'active') return false
        if (filter === 'overdue') return dueKind(m.due_at) === 'overdue'
        return true
      })
      .filter((m) => !q || m.content.toLowerCase().includes(q))
      .sort((a, b) => {
        if (filter === 'done') return Date.parse(b.created_at) - Date.parse(a.created_at)
        const byDue = rank[dueKind(a.due_at)] - rank[dueKind(b.due_at)]
        if (byDue !== 0) return byDue
        return Date.parse(a.due_at || a.created_at) - Date.parse(b.due_at || b.created_at)
      })
  }, [memos, filter, query])

  const showCapture = (): void => {
    setText(captureDraft.current.getText())
    setDue(captureDraft.current.getDue())
    setSaving(captureDraft.current.isPending())
  }

  const showEdit = (): void => {
    setDraft(editDraft.current.getText())
    setDraftDue(editDraft.current.getDue())
    setEditSaving(editDraft.current.isPending())
  }

  const beginEdit = (memo: Memo): void => {
    const pending = editRequest.current
    if (pending !== null) {
      editDraft.current.cancel(pending)
      editRequest.current = null
    }
    editDraft.current.setFields(memo.content, toLocalInput(memo.due_at))
    setEditingId(memo.id)
    showEdit()
    setBaseRevision(memo.revision ?? 0)
    setEditError('')
  }

  const cancelEdit = (): void => {
    const pending = editRequest.current
    if (pending !== null) {
      editDraft.current.cancel(pending)
      editRequest.current = null
    }
    setEditingId(null)
    setDraft('')
    setDraftDue('')
    setEditError('')
    setEditSaving(false)
  }

  const saveEdit = (): void => {
    if (!editingId || editDraft.current.isPending()) return
    if (!editDraft.current.getText().trim()) {
      setEditError('备忘内容不能为空')
      return
    }
    const snap = editDraft.current.begin(() => 'edit')
    editRequest.current = snap.id
    const revision = baseRevision
    setEditSaving(true)
    setEditError('')
    void window.lot.updateMemo(editingId, {
      content: snap.text.trim(),
      dueAt: snap.due ? new Date(snap.due).toISOString() : null,
      baseRevision: revision
    }).then(
      (result) => {
        if (!result.ok) {
          editDraft.current.failure(snap.id)
          if (editRequest.current === snap.id) editRequest.current = null
          showEdit()
          setEditError(result.detail ?? '没有保存')
          return
        }
        const receipt = editDraft.current.success(snap.id)
        if (editRequest.current === snap.id) editRequest.current = null
        if (receipt === 'cleared') {
          setEditingId(null)
          setDraft('')
          setDraftDue('')
          setEditError('')
          setEditSaving(false)
          return
        }
        showEdit()
        if (receipt === 'kept') setBaseRevision(baseRevisionAfterSave(receipt, revision, result.memo?.revision))
      },
      () => {
        editDraft.current.failure(snap.id)
        if (editRequest.current === snap.id) editRequest.current = null
        showEdit()
        setEditError('没有保存，刚才写的还在')
      }
    )
  }

  const add = (): void => {
    if (!captureDraft.current.getText().trim() || captureDraft.current.isPending()) return
    const snap = captureDraft.current.begin(() => crypto.randomUUID())
    setSaving(true)
    setCaptureError('')
    void window.lot.addMemo(snap.text.trim(), snap.due ? new Date(snap.due).toISOString() : undefined, snap.clientKey).then(
      () => {
        captureDraft.current.success(snap.id)
        showCapture()
      },
      () => {
        captureDraft.current.failure(snap.id)
        showCapture()
        setCaptureError('没有保存，刚才写的还在')
      }
    )
  }

  return (
    <aside className="memo-rail">
      <div className="rail-head">
        <div>
          <div className="rail-kicker">备忘</div>
          <h2>还没做完的事</h2>
        </div>
        <button className="texty" onClick={onCollapse}>收起</button>
      </div>
      <form
        className="capture"
        onSubmit={(e) => {
          e.preventDefault()
          add()
        }}
      >
        <textarea
          ref={captureRef}
          value={text}
          rows={2}
          aria-label="备忘正文"
          placeholder="直接写下来。Ctrl+Shift+M 或 ⌘⇧M 回到这里"
          onChange={(e) => {
            captureDraft.current.setFields(e.target.value, due)
            showCapture()
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              add()
            }
          }}
        />
        <div className="capture-row">
          <label>
            到期
            <input type="datetime-local" value={due} onChange={(e) => {
              captureDraft.current.setFields(text, e.target.value)
              showCapture()
            }} />
          </label>
          <button className="primary" type="submit" disabled={!text.trim() || saving}>{saving ? '记下中…' : '记下'}</button>
        </div>
        {captureError && <p className="edit-error">{captureError}</p>}
      </form>
      <input className="search" aria-label="搜索备忘" value={query} placeholder="搜索备忘" onChange={(e) => setQuery(e.target.value)} />
      <div className="filters">
        {([
          ['open', `未完成 ${counts.open}`],
          ['overdue', `逾期 ${counts.overdue}`],
          ['done', `已完成 ${counts.done}`]
        ] as [Filter, string][]).map(([key, label]) => (
          <button key={key} className={filter === key ? 'chip on' : 'chip'} onClick={() => setFilter(key)}>{label}</button>
        ))}
      </div>
      <div className="memo-list">
        {visible.length === 0 && <div className="memo-empty">{query ? '没有匹配的备忘' : filter === 'done' ? '还没有已完成的备忘' : '空白。上面写一句就会留在这里。'}</div>}
        {visible.map((m) => {
          const kind = dueKind(m.due_at)
          return (
            <article key={m.id} className={`memo-card ${m.status} ${kind}`}>
              <div className="memo-card-top">
                <span className={`due-pill ${kind}`}>{dueLabel(m.due_at, kind)}</span>
                <span className="src">{SOURCE[m.source ?? 'manual'] ?? '手记'}</span>
              </div>
              {editingId === m.id ? (
                <form
                  className="memo-edit"
                  onSubmit={(e) => {
                    e.preventDefault()
                    saveEdit()
                  }}
                >
                  <textarea
                    value={draft}
                    rows={4}
                    aria-label="编辑备忘正文"
                    onChange={(e) => {
                      editDraft.current.setFields(e.target.value, draftDue)
                      showEdit()
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault()
                        cancelEdit()
                      }
                      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                        e.preventDefault()
                        saveEdit()
                      }
                    }}
                  />
                  <label>
                    到期
                    <input type="datetime-local" value={draftDue} onChange={(e) => {
                      editDraft.current.setFields(draft, e.target.value)
                      showEdit()
                    }} />
                  </label>
                  {editError && <p className="edit-error">{editError}</p>}
                  <div className="memo-card-actions">
                    <button className="primary slim" type="submit" disabled={editSaving || !draft.trim()}>{editSaving ? '保存中…' : '保存'}</button>
                    <button className="ghost slim" type="button" onClick={cancelEdit} disabled={editSaving}>取消</button>
                  </div>
                </form>
              ) : (
                <p>{m.content}</p>
              )}
              {(m.links?.tasks.length || m.links?.messages.length) ? (
                <div className="memo-links">
                  {m.links?.messages.map((message) => <span key={message.id}>对话：{message.excerpt}</span>)}
                  {m.links?.tasks.map((task) => <span key={task.id}>{STATUS_LABEL[task.status] ?? task.status} · {task.title}</span>)}
                </div>
              ) : null}
              <div className="memo-card-actions">
                {m.status === 'active' && editingId !== m.id && <button className="ghost slim" onClick={() => beginEdit(m)}>编辑</button>}
                {m.status === 'active' && <button className="ghost slim" onClick={() => onStage(m)}>放到对话</button>}
                {m.status === 'active' ? (
                  <button className="primary slim" onClick={() => void window.lot.completeMemo(m.id)}>完成</button>
                ) : (
                  <button className="ghost slim" onClick={() => void window.lot.reopenMemo(m.id)}>撤销</button>
                )}
                <button className="texty" onClick={() => void window.lot.deleteMemo(m.id)}>删除</button>
              </div>
            </article>
          )
        })}
      </div>
    </aside>
  )
}
