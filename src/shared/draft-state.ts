/**
 * 本地草稿状态机。来自 ZCode/GLM 的纯 TypeScript 初稿，审阅后放进仓库。
 * 在途时再次 begin() 会拒绝，并且不改掉第一个请求。success(id) 只清空仍是该次修订的文字。
 * 这不是服务器幂等。到期时间、clientKey 和备忘关联在 submit-draft.ts 里适配到桌面输入框。
 */

export type DraftReceipt = 'cleared' | 'kept' | 'ignored'

export interface DraftSnapshot {
  /** 本次提交请求的单调递增 ID */
  readonly id: number
  /** 快照时的草稿文本 */
  readonly text: string
  /** 快照时的修订号 */
  readonly revision: number
}

export class DraftState {
  private text = ''
  private revision = 0

  /** 已发放的最大请求 ID，保证单调递增 */
  private lastIssuedId = 0

  /** 当前在途请求（begin 后尚未收到回执）；无在途请求时为 null */
  private pending: { id: number; revision: number } | null = null

  /** 获取当前草稿的只读视图 */
  getText(): string {
    return this.text
  }

  /** 获取当前修订号 */
  getRevision(): number {
    return this.revision
  }

  /**
   * 开始一次提交：返回文本与 revision 的快照及一个新的单调请求 ID。
   * 若已有在途请求则 throw，第一个请求保持在途。
   */
  begin(): DraftSnapshot {
    if (this.pending !== null) {
      throw new Error(`begin() called while request ${this.pending.id} is still pending`)
    }
    this.lastIssuedId += 1
    const id = this.lastIssuedId
    this.pending = { id, revision: this.revision }
    return { id, text: this.text, revision: this.revision }
  }

  /**
   * 更新草稿文本并推进 revision（相同文本不推进）。
   */
  setText(next: string): void {
    if (next === this.text) return
    this.text = next
    this.revision += 1
  }

  /**
   * 提交成功：仅当 id 匹配当前在途请求、且 revision 仍等于快照 revision
   * 时清空草稿（text 置空、revision 推进），返回 "cleared"；
   * id 匹配但 revision 已变化则结束请求并保留文字，返回 "kept"；
   * 其他情况（无在途请求、id 不匹配）返回 "ignored"。
   */
  success(id: number): DraftReceipt {
    if (this.pending === null || this.pending.id !== id) return 'ignored'
    if (this.revision !== this.pending.revision) {
      this.pending = null
      return 'kept'
    }
    this.text = ''
    this.revision += 1
    this.pending = null
    return 'cleared'
  }

  /**
   * 提交失败：只结束匹配的在途请求并保留草稿文字，返回 "kept"；
   * 无在途请求或 id 不匹配时返回 "ignored"。
   */
  failure(id: number): DraftReceipt {
    return this.settleKeepingText(id)
  }

  /**
   * 取消提交：只结束匹配的在途请求并保留草稿文字，返回 "kept"；
   * 无在途请求或 id 不匹配时返回 "ignored"。
   */
  cancel(id: number): DraftReceipt {
    return this.settleKeepingText(id)
  }

  private settleKeepingText(id: number): DraftReceipt {
    if (this.pending === null || this.pending.id !== id) return 'ignored'
    this.pending = null
    return 'kept'
  }
}
