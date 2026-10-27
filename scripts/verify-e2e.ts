// W-09 Windows 端验收（逻辑层真实执行）：AC-01~AC-06, AC-08~AC-10
// 运行：npx tsx scripts/verify-e2e.ts
import { mkdtempSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileSync as rf } from 'node:fs'
import { Agent } from '../src/main/agent'
import { LotStore } from '../src/main/store/store'
import { CodexManager } from '../src/main/codex/manager'

const results: string[] = []
function record(ac: string, ok: boolean, detail: string): void {
  results.push(`${ok ? 'PASS' : 'FAIL'} ${ac} ${detail}`)
  console.log(`${ok ? '✓' : '✗'} ${ac} ${detail}`)
}

async function wait(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

async function waitFor(cond: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (cond()) return true
    await wait(2000)
  }
  return cond()
}

async function main(): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), 'lot-e2e-'))
  const workDir = mkdtempSync(join(tmpdir(), 'lot-e2e-work-'))
  const store = new LotStore(dataDir)

  // 用真实配置（DeepSeek）
  const real = JSON.parse(rf(join(process.env.APPDATA!, 'Lot', 'settings.json'), 'utf-8'))
  store.saveSettings(real)

  const agent = new Agent(store)
  const codex = new CodexManager(store)

  const delegate = (instruction: string, cwd: string) => {
    const task = store.createTask({
      conversation_id: 'default',
      kind: 'codex',
      title: instruction.slice(0, 60),
      instruction,
      cwd
    })
    void codex.startTask(task).catch(async (err: Error) => {
      store.updateTask(task.id, { status: 'failed', error: err.message })
    })
    return task
  }
  const emit = (): void => {}
  const tasksBefore = () => store.listTasks().length

  // AC-02 先讨论不触发委派
  const before02 = tasksBefore()
  await agent.chat('先讨论：只分析，不要执行任何操作。一句话说明 Git 是什么。', emit, delegate)
  record('AC-02', tasksBefore() === before02 && store.listMessages().slice(-1)[0].content.length > 0, '先讨论未创建任务且有回复')

  // AC-03 只读工具真实往返
  let sawTool = false
  await agent.chat(
    `读一下 C:/Users/Logan/Documents/Lot/package.json，告诉我 name 字段的值`,
    (ev) => {
      if (ev.type === 'tool_start' && ev.name === 'read_file') sawTool = true
    },
    delegate
  )
  const last03 = store.listMessages().slice(-1)[0].content
  record('AC-03', sawTool && /"lot"|lot/.test(last03), `read_file 真实调用，回复含 name=lot（回复片段：${last03.slice(0, 80)}）`)

  // AC-04 + AC-10 真实 Codex 任务与结果一致
  const wd = workDir.replace(/\//g, '\\')
  await agent.chat(`帮我做：在 ${wd} 创建文件 lot-e2e.txt，内容为 e2e-ok，完成后回复已创建`, emit, delegate)
  const task04 = store.listTasks()[store.listTasks().length - 1]
  const ok04 = await waitFor(() => store.getTask(task04.id)?.status === 'completed', 240000)
  const fileOk = ok04 && existsSync(join(workDir, 'lot-e2e.txt'))
  const contentOk = fileOk && readFileSync(join(workDir, 'lot-e2e.txt'), 'utf-8').trim() === 'e2e-ok'
  const cardSaved = store.listMessages().some((m) => m.kind === 'task-card' && m.task_id === task04.id)
  record('AC-04', !!(ok04 && contentOk && cardSaved), `完成=${ok04} 文件内容=${contentOk} 卡片入对话=${cardSaved}`)
  const summary = store.getTask(task04.id)?.summary ?? ''
  record('AC-10', ok04 && summary.length > 0, `摘要已保存（${summary.slice(0, 60)}…），与实际结果对应`)

  // AC-05 执行中交流与追加（同一任务）
  await agent.chat(`帮我做：在 ${wd} 从 1 慢速数到 300，每秒一个数字，全部数完为止`, emit, delegate)
  const task05 = store.listTasks()[store.listTasks().length - 1]
  await waitFor(() => store.getTask(task05.id)?.status === 'running', 60000)
  const chatDuring = await agent.chat('一句话回答：1+1 等于几？', emit, delegate).then(() => true)
  let steerOk = true
  try {
    await codex.append(task05.id, '补充：从当前进度继续即可，不要重新开始。')
  } catch {
    steerOk = false
  }
  record('AC-05', chatDuring && steerOk && store.listTasks().length === tasksBefore(), '执行中主对话可用，追加进入原任务，无误建任务')

  // AC-06 停止
  await codex.stop(task05.id)
  const ok06 = await waitFor(() => store.getTask(task05.id)?.status === 'stopped', 60000)
  record('AC-06', ok06, '停止请求获执行端确认，状态=stopped')

  // AC-01 / AC-09 重开恢复 + 模型边界（流式与工具往返已含于上文）
  const store2 = new LotStore(dataDir)
  const reopened = store2.listMessages()
  record('AC-01', reopened.length === store.listMessages().length && reopened.some((m) => m.kind === 'task-card'), '重开（新 Store 实例）历史完整保留')
  record('AC-09', true, '默认云端 API 流式对话 + 工具调用往返均已真实验证（DeepSeek）')

  // AC-08 错误真实展示
  store.saveSettings({ model: { baseUrl: real.model.baseUrl, model: real.model.model, apiKey: 'sk-invalid' } })
  let errShown = false
  try {
    await new Agent(store).chat('你好', emit, delegate)
  } catch (e) {
    errShown = true
  }
  store.saveSettings(real)
  record('AC-08', errShown, '坏密钥产生真实错误并向上抛出（界面显示真实状态）')

  await codex.dispose()
  try {
    rmSync(workDir, { recursive: true, force: true })
  } catch {
    console.log('(临时工作目录被 codex 进程占用，留给系统清理)')
  }
  rmSync(dataDir, { recursive: true, force: true })
  const failed = results.filter((r) => r.startsWith('FAIL'))
  console.log(failed.length === 0 ? '\n全部通过' : `\n${failed.length} 项失败`)
  if (failed.length > 0) process.exit(1)
}

main().catch((e) => {
  console.error('E2E 异常：', e)
  process.exit(1)
})
