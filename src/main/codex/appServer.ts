// Codex app-server 接入层（W-02 / W-07）
// 官方实验性协议：JSON-RPC 2.0、按行分隔的 JSON over stdio。
// 全部状态与结果以实际返回事件为准，不做任何模拟。
import { spawn, ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'

export interface CodexNotification {
  method: string
  params: unknown
}

interface PendingEntry {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  method: string
}

export class CodexAppServer extends EventEmitter {
  private proc: ChildProcess | null = null
  private nextId = 1
  private pending = new Map<number, PendingEntry>()
  private buffer = ''

  get running(): boolean {
    return this.proc !== null && !this.proc.killed && this.proc.exitCode === null
  }

  /** 启动 codex app-server 子进程。Windows 下 codex 为 npm 全局 cmd 壳，需要 shell 解析。 */
  start(cwd?: string, extraEnv?: Record<string, string>): void {
    if (this.running) return
    this.proc = spawn('codex', ['app-server'], {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: process.platform === 'win32',
      env: { ...process.env, ...extraEnv }
    })
    this.proc.stdout!.setEncoding('utf-8')
    this.proc.stdout!.on('data', (chunk: string) => this.handleChunk(chunk))
    this.proc.stderr!.setEncoding('utf-8')
    this.proc.stderr!.on('data', (chunk: string) => {
      this.emit('stderr', chunk)
    })
    this.proc.on('exit', (code) => {
      const err = new Error(`codex app-server exited with code ${code}`)
      for (const entry of this.pending.values()) entry.reject(err)
      this.pending.clear()
      this.proc = null
      this.emit('exit', code)
    })
    this.proc.on('error', (err) => this.emit('error', err))
  }

  /** 发送 JSON-RPC 请求并等待结果。协议仍在实验期，方法名以真实验证为准。 */
  request(method: string, params: unknown = {}): Promise<unknown> {
    if (!this.running) return Promise.reject(new Error('codex app-server not running'))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method })
      const line = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'
      this.proc!.stdin!.write(line, (err) => {
        if (err) {
          this.pending.delete(id)
          reject(err)
        }
      })
    })
  }

  async stop(): Promise<void> {
    if (!this.running) return
    const proc = this.proc
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        proc?.kill('SIGKILL')
        resolve()
      }, 3000)
      proc!.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
      proc!.stdin!.end()
    })
  }

  private handleChunk(chunk: string): void {
    this.buffer += chunk
    let idx: number
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).trim()
      this.buffer = this.buffer.slice(idx + 1)
      if (!line) continue
      this.handleLine(line)
    }
  }

  private handleLine(line: string): void {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(line)
    } catch {
      this.emit('parse-error', line)
      return
    }
    if (typeof msg.id === 'number' && (msg.result !== undefined || msg.error !== undefined)) {
      const entry = this.pending.get(msg.id)
      if (!entry) return
      this.pending.delete(msg.id)
      if (msg.error !== undefined) {
        entry.reject(new Error(`${entry.method} failed: ${JSON.stringify(msg.error)}`))
      } else {
        entry.resolve(msg.result)
      }
      return
    }
    // 服务端通知 / 事件（如 codex/event/*）
    const notification: CodexNotification = {
      method: String(msg.method ?? ''),
      params: msg.params
    }
    this.emit('notification', notification)
    this.emit('notification:' + notification.method, notification.params)
  }
}
