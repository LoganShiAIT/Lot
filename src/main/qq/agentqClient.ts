import { randomUUID } from 'node:crypto'
import { DEFAULT_AGENTQ_BASE_URL } from './settings'

export const AGENTQ_QUEUE_QQBOT = 'qqbot'
export const AGENTQ_TASK_ASYNC_MESSAGE = 'qqbot:message:async'
export const AGENTQ_TASK_DELAYED_REMINDER = 'qqbot:reminder:delayed'

export type AgentqTaskState = 'pending' | 'scheduled' | 'active' | 'retry' | 'archived' | 'completed'

export interface AgentqErrorBody {
  code: string
  message: string
  request_id: string
}

export class AgentqApiError extends Error {
  readonly status: number
  readonly code: string
  readonly requestId: string
  readonly retryable: boolean

  constructor(opts: { status: number; code: string; message: string; requestId: string; retryable: boolean }) {
    super(`AgentQ HTTP ${opts.status} [${opts.code}]: ${opts.message}`)
    this.name = 'AgentqApiError'
    this.status = opts.status
    this.code = opts.code
    this.requestId = opts.requestId
    this.retryable = opts.retryable
  }
}

export function isDuplicateTaskError(err: unknown): err is AgentqApiError {
  return err instanceof AgentqApiError && err.status === 409 && (err.code === 'DUPLICATE_TASK' || err.code === 'TASK_ALREADY_EXISTS')
}

export function isTaskNotFoundError(err: unknown): err is AgentqApiError {
  return err instanceof AgentqApiError && err.status === 404 && err.code === 'TASK_NOT_FOUND'
}

export function isTaskNotCancellableError(err: unknown): err is AgentqApiError {
  return err instanceof AgentqApiError && err.status === 409 && err.code === 'TASK_NOT_CANCELLABLE'
}

export interface AgentqEnqueueRequest {
  queue: string
  type: string
  payload: Record<string, unknown>
  task_id?: string
  unique_key?: string
  unique_ttl_seconds?: number
  process_at?: string
  process_in_seconds?: number
  max_retry?: number
  timeout_seconds?: number
  model?: string
  api_key_id?: string
  callback_url?: string
}

export interface AgentqEnqueueResponse {
  task_id: string
  queue: string
  type: string
  state: AgentqTaskState
  max_retry: number
  retried: number
  unique_key?: string
  callback_url?: string
  created_at: string
  next_process_at: string
}

export interface AgentqTaskSnapshot {
  id: string
  queue: string
  type: string
  payload: unknown
  state: AgentqTaskState
  max_retry: number
  retried: number
  last_err: string
  progress: number
  progress_msg?: string
  unique_key?: string
  model?: string
  api_key_id?: string
  callback_url?: string
  token_usage?: string
  timeout?: number
  lease_token: number
  created_at: string
  updated_at: string
  next_process_at: string
  completed_at?: string
}

export interface AgentqCancelResponse {
  canceled: boolean
  queue: string
  task_id: string
  previous_state: AgentqTaskState
}

export interface AgentqClientOptions {
  baseUrl?: string
  apiToken: string
  timeoutMs?: number
  healthTimeoutMs?: number
  maxRetries?: number
  baseDelayMs?: number
  fetchImpl?: typeof fetch
  log?: (line: string) => void
}

export function redactSecretText(input: string, secrets: Array<string | undefined>): string {
  let out = input
  for (const raw of secrets) {
    const secret = raw?.trim()
    if (secret && out.includes(secret)) {
      out = out.split(secret).join('[REDACTED]')
    }
  }
  return out
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599)
}

export class AgentqClient {
  private readonly baseUrl: string
  private readonly apiToken: string
  private readonly timeoutMs: number
  private readonly healthTimeoutMs: number
  private readonly maxRetries: number
  private readonly baseDelayMs: number
  private readonly fetchImpl: typeof fetch
  private readonly logFn?: (line: string) => void

  constructor(opts: AgentqClientOptions) {
    const rawBase = (opts.baseUrl ?? DEFAULT_AGENTQ_BASE_URL).trim() || DEFAULT_AGENTQ_BASE_URL
    this.baseUrl = rawBase.replace(/\/+$/, '')
    this.apiToken = opts.apiToken
    this.timeoutMs = opts.timeoutMs ?? 5000
    this.healthTimeoutMs = opts.healthTimeoutMs ?? 2000
    this.maxRetries = opts.maxRetries ?? 2
    this.baseDelayMs = opts.baseDelayMs ?? 200
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch
    this.logFn = opts.log
  }

  private log(line: string): void {
    if (!this.logFn) return
    this.logFn(redactSecretText(line, [this.apiToken]))
  }

  toString(): string {
    return `AgentqClient(baseUrl=${this.baseUrl}, token=[REDACTED])`
  }

