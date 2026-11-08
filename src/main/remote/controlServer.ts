// 手机控制服务。默认不启动；启动后除配对外的每个请求都要持有设备令牌。
// 不下发模型密钥，不提供 shell / 任意命令接口。
import { type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer, type Server } from 'node:https'
import type { LotStore, Memo, Task } from '../store/store'
import { hashToken, hashesEqual, newDeviceToken, newPairCode } from './auth'
import { loadOrCreateIdentity, rotateIdentity, type TlsIdentity } from './tlsMaterial'
import { looksLikeDelegate } from '../agent/intent'
import { MemoConflict } from '../store/store'

const MAX_BODY = 32 * 1024
const PAIR_TTL_MS = 5 * 60 * 1000
const PAIR_LIMIT = 8
const ANON_LIMIT = 30
const AUTH_LIMIT = 120

export interface ControlDeps {
  store: LotStore
  tlsDir: string
  /** 新证书要写入的局域网地址。已有证书不会因为这个列表变化而被悄悄换掉。 */
  sanIps?: string[]
  host: string
  port: number
  allowPhoneChat: boolean
  allowPhoneDelegate: boolean
  version?: string
  platform?: NodeJS.Platform
  onChat?: (text: string, memoId?: string, clientKey?: string) => Promise<void>
  onMemo?: () => void
  onStopTask?: (taskId: string) => Promise<void>
  now?: () => number
}

interface Pairing {
  code: string
  expiresAt: number
}

function memoDto(m: Memo) {
  return {
    id: m.id,
    content: m.content,
    dueAt: m.due_at ?? null,
    status: m.status,
    source: m.source,
    createdAt: m.created_at,
    updatedAt: m.updated_at,
    revision: typeof m.revision === 'number' ? m.revision : 0
  }
}

function taskDto(t: Task) {
  return {
    id: t.id,
    title: t.title,
    status: t.status,
    progress: t.progress?.slice(-800) ?? null,
    summary: t.summary?.slice(0, 2000) ?? null,
    error: t.error?.slice(0, 500) ?? null,
    cwd: t.cwd,
    updatedAt: t.updated_at
  }
}

export class ControlServer {
  private http: Server | null = null
  private pair: Pairing | null = null
  private hits = new Map<string, number[]>()
  private identity: TlsIdentity | null = null
  readonly host: string
  readonly port: number

  constructor(private deps: ControlDeps) {
    this.host = deps.host
    this.port = deps.port
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  listeningPort(): number {
    const addr = this.http?.address()
    if (addr && typeof addr === 'object') return addr.port
    return this.port
  }

  /** 实际绑定地址。回环模式下应是 127.0.0.1，而不是 0.0.0.0。 */
  boundAddress(): string | null {
    const addr = this.http?.address()
    if (addr && typeof addr === 'object') return addr.address
    return null
  }

  certificatePem(): string {
    if (!this.identity) throw new Error('证书还没有准备好')
    return this.identity.certPem
  }

  fingerprint(): string {
    if (!this.identity) throw new Error('证书还没有准备好')
    return this.identity.fingerprint
  }

  certificateIps(): string[] {
    return this.identity?.ipAddresses ?? []
  }

  certificateExpired(at = this.now()): boolean {
    if (!this.identity) return false
    return this.identity.validTo.getTime() <= at
  }

  certificateNotice(): string {
    if (this.identity?.replacedCorrupt) {
      return '原来的证书文件无法读取，已生成新证书并解除已配对手机。请重新核对指纹。'
    }
    return ''
  }

  async rotateCertificate(sanIps: string[] = []): Promise<string> {
    this.identity = await rotateIdentity(this.deps.tlsDir, { sanIps })
    return this.identity.fingerprint
  }

  async start(): Promise<void> {
    if (this.http) return
    this.identity = await loadOrCreateIdentity(this.deps.tlsDir, { sanIps: this.deps.sanIps ?? [] })
    if (this.identity.replacedCorrupt) this.deps.store.revokeAllDevices()
    const identity = this.identity
    return new Promise((resolve, reject) => {
      const server = createServer({ key: identity.keyPem, cert: identity.certPem }, (req, res) => {
        void this.handle(req, res)
      })
      const onError = (err: Error): void => reject(err)
      server.once('error', onError)
      server.listen(this.port, this.host, () => {
        server.off('error', onError)
        this.http = server
        resolve()
      })
    })
  }

  stop(): Promise<void> {
    const server = this.http
    this.http = null
    this.pair = null
    if (!server) return Promise.resolve()
    return new Promise((resolve) => server.close(() => resolve()))
  }

  issuePairCode(): { code: string; expiresAt: string } {
    const expiresAt = this.now() + PAIR_TTL_MS
    const code = newPairCode()
    this.pair = { code, expiresAt }
    return { code, expiresAt: new Date(expiresAt).toISOString() }
  }

  currentPairCode(): { code: string; expiresAt: string } | null {
    if (!this.pair || this.pair.expiresAt <= this.now()) return null
    return { code: this.pair.code, expiresAt: new Date(this.pair.expiresAt).toISOString() }
  }

  private allow(key: string, limit: number): boolean {
    const now = this.now()
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < 60_000)
    if (recent.length >= limit) {
      this.hits.set(key, recent)
      return false
    }
    recent.push(now)
    this.hits.set(key, recent)
    return true
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url ?? '/', 'http://lot.local')
      const path = url.pathname
      const method = req.method ?? 'GET'
      const ip = req.socket.remoteAddress ?? 'unknown'

