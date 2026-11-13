import type { QqAdapter } from './types'

/** 本机主动连出的套接字。没有 listen。 */
export interface QqSocket {
  connect(url: string): void
  send(data: string): void
  close(): void
  onOpen(cb: () => void): void
  onMessage(cb: (data: string) => void): void
  onClose(cb: (code?: number) => void): void
}

export function nodeSocket(): QqSocket {
  let socket: WebSocket | null = null
  let onOpen: () => void = () => undefined
  let onMessage: (data: string) => void = () => undefined
  let onClose: (code?: number) => void = () => undefined
  return {
    connect(url) {
      socket = new WebSocket(url)
      socket.addEventListener('open', () => onOpen())
      socket.addEventListener('message', (event) => {
        if (typeof event.data === 'string') onMessage(event.data)
      })
      socket.addEventListener('close', (event) => onClose(event.code))
    },
    send(data) {
      socket?.send(data)
    },
    close() {
      socket?.close()
    },
    onOpen(cb) {
      onOpen = cb
    },
    onMessage(cb) {
      onMessage = cb
    },
    onClose(cb) {
      onClose = cb
    }
  }
}

export function assertClientSocket(socket: QqSocket, adapter: QqAdapter): void {
  if ('listen' in socket) throw new Error(`${adapter} 适配器不能监听端口`)
}
