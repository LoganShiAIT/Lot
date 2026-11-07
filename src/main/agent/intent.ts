// 讨论与执行的分界。桌面与手机共用，避免两端口径不一致。
const DELEGATE_RE = /(帮我做|请执行|执行以下|执行任务|委派|交给\s?codex|去完成|跑一下这个任务)/i
const DISCUSS_RE = /(先讨论|只讨论|先别做|只读)/i

/** 明确要求执行，且没有「先讨论 / 只读」约束。 */
export function looksLikeDelegate(text: string): boolean {
  return DELEGATE_RE.test(text) && !DISCUSS_RE.test(text)
}
