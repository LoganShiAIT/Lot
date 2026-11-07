import type { Task } from './types'
import { STATUS_LABEL } from './types'

const LIVE = new Set(['queued', 'running', 'needs_input', 'pending_check'])

export function TaskStrip({ tasks }: { tasks: Task[] }) {
  const live = tasks.filter((t) => LIVE.has(t.status))
  if (live.length === 0) return null
  return (
    <div className="task-strip" aria-label="进行中的任务">
      {live.map((task) => (
        <div key={task.id} className={`strip-card st-${task.status}`}>
          <span className="task-status">{STATUS_LABEL[task.status] ?? task.status}</span>
          <span className="strip-title">{task.title || task.instruction.slice(0, 42)}</span>
          {(task.status === 'running' || task.status === 'queued') && (
            <button className="texty" onClick={() => void window.lot.stopTask(task.id)}>停止</button>
          )}
        </div>
      ))}
    </div>
  )
}
