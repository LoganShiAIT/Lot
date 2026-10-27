// W-02 验证脚本：在 Windows 上真实拉起 codex app-server（v0.164.0 实测协议），
// 验证四项能力：会话创建(thread/start)、真实任务(turn/start + 结果事件)、
// 追加(turn/steer)、停止(turn/interrupt)。全部为真实协议交互，任何一步失败即非零退出。
// 运行：npm run verify:codex
import { mkdtempSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CodexAppServer } from '../src/main/codex/appServer'

interface TurnStatus {
  turn?: { id: string; status: string; error?: { message: string } | null }
  threadId?: string
}

const turnEvents: string[] = []

function log(step: string, detail: unknown): void {
  const text = typeof detail === 'string' ? detail : JSON.stringify(detail)
  console.log(`[W-02] ${step}: ${text.slice(0, 500)}`)
}

function pickModel(listResult: unknown): string {
  const data = (listResult as { data?: { id?: string; isDefault?: boolean }[] })?.data ?? []
  return data.find((m) => m.isDefault)?.id ?? data[0]?.id ?? ''
}

async function wait(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

async function main(): Promise<void> {
  const workDir = mkdtempSync(join(tmpdir(), 'lot-w02-'))
  log('工作目录', workDir)

  const server = new CodexAppServer()
  const turnFinalStatus = new Map<string, string>()
  server.on('notification', (n) => {
    if (n.method.startsWith('mcpServer/')) return
    if (n.method === 'turn/completed') {
      const t = (n.params as TurnStatus)?.turn
      if (t?.id) turnFinalStatus.set(t.id, t.status ?? '')
      log('turn/completed', `turnId=${t?.id} status=${t?.status} error=${t?.error?.message ?? '无'}`)
    }
    if (n.method.startsWith('item/') || n.method.startsWith('turn/') || n.method === 'thread/status/changed') {
      turnEvents.push(n.method)
    }
  })
  server.on('stderr', (s) => {
    const t = String(s).trim()
    if (t && !t.includes('refresh available models')) log('stderr', t.slice(0, 200))
  })

  server.start(workDir)
  await wait(1500)
  if (!server.running) throw new Error('codex app-server 未能保持运行')

  // 1. initialize 握手
  const init = await server.request('initialize', {
    clientInfo: { name: 'Lot', title: 'Lot', version: '0.1.0' }
  })
  log('1/6 initialize 成功', init)

  // 2. 模型列表（ChatGPT 账号仅支持列表内模型，默认 gpt-6-sol 无效）
  const models = await server.request('model/list', {})
  const model = pickModel(models)
  if (!model) throw new Error('model/list 未返回可用模型')
  log('2/6 选定模型', model)

  // 3. 会话创建（沙箱为字符串枚举：read-only / workspace-write / danger-full-access）
  const conv = await server.request('thread/start', {
    cwd: workDir,
    approvalPolicy: 'never',
    sandbox: 'workspace-write'
  })
  const threadId = (conv as { thread?: { id?: string } })?.thread?.id ?? ''
  if (!threadId) throw new Error('thread/start 未返回 thread.id')
  log('3/6 会话创建成功', `threadId=${threadId}`)

  // 4. 真实任务：创建探测文件
  const probeFile = join(workDir, 'lot-w02-probe.txt')
  const firstTurn = await server.request('turn/start', {
    threadId,
    model,
    input: [{ type: 'text', text: '创建文件 lot-w02-probe.txt，内容为 hello-from-lot，完成后回复“已创建”。不要做其他事。' }]
  })
  const firstTurnId = (firstTurn as { turn?: { id?: string } })?.turn?.id ?? ''
  log('4/6 turn/start 受理', `turnId=${firstTurnId}`)
  const deadline = Date.now() + 180_000
  while (Date.now() < deadline) {
    await wait(3000)
    if (existsSync(probeFile)) break
  }
  if (!existsSync(probeFile)) throw new Error('180s 内未见任务产出文件，真实任务未完成')
  const content = readFileSync(probeFile, 'utf-8')
  log('4/6 真实任务完成', `文件内容=${JSON.stringify(content)}`)
  await wait(2000)

  // 5. 追加 + 停止：发起长任务，1s 后 steer 追加，再 3s 后 interrupt 停止（均需定向 turnId）
  const longTurn = await server.request('turn/start', {
    threadId,
    model,
    input: [{ type: 'text', text: '请从 1 慢速数到 300，每个数字之间停顿约 1 秒，数完为止。不要做其他事。' }]
  })
  const longTurnId = (longTurn as { turn?: { id?: string } })?.turn?.id ?? ''
  if (!longTurnId) throw new Error('第二个 turn/start 未返回 turn.id')
  await wait(1000)
  let steerOk = true
  try {
    await server.request('turn/steer', {
      threadId,
      expectedTurnId: longTurnId,
      input: [{ type: 'text', text: '补充：从当前数字继续即可，无需重新开始。' }]
    })
    log('5/6 追加(turn/steer)成功', `已发送到 turn=${longTurnId}`)
  } catch (err) {
    steerOk = false
    log('5/6 追加(turn/steer)失败', (err as Error).message)
  }
  await wait(3000)
  await server.request('turn/interrupt', { threadId, turnId: longTurnId })
  const stopDeadline = Date.now() + 30_000
  while (Date.now() < stopDeadline && !turnFinalStatus.has(longTurnId)) {
    await wait(1500)
  }
  const finalStatus = turnFinalStatus.get(longTurnId)
  if (!finalStatus) throw new Error('interrupt 后 30s 内未收到该 turn 的 turn/completed，停止未确认')
  log('6/6 停止(turn/interrupt)确认', `turn=${longTurnId} 最终状态=${finalStatus}`)
  if (finalStatus !== 'interrupted') throw new Error(`interrupt 后 turn 状态为 ${finalStatus}，非 interrupted`)
  if (!steerOk) throw new Error('turn/steer 验证失败')

  // 收尾
  await server.stop()
  rmSync(workDir, { recursive: true, force: true })
  const eventKinds = [...new Set(turnEvents)]
  log('观察到的任务事件类型', eventKinds)
  console.log('[W-02] 验证通过：app-server 拉起、握手、模型选择、会话创建、真实任务执行、追加、停止全部成功。')
}

main().catch((err) => {
  console.error('[W-02] 验证失败：', err)
  console.error('[W-02] 失败前收到的事件：', JSON.stringify([...new Set(turnEvents)]))
  process.exit(1)
})
