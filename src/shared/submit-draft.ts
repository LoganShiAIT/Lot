import { DraftState, type DraftReceipt } from './draft-state'

export interface SubmitSnapshot {
  readonly id: number
  readonly text: string
  readonly due: string
  readonly clientKey: string
  readonly memoId: string | null
}

/**
 * 桌面输入框适配，不是 ZCode 状态机的替代品。
 * DraftState 只保护一段文字。这里把正文和到期时间编进同一段修订，并记住 clientKey 与备忘 id。
 * 本地回执只决定输入框还留不留。服务器仍用 clientKey 认出同一条备忘或同一条用户消息。
 * cancel() 不撤回已经写进数据文件的内容。
 */
export class SubmitDraft {
  private readonly state = new DraftState()
  private due = ''
  private clientKey: string | null = null
  private memoId: string | null = null
  private flight: { id: number; revision: number; clientKey: string; memoId: string | null } | null = null

  getText(): string {
    return decode(this.state.getText()).text
  }

  getDue(): string {
    return this.due
  }

  getMemoId(): string | null {
    return this.memoId
  }

  isPending(): boolean {
    return this.flight !== null
  }

  setMemoId(id: string | null): void {
    if (id === this.memoId) return
    this.memoId = id
    if (!this.flight) this.clientKey = null
  }

  setFields(text: string, due = this.due): void {
    if (text === this.getText() && due === this.due) return
    this.due = due
    this.state.setText(encode(text, due))
    if (!this.flight) this.clientKey = null
  }

  begin(issueKey: () => string): SubmitSnapshot {
    const snap = this.state.begin()
    const fields = decode(snap.text)
    if (!this.clientKey) this.clientKey = issueKey()
    this.flight = { id: snap.id, revision: snap.revision, clientKey: this.clientKey, memoId: this.memoId }
    return { id: snap.id, text: fields.text, due: fields.due, clientKey: this.clientKey, memoId: this.memoId }
  }

  success(id: number): DraftReceipt {
    const receipt = this.state.success(id)
    this.finish(id, receipt, true)
    return receipt
  }

  failure(id: number): DraftReceipt {
    const receipt = this.state.failure(id)
    this.finish(id, receipt, false)
    return receipt
  }

  cancel(id: number): DraftReceipt {
    const receipt = this.state.cancel(id)
    this.finish(id, receipt, false)
    return receipt
  }

  private finish(id: number, receipt: DraftReceipt, succeeded: boolean): void {
    const flight = this.flight
    if (receipt === 'ignored' || !flight || flight.id !== id) return
    if (receipt === 'cleared') {
      this.due = ''
      this.clientKey = null
      if (this.memoId === flight.memoId) this.memoId = null
    } else {
      const edited = this.state.getRevision() !== flight.revision
      const memoChanged = this.memoId !== flight.memoId
      if (succeeded || edited || memoChanged) this.clientKey = null
      this.due = decode(this.state.getText()).due
    }
    this.flight = null
  }
}

/** 编辑框还开着时，下一次保存要带上刚才写成功的版本。失败和被忽略的旧回执不改这个数。 */
export function baseRevisionAfterSave(receipt: DraftReceipt, current: number, saved: number | undefined): number {
  if (receipt === 'kept' && typeof saved === 'number') return saved
  return current
}

function encode(text: string, due: string): string {
  return JSON.stringify([text, due])
}

function decode(raw: string): { text: string; due: string } {
  if (!raw) return { text: '', due: '' }
  const parsed = JSON.parse(raw) as unknown
  if (!Array.isArray(parsed)) return { text: '', due: '' }
  return { text: typeof parsed[0] === 'string' ? parsed[0] : '', due: typeof parsed[1] === 'string' ? parsed[1] : '' }
}
