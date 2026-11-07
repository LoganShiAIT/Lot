import { useEffect, useState } from 'react'
import type { RemoteStatus } from './types'

function addressHint(status: RemoteStatus): string {
  const listening = status.running ? '正在监听。' : '还没有开始监听。'
  if (!status.enabled) return `${listening}手机控制默认关闭。`
  if (!status.allowLan) {
    return `${listening}现在只监听 127.0.0.1，端口 ${status.port}。这是电脑自己，手机填这个地址会连到手机自己，所以连不上。要给手机用，请打开「允许局域网」。`
  }
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(status.displayHost)) {
    return `${listening}已经对局域网开放，但没有找到可填写的 IPv4。请确认电脑连着 Wi-Fi，虚拟网卡上的地址不会拿来显示。`
  }
  return `${listening}在手机地址栏填写 ${status.displayHost}，端口填 ${status.port}。不要填 127.0.0.1。连接是 TLS，手机必须先核对下面的证书指纹，对不上就不要配对。`
}

const EMPTY: RemoteStatus = {
  running: false,
  host: '127.0.0.1',
  port: 47321,
  displayHost: '127.0.0.1',
  enabled: false,
  allowLan: false,
  allowPhoneChat: false,
  allowPhoneDelegate: false,
  pair: null,
  fingerprint: '',
  devices: [],
  error: ''
}

export function PhonePanel({ onClose }: { onClose: () => void }) {
  const [status, setStatus] = useState<RemoteStatus>(EMPTY)
  const [busy, setBusy] = useState(false)

  const refresh = (): void => {
    void window.lot.remoteStatus().then(setStatus)
  }

  useEffect(() => {
    refresh()
  }, [])

  const save = async (patch: Partial<Pick<RemoteStatus, 'enabled' | 'allowLan' | 'allowPhoneChat' | 'allowPhoneDelegate'>>): Promise<void> => {
    setBusy(true)
    const next = await window.lot.configureRemote({
      enabled: patch.enabled ?? status.enabled,
      allowLan: patch.allowLan ?? status.allowLan,
      port: status.port,
      allowPhoneChat: patch.allowPhoneChat ?? status.allowPhoneChat,
      allowPhoneDelegate: patch.allowPhoneDelegate ?? status.allowPhoneDelegate
    })
    setStatus(next)
    setBusy(false)
  }

  const issue = async (): Promise<void> => {
    setBusy(true)
    const result = await window.lot.issuePairCode()
    setStatus(result.status)
    setBusy(false)
  }

  return (
    <section className="phone-panel">
      <div className="phone-copy">
        <div className="rail-kicker">手机控制</div>
        <h2>让 iPhone 看这台电脑上的 Lot</h2>
        <p>
          默认关闭。打开后只提供 TLS，不再监听明文端口。手机要先把证书指纹和这台屏幕逐字核对，对不上就不会连接。配对码 5 分钟、用一次。更换证书会解除全部已配对手机。
        </p>
      </div>
      <label className="check"><input type="checkbox" checked={status.enabled} disabled={busy} onChange={(e) => void save({ enabled: e.target.checked })} />启用手机控制</label>
      <label className="check"><input type="checkbox" checked={status.allowLan} disabled={busy || !status.enabled} onChange={(e) => void save({ allowLan: e.target.checked })} />允许局域网（同一可信网络上的手机）</label>
      <label className="check"><input type="checkbox" checked={status.allowPhoneChat} disabled={busy || !status.enabled} onChange={(e) => void save({ allowPhoneChat: e.target.checked })} />允许手机发消息</label>
      <label className="check"><input type="checkbox" checked={status.allowPhoneDelegate} disabled={busy || !status.enabled || !status.allowPhoneChat} onChange={(e) => void save({ allowPhoneDelegate: e.target.checked })} />允许手机发起执行（「帮我做」才会交给 Codex）</label>
      <p className="phone-status">{addressHint(status)}</p>
      {status.error && <div className="task-error">{status.error}</div>}
      {status.fingerprint && (
        <div className="pair-code">
          <span>证书指纹 SHA-256。在手机上核对这一行，不要打开信任所有证书。</span>
          <strong className="fingerprint">{status.fingerprint}</strong>
        </div>
      )}
      <div className="phone-actions">
        <button className="primary" disabled={!status.running || busy} onClick={() => void issue()}>生成配对码</button>
        <button
          className="ghost"
          disabled={!status.running || busy}
          onClick={() => {
            void window.lot.rotateCert().then((result) => setStatus(result.status))
          }}
        >
          更换证书并解除手机
        </button>
        <button className="ghost" onClick={onClose}>收起</button>
      </div>
      {status.pair && (
        <div className="pair-code">
          <span>配对码</span>
          <strong>{status.pair.code}</strong>
          <em>有效至 {new Date(status.pair.expiresAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</em>
        </div>
      )}
      <ul className="devices">
        {status.devices.length === 0 && <li className="memo-empty">还没有配对的手机</li>}
        {status.devices.map((d) => (
          <li key={d.id}>
            <span>{d.name}</span>
            <button className="texty" onClick={() => void window.lot.revokeDevice(d.id).then((r) => setStatus(r.status))}>解除</button>
          </li>
        ))}
      </ul>
    </section>
  )
}