      if (path === '/v1/pair' && method === 'POST') {
        if (!this.allow(`pair:${ip}`, PAIR_LIMIT)) return json(res, 429, { error: 'rate_limited', message: '配对尝试过多，请稍后再试' })
        const body = await readJson(req)
        await this.pairDevice(body, res)
        return
      }

      if (!path.startsWith('/v1/')) return json(res, 404, { error: 'not_found', message: '没有这个接口' })

      const token = bearer(req)
      if (!token) {
        if (!this.allow(`anon:${ip}`, ANON_LIMIT)) return json(res, 429, { error: 'rate_limited', message: '请求过多' })
        return json(res, 401, { error: 'unauthorized', message: '需要已配对设备的令牌' })
      }
      const device = this.deps.store.findDeviceByHash(hashToken(token))
      if (!device || !hashesEqual(device.tokenHash, hashToken(token))) {
        if (!this.allow(`anon:${ip}`, ANON_LIMIT)) return json(res, 429, { error: 'rate_limited', message: '请求过多' })
        return json(res, 401, { error: 'unauthorized', message: '令牌无效或已被解除' })
      }
      if (!this.allow(`dev:${device.id}`, AUTH_LIMIT)) return json(res, 429, { error: 'rate_limited', message: '请求过多' })
      this.deps.store.touchDevice(device.id)

      if (path === '/v1/status' && method === 'GET') return json(res, 200, this.statusBody())
      if (path === '/v1/conversation' && method === 'GET') return json(res, 200, { messages: this.conversation() })
      if (path === '/v1/tasks' && method === 'GET') return json(res, 200, { tasks: this.deps.store.listTasks().map(taskDto) })
      if (path === '/v1/memos' && method === 'GET') return json(res, 200, { memos: this.memoList(url) })
      if (path === '/v1/memos' && method === 'POST') {
        const created = this.createMemo(await readJson(req))
        if ('error' in created) return json(res, 400, created)
        this.deps.onMemo?.()
        return json(res, 200, { memo: created.memo })
      }

      const memoEdit = path.match(/^\/v1\/memos\/([A-Za-z0-9-]{4,80})$/)
      if (memoEdit && method === 'POST') {
        const edited = this.editMemo(memoEdit[1], await readJson(req))
        if ('error' in edited && edited.error === 'conflict') return json(res, 409, edited)
        if ('error' in edited) return json(res, edited.error === 'not_found' ? 404 : 400, edited)
        this.deps.onMemo?.()
        return json(res, 200, { memo: edited.memo })
      }

      const memoAction = path.match(/^\/v1\/memos\/([A-Za-z0-9-]{4,80})\/(complete|reopen)$/)
      if (memoAction && method === 'POST') {
        const memo = memoAction[2] === 'complete' ? this.deps.store.completeMemo(memoAction[1]) : this.deps.store.reopenMemo(memoAction[1])
        if (!memo) return json(res, 404, { error: 'not_found', message: '没有这条备忘' })
        this.deps.onMemo?.()
        return json(res, 200, { memo: this.presentMemo(memo) })
      }

      const stop = path.match(/^\/v1\/tasks\/([A-Za-z0-9-]{8,80})\/stop$/)
      if (stop && method === 'POST') {
        const task = this.deps.store.getTask(stop[1])
        if (!task) return json(res, 404, { error: 'not_found', message: '没有这个任务' })
        if (!this.deps.onStopTask) return json(res, 503, { error: 'unavailable', message: '电脑端暂时不能停止任务' })
        const before = task.status
        await this.deps.onStopTask(task.id)
        const updated = this.deps.store.getTask(task.id)
        const receipt = stopReceipt(before, updated?.status)
        return json(res, 202, { accepted: true, confirmed: receipt.confirmed, message: receipt.message, task: updated ? taskDto(updated) : null })
      }

