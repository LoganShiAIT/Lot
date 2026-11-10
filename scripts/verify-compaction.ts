// idle-context-compaction 验收（each-lot-a-person 起按 Lot 各算各的）：
// 短对话不调用、调用失败不推进水位、压缩后原话仍在、摘要记录不含任务指令、
// 无关问句仍带事实、执行会话不带这套记忆、压缩一个 Lot 不动另一个 Lot、
// 创建段落只进这个 Lot 的请求，外加旧数据文件兼容和空闲门控。
// 模型调用全部走注入的假实现，不依赖真实 Key。
// 运行：npx tsx scripts/verify-compaction.ts
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LotStore } from '../src/main/store/store'
import { runCompaction, maybeCompactIdle, lastUserActivityAt, type LotCompactionResult } from '../src/main/agent/compaction'
import { buildSystemPrompt, buildHistory } from '../src/main/agent/context'
import { executeTool } from '../src/main/tools'
import type { ModelConfig, ChatMessage } from '../src/main/models/openaiCompat'

function record(ac: string, ok: boolean, detail: string): void {
  console.log(`${ok ? '✓' : '✗'} ${ac} ${detail}`)
  if (!ok) process.exitCode = 1
}

function forLot(results: LotCompactionResult[], lotId: string): LotCompactionResult {
  const found = results.find((item) => item.lotId === lotId)
  if (found) return found
  throw new Error(`空闲检查没有覆盖 Lot ${lotId}`)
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
  const short = await runCompaction(store, cfg, 'default', countingCall)
  record('AC-短对话', !short.ran && short.reason === 'too-few' && called === 0, `7 条未摘要时跳过（reason=${short.reason}，调用次数=${called}）`)

  // ---- AC-b 调用失败 / 无法解析：不推进水位、不改摘要和记忆 ----
  const seed: ReturnType<LotStore['addMessage']>[] = []
  for (let i = 0; i < 10; i++) seed.push(store.addMessage('default', i % 2 === 0 ? 'user' : 'assistant', `原话消息 ${i}`))
  const before = JSON.stringify({ c: store.getLotCompaction('default'), m: store.getLotMemory('default') })
  const failed = await runCompaction(store, cfg, 'default', async () => {
    throw new Error('模型服务返回 500')
  })
  const unparseable = await runCompaction(store, cfg, 'default', async () => '抱歉，我无法输出 JSON。')
  const unchanged = JSON.stringify({ c: store.getLotCompaction('default'), m: store.getLotMemory('default') }) === before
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
  const done = await runCompaction(store, cfg, 'default', okCall)
  const msgs = store.listMessages('default')
  const originalsIntact = msgs.length === 17 && seed.every((m) => msgs.some((x) => x.id === m.id && x.content === m.content))
  const watermarkOk = store.getLotCompaction('default').watermark === seed[9].id
  const tail = store.listUnsummarizedTexts('default')
  record(
    'AC-原话仍在',
    done.ran && originalsIntact && watermarkOk && tail.length === 0,
    `压缩后 17 条消息原样可读，水位=${store.getLotCompaction('default').watermark}（纳入的第 10 条=${seed[9].id}）`
  )

  const persisted = JSON.parse(readFileSync(join(dataDir, 'lot-data.json'), 'utf-8')) as {
    lots: { id: string; compaction: Record<string, unknown>; memory: { facts: unknown[]; events: unknown[] } }[]
  }
  const defaultLot = persisted.lots.find((lot) => lot.id === 'default')
  const compactionKeys = Object.keys(defaultLot?.compaction ?? {}).sort().join(',')
  const noTaskInRecords =
    !JSON.stringify(defaultLot?.compaction).includes(TASK_MARKER) && !JSON.stringify(defaultLot?.memory).includes(TASK_MARKER)
  const promptForbids = seen[0].content.includes('禁止把任务指令')
  const readBack = executeTool('read_task', JSON.stringify({ id: task.id }), { store })
  record(
    'AC-任务不入摘要',
    !!defaultLot && compactionKeys === 'last_run_at,summary,watermark' && noTaskInRecords && promptForbids && readBack.ok && readBack.output.includes(TASK_MARKER),
    `摘要记录只有 summary/watermark/last_run_at，无任务副本；提示禁止写入；read_task 仍能读到指令`
  )

  // ---- AC-d 积压超过 40：水位只推进 40 条，活跃时这一轮只发送最新 40 条 ----
  const backlog: ReturnType<LotStore['addMessage']>[] = []
  for (let i = 0; i < 50; i++) backlog.push(store.addMessage('default', 'user', `积压消息 ${i}`))
  const historyBefore = buildHistory(store, 'default')
  const capBeforeOk = historyBefore.length === 40 && historyBefore[0].content === '积压消息 10'
  const chunkDone = await runCompaction(store, cfg, 'default', okCall)
  const expectWatermark = backlog[39].id
  record(
    'AC-四十上限',
    capBeforeOk && chunkDone.ran && store.getLotCompaction('default').watermark === expectWatermark && store.listUnsummarizedTexts('default').length === 10,
    `未压缩积压 50 条时这一轮只送最新 40 条；压缩只纳入最旧 40 条（水位=${store.getLotCompaction('default').watermark}），10 条留待下次空闲`
  )

  // ---- AC-e 无关问句仍带事实；薄问句不召回事件；有证据才召回 ----
  store.applyCompaction({
    lotId: 'default',
    summary: store.getLotCompaction('default').summary!,
    throughMessageId: store.getLotCompaction('default').watermark!,
    facts: [
      { text: '事实甲（重要度5）', importance: 5 },
      { text: '事实乙（重要度4）', importance: 4 },
      { text: '事实丙（重要度3）', importance: 3 }
    ],
    events: ['上个月用户去京都出差，聊过清水寺']
  })
  const thin = buildSystemPrompt(store, 'BASE', '在吗', 'default')
  const unrelated = buildSystemPrompt(store, 'BASE', '帮我看看晚饭吃什么', 'default')
  const evidence = buildSystemPrompt(store, 'BASE', '京都那边天气怎么样？', 'default')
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

  // ---- AC-f 执行会话不带这套记忆，也不带创建段落 ----
  const plain = store.createTask({
    conversation_id: 'default',
    kind: 'harness',
    title: '纯指令任务',
    instruction: 'PLAIN-INSTRUCTION 只做这件事',
    cwd: tmpdir()
  })
  const execBody = store.executionPrompt(plain)
  record(
    'AC-执行会话隔离',
    execBody.startsWith(`项目目录：${tmpdir()}\n可以阅读这个项目目录里的文件。`) &&
      execBody.includes(`要保存的文件只写在 ${join(tmpdir(), 'workspace')} 里`) &&
      execBody.endsWith('\n\nPLAIN-INSTRUCTION 只做这件事') &&
      !execBody.includes('事实甲') &&
      !execBody.includes('京都') &&
      !execBody.includes('摘要'),
    '执行正文只有三行项目说明加用户原句，长期记忆不注入 harness 会话'
  )

  // ---- AC-i（each-lot-a-person）压缩与记忆只影响这一个 Lot ----
  const second = store.createLot('整理助手', '这个 Lot 负责整理下载文件夹，偏好按类型分目录。')
  for (let i = 0; i < 10; i++) store.addMessage(second.id, i % 2 === 0 ? 'user' : 'assistant', `第二对话 ${i}`)
  const secondBefore = {
    messages: store.listMessages(second.id).map((m) => m.id),
    compaction: JSON.stringify(store.getLotCompaction(second.id)),
    memory: JSON.stringify(store.getLotMemory(second.id))
  }
  const defaultSummaryBefore = store.getLotCompaction('default').summary
  const defaultWatermarkBefore = store.getLotCompaction('default').watermark
  const secondDone = await runCompaction(store, cfg, second.id, async (_c, msgs) => {
    const input = msgs.map((m) => m.content).join('\n')
    if (!input.includes('第二对话')) throw new Error('压缩输入混进了别的 Lot 的消息')
    if (store.getLotCompaction(second.id).summary) throw new Error('不该带上别的 Lot 的摘要')
    return JSON.stringify({ summary: '第二个 Lot 的摘要。', facts: [{ text: '第二个 Lot 的事实', importance: 3 }], events: [] })
  })
  record(
    'AC-压缩互不影响',
    secondDone.ran &&
      store.getLotCompaction(second.id).summary === '第二个 Lot 的摘要。' &&
      store.getLotMemory(second.id).facts.some((f) => f.text === '第二个 Lot 的事实') &&
      store.getLotCompaction('default').summary === defaultSummaryBefore &&
      store.getLotCompaction('default').watermark === defaultWatermarkBefore &&
      JSON.stringify(store.listMessages(second.id).map((m) => m.id)) === JSON.stringify(secondBefore.messages),
    `压缩第二个 Lot 只推进他自己的水位和记忆，default 的摘要水位原样，两个 Lot 的消息都在`
  )
  // 创建段落只进这个 Lot 的模型请求，不进别人的，也不进 Harness 会话
  const secondPrompt = buildSystemPrompt(store, 'BASE', '开始吧', second.id)
  const defaultPrompt = buildSystemPrompt(store, 'BASE', '开始吧', 'default')
  record(
    'AC-创建段落归属',
    secondPrompt.includes('这个 Lot 负责整理下载文件夹') &&
      !defaultPrompt.includes('这个 Lot 负责整理下载文件夹') &&
      !secondBefore.compaction.includes('下载文件夹'),
    `创建段落进入他自己的模型请求，不进入第一个 Lot 的请求，也不进入执行会话`
  )

  // ---- AC-g 旧数据文件缺字段视为尚未压缩，Lot 列表由迁移生成 ----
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
    store2.getLotCompaction('default').watermark === null && store2.getLotCompaction('default').summary === null &&
      store2.listUnsummarizedTexts('default').length === 1 && store2.listMessages('default').length === 1 &&
      store2.listLots().length === 1 && store2.listLots()[0]?.id === 'default',
    '缺 compaction/memory/lots 字段的旧文件按未压缩读取，消息原样可读，迁移出第一个 Lot'
  )
  rmSync(dataDir2, { recursive: true, force: true })

  // ---- AC-h 空闲门控：30 分钟时钟与跳过条件（每个 Lot 各自计时） ----
  const lastMsg = backlog[49]
  lastMsg.created_at = new Date(Date.now() - 40 * MIN).toISOString()
  const idleAt = lastUserActivityAt(store, 'default')
  store.addMessage('default', 'assistant', '助手回复不重置时钟')
  const idleAfterReply = lastUserActivityAt(store, 'default')
  const fresh = store.addMessage('default', 'user', '我刚回来了')
  const active = forLot(await maybeCompactIdle(store, cfg), 'default')
  fresh.created_at = new Date(Date.now() - 40 * MIN).toISOString()
  const noCfg = forLot(await maybeCompactIdle(store, null), 'default')
  const busy = forLot(await maybeCompactIdle(store, cfg, { isBusy: () => true }), 'default')
  const tooSoon = forLot(await maybeCompactIdle(store, cfg), 'default')
  const gated =
    active.reason === 'user-active' && noCfg.reason === 'model-not-configured' && busy.reason === 'busy' && tooSoon.reason === 'too-soon'
  record(
    'AC-空闲门控',
    !!idleAt && Date.now() - idleAt >= 40 * MIN - 5_000 && idleAfterReply === idleAt && gated,
    `以最后一条用户消息计时（助手回复不重置）；活跃/未配置/正在回复/距上次压缩不足 30 分钟均跳过`
  )
  // 每个 Lot 各自独立门控：各自补一段 40 分钟前的未摘要尾巴，各自在自己的窗口被压缩
  const tailFor = (lotId: string, tag: string): void => {
    const added = []
    for (let i = 0; i < 10; i++) added.push(store.addMessage(lotId, i % 2 === 0 ? 'user' : 'assistant', `${tag} ${i}`))
    for (const m of added) m.created_at = new Date(Date.now() - 40 * MIN).toISOString()
  }
  tailFor('default', '再来')
  tailFor(second.id, '第二再来')
  const secondIdle = forLot(await maybeCompactIdle(store, cfg, { now: Date.now() + 31 * MIN, call: okCall }), second.id)
  record('AC-各 Lot 独立门控', secondIdle.ran, `第二个 Lot 在自己的空闲窗口被压缩，不受第一个 Lot 的水位影响`)
  // 空闲持续且距上次成功压缩满 30 分钟：下一个积压可以被再压一次
  tailFor('default', '又来')
  const gapPassed = forLot(await maybeCompactIdle(store, cfg, { now: Date.now() + 62 * MIN, call: okCall }), 'default')
  record('AC-隔次再压', gapPassed.ran, `空闲持续且距上次成功压缩满 30 分钟后，下一次积压可以被再压一次`)

  rmSync(dataDir, { recursive: true, force: true })
  console.log(process.exitCode ? '\n存在失败项' : '\nidle-context-compaction 验收全部通过')
}

main().catch((e) => {
  console.error('异常：', e)
  process.exit(1)
})
