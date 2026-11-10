// 壳层验收（each-lot-a-person + square-shell-memo-float）：
// 名册只列出 Lot 且每一行同一枚双环标志；窗口没有任务页/任务条/任务卡/追加输入框；
// 空对话只剩居中输入胶囊（不再印两句说明），有背景段落时中央是这段背景；
// 备忘是默认关闭的直角浮层清单；对话里的停止控件；存储与执行归属的关键断言；
// 以及原有的备忘、CSS、图标和工具门禁。
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { Agent, type TaskExecutor } from '../src/main/agent'
import { looksLikeDelegate } from '../src/main/agent/intent'
import { emptyMemory, selectEvents, selectFacts, withFact, type BotMemory } from '../src/main/agent/memory'
import { LotStore, type Task } from '../src/main/store/store'
import { TOOL_DEFS, executeTool } from '../src/main/tools'
import Shell, { type ShellProps } from '../src/renderer/src/Shell'
import { activeTaskForLot, asksToSeeMemos, memoSheetOrder, memosWereRequested, nearestUnfinished, type MemoView, type TaskView } from '../src/renderer/src/shellState'
import type { LotView } from '../src/renderer/src/types'

const root = process.cwd()
let failed = 0

/** 输入顺序故意打乱：已完成在最前，晚到期在早到期之前。 */
const MIXED_MEMOS: MemoView[] = [
  { id: 'done', content: '已完成', status: 'done', created_at: '2026-11-01T00:00:00.000Z', due_at: '2026-11-02T00:00:00.000Z' },
  { id: 'none', content: '无到期', status: 'active', created_at: '2026-11-03T00:00:00.000Z' },
  { id: 'late', content: '后到期', status: 'active', created_at: '2026-11-02T00:00:00.000Z', due_at: '2026-11-09T00:00:00.000Z' },
  { id: 'soon', content: '先到期', status: 'active', created_at: '2026-11-01T00:00:00.000Z', due_at: '2026-11-08T00:00:00.000Z' }
]

function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failed += 1
}

function svgMarks(html: string, kind: string): string[] {
  return [...html.matchAll(new RegExp(`<svg[^>]*data-mark="${kind}"[\\s\\S]*?<\\/svg>`, 'g'))].map((match) => match[0])
}

function ellipseCount(svg: string): number {
  return svg.match(/<ellipse\b/g)?.length ?? 0
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'lot-shell-'))
}

function viewTask(partial: Partial<TaskView> & Pick<TaskView, 'id' | 'title' | 'status'>): TaskView {
  return {
    instruction: partial.instruction ?? partial.title,
    cwd: '/tmp/lot',
    updated_at: partial.updated_at ?? '2026-11-07T00:00:00.000Z',
    ...partial
  }
}

function viewLot(partial: Partial<LotView> & Pick<LotView, 'id' | 'name'>): LotView {
  return { background: '', created_at: '2026-11-07T00:00:00.000Z', ...partial }
}

function renderShell(overrides: Partial<ShellProps> = {}): string {
  const props: ShellProps = {
    lots: [viewLot({ id: 'default', name: 'Lot' })],
    openLotId: 'default',
    messages: [],
    tasks: [],
    memos: [],
    memoRequested: false,
    modelName: 'deepseek-chat',
    input: '',
    streaming: false,
    toolLine: '',
    surface: { kind: 'conversation' },
    createOpen: false,
    onInput: () => {},
    onSend: () => {},
    onOpenLot: () => {},
    onToggleCreate: () => {},
    onCreateLot: async () => ({ ok: true }),
    onOpenSettings: () => {},
    onToggleMemo: () => {},
    onCloseMemo: () => {},
    onCompleteMemo: () => {},
    onReopenMemo: () => {},
    onStop: async () => ({ ok: true }),
    ...overrides
  }
  return renderToStaticMarkup(<Shell {...props} />)
}

function column(html: string): string {
  return html.slice(html.indexOf('data-column'))
}

function executorStub(store: LotStore): TaskExecutor & { started: Task[]; appended: { taskId: string; text: string }[]; replied: { taskId: string; text: string }[] } {
  const stub = {
    started: [] as Task[],
    appended: [] as { taskId: string; text: string }[],
    replied: [] as { taskId: string; text: string }[],
    start(instruction: string, _cwd: string, meta?: { title?: string; memoId?: string; lotId?: string }) {
      const task = store.createTask({
        conversation_id: meta?.lotId ?? 'default',
        kind: 'harness',
        title: meta?.title ?? instruction.slice(0, 60),
        instruction,
        cwd: '/tmp',
        memo_id: meta?.memoId
      })
      stub.started.push(task)
      return task
    },
    append(taskId: string, text: string) {
      stub.appended.push({ taskId, text })
      return Promise.resolve()
    },
    reply(taskId: string, text: string) {
      stub.replied.push({ taskId, text })
      return Promise.resolve()
    }
  }
  return stub
}

