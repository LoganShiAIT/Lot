import { useEffect, useState } from 'react'
import type { RemoteStatus } from './types'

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
          默认关闭，只在你打开后监听。不开「局域网」时只有本机能连，手机够不着。配对码 5 分钟、用一次。手机拿到的是设备令牌，不是模型密钥，也没有远程命令。
        </p>
      </div>
      <label className="check"><input type="checkbox" checked={status.enabled} disabled={busy} onChange={(e) => void save({ enabled: e.target.checked })} />启用手机控制</label>
      <label className="check"><input type="checkbox" checked={status.allowLan} disabled={busy || !status.enabled} onChange={(e) => void save({ allowLan: e.target.checked })} />允许局域网（同一可信网络上的手机）</label>
      <label className="check"><input type="checkbox" checked={status.allowPhoneChat} disabled={busy || !status.enabled} onChange={(e) => void save({ allowPhoneChat: e.target.checked })} />允许手机发消息</label>
      <label className="check"><input type="checkbox" checked={status.allowPhoneDelegate} disabled={busy || !status.enabled || !status.allowPhoneChat} onChange={(e) => void save({ allowPhoneDelegate: e.target.checked })} />允许手机发起执行（「帮我做」才会交给 Codex）</label>
      <div className="phone-status">
        <span>{status.running ? '正在监听' : '未监听'}</span>
        <span>手机填写 {status.displayHost}:{status.port}</span>
        {!status.allowLan && <span>当前地址仅本机可用</span>}
      </div>
      {status.error && <div className="task-error">{status.error}</div>}
      <div className="phone-actions">
        <button className="primary" disabled={!status.running || busy} onClick={() => void issue()}>生成配对码</button>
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
