// 不经过 Electron 窗口，验证执行模块：工作目录、找不到 dsh 时不回退 Codex，
// 以及真实宿主上的创建、执行、同会话追加和停止。
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { LotStore, type Task } from '../src/main/store/store'
import { HarnessManager } from '../src/main/harness/manager'
import { extractWorkdir, resolveWorkdir } from '../src/main/harness/paths'
import { hostEnvironment, resolveDshCommand } from '../src/main/harness/resolve'

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function log(step: string, detail: string): void {
  console.log(`[harness] ${step}: ${detail}`)
}

async function waitFor(store: LotStore, id: string, pred: (task: Task) => boolean, ms: number): Promise<Task> {
  const started = Date.now()
  while (Date.now() - started < ms) {
    const task = store.getTask(id)
    if (task && pred(task)) return task
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`等待超时：${JSON.stringify(store.getTask(id))}`)
}

function checkPaths(): void {
  assert(extractWorkdir('请在 C:\\work\\lot 里改一下') === 'C:\\work\\lot', 'Windows 盘符')
  assert(extractWorkdir('帮我做 ~/Documents/GitHub/Lot 的事') === '~/Documents/GitHub/Lot', '~/ 路径')
  assert(extractWorkdir('目录 /Users/foo/bar 里执行') === '/Users/foo/bar', 'macOS 绝对路径')
  assert(resolveWorkdir('C:\\work\\lot') === 'C:\\work\\lot', 'Windows 路径保持原样')
  assert(resolveWorkdir('~/Documents/GitHub/Lot') === join(homedir(), 'Documents/GitHub/Lot'), '~ 要在送出前展开')
  const env = hostEnvironment({ PATH: '/usr/bin', DEEPSEEK_API_KEY: 'lot-chat-key', OTHER: 'keep' }, 'lot-chat-key')
  assert(env.DEEPSEEK_API_KEY === undefined, '不能把 Lot 的聊天 Key 交给执行宿主')
  assert(env.OTHER === 'keep', '其它环境变量保留')
  log('路径与凭据边界', '通过')
}

async function checkMissingHost(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'lot-harness-missing-'))
  const store = new LotStore(dir)
  store.saveSettings({
    model: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'lot-chat-key' },
    harness: { command: '/no/such/dsh-lot' }
  })
  const manager = new HarnessManager(store)
  const task = store.createTask({
    conversation_id: 'default',
    kind: 'harness',
    title: 'missing',
    instruction: '不要执行',
    cwd: dir
  })
  await manager.startTask(task).catch(() => undefined)
  const failed = store.getTask(task.id)
  const message = failed?.error ?? ''
  assert(failed?.status === 'failed', `缺失宿主应失败，实际 ${failed?.status}`)
  assert(message.includes('找不到执行宿主'), message || '没有错误说明')
  assert(message.includes('没有启动 Codex'), message)
  assert(store.listTasks().length === 1, '失败时不能另建任务')
  manager.stopNow()
  rmSync(dir, { recursive: true, force: true })
  log('找不到 dsh', message)
}

async function checkLive(): Promise<void> {
  const resolved = await resolveDshCommand()
  log('dsh', `${resolved.command} shell=${resolved.shell}`)
  const credPath = join(homedir(), '.dsh', '.credentials.yaml')
  const credBefore = readFileSync(credPath, 'utf8')
  const dir = mkdtempSync(join(tmpdir(), 'lot-harness-live-'))
  const work = mkdtempSync(join(tmpdir(), 'lot-harness-work-'))
  const store = new LotStore(dir)
  store.saveSettings({
    model: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'lot-should-not-be-written' },
    harness: {}
  })
  const manager = new HarnessManager(store)
  const task = store.createTask({
    conversation_id: 'default',
    kind: 'harness',
    title: 'live',
    instruction: 'Reply with exactly the single word PONG. Do not use tools.',
    cwd: work
  })
  try {
    await manager.startTask(task).catch((error: Error) => log('启动返回', error.message))
    const first = await waitFor(store, task.id, (item) => item.status === 'completed' || item.status === 'failed' || item.status === 'pending_check', 90_000)
    log('首轮', `${first.status} session=${first.session_id ?? ''} ${first.error ?? first.summary ?? ''}`)
    assert(first.status === 'completed', first.error ?? first.status)
    assert(first.session_id, '任务没有会话 id')
    assert((first.summary ?? '').includes('PONG'), `摘要里没有 PONG：${first.summary ?? ''}`)
    const sessionId = first.session_id
    await manager.append(task.id, 'Reply with exactly the single word APPENDED. Do not use tools.')
    const appended = await waitFor(
      store,
      task.id,
      (item) => item.status === 'completed' && (item.summary ?? '').includes('APPENDED'),
      90_000
    )
    assert(appended.session_id === sessionId, '追加换成了另一个会话')
    assert(store.listTasks().length === 1, '追加另建了任务')
    log('追加', appended.summary ?? '')
    await manager.append(task.id, 'Count slowly from 1 to 30, one number per line, and do not use tools.')
    await new Promise((resolve) => setTimeout(resolve, 800))
    await manager.stop(task.id)
    const stopped = await waitFor(store, task.id, (item) => item.status === 'stopped' || item.status === 'failed' || item.status === 'pending_check', 30_000)
    log('停止', `${stopped.status} ${stopped.error ?? ''}`)
    assert(stopped.status === 'stopped', stopped.error ?? stopped.status)
    assert(stopped.session_id === sessionId, '停止换成了另一个会话')
    assert(!/reverted|rollback|已撤回|已还原/.test(`${stopped.summary ?? ''} ${stopped.error ?? ''}`), '停止被说成回滚')
  } finally {
    manager.stopNow()
    const credAfter = readFileSync(credPath, 'utf8')
    assert(!credAfter.includes('lot-should-not-be-written'), 'Lot 的聊天 Key 被写入了 ~/.dsh')
    assert(credAfter === credBefore, '验证过程改写了 ~/.dsh/.credentials.yaml')
    rmSync(dir, { recursive: true, force: true })
    rmSync(work, { recursive: true, force: true })
  }
}

async function main(): Promise<void> {
  checkPaths()
  await checkMissingHost()
  await checkLive()
  log('结果', '通过')
}

main().catch((error: Error) => {
  console.error(`[harness] 失败: ${error.message}`)
  process.exit(1)
})