async function main(): Promise<void> {
  // ---- 执行意图 ----
  check('明确执行才算委派', looksLikeDelegate('帮我做：把 README 改短') === true)
  check('讨论约束赢过执行词', looksLikeDelegate('先讨论，帮我做这个方案') === false)
  check('只读不算执行', looksLikeDelegate('只读看一下目录') === false)
  check('记备忘不算执行', looksLikeDelegate('今天记一下买牛奶') === false)

  // ---- 2.1/2.2 摘要断言（细节在 npm test 的 agent 测试里） ----
  const agentDir = tempDir()
  const agentProject = tempDir()
  const agentStore = new LotStore(agentDir)
  // 派发要走 project-workspace 的目录解析：给一个临时项目当已保存工作目录
  agentStore.saveSettings({
    model: { baseUrl: 'http://127.0.0.1:9', model: 'lot-test', apiKey: 'k' },
    harness: { cwd: agentProject }
  })
  const second = agentStore.createLot('整理助手', '负责整理下载文件夹。')
  const agent = new Agent(agentStore, { converse: async () => {} })
  const stub = executorStub(agentStore)
  const defaultBefore = agentStore.listMessages('default').length
  await agent.chat('帮我做：整理下载文件夹', () => undefined, stub, { lotId: second.id })
  await agent.chat('帮我做：把桌面也清了', () => undefined, stub, { lotId: second.id })
  check(
    '消息与任务都归属打开的 Lot',
    stub.started.length === 1 &&
      stub.started[0]?.conversation_id === second.id &&
      agentStore.listMessages('default').length === defaultBefore &&
      agentStore.listLots().length === 2 &&
      agentStore.listMessages(second.id).filter((m) => m.role === 'user').length === 2
  )
  agentStore.updateTask(stub.started[0].id, { status: 'running', session_id: 's-1' })
  await agent.chat('帮我做：顺手把回收站清空', () => undefined, stub, { lotId: second.id })
  check(
    '未结束时追加不建第二条',
    stub.appended.length === 2 &&
      stub.appended.every((item) => item.taskId === stub.started[0].id) &&
      agentStore.listTasks().length === 1
  )
  check('派发说明是普通消息', agentStore.listMessages(second.id).every((m) => m.kind !== 'task-card') &&
    agentStore.listMessages(second.id).some((m) => m.role === 'assistant' && m.content.includes('开始做')))
  rmSync(agentDir, { recursive: true, force: true })

  const sheetOrder = memoSheetOrder(MIXED_MEMOS)
  check('浮层排序：有到期的未完成在前，已完成垫底', sheetOrder.map((memo) => memo.content).join(',') === '先到期,后到期,无到期,已完成')

  // ---- 3.1 名册只列出 Lot，同一枚标志，没有任务页 ----
  const emptyHtml = renderShell()
  check('窗口没有任务页入口', !emptyHtml.includes('>任务<') && !emptyHtml.includes('data-column="tasks"') && !emptyHtml.includes('task-index'))
  const emptyColumn = column(emptyHtml)
  check(
    '空对话只剩写给 Lot，没有两句说明',
    emptyColumn.includes('写给 Lot') &&
      !emptyColumn.includes('想先讨论，还是直接做一件事？') &&
      !emptyColumn.includes('说「帮我做」，这条对话仍然开着。')
  )
  check('空对话输入居中且没有建议', emptyColumn.includes('data-composer="center"') && !emptyColumn.includes('发送') && !emptyColumn.includes('建议') && !emptyHtml.includes('开始对话'))
  check('空对话有模型名', emptyColumn.includes('deepseek-chat') && !emptyColumn.includes('附件') && !emptyColumn.includes('语音'))
  check('名册是 Lot 加设置，没有搜索和历史', emptyHtml.includes('>Lot<') && emptyHtml.includes('>设置<') && !emptyHtml.includes('搜索') && !emptyHtml.includes('历史'))
  check('名单下面有新建加号', emptyHtml.includes('data-add="lot"') && emptyHtml.includes('新建 Lot') && !emptyHtml.includes('>新建 Lot<'))

  const twoLots = [viewLot({ id: 'default', name: 'Lot' }), viewLot({ id: 'lot-2', name: '整理助手', background: '负责整理。' })]
  const rosterHtml = renderShell({
    lots: twoLots,
    tasks: [
      viewTask({ id: 't1', title: '重构 README 分支说明', status: 'running', conversation_id: 'lot-2' }),
      viewTask({ id: 't2', title: '归档 openspec 变更', status: 'pending_check', conversation_id: 'default' })
    ]
  })
  const marks = svgMarks(rosterHtml, 'primary')
  const names = [...rosterHtml.matchAll(/<span class="roster-name">([^<]*)<\/span>/g)].map((m) => m[1])
  check('两个 Lot 都在名册上', names.join(',') === 'Lot,整理助手', names.join(','))
  check('没有按任务标题生成的行', !names.includes('重构 README 分支说明') && !names.includes('归档 openspec 变更') && !rosterHtml.includes('data-bot-kind'))
  check(
    '每一行都是同一枚双环标志',
    marks.length >= 2 && marks.every((mark) => ellipseCount(mark) === 2) && !rosterHtml.includes('data-mark="single"') && !rosterHtml.includes('单环')
  )
  check('没有任务条和任务卡', !rosterHtml.includes('task-strip') && !rosterHtml.includes('strip-card'))

  // 对话里有执行时：停止控件在对话里，不换走阅读列
  const execHtml = renderShell({
    lots: twoLots,
    openLotId: 'lot-2',
    messages: [{ role: 'assistant', content: '这件事我开始做了。', kind: 'text' }],
    tasks: [viewTask({ id: 't1', title: '整理下载文件夹', status: 'running', conversation_id: 'lot-2' })]
  })
  check(
    '未结束的执行在对话里给停止',
    execHtml.includes('data-execution="running"') && execHtml.includes('停止') && execHtml.includes('data-composer="bottom"') && !execHtml.includes('task-card')
  )
  const askHtml = renderShell({
    lots: twoLots,
    openLotId: 'lot-2',
    messages: [{ role: 'assistant', content: '归档时要不要保留 markdown 原文？', kind: 'text' }],
    tasks: [viewTask({ id: 't1', title: '归档变更', status: 'needs_input', conversation_id: 'lot-2' })]
  })
  check('提问留在对话里，用同一个输入框回答', askHtml.includes('data-execution="needs_input"') && askHtml.includes('在等你的回答') && !askHtml.includes('追加'))

  // ---- 3.2 两种空对话 ----
  const defaultEmpty = column(renderShell({ lots: twoLots }))
  check(
    '叫 Lot 且无背景无消息时只剩居中输入',
    !defaultEmpty.includes('想先讨论，还是直接做一件事？') &&
      !defaultEmpty.includes('说「帮我做」，这条对话仍然开着。') &&
      defaultEmpty.includes('data-composer="center"')
  )
  const backgroundEmpty = column(renderShell({ lots: twoLots, openLotId: 'lot-2', messages: [] }))
  check(
    '有背景段落时中央是这段背景',
    backgroundEmpty.includes('负责整理。') &&
      !backgroundEmpty.includes('想先讨论，还是直接做一件事？') &&
      backgroundEmpty.includes('data-composer="center"')
  )
  const createHtml = renderShell({
    lots: twoLots,
    messages: [{ role: 'assistant', content: '对话还在。', kind: 'text' }],
    createOpen: true
  })
  check(
    '新建是浮层，当前对话还在',
    createHtml.includes('data-popover="lot"') &&
      createHtml.includes('data-create="lot"') &&
      createHtml.includes('名字') &&
      createHtml.includes('一段话') &&
      createHtml.includes('data-column="conversation"') &&
      createHtml.includes('对话还在。') &&
      !createHtml.includes('data-column="create"')
  )

  // 消息沉底与样式
  const liveHtml = renderShell({
    lots: twoLots,
    messages: [
      { role: 'user', content: '你好', kind: 'text' },
      { role: 'assistant', content: '在。', kind: 'text' }
    ],
    input: '继续'
  })
  const liveColumn = column(liveHtml)
  check('有消息后输入沉底', liveColumn.includes('data-composer="bottom"') && liveColumn.includes('发送'))
  check('用户淡底、助手无气泡', liveColumn.includes('user-text') && liveColumn.includes('assistant-text') && !liveColumn.includes('bubble'))

  // ---- activeTaskForLot：pending_check 不给停止控件 ----
  const tasksForLot = [
    viewTask({ id: 'a', title: '甲', status: 'running', conversation_id: 'lot-2' }),
    viewTask({ id: 'b', title: '乙', status: 'pending_check', conversation_id: 'lot-2' }),
    viewTask({ id: 'c', title: '丙', status: 'running', conversation_id: 'default' })
  ]
  const active = activeTaskForLot(tasksForLot, 'lot-2')
  check('执行归属按 conversation_id', active?.id === 'a' && activeTaskForLot(tasksForLot, 'default')?.id === 'c')
  check('终态任务不给停止', activeTaskForLot([viewTask({ id: 'b', title: '乙', status: 'pending_check', conversation_id: 'lot-2' })], 'lot-2') === null)

  // ---- 记忆容量与召回（长期记忆规格不变，归属按 Lot） ----
  let memory: BotMemory = emptyMemory()
  for (let i = 0; i < 13; i++) memory = withFact(memory, `事实${i}`, i, `2026-01-${String(i + 1).padStart(2, '0')}`)
  check('事实最多 12 条', memory.facts.length === 12 && !memory.facts.some((fact) => fact.text === '事实0'))
  check('一次最多 2 条事实', selectFacts(memory).length === 2 && selectFacts(memory)[0].text === '事实12')
  const nowTs = Date.parse('2026-11-07T00:00:00Z')
  const events: BotMemory = {
    facts: [{ id: 'f', kind: 'fact', text: '登录超时是偏好', importance: 3, created_at: '2026-01-01' }],
    events: [
      { id: 'old', kind: 'event', text: '登录超时出在网关', created_at: new Date(nowTs - 40 * 86_400_000).toISOString() },
      { id: 'new', kind: 'event', text: '登录超时出在网关', created_at: new Date(nowTs - 86_400_000).toISOString() }
    ]
  }
  const recalled = selectEvents(events, '请处理登录超时', nowTs)
  check('旧事件仍可召回且排在较新事件后面', recalled.map((event) => event.id).join() === 'new,old')
  check('证据太少不召回事件', selectEvents(events, '好', nowTs).length === 0)

  // ---- 备忘入口与浮层 ----
  check('看备忘', asksToSeeMemos('看看我的备忘') && memosWereRequested([{ role: 'user', content: '看看我的备忘' }]))
  check('记备忘不打开列表', !asksToSeeMemos('记一下买牛奶') && !asksToSeeMemos('帮我做'))
  const nearer = nearestUnfinished([
    { id: 'late', content: '后交报告', status: 'active', created_at: '2026-11-01T00:00:00.000Z', due_at: '2026-11-09T00:00:00.000Z' },
    { id: 'soon', content: '先交报告', status: 'active', created_at: '2026-11-02T00:00:00.000Z', due_at: '2026-11-08T00:00:00.000Z' }
  ])
  check('最近一条是更早到期的', nearer?.content === '先交报告')
  const hidden = renderShell({ memos: MIXED_MEMOS })
  check(
    '备忘默认关闭，名册显示未完成数',
    !hidden.includes('data-memo') && !hidden.includes('先到期') && hidden.includes('<span class="memo-count">3</span>')
  )
  const sheet = renderShell({ memoRequested: true, memos: MIXED_MEMOS })
  check('请求备忘时出浮层，不出 banner', sheet.includes('data-memo="sheet"') && !sheet.includes('data-memo="banner"'))
  const at = ['先到期', '后到期', '无到期', '已完成'].map((text) => sheet.indexOf(text))
  check(
    '浮层按排序列出且每条有勾选框',
    at.every((position, index) => position >= 0 && (index === 0 || at[index - 1] < position)) &&
      sheet.split('type="checkbox"').length - 1 === MIXED_MEMOS.length &&
      sheet.split('checked=""').length - 1 === 1 &&
      sheet.includes('memo-sheet-row done')
  )
  check(
    '浮层只是清单',
    !sheet.includes('新备忘内容') && !sheet.includes('datetime-local') && !sheet.includes('搜索') && !sheet.includes('编辑') && !sheet.includes('删除') && !sheet.includes('放进输入框')
  )
  const appSrc = readFileSync(join(root, 'src/renderer/src/App.tsx'), 'utf8')
  check(
    '设置字段没有说明段落和用法括号',
    !appSrc.includes('只留在这台电脑上') && !appSrc.includes('（OpenAI 兼容）</label>') && !appSrc.includes('（可选。留空则自动查找')
  )
  check('App 不再引用 MemoRail 或 TaskStrip', !appSrc.includes('MemoRail') && !appSrc.includes('TaskStrip'))

  // ---- CSS / 图标 / 工具 / 主进程门禁 ----
  const css = readFileSync(join(root, 'src/renderer/src/styles.css'), 'utf8')
  const cssLower = css.toLowerCase()
  check(
    '阅读列约 720、侧栏 212、不用品牌蓝、没有任务页样式',
    css.includes('max-width: 720px') &&
      css.includes('width: 212px') &&
      css.includes('border-radius: 8px') &&
      !cssLower.includes('2f7fe0') &&
      !cssLower.includes('1f5faf') &&
      !css.includes('#111110') &&
      !css.includes('task-strip') &&
      !css.includes('task-index')
  )
  check('壳是白底直边，用户消息仍有圆角', css.includes('background: #f3f3f3') && css.includes('background: #ffffff'))
  check('备忘浮层绝对定位，不改列宽', /\.memo-sheet \{[^}]*position: absolute/.test(css) && /\.stage \{[^}]*position: relative/.test(css))

  const primaryPng = readFileSync(join(root, 'src/main/assets/mark-primary.png'))
  const monoPng = readFileSync(join(root, 'src/main/assets/mark-mono.png'))
  const pngSize = (buf: Buffer): [number, number] => [buf.readUInt32BE(16), buf.readUInt32BE(20)]
  const [primaryW, primaryH] = pngSize(primaryPng)
  const [monoW, monoH] = pngSize(monoPng)
  check(
    '应用图标是 1024 双环 PNG',
    primaryPng[0] === 0x89 && primaryW === 1024 && primaryH === 1024 && monoPng[0] === 0x89 && monoW === 1024 && monoH === 1024
  )
  const writer = readFileSync(join(root, 'scripts/write-app-icon.ts'), 'utf8')
  const iconSrc = readFileSync(join(root, 'src/main/utils/icon.ts'), 'utf8')
  check('打包图标不再画方框', !writer.includes('markIconPng') && writer.includes('mark-primary.png') && !iconSrc.includes('MARK_COLOR'))

  const toolNames = TOOL_DEFS.map((tool) => tool.function.name)
  const toolDir = tempDir()
  const toolStore = new LotStore(toolDir)
  const createdMemo = executeTool('create_memo', JSON.stringify({ content: '仍在', due_at: new Date(Date.now() - 1000).toISOString() }), { store: toolStore })
  check(
    '只读工具和备忘仍可用',
    ['list_dir', 'read_file', 'create_memo', 'search_memos', 'list_memos', 'complete_memo'].every((name) => toolNames.includes(name)) &&
      createdMemo.ok &&
      toolStore.dueUnreminded().some((memo) => memo.content === '仍在')
  )
  rmSync(toolDir, { recursive: true, force: true })

  const mainSrc = readFileSync(join(root, 'src/main/index.ts'), 'utf8')
  const managerSrc = readFileSync(join(root, 'src/main/harness/manager.ts'), 'utf8')
  const agentSrc = readFileSync(join(root, 'src/main/agent/index.ts'), 'utf8')
  check('托盘和到期通知还在', mainSrc.includes('new Tray') && mainSrc.includes('备忘到期') && mainSrc.includes('new Notification'))
  check(
    '菜单栏使用模板图标',
    iconSrc.includes('setTemplateImage(true)') && mainSrc.includes('loadTrayTemplate') && mainSrc.includes('mark-mono.png') && mainSrc.includes('mark-primary.png')
  )
  check('执行会话走 executionPrompt', managerSrc.includes('executionPrompt('))
  check('追加正文走 appendPrompt，不直送原句', managerSrc.includes('appendPrompt('))
  check('主进程不再写任务卡片', !mainSrc.includes("kind: 'task-card'") && !agentSrc.includes("kind: 'task-card'") && !agentSrc.includes('task-card'))
  check('通知点开所属 Lot', mainSrc.includes('lot:'))

  // ---- 源头巡检 ----
  const offenders: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'out') continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx') || entry.name.endsWith('.css') || entry.name.endsWith('.json')) {
        const text = readFileSync(path, 'utf8')
        if (text.includes('dsh-fish-memory') || text.toLowerCase().includes('2f7fe0') || text.includes('#111110')) offenders.push(path)
      }
    }
  }
  walk(join(root, 'src'))
  check('不安装 dsh-fish-memory，界面不用品牌蓝和近黑壳底', offenders.length === 0, offenders.join(', '))
  check('任务条组件已删除', !exists(join(root, 'src/renderer/src/TaskStrip.tsx')))
  check('旧数据里的任务卡片不渲染', renderShell({ messages: [{ role: 'assistant', content: 't-1', kind: 'task-card', task_id: 't-1' }] }).indexOf('task-card') === -1)

  if (failed > 0) {
    console.log(`\n${failed} 项失败`)
    process.exitCode = 1
  } else {
    console.log('\nlot-shell 验证通过')
  }
}

function exists(path: string): boolean {
  try {
    readFileSync(path)
    return true
  } catch {
    return false
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
