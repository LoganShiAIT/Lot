// project-workspace 2.2：workspace 建不出来时不动宿主会话；追加前先补建。
// 宿主命令指向不存在的路径，保证单测里永远不会真的启动 dsh。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { HarnessManager } from './manager'
import { LotStore } from '../store/store'

const NO_HOST = '/definitely/not/here/dsh-test'

function tempProject(): string {
  return mkdtempSync(join(tmpdir(), 'lot-mgr-project-'))
}

function storeFor(project: string): LotStore {
  const store = new LotStore(mkdtempSync(join(tmpdir(), 'lot-mgr-')))
  store.saveSettings({
    model: { baseUrl: 'http://127.0.0.1:9/v1', model: 'lot-test', apiKey: 'sk-test-not-used' },
    harness: { command: NO_HOST, cwd: project }
  })
  return store
}

function workspaceStat(project: string) {
  return statSync(join(project, 'workspace'), { throwIfNoEntry: false })
}

test('2.2 workspace 是文件时 startTask 在宿主会话之前失败：任务失败、没有会话 id、对话写明原因', async () => {
  const project = tempProject()
  writeFileSync(join(project, 'workspace'), '不是目录')
  const store = storeFor(project)
  const manager = new HarnessManager(store)
  const task = store.createTask({
    conversation_id: 'default',
    kind: 'harness',
    title: '做一件事',
    instruction: '做一件事',
    cwd: project
  })
  await assert.rejects(manager.startTask(task), /workspace/)
  const after = store.getTask(task.id)
  assert.equal(after?.status, 'failed')
  assert.equal(after?.session_id, undefined)
  assert.ok(store.listMessages('default').some((m) => m.role === 'assistant' && m.content.includes('workspace')))
})

test('2.2 追加前 workspace 丢了会先补建；补建失败则这次不送出，原会话仍在', async () => {
  const project = tempProject()
  const store = storeFor(project)
  const manager = new HarnessManager(store)
  const task = store.createTask({
    conversation_id: 'default',
    kind: 'harness',
    title: '做一件事',
    instruction: '做一件事',
    cwd: project,
    status: 'running',
    session_id: 'session-keep'
  })

  // 补建成功：workspace 建回来了；这次追加因为宿主起不来而失败，但会话与状态不变
  await assert.rejects(manager.append(task.id, '继续把测试跑了'), /dsh/)
  assert.equal(workspaceStat(project)?.isDirectory(), true)
  assert.equal(store.getTask(task.id)?.session_id, 'session-keep')
  assert.equal(store.getTask(task.id)?.status, 'running')

  // 补建失败：workspace 成了文件，这次原文不送出，原会话保留，对话写明原因
  rmSync(join(project, 'workspace'), { recursive: true, force: true })
  writeFileSync(join(project, 'workspace'), '不是目录')
  await assert.rejects(manager.append(task.id, '再来一句'), /workspace/)
  assert.equal(store.getTask(task.id)?.session_id, 'session-keep')
  assert.equal(store.getTask(task.id)?.status, 'running')
  assert.ok(store.listMessages('default').some((m) => m.content.includes('workspace')))

  rmSync(project, { recursive: true, force: true })
})