      if (path === '/v1/chat' && method === 'POST') {
        const body = await readJson(req)
        const text = typeof body.text === 'string' ? body.text.trim() : ''
        if (!text) return json(res, 400, { error: 'bad_request', message: '消息不能为空' })
        if (!this.deps.allowPhoneChat || !this.deps.onChat) {
          return json(res, 403, { error: 'phone_chat_disabled', message: '电脑端未允许手机发消息' })
        }
        if (looksLikeDelegate(text) && !this.deps.allowPhoneDelegate) {
          return json(res, 403, {
            error: 'phone_delegate_disabled',
            message: '电脑端未允许手机发起执行。可以先在电脑上打开该授权，或在电脑对话里说「帮我做」。'
          })
        }
        const requestedMemo = typeof body.memoId === 'string' ? body.memoId : ''
        const memoId = requestedMemo && this.deps.store.getMemo(requestedMemo) ? requestedMemo : undefined
        const clientKey = typeof body.clientKey === 'string' ? body.clientKey.trim() : ''
        if (clientKey && !/^[A-Za-z0-9_-]{8,80}$/.test(clientKey)) {
          return json(res, 400, { error: 'bad_request', message: 'clientKey 无法识别' })
        }
        await this.deps.onChat(text.slice(0, 8000), memoId, clientKey || undefined)
        return json(res, 202, { accepted: true, memoId: memoId ?? null })
      }

      return json(res, 404, { error: 'not_found', message: '没有这个接口' })
    } catch (err) {
      const tooLarge = err instanceof Error && err.message === 'too_large'
      const message = tooLarge ? '请求体过大' : '请求无法处理'
      const code = tooLarge ? 413 : err instanceof SyntaxError ? 400 : 500
      if (!res.headersSent) {
        try {
          json(res, code, { error: 'bad_request', message })
        } catch {
          // 对端已经断开时不再抛出
        }
      }
      req.destroy()
    }
  }

  private async pairDevice(body: Record<string, unknown>, res: ServerResponse): Promise<void> {
    const code = typeof body.code === 'string' ? body.code.trim() : ''
    const name = typeof body.deviceName === 'string' ? body.deviceName : 'iPhone'
    const pending = this.pair
    const fresh = hashToken(code)
    const expected = pending ? hashToken(pending.code) : ''
    const ok = !!pending && pending.expiresAt > this.now() && code.length > 0 && hashesEqual(expected, fresh)
    if (!ok) return json(res, 401, { error: 'pair_rejected', message: '配对码无效或已过期' })
    const held = this.pair
    this.pair = null
    try {
      const token = newDeviceToken()
      const device = this.deps.store.addDevice(name, hashToken(token))
      return json(res, 200, { token, deviceId: device.id, tokenType: 'Bearer' })
    } catch (err) {
      this.pair = held
      const limit = err instanceof Error && err.message.includes('上限')
      if (limit) return json(res, 409, { error: 'device_limit', message: '已配对设备已达上限' })
      return json(res, 503, { error: 'unavailable', message: '配对没有写到电脑，请再试一次。' })
    }
  }

  private statusBody() {
    const settings = this.deps.store.getSettings()
    const configured = !!(settings.model?.baseUrl && settings.model.model && settings.model.apiKey)
    const tasks = this.deps.store.listTasks()
    return {
      app: 'Lot',
      version: this.deps.version ?? '0.2.0',
      platform: this.deps.platform ?? process.platform,
      modelConfigured: configured,
      allowPhoneChat: this.deps.allowPhoneChat,
      allowPhoneDelegate: this.deps.allowPhoneDelegate,
      activeTasks: tasks.filter((t) => t.status === 'queued' || t.status === 'running' || t.status === 'needs_input').length
    }
  }

  private conversation() {
    return this.deps.store
      .listMessages('default')
      .filter((m) => m.kind === 'text' && (m.role === 'user' || m.role === 'assistant'))
      .slice(-80)
      .map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content.slice(0, 4000),
        source: m.source ?? 'desktop',
        createdAt: m.created_at
      }))
  }

  private presentMemo(memo: Memo) {
    return { ...memoDto(memo), links: this.deps.store.linksForMemo(memo.id) }
  }

  private memoList(url: URL) {
    const q = url.searchParams.get('q')?.trim().toLowerCase() ?? ''
    const status = url.searchParams.get('status')
    return this.deps.store
      .listMemos(status === 'active' || status === 'done' ? status : undefined)
      .filter((m) => !q || m.content.toLowerCase().includes(q))
      .map((memo) => this.presentMemo(memo))
  }

  private editMemo(id: string, body: Record<string, unknown>) {
    const current = this.deps.store.getMemo(id)
    if (!current) return { error: 'not_found', message: '没有这条备忘' }
    const base = typeof body.baseRevision === 'number' && Number.isInteger(body.baseRevision) ? body.baseRevision : null
    if (base === null) return { error: 'bad_request', message: '需要带上打开时的版本' }
    const content = typeof body.content === 'string' ? body.content.trim() : ''
    if (!content) return { error: 'bad_request', message: '备忘内容不能为空' }
    if (content.length > 4000) return { error: 'bad_request', message: '备忘最长 4000 字' }
    let due: string | null | undefined
    if (body.dueAt === null || body.dueAt === '') due = null
    else if (typeof body.dueAt === 'string' && body.dueAt.trim()) {
      if (Number.isNaN(Date.parse(body.dueAt))) return { error: 'bad_request', message: '到期时间无法解析' }
      due = body.dueAt
    }
    try {
      const memo = this.deps.store.updateMemo(id, { content, ...(due !== undefined ? { due_at: due } : {}) }, base)
      if (!memo) return { error: 'not_found', message: '没有这条备忘' }
      return { memo: this.presentMemo(memo) }
    } catch (err) {
      if (err instanceof MemoConflict) {
        return { error: 'conflict', message: err.message, memo: this.presentMemo(current) }
      }
      return { error: 'bad_request', message: err instanceof Error ? err.message : '没有保存' }
    }
  }

  private createMemo(body: Record<string, unknown>) {
    const content = typeof body.content === 'string' ? body.content.trim() : ''
    if (!content) return { error: 'bad_request', message: '备忘内容不能为空' }
    if (content.length > 4000) return { error: 'bad_request', message: '备忘最长 4000 字' }
    let due: string | undefined
    if (typeof body.dueAt === 'string' && body.dueAt.trim()) {
      if (Number.isNaN(Date.parse(body.dueAt))) return { error: 'bad_request', message: '到期时间无法解析' }
      due = body.dueAt
    }
    const clientKey = typeof body.clientKey === 'string' ? body.clientKey.trim() : ''
    if (clientKey && !/^[A-Za-z0-9_-]{8,80}$/.test(clientKey)) {
      return { error: 'bad_request', message: 'clientKey 无法识别' }
    }
    return {
      memo: this.presentMemo(
        this.deps.store.addMemo(content, { due_at: due, source: 'phone', clientKey: clientKey || undefined })
      )
    }
  }
}

