import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { Agent, type Delegate } from '../src/main/agent'
import { decideDispatch, explicitResidentName, parseJudgment, type DispatchJudgment } from '../src/main/agent/dispatch'
import { composeResidentInstruction, emptyMemory, selectEvents, selectFacts, withFact, type BotMemory } from '../src/main/agent/memory'
import { LotStore, type Task } from '../src/main/store/store'
import { TOOL_DEFS, executeTool } from '../src/main/tools'
import { MARK_COLOR, markAlpha, trayIconPng } from '../src/main/utils/icon'
import Shell, { type ShellProps } from '../src/renderer/src/Shell'
import { asksToSeeMemos, memoSheetOrder, memosWereRequested, nearestUnfinished, rosterEntries, type MemoView, type TaskView } from '../src/renderer/src/shellState'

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

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'lot-shell-'))
}

async function chatCase(text: string, judgment: DispatchJudgment | null | 'throw', withModel = true) {
  const dir = tempDir()
  const store = new LotStore(dir)
  if (withModel) store.saveSettings({ model: { baseUrl: 'http://127.0.0.1:9', model: 'lot-test', apiKey: 'k' } })
  const calls: { instruction: string; residentBotId?: string }[] = []
  let conversed = false
  let judged = 0
  const delegate: Delegate = (instruction, cwd, meta) => {
    calls.push({ instruction, residentBotId: meta?.residentBotId })
    return store.createTask({
      conversation_id: 'default',
      kind: 'harness',
      title: meta?.title ?? instruction.slice(0, 60),
      instruction,
      cwd,
      resident_bot_id: meta?.residentBotId
    })
  }
  const agent = new Agent(store, {
    judge: async () => {
      judged += 1
      if (judgment === 'throw') throw new Error('judgment down')
      return judgment
    },
    converse: async () => {
      conversed = true
    }
  })
  await agent.chat(text, () => {}, delegate)
  return { dir, store, calls, conversed, judged }
}

function viewTask(partial: Partial<TaskView> & Pick<TaskView, 'id' | 'title' | 'status'>): TaskView {
  return {
    instruction: partial.instruction ?? partial.title,
    cwd: '/tmp/lot',
    updated_at: partial.updated_at ?? '2026-11-07T00:00:00.000Z',
    ...partial
  }
}

function renderShell(overrides: Partial<ShellProps> = {}): string {
  const props: ShellProps = {
    messages: [],
    tasks: [],
    residents: [],
    memos: [],
    memoRequested: false,
    modelName: 'deepseek-chat',
    input: '',
    streaming: false,
    toolLine: '',
    surface: { kind: 'conversation' },
    onInput: () => {},
    onSend: () => {},
    onOpenPrimary: () => {},
    onOpenTasks: () => {},
    onOpenSettings: () => {},
    onOpenTask: () => {},
    onOpenResident: () => {},
    onToggleMemo: () => {},
    onCloseMemo: () => {},
    onCompleteMemo: () => {},
    onReopenMemo: () => {},
    onAppend: async () => ({ ok: true }),
    onStop: async () => ({ ok: true }),
    onReply: async () => ({ ok: true }),
    ...overrides
  }
  return renderToStaticMarkup(<Shell {...props} />)
}

function column(html: string): string {
  return html.slice(html.indexOf('data-column'))
}

