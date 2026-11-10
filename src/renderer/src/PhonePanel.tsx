import { useEffect, useState } from 'react'
import type { RemoteStatus } from './types'

function addressHint(status: RemoteStatus): string {
  const listening = status.running ? '正在监听。' : '还没有开始监听。'
  if (status.phoneMessage) return `${listening}${status.phoneMessage}`
  if (!status.enabled) return `${listening}手机控制默认关闭。`
  return `${listening}现在只监听 127.0.0.1。这是电脑自己，手机填这个地址会连到手机自己。`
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
  certificateIps: [],
  phoneHost: null,
  phoneMessage: '',
  pairLink: '',
  pairQr: '',
  devices: [],
  error: ''
}

export function PhonePanel({ onClose }: { onClose?: () => void }) {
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
    try {
      const next = await window.lot.configureRemote({
        enabled: patch.enabled ?? status.enabled,
        allowLan: patch.allowLan ?? status.allowLan,
        port: status.port,
        allowPhoneChat: patch.allowPhoneChat ?? status.allowPhoneChat,
        allowPhoneDelegate: patch.allowPhoneDelegate ?? status.allowPhoneDelegate
      })
      setStatus(next)
    } finally {
      setBusy(false)
    }
  }

  const issue = async (): Promise<void> => {
    setBusy(true)
    try {
      const result = await window.lot.issuePairCode()
      setStatus(result.status)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="phone-panel" id="phone-settings">
      <div className="phone-copy">
        <div className="rail-kicker">手机控制</div>
        <h2>让 iPhone 看这台电脑上的 Lot</h2>
        <p>
          默认关闭。打开后只提供 TLS。指纹用来确认是这张证书；手机还会检查有效期，以及你填的地址是否写在证书里。地址不在证书里就更换证书，不要改成信任所有证书。配对码 5 分钟、用一次。更换证书会解除全部已配对手机。
        </p>
      </div>
      <label className="check"><input type="checkbox" checked={status.enabled} disabled={busy} onChange={(e) => void save({ enabled: e.target.checked })} />启用手机控制</label>
      <label className="check"><input type="checkbox" checked={status.allowLan} disabled={busy || !status.enabled} onChange={(e) => void save({ allowLan: e.target.checked })} />允许局域网（同一可信网络上的手机）</label>
      <label className="check"><input type="checkbox" checked={status.allowPhoneChat} disabled={busy || !status.enabled} onChange={(e) => void save({ allowPhoneChat: e.target.checked })} />允许手机发消息</label>
      <label className="check"><input type="checkbox" checked={status.allowPhoneDelegate} disabled={busy || !status.enabled || !status.allowPhoneChat} onChange={(e) => void save({ allowPhoneDelegate: e.target.checked })} />允许手机发起执行（「帮我做」这类执行请求需要此项，否则会被电脑拒绝）</label>
      <p className="phone-status">{addressHint(status)}</p>
      {status.error && <div className="task-error">{status.error}</div>}
      {status.fingerprint && (
        <div className="pair-code">
          <span>证书指纹 SHA-256。这是证书身份，不是“信任所有证书”。地址还必须出现在这张证书里。</span>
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
        {onClose && <button className="ghost" onClick={onClose}>收起</button>}
      </div>
      {status.pair && (
        <div className="pair-code">
          <span>配对码。也可以手动填，不必扫码。</span>
          <strong>{status.pair.code}</strong>
          <em>有效至 {new Date(status.pair.expiresAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}。过期、错指纹或畸形链接都会在手机上失败。</em>
        </div>
      )}
      {status.pairQr && (
        <div className="pair-code">
          <span>配对二维码。用系统相机扫描后，在 Lot 里再点确认才会配对。</span>
          <img className="pair-qr" alt="配对二维码" src={status.pairQr} />
        </div>
      )}
      {status.pairLink && (
        <label className="pair-link">
          配对链接，可复制。没有设备令牌。
          <input readOnly value={status.pairLink} onFocus={(e) => e.currentTarget.select()} />
          <button
            className="ghost"
            onClick={() => {
              void navigator.clipboard.writeText(status.pairLink).catch(() => undefined)
            }}
          >
            复制链接
          </button>
        </label>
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
