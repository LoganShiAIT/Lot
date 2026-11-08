// idle-context-compaction 验收：
// 短对话不调用、调用失败不推进水位、压缩后原话仍在、摘要记录不含任务指令、
// 无关问句仍带事实、执行会话不带这套记忆，外加旧数据文件兼容和空闲门控。
// 模型调用全部走注入的假实现，不依赖真实 Key。
// 运行：npx tsx scripts/verify-compaction.ts
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LotStore } from '../src/main/store/store'
import { runCompaction, maybeCompactIdle, lastUserActivityAt } from '../src/main/agent/compaction'
import { buildSystemPrompt, buildHistory } from '../src/main/agent/context'
import { executeTool } from '../src/main/tools'
import type { ModelConfig, ChatMessage } from '../src/main/models/openaiCompat'

function record(ac: string, ok: boolean, detail: string): void {
  console.log(`${ok ? '✓' : '✗'} ${ac} ${detail}`)
  if (!ok) process.exitCode = 1
}

const MIN = 60_000
const cfg: ModelConfig = { baseUrl: 'http://localhost:9', apiKey: 'test-key', model: 'test-model' }
const TASK_MARKER = 'SECRET-TASK-BODY'

async function main(): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), 'lot-compaction-'))
  const store = new LotStore(dataDir)

  // ---- AC-a 短对话不调用 ----
  for (let i = 0; i < 7; i++) store.addMessage('default', i % 2 === 0 ? 'user' : 'assistant', `短对话消息 ${i}`)
  let called = 0
  const countingCall = async (): Promise<string> => {
    called++
    return '{}'
  }
  const short = await runCompaction(store, cfg, countingCall)
  record('AC-短对话', !short.ran && short.reason === 'too-few' && called === 0, `7 条未摘要时跳过（reason=${short.reason}，调用次数=${called}）`)

  // ---- AC-b 调用失败 / 无法解析：不推进水位、不改摘要和记忆 ----
  const seed: ReturnType<LotStore['addMessage']>[] = []
  for (let i = 0; i < 10; i++) seed.push(store.addMessage('default', i % 2 === 0 ? 'user' : 'assistant', `原话消息 ${i}`))
  const before = JSON.stringify({ c: store.getCompaction(), m: store.getLongTermMemory() })
  const failed = await runCompaction(store, cfg, async () => {
    throw new Error('模型服务返回 500')
  })
  const unparseable = await runCompaction(store, cfg, async () => '抱歉，我无法输出 JSON。')
  const unchanged = JSON.stringify({ c: store.getCompaction(), m: store.getLongTermMemory() }) === before
  record(
    'AC-失败不推进',
    !failed.ran && failed.reason === 'call-failed' && !unparseable.ran && unparseable.reason === 'unparseable' && unchanged,
    `调用失败与无法解析均跳过（${failed.reason}/${unparseable.reason}），水位摘要记忆未变`
  )

  // ---- AC-c 压缩成功：原话仍在、水位推进到纳入末尾、任务不进摘要和记忆 ----
  const task = store.createTask({
    conversation_id: 'default',
    kind: 'harness',
    title: '整理桌面文件',
    instruction: `${TASK_MARKER} 把桌面上的文件按类型归档`,
    cwd: tmpdir()
  })
  const seen: ChatMessage[] = []
  const okCall = async (_c: ModelConfig, msgs: ChatMessage[]): Promise<string> => {
    seen.push(...msgs)
    return JSON.stringify({
      summary: '用户在安排桌面整理，还聊了晚餐口味。',
      facts: [{ text: '用户口味清淡，不吃辣', importance: 4 }],
      events: ['用户提到周三要去体检']
    })
  }
  const done = await runCompaction(store, cfg, okCall)
  const msgs = store.listMessages('default')
  const originalsIntact = msgs.length === 17 && seed.every((m) => msgs.some((x) => x.id === m.id && x.content === m.content))
  const watermarkOk = store.getCompaction().watermark === seed[9].id
  const tail = store.listUnsummarizedTexts('default')
  record(
    'AC-原话仍在',
    done.ran && originalsIntact && watermarkOk && tail.length === 0,
    `压缩后 17 条消息原样可读，水位=${store.getCompaction().watermark}（纳入的第 10 条=${seed[9].id}）`
  )

  const persisted = JSON.parse(readFileSync(join(dataDir, 'lot-data.json'), 'utf-8')) as {
    compaction: Record<string, unknown>
    memory: { facts: unknown[]; events: unknown[] }
  }
  const compactionKeys = Object.keys(persisted.compaction).sort().join(',')
  const noTaskInRecords =
    !JSON.stringify(persisted.compaction).includes(TASK_MARKER) && !JSON.stringify(persisted.memory).includes(TASK_MARKER)
  const promptForbids = seen[0].content.includes('禁止把任务指令')
  const readBack = executeTool('read_task', JSON.stringify({ id: task.id }), { store })
  record(
    'AC-任务不入摘要',
    compactionKeys === 'last_run_at,summary,watermark' && noTaskInRecords && promptForbids && readBack.ok && readBack.output.includes(TASK_MARKER),
    `摘要记录只有 summary/watermark/last_run_at，无任务副本；提示禁止写入；read_task 仍能读到指令`
  )

  // ---- AC-d 积压超过 40：水位只推进 40 条，这一轮只发送最新 40 条 ----
  const backlog: ReturnType<LotStore['addMessage']>[] = []
  for (let i = 0; i < 50; i++) backlog.push(store.addMessage('default', 'user', `积压消息 ${i}`))
  const historyBefore = buildHistory(store)
  const capBeforeOk = historyBefore.length === 40 && historyBefore[0].content === '积压消息 10'
  const chunkDone = await runCompaction(store, cfg, okCall)
  const expectWatermark = backlog[39].id
  record(
    'AC-四十上限',
    capBeforeOk && chunkDone.ran && store.getCompaction().watermark === expectWatermark && store.listUnsummarizedTexts('default').length === 10,
    `未压缩积压 50 条时这一轮只送最新 40 条；压缩只纳入最旧 40 条（水位=${store.getCompaction().watermark}），10 条留待下次空闲`
  )

  // ---- AC-e 无关问句仍带事实；薄问句不召回事件；有证据才召回 ----
  store.applyCompaction({
    summary: store.getCompaction().summary!,
    throughMessageId: store.getCompaction().watermark!,
    facts: [
      { text: '事实甲（重要度5）', importance: 5 },
      { text: '事实乙（重要度4）', importance: 4 },
      { text: '事实丙（重要度3）', importance: 3 }
    ],
    events: ['上个月用户去京都出差，聊过清水寺']
  })
  const thin = buildSystemPrompt(store, 'BASE', '在吗')
  const unrelated = buildSystemPrompt(store, 'BASE', '帮我看看晚饭吃什么')
  const evidence = buildSystemPrompt(store, 'BASE', '京都那边天气怎么样？')
  record(
    'AC-记忆分层',
    thin.includes('事实甲') &&
      thin.includes('事实乙') &&
      !thin.includes('事实丙') &&
      !thin.includes('京都') &&
      unrelated.includes('事实甲') &&
      !unrelated.includes('京都') &&
      evidence.includes('京都'),
    `薄问句和无关问句不带事件但事实仍在（重要度前 2 条）；提到京都才召回事件；全程无模型调用`
  )

  // ---- AC-f 执行会话不带这套记忆 ----
  const plain = store.createTask({
    conversation_id: 'default',
    kind: 'harness',
    title: '纯指令任务',
    instruction: 'PLAIN-INSTRUCTION 只做这件事',
    cwd: tmpdir()
  })
  record(
    'AC-执行会话隔离',
    store.executionPrompt(plain) === 'PLAIN-INSTRUCTION 只做这件事',
    '无 resident_bot_id 的任务原样下发指令，长期记忆不注入 harness 会话'
  )

  // ---- AC-g 旧数据文件缺字段视为尚未压缩 ----
  const dataDir2 = mkdtempSync(join(tmpdir(), 'lot-compaction-old-'))
  const now = new Date().toISOString()
  writeFileSync(
    join(dataDir2, 'lot-data.json'),
    JSON.stringify({
      conversations: [{ id: 'default', title: '主对话', created_at: now, updated_at: now }],
      messages: [{ id: 1, conversation_id: 'default', role: 'user', content: '旧消息', kind: 'text', created_at: now }],
      tasks: [],
      task_events: [],
      memos: [],
      residents: [],
      settings: { model: null },
      seq: { message: 2, event: 1 }
    })
  )
  const store2 = new LotStore(dataDir2)
  record(
    'AC-旧文件兼容',
    store2.getCompaction().watermark === null && store2.getCompaction().summary === null &&
      store2.listUnsummarizedTexts('default').length === 1 && store2.listMessages('default').length === 1,
    '缺 compaction/memory 字段的旧文件按未压缩读取，消息原样可读'
  )
  rmSync(dataDir2, { recursive: true, force: true })

  // ---- AC-h 空闲门控：30 分钟时钟与跳过条件 ----
  const lastMsg = backlog[49]
  lastMsg.created_at = new Date(Date.now() - 40 * MIN).toISOString()
  const idleAt = lastUserActivityAt(store)
  store.addMessage('default', 'assistant', '助手回复不重置时钟')
  const idleAfterReply = lastUserActivityAt(store)
  const fresh = store.addMessage('default', 'user', '我刚回来了')
  const active = await maybeCompactIdle(store, cfg)
  fresh.created_at = new Date(Date.now() - 40 * MIN).toISOString()
  const noCfg = await maybeCompactIdle(store, null)
  const busy = await maybeCompactIdle(store, cfg, { isBusy: () => true })
  const tooSoon = await maybeCompactIdle(store, cfg)
  const gated = active.reason === 'user-active' && noCfg.reason === 'model-not-configured' && busy.reason === 'busy' && tooSoon.reason === 'too-soon'
  record(
    'AC-空闲门控',
    !!idleAt && Date.now() - idleAt >= 40 * MIN - 5_000 && idleAfterReply === idleAt && gated,
    `以最后一条用户消息计时（助手回复不重置）；活跃/未配置/正在回复/距上次压缩不足 30 分钟均跳过`
  )

  const gapPassed = await maybeCompactIdle(store, cfg, { now: Date.now() + 31 * MIN, call: okCall })
  record('AC-隔次再压', gapPassed.ran, `空闲持续且距上次成功压缩满 30 分钟后，下一次积压可以被再压一次`)

  rmSync(dataDir, { recursive: true, force: true })
  console.log(process.exitCode ? '\n存在失败项' : '\nidle-context-compaction 验收全部通过')
}

main().catch((e) => {
  console.error('异常：', e)
  process.exit(1)
})