  /**
   * 免鉴权健康检查探活：GET /healthz（或 /health），默认 2000ms 超时。
   * 不携带 Authorization 头。返回 HTTP 200 且 {"status":"ok"} 时为 true，其余情况返回 false。
   */
  async checkHealth(opts?: { path?: '/healthz' | '/health'; timeoutMs?: number }): Promise<boolean> {
    const path = opts?.path ?? '/healthz'
    const timeoutMs = opts?.timeoutMs ?? this.healthTimeoutMs
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('health check timeout')), timeoutMs)
    try {
      const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: 'GET',
        headers: {
          Accept: 'application/json'
        },
        signal: controller.signal
      })
      if (response.status !== 200) {
        this.log(`[agentq] health check non-200 status=${response.status}`)
        return false
      }
      const body = (await response.json()) as { status?: string } | null
      return body?.status === 'ok'
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.log(`[agentq] health check failed: ${msg}`)
      return false
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * 提交任务入队：POST /api/v1/tasks（或 POST /api/v1/queues/{queue}/tasks）。
   */
  async enqueueTask(req: AgentqEnqueueRequest, opts?: { useQueuePath?: boolean; timeoutMs?: number }): Promise<AgentqEnqueueResponse> {
    const path = opts?.useQueuePath
      ? `/api/v1/queues/${encodeURIComponent(req.queue)}/tasks`
      : '/api/v1/tasks'
    return this.requestJson<AgentqEnqueueResponse>('POST', path, req, opts?.timeoutMs)
  }

  /**
   * 查询任务快照：GET /api/v1/queues/{queue}/tasks/{id}。
   * 注意：AgentQ 在任务 Ack 完成后立即删除任务 Hash，返回 404 TASK_NOT_FOUND；
   * 严禁依赖轮询该接口等待任务完成结果。
   */
  async getTask(queue: string, taskId: string, opts?: { timeoutMs?: number }): Promise<AgentqTaskSnapshot> {
    const path = `/api/v1/queues/${encodeURIComponent(queue)}/tasks/${encodeURIComponent(taskId)}`
    return this.requestJson<AgentqTaskSnapshot>('GET', path, undefined, opts?.timeoutMs)
  }

  /**
   * 取消未执行任务：POST /api/v1/queues/{queue}/tasks/{id}/cancel。
   * 仅支持取消 pending / scheduled / retry 状态任务；active / archived 返回 409 TASK_NOT_CANCELLABLE。
   */
  async cancelTask(queue: string, taskId: string, opts?: { timeoutMs?: number }): Promise<AgentqCancelResponse> {
    const path = `/api/v1/queues/${encodeURIComponent(queue)}/tasks/${encodeURIComponent(taskId)}/cancel`
    return this.requestJson<AgentqCancelResponse>('POST', path, undefined, opts?.timeoutMs)
  }

  private async requestJson<T>(method: 'GET' | 'POST', path: string, body?: unknown, timeoutMs?: number): Promise<T> {
    const perAttemptTimeout = timeoutMs ?? this.timeoutMs
    let lastError: Error | null = null

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (attempt > 0) {
        const delay = this.baseDelayMs * (2 ** (attempt - 1))
        await sleep(delay)
      }

      const controller = new AbortController()
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        controller.abort(new Error(`request timeout after ${perAttemptTimeout}ms`))
      }, perAttemptTimeout)

      const requestId = `lot-${randomUUID()}`
      const headers: Record<string, string> = {
        Accept: 'application/json',
        Authorization: `Bearer ${this.apiToken}`,
        'X-Request-ID': requestId
      }
      let payloadStr: string | undefined
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json'
        payloadStr = JSON.stringify(body)
      }

      try {
        const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
          method,
          headers,
          body: payloadStr,
          signal: controller.signal
        })
        clearTimeout(timer)

        const rawText = await response.text()
        if (response.status >= 200 && response.status < 300) {
          return JSON.parse(rawText) as T
        }

        let parsedErr: Partial<AgentqErrorBody> | null = null
        try {
          parsedErr = JSON.parse(rawText) as Partial<AgentqErrorBody>
        } catch {
          parsedErr = null
        }

        const retryable = isRetryableStatus(response.status)
        const code = typeof parsedErr?.code === 'string' && parsedErr.code
          ? parsedErr.code
          : (response.status === 429 ? 'RATE_LIMITED' : response.status >= 500 ? 'INTERNAL_ERROR' : 'HTTP_ERROR')
        const rawMessage = typeof parsedErr?.message === 'string' && parsedErr.message
          ? parsedErr.message
          : `HTTP ${response.status}`
        const safeMessage = redactSecretText(rawMessage, [this.apiToken])
        const respReqId = typeof parsedErr?.request_id === 'string' && parsedErr.request_id
          ? parsedErr.request_id
          : (response.headers.get('x-request-id') ?? requestId)

        const apiError = new AgentqApiError({
          status: response.status,
          code,
          message: safeMessage,
          requestId: respReqId,
          retryable
        })

        if (!retryable) {
          this.log(`[agentq] non-retryable response method=${method} path=${path} status=${response.status} code=${code}`)
          throw apiError
        }

        lastError = apiError
        this.log(`[agentq] retryable response method=${method} path=${path} status=${response.status} code=${code} attempt=${attempt + 1}`)
      } catch (err) {
        clearTimeout(timer)
        if (err instanceof AgentqApiError && !err.retryable) {
          throw err
        }
        if (err instanceof AgentqApiError) {
          lastError = err
          continue
        }
        const rawMsg = timedOut
          ? `AgentQ request timeout after ${perAttemptTimeout}ms (${method} ${path})`
          : `AgentQ network error (${method} ${path}): ${err instanceof Error ? err.message : String(err)}`
        const safeMsg = redactSecretText(rawMsg, [this.apiToken])
        lastError = new Error(safeMsg)
        this.log(`[agentq] transport error attempt=${attempt + 1}: ${safeMsg}`)
      }
    }

    throw lastError ?? new Error(`AgentQ request failed (${method} ${path})`)
  }
}