async function main(): Promise<void> {
  check('新建名字', explicitResidentName('新建一个叫档案的 Bot') === '档案')
  check('新建默认名', explicitResidentName('新建一个 Bot') === 'Bot')
  check('创建常驻并起名', explicitResidentName('创建一个常驻 Bot，名字是校对') === '校对')
  check('普通话不新建', explicitResidentName('帮我做一件事') === null)
  check('拒绝不要 Bot', explicitResidentName('不要新建 Bot') === null)

  const complex: DispatchJudgment = {
    explicitCollaboration: true,
    canFinishAlone: false,
    jobs: [
      { title: '前端', instruction: '拆出界面' },
      { title: '数据', instruction: '拆出存储' }
    ]
  }
  check('不协作', decideDispatch('今天天气怎么样', { explicitCollaboration: false, canFinishAlone: true }, []).kind === 'primary')
  check('只说帮我做', decideDispatch('帮我做：整理下载文件夹', { explicitCollaboration: false, canFinishAlone: false }, []).kind === 'primary')
  check(
    '帮我做即使被判成协作也不派',
    decideDispatch('帮我做：整理下载文件夹', { ...complex, jobs: [{ title: '整理', instruction: '整理下载文件夹' }] }, []).kind === 'primary'
  )
  check(
    '协作但简单',
    decideDispatch('请两个 Bot 一起看这个句子通不通', { explicitCollaboration: true, canFinishAlone: true }, []).kind === 'primary'
  )
  const dispatched = decideDispatch('请两个 Bot 一起把编译系统拆开', complex, [])
  check('协作且复杂', dispatched.kind === 'dispatch' && dispatched.kind === 'dispatch' && dispatched.jobs.length === 2 && !dispatched.jobs[0].residentBotId)
  check('判断缺失', decideDispatch('请两个 Bot 一起把编译系统拆开', null, []).kind === 'primary')
  check(
    '判断含糊',
    decideDispatch('请两个 Bot 一起把编译系统拆开', { ...complex, unclear: true }, []).kind === 'primary'
  )
  check('判断解析失败', parseJudgment('不是 json') === null)
  check('判断缺字段', parseJudgment('{"explicitCollaboration":true}') === null)
  const parsed = parseJudgment('说明\n{"explicitCollaboration":false,"canFinishAlone":true}')
  check('判断可解析', parsed?.explicitCollaboration === false && parsed.canFinishAlone === true)

  const residents = [{ id: 'bot-1', name: '校对' }]
  check(
    '点名但简单',
    decideDispatch('交给校对改一个逗号', { explicitCollaboration: true, canFinishAlone: true }, residents).kind === 'primary'
  )
  const handed = decideDispatch('交给校对把语法高亮拆成独立模块', { explicitCollaboration: false, canFinishAlone: false, jobs: [{ title: '拆模块', instruction: '把语法高亮拆成独立模块' }] }, residents)
  check(
    '点名且复杂',
    handed.kind === 'dispatch' && handed.jobs.length === 1 && handed.jobs[0].residentBotId === 'bot-1'
  )
  const created = decideDispatch('新建一个叫档案的 Bot', complex, [])
  check('明确新建不派发', created.kind === 'create-resident' && created.kind === 'create-resident' && created.name === '档案')

  const ordinary = await chatCase('今天天气怎么样', { explicitCollaboration: false, canFinishAlone: true })
  check('主对话收下普通消息', ordinary.store.listMessages().some((message) => message.role === 'user' && message.content === '今天天气怎么样'))
  check('普通消息不建会话', ordinary.calls.length === 0 && ordinary.conversed)
  rmSync(ordinary.dir, { recursive: true, force: true })

  const help = await chatCase('帮我做：整理下载文件夹', { explicitCollaboration: true, canFinishAlone: false, jobs: [{ title: '整理', instruction: '整理下载文件夹' }] })
  check('帮我做不建 harness', help.calls.length === 0 && help.conversed && help.store.listTasks().length === 0)
  rmSync(help.dir, { recursive: true, force: true })

  const simple = await chatCase('请两个 Bot 一起看这个句子通不通', { explicitCollaboration: true, canFinishAlone: true })
  check('协作简单不建会话', simple.calls.length === 0 && simple.conversed)
  rmSync(simple.dir, { recursive: true, force: true })

  const multi = await chatCase('请两个 Bot 一起把编译系统拆开', complex)
  check('复杂协作建多个临时任务', multi.calls.length === 2 && !multi.conversed && multi.calls.every((call) => !call.residentBotId))
  check('临时任务留在任务表', multi.store.listTasks().length === 2)
  rmSync(multi.dir, { recursive: true, force: true })

  const down = await chatCase('请两个 Bot 一起把编译系统拆开', 'throw')
  check('判断失败不建会话', down.calls.length === 0 && down.conversed && down.judged === 1)
  rmSync(down.dir, { recursive: true, force: true })

  const make = await chatCase('新建一个叫档案的 Bot', complex)
  check('新建不调用判断也不派发', make.judged === 0 && make.calls.length === 0 && make.conversed)
  check('新建留在名册并有记忆记录', make.store.listResidents().length === 1 && make.store.listResidents()[0].name === '档案' && make.store.listResidents()[0].memory.facts.length === 0)
  rmSync(make.dir, { recursive: true, force: true })

  const offline = await chatCase('新建一个 Bot', null, false)
  const offlineText = offline.store.listMessages().filter((message) => message.role === 'assistant').map((message) => message.content).join('\n')
  check('没模型也能新建且不派发', offline.store.listResidents()[0]?.name === 'Bot' && offline.calls.length === 0 && offlineText.includes('设置'))
  rmSync(offline.dir, { recursive: true, force: true })

  const handDir = tempDir()
  const handStore = new LotStore(handDir)
  handStore.saveSettings({ model: { baseUrl: 'http://127.0.0.1:9', model: 'lot-test', apiKey: 'k' } })
  const proofreader = handStore.createResident('校对')
  handStore.addResidentFact(proofreader.id, '校对只改标点', 5)
  handStore.addResidentEvent(proofreader.id, '登录超时出在网关重试')
  const archivist = handStore.createResident('档案')
  handStore.addResidentFact(archivist.id, '档案喜欢表格', 4)
  const handCalls: { instruction: string; residentBotId?: string }[] = []
  let handTalked = false
  const handAgent = new Agent(handStore, {
    judge: async () => ({ explicitCollaboration: false, canFinishAlone: false, jobs: [{ title: '拆模块', instruction: '把语法高亮拆成独立模块' }] }),
    converse: async () => {
      handTalked = true
    }
  })
  await handAgent.chat('交给校对把语法高亮拆成独立模块', () => {}, (instruction, cwd, meta) => {
    handCalls.push({ instruction, residentBotId: meta?.residentBotId })
    return handStore.createTask({
      conversation_id: 'default',
      kind: 'harness',
      title: meta?.title ?? instruction.slice(0, 60),
      instruction,
      cwd,
      resident_bot_id: meta?.residentBotId
    })
  })
  const handTask = handStore.listTasks()[0]
  const handPrompt = handTask ? handStore.executionPrompt(handTask) : ''
  check('复杂点名交给该 Bot', handCalls.length === 1 && handCalls[0].residentBotId === proofreader.id && !handTalked)
  check('叫醒时注入该 Bot 记忆', handPrompt.includes('校对只改标点') && !handCalls[0]?.instruction.includes('校对只改标点'))
  check('不注入别的 Bot 记忆', !handPrompt.includes('档案喜欢表格'))
  const reopened = new LotStore(handDir)
  check('常驻记忆分开保存', reopened.getResident(proofreader.id)?.memory.facts.some((fact) => fact.text === '校对只改标点') === true)
  rmSync(handDir, { recursive: true, force: true })

  const easyDir = tempDir()
  const easyStore = new LotStore(easyDir)
  easyStore.saveSettings({ model: { baseUrl: 'http://127.0.0.1:9', model: 'lot-test', apiKey: 'k' } })
  easyStore.createResident('校对')
  let easyCalls = 0
  let easyTalked = false
  const easyAgent = new Agent(easyStore, {
    judge: async () => ({ explicitCollaboration: true, canFinishAlone: true }),
    converse: async () => {
      easyTalked = true
    }
  })
  await easyAgent.chat('交给校对改一个逗号', () => {}, () => {
    easyCalls += 1
    throw new Error('不应派发')
  })
  check('简单点名不叫醒', easyCalls === 0 && easyTalked && easyStore.listTasks().length === 0)
  rmSync(easyDir, { recursive: true, force: true })

  let memory: BotMemory = emptyMemory()
  for (let i = 0; i < 13; i++) memory = withFact(memory, `事实${i}`, i, `2026-01-${String(i + 1).padStart(2, '0')}`)
  check('事实最多 12 条', memory.facts.length === 12 && !memory.facts.some((fact) => fact.text === '事实0'))
  check('一次最多 2 条事实', selectFacts(memory).length === 2 && selectFacts(memory)[0].text === '事实12')
  const now = Date.parse('2026-11-07T00:00:00Z')
  const events: BotMemory = {
    facts: [{ id: 'f', kind: 'fact', text: '登录超时是偏好', importance: 3, created_at: '2026-01-01' }],
    events: [
      { id: 'old', kind: 'event', text: '登录超时出在网关', created_at: new Date(now - 40 * 86_400_000).toISOString() },
      { id: 'new', kind: 'event', text: '登录超时出在网关', created_at: new Date(now - 86_400_000).toISOString() }
    ]
  }
  const recalled = selectEvents(events, '请处理登录超时', now)
  check('旧事件仍可召回且排在较新事件后面', recalled.map((event) => event.id).join() === 'new,old')
  check('证据太少不召回事件', selectEvents(events, '好', now).length === 0)
  const thin = composeResidentInstruction('好', events, now)
  check('事实不占事件名额', thin.includes('登录超时是偏好') && thin.includes('事实：') && !thin.includes('事件：'))
  const long = selectEvents(
    { facts: [], events: [{ id: 'e', kind: 'event', text: '登录超时'.repeat(500), created_at: new Date(now).toISOString() }] },
    '登录超时问题',
    now
  )
  check('事件正文不超过 800 字', long.length === 1 && long[0].text.length <= 800)

  const memoDir = tempDir()
  const memoStore = new LotStore(memoDir)
  writeFileSync(join(memoDir, 'lot-data.json'), JSON.stringify({ memos: memoStore.listMemos(), tasks: [], messages: [] }))
  const legacy = new LotStore(memoDir)
  check('旧数据没有常驻 Bot', legacy.listResidents().length === 0)
  const kept = memoStore.createTask({ conversation_id: 'default', kind: 'harness', title: '完成的', instruction: '完成的', cwd: '/tmp', status: 'completed' })
  const running = memoStore.createTask({ conversation_id: 'default', kind: 'harness', title: '排队甲', instruction: '排队甲', cwd: '/tmp', status: 'running' })
  const residentRunning = memoStore.createTask({
    conversation_id: 'default',
    kind: 'harness',
    title: '常驻在做',
    instruction: '常驻在做',
    cwd: '/tmp',
    status: 'running',
    resident_bot_id: 'resident'
  })
  for (const status of ['queued', 'needs_input', 'pending_check', 'failed', 'stopped'] as const) {
    memoStore.createTask({ conversation_id: 'default', kind: 'harness', title: status, instruction: status, cwd: '/tmp', status })
  }
  const rows = rosterEntries(
    memoStore.listTasks().map((task) => ({ ...task, title: task.title })),
    [{ id: 'resident', name: '校对' }]
  )
  check(
    '临时 Bot 终态离册且记录还在',
    rows.map((row) => row.name).join(',') === '排队甲,queued,needs_input,pending_check,校对' &&
      memoStore.listTasks().some((task) => task.id === kept.id) &&
      !rows.some((row) => row.taskId === kept.id) &&
      !rows.some((row) => row.taskId === residentRunning.id) &&
      rows.some((row) => row.taskId === running.id)
  )
  const tempTask = memoStore.listTasks().find((task) => task.id === running.id) as Task
  check('临时执行不附记忆', memoStore.executionPrompt(tempTask) === tempTask.instruction)
  rmSync(memoDir, { recursive: true, force: true })

  check('看备忘', asksToSeeMemos('看看我的备忘') && memosWereRequested([{ role: 'user', content: '看看我的备忘' }]))
  check('记备忘不打开列表', !asksToSeeMemos('记一下买牛奶') && !asksToSeeMemos('帮我做'))
  const nearer = nearestUnfinished([
    { id: 'late', content: '后交报告', status: 'active', created_at: '2026-11-01T00:00:00.000Z', due_at: '2026-11-09T00:00:00.000Z' },
    { id: 'soon', content: '先交报告', status: 'active', created_at: '2026-11-02T00:00:00.000Z', due_at: '2026-11-08T00:00:00.000Z' }
  ])
  check('最近一条是更早到期的', nearer?.content === '先交报告')
  const sheetOrder = memoSheetOrder(MIXED_MEMOS)
  check('浮层排序：有到期的未完成在前，已完成垫底', sheetOrder.map((memo) => memo.content).join(',') === '先到期,后到期,无到期,已完成')

  const emptyHtml = renderShell()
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
  check('主标志是外框', emptyHtml.split('data-mark="framed"').length - 1 === 1 && !emptyHtml.includes('data-mark="inner"'))

  const liveHtml = renderShell({
    messages: [
      { role: 'user', content: '你好', kind: 'text' },
      { role: 'assistant', content: '在。', kind: 'text' }
    ],
    input: '继续'
  })
  const liveColumn = column(liveHtml)
  check('有消息后输入沉底', liveColumn.includes('data-composer="bottom"') && liveColumn.includes('发送'))
  check('用户淡底、助手无气泡', liveColumn.includes('user-text') && liveColumn.includes('assistant-text') && !liveColumn.includes('bubble'))

  const rosterHtml = renderShell({
    tasks: [viewTask({ id: 't1', title: '排队甲', status: 'running' })],
    residents: [{ id: 'r1', name: '校对' }]
  })
  const lotAt = rosterHtml.indexOf('>Lot<')
  const tempAt = rosterHtml.indexOf('data-bot-kind="temporary"')
  const residentAt = rosterHtml.indexOf('data-bot-kind="resident"')
  const settingsAt = rosterHtml.lastIndexOf('>设置<')
  check('名册顺序是主 Lot、临时、常驻、设置', lotAt >= 0 && lotAt < tempAt && tempAt < residentAt && residentAt < settingsAt)
  check('派出的只用内块', rosterHtml.split('data-mark="inner"').length - 1 === 2)
  const runningHtml = renderShell({
    tasks: [viewTask({ id: 't1', title: '排队甲', status: 'running' })],
    messages: [{ role: 'user', content: '你好', kind: 'text' }]
  })
  check('进行中任务只在名册，列顶没有任务条', runningHtml.includes('data-bot-kind="temporary"') && !runningHtml.includes('task-strip'))

  const shared = [
    viewTask({ id: 'a', title: '甲任务', status: 'running', instruction: '甲的正文', updated_at: '2026-11-07T02:00:00.000Z' }),
    viewTask({ id: 'b', title: '乙任务', status: 'completed', instruction: '乙的正文', updated_at: '2026-11-07T01:00:00.000Z' })
  ]
  const indexHtml = column(renderShell({ surface: { kind: 'tasks' }, tasks: shared }))
  const openedHtml = column(renderShell({ surface: { kind: 'task', taskId: 'a' }, tasks: shared }))
  check('任务索引用同一张表', indexHtml.includes('甲任务') && indexHtml.includes('乙任务'))
  check('空任务表不印说明', !column(renderShell({ surface: { kind: 'tasks' } })).includes('还没有任务。'))
  const appSrc = readFileSync(join(root, 'src/renderer/src/App.tsx'), 'utf8')
  check(
    '设置字段没有说明段落和用法括号',
    !appSrc.includes('只留在这台电脑上') && !appSrc.includes('（OpenAI 兼容）</label>') && !appSrc.includes('（可选。留空则自动查找')
  )
  check('打开任务仍可追加和停止', openedHtml.includes('甲的正文') && openedHtml.includes('追加') && openedHtml.includes('停止') && openedHtml.includes('data-composer="bottom"'))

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
  check('App 不再引用 MemoRail 或 TaskStrip', !appSrc.includes('MemoRail') && !appSrc.includes('TaskStrip'))

  const css = readFileSync(join(root, 'src/renderer/src/styles.css'), 'utf8')
  check('阅读列约 720、侧栏 212、不用品牌蓝', css.includes('max-width: 720px') && css.includes('width: 212px') && !css.toLowerCase().includes('2f7fe0'))
  check('壳是白底直边，用户消息仍有圆角', !css.includes('#111110') && css.includes('background: #f3f3f3') && css.includes('border-radius: 8px'))
  check('备忘浮层绝对定位，不改列宽', /\.memo-sheet \{[^}]*position: absolute/.test(css) && /\.stage \{[^}]*position: relative/.test(css))

  const size = 64
  const alpha = markAlpha(size)
  const pixel = (x: number, y: number): number => alpha[y * size + x]
  const maxIn = (y0: number, y1: number, x0: number, x1: number): number => {
    let peak = 0
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) peak = Math.max(peak, pixel(x, y))
    return peak
  }
  let clear = 0
  let solid = 0
  for (const value of alpha) {
    if (value < 16) clear += 1
    if (value > 200) solid += 1
  }
  check(
    '应用标志是外框加内块',
    pixel(0, 0) < 16 && pixel(32, 32) < 80 && maxIn(4, 12, 24, 40) > 200 && maxIn(40, 56, 24, 40) > 200 && clear > size && solid > size
  )
  check('标志不是蓝色方块', MARK_COLOR[0] > 200 && MARK_COLOR[1] > 200 && MARK_COLOR[2] > 200 && trayIconPng()[0] === 0x89)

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
  check('托盘和到期通知还在', mainSrc.includes('new Tray') && mainSrc.includes('备忘到期') && mainSrc.includes('new Notification'))
  check('执行会话走 executionPrompt', managerSrc.includes('executionPrompt('))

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

  if (failed > 0) {
    console.log(`\n${failed} 项失败`)
    process.exitCode = 1
  } else {
    console.log('\nlot-shell 验证通过')
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
