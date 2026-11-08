import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { HOST_NOT_FOUND, hostEnvironment, resolveDshCommand } from './resolve'
import { ensureLotProfile } from './profile'

export interface RpcError {
  code: string
  message: string
  details?: unknown
}

export type RpcResult<T> = { ok: true; value: T } | { ok: false; error: RpcError }

export interface HarnessEvent {
  type?: string
  seq?: number
  data?: Record<string, unknown>
}

export interface HarnessFrame {
  type?: string
  rpcId?: string
  method?: string
  payload?: {
    type?: string
    sessionId?: string
    event?: HarnessEvent
    approvalId?: string
    toolName?: string
    callId?: string
    reason?: string
    questions?: unknown
    running?: boolean
    message?: string
  }
}

export interface HostStartOptions {
  configuredCommand?: string
  lotApiKey?: string
}

const READY_MS = 45_000

export class HarnessHost extends EventEmitter {
  private proc: ChildProcess | null = null
  private url: string | null = null
  private announced: URL | null = null
  private cookie = ''
  private stopping = false
  private settled = false
  private stderrHead = ''
  private stderrTail = ''
  private markReady: (url: string) => void = () => undefined
  private failReady: (error: Error) => void = () => undefined
  private readyPromise: Promise<string> = Promise.resolve('')

  get running(): boolean {
    return this.proc !== null && this.proc.exitCode === null && !this.stopping
  }

  async start(options: HostStartOptions = {}): Promise<string> {
    if (this.url && this.cookie && this.running) return this.url
    const resolved = await resolveDshCommand(options.configuredCommand)
    ensureLotProfile()
    this.stopping = false
    this.settled = false
    this.stderrHead = ''
    this.stderrTail = ''
    this.url = null
    this.readyPromise = new Promise<string>((resolve, reject) => {
      this.markReady = resolve
      this.failReady = reject
    })
    this.readyPromise.catch(() => undefined)
    const timer = setTimeout(() => {
      this.fail(new Error('执行宿主在 45 秒内没有打印本机地址'))
      this.stopNow()
    }, READY_MS)
    this.proc = spawn(resolved.command, ['--profile', 'lot', '--host', '127.0.0.1', '--port', '0', '--no-open'], {
      shell: resolved.shell,
      env: hostEnvironment(process.env, options.lotApiKey),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })
    this.proc.stdout?.setEncoding('utf8')
    this.proc.stderr?.setEncoding('utf8')
    let buffer = ''
    const take = (chunk: string): void => {
      if (this.settled) return
      buffer = (buffer + chunk).slice(-4000)
      this.noteReady(buffer)
    }
    this.proc.stdout?.on('data', (chunk: string) => take(chunk))
    this.proc.stderr?.on('data', (chunk: string) => {
      this.stderrHead = (this.stderrHead + chunk).slice(0, 1500)
      this.stderrTail = (this.stderrTail + chunk).slice(-1500)
      take(chunk)
    })
    this.proc.on('error', (error) => {
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT'
      this.fail(new Error(missing ? HOST_NOT_FOUND : `执行宿主没有启动：${error.message}。没有启动 Codex。`))
    })
    this.proc.on('exit', (code) => {
      this.fail(new Error(this.exitMessage(code)))
      this.emit('exit', code)
    })
    try {
      const url = await this.readyPromise
      await this.authenticate()
      return url
    } catch (error) {
      this.stopNow()
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  async rpc<T>(method: string, args: unknown): Promise<RpcResult<T>> {
    if (!this.url || !this.cookie) throw new Error('执行宿主还没就绪')
    const rpcId = randomUUID()
    const response = await fetch(`${this.url}/api/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: this.cookie },
      body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } })
    })
    const text = await response.text()
    if (!response.ok) throw new Error(`${method} HTTP ${response.status}：${text.slice(0, 300)}`)
    const body = JSON.parse(text) as { result?: RpcResult<T> }
    if (!body.result) throw new Error(`${method} 没有返回结果`)
    return body.result
  }

  async respond(rpcId: string, value: unknown): Promise<{ accepted: boolean; reason?: string }> {
    if (!this.url || !this.cookie) throw new Error('执行宿主还没就绪')
    const response = await fetch(`${this.url}/api/respond`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: this.cookie },
      body: JSON.stringify({ type: 'client-response', rpcId, result: { ok: true, value } })
    })
    const text = await response.text()
    if (!response.ok) throw new Error(`respond HTTP ${response.status}：${text.slice(0, 300)}`)
    const body = JSON.parse(text) as { accepted?: boolean; reason?: string }
    return { accepted: body.accepted === true, reason: body.reason }
  }

  stopNow(): void {
    this.stopping = true
    this.cookie = ''
    if (this.proc && this.proc.exitCode === null) this.proc.kill('SIGKILL')
  }

  private noteReady(buffer: string): void {
    const match = buffer.match(/dsh web: (https?:\/\/\S+)/)
    if (!match || this.settled) return
    let parsed: URL
    try {
      parsed = new URL(match[1])
    } catch {
      this.fail(new Error('执行宿主打印了无法解析的本机地址'))
      this.stopNow()
      return
    }
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      this.fail(new Error(`执行宿主监听在 ${parsed.hostname}，不是环回地址，已停止`))
      this.stopNow()
      return
    }
    this.announced = parsed
    this.url = parsed.origin
    this.succeed(this.url)
  }

  private async authenticate(): Promise<void> {
    const announced = this.announced
    const token = announced?.searchParams.get('token')
    if (!announced || !token) throw new Error('执行宿主没有给出本机登录令牌')
    const connect = new URL('/connect', announced.origin)
    connect.searchParams.set('token', token)
    connect.searchParams.set('interactions', 'answer')
    const response = await fetch(connect, { redirect: 'manual' })
    const cookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : []
    this.cookie = cookies.map((item) => item.split(';')[0]).filter(Boolean).join('; ')
    if (!this.cookie) throw new Error('执行宿主没有签发本机会话')
  }

  private succeed(url: string): void {
    if (this.settled) return
    this.settled = true
    this.markReady(url)
  }

  private fail(error: Error): void {
    if (this.settled) return
    this.settled = true
    this.failReady(error)
  }

  private exitMessage(code: number | null): string {
    const lines = `${this.stderrHead}\n${this.stderrTail}`
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    const useful = lines.find((line) => line.startsWith('Error:') || line.includes('credentials-local:')) ?? lines[0]
    const why = useful ? `：${useful.slice(0, 500)}` : ''
    return `执行宿主已退出（code ${code ?? 'null'}）${why}`
  }
}
