// W-11 验收（AC-11）：备忘录入（自然语言时间）、对话检索、完成、持久化、到期判定
// 运行：npx tsx scripts/verify-memo.ts
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { Agent } from '../src/main/agent'
import { LotStore } from '../src/main/store/store'

function record(ac: string, ok: boolean, detail: string): void {
  console.log(`${ok ? '✓' : '✗'} ${ac} ${detail}`)
  if (!ok) process.exitCode = 1
}

async function main(): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), 'lot-memo-'))
  const store = new LotStore(dataDir)
  const real = JSON.parse(readFileSync(join(process.env.APPDATA!, 'Lot', 'settings.json'), 'utf-8'))
  store.saveSettings(real)
  const agent = new Agent(store)
  const emit = (): void => {}
  const executor = {
    start: (): never => {
      throw new Error('备忘流程不应触发委派')
    },
    append: async (): Promise<void> => {
      throw new Error('备忘流程不应触发追加')
    },
    reply: async (): Promise<void> => {
      throw new Error('备忘流程不应触发回答')
    }
  }

  // 1. 对话录入（含自然语言时间）
  await agent.chat('记一下：后天上午 9 点去拿快递。', emit, executor)
  const memos1 = store.listMemos('active')
  const m1 = memos1.find((m) => m.content.includes('快递'))
  const dueOk = !!m1?.due_at && !Number.isNaN(Date.parse(m1.due_at)) && m1.due_at.includes('T')
  record('AC-11a', !!m1 && dueOk, `对话创建备忘成功${m1 ? `，到期=${m1.due_at}` : ''}`)

  // 2. 对话检索命中
  await agent.chat('我备忘里关于快递的事是什么？', emit, executor)
  const lastReply = store.listMessages().slice(-1)[0].content
  record('AC-11b', /快递/.test(lastReply), `对话检索命中（回复片段：${lastReply.slice(0, 60)}）`)

  // 3. 完成（工具路径）
  await agent.chat(`我把拿快递这件事办完了，备忘 id 是 ${m1!.id}。`, emit, executor)
  const doneMemo = store.listMemos('done').find((m) => m.id === m1!.id)
  record('AC-11c', !!doneMemo, '对话完成备忘成功')

  // 4. 持久化：重开（新 Store 实例）
  const store2 = new LotStore(dataDir)
  record('AC-11d', store2.listMemos().some((m) => m.id === m1!.id && m.status === 'done'), '重开后备忘保留')

  // 5. 到期判定（手工插入已过期备忘，dueUnreminded 应命中）
  const past = store2.addMemo('过期测试', { due_at: new Date(Date.now() - 3600_000).toISOString(), source: 'manual' })
  record('AC-11e', store2.dueUnreminded().some((m) => m.id === past.id), '到期未提醒备忘被正确识别（主进程每分钟检查并通知）')

  rmSync(dataDir, { recursive: true, force: true })
  console.log(process.exitCode ? '\n存在失败项' : '\nAC-11 全部通过')
}

main().catch((e) => {
  console.error('异常：', e)
  process.exit(1)
})