const LOCALLY_STOPPABLE = new Set(['queued', 'running', 'needs_input', 'pending_check'])

/** 没有执行端回合时，只把尚未结束的任务标成停止，不改写已经完成或失败的记录。 */
export function statusAfterLocalStop(status: string): string {
  return LOCALLY_STOPPABLE.has(status) ? 'stopped' : status
}

/** 停止回执只描述电脑上已经写下的状态。执行中的任务在回执到来前不能叫已停止。 */
export function stopReceipt(before: string, after: string | undefined): { confirmed: boolean; message: string } {
  if (after === 'stopped' && (before === 'queued' || before === 'pending_check')) {
    return { confirmed: true, message: '电脑确认这个任务还没有在执行端跑起来，已标为停止。' }
  }
  if (after === 'stopped') {
    return { confirmed: true, message: '电脑确认任务已停止。已经写下的修改还在，不会自动撤销。' }
  }
  if (after === 'failed') {
    return { confirmed: true, message: '电脑确认任务失败。已经写下的修改还在，不会自动撤销。' }
  }
  return {
    confirmed: false,
    message: '停止请求已送到电脑，现在仍是原来的状态。请等电脑回报停止、失败或待核对。已经写下的修改不会撤销。'
  }
}

function bearer(req: IncomingMessage): string | null {
  const header = req.headers.authorization
  if (!header?.startsWith('Bearer ')) return null
  const token = header.slice('Bearer '.length).trim()
  return token || null
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  })
  res.end(payload)
}

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return readBody(req).then((text) => {
    if (!text) return {}
    const parsed = JSON.parse(text) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new SyntaxError('body')
    return parsed as Record<string, unknown>
  })
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let settled = false
    const fail = (err: Error): void => {
      if (settled) return
      settled = true
      req.pause()
      reject(err)
    }
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY) {
        fail(new Error('too_large'))
        return
      }
      if (!settled) chunks.push(chunk)
    })
    req.on('end', () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks).toString('utf8'))
    })
    req.on('error', (err: Error) => fail(err))
  })
}
