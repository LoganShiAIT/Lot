// project-workspace 1.1 / 2.1：项目目录解析与 workspace 目录的单测。
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ensureWorkspace, resolveProjectDir } from './paths'

function tempProject(): string {
  return mkdtempSync(join(tmpdir(), 'lot-project-'))
}

test('1.1 点名的路径存在：目录就是项目，文件取父目录，不存在则失败', () => {
  const project = tempProject()
  const asDir = resolveProjectDir({ named: project, savedHarness: tempProject() })
  assert.deepEqual(asDir, { ok: true, dir: project })

  const file = join(project, 'notes.txt')
  writeFileSync(file, 'x')
  const asFile = resolveProjectDir({ named: file })
  assert.deepEqual(asFile, { ok: true, dir: project })

  const missing = resolveProjectDir({ named: join(project, 'nope') })
  assert.equal(missing.ok, false)
  assert.ok(missing.ok === false && missing.reason.includes('没找到项目目录'))
})

test('1.1 `~` 先展开：~ 是主目录，~ 下的缺失路径按展开后的路径报错', () => {
  assert.deepEqual(resolveProjectDir({ named: '~' }), { ok: true, dir: homedir() })
  const missing = resolveProjectDir({ named: '~/lot-definitely-not-here-x' })
  assert.equal(missing.ok, false)
  assert.ok(missing.ok === false && missing.reason.includes(join(homedir(), 'lot-definitely-not-here-x')))
})

test('1.1 没有点名路径时：先 harness.cwd，再 codex.cwd；相对路径或文件不算，都没有则失败', () => {
  const harnessDir = tempProject()
  const codexDir = tempProject()

  assert.deepEqual(resolveProjectDir({ named: null, savedHarness: harnessDir, savedCodex: codexDir }), {
    ok: true,
    dir: harnessDir
  })
  // harness 缺失、是相对路径或指向文件时都退到 codex
  assert.deepEqual(resolveProjectDir({ named: null, savedHarness: join(harnessDir, 'nope'), savedCodex: codexDir }), {
    ok: true,
    dir: codexDir
  })
  assert.deepEqual(resolveProjectDir({ named: null, savedHarness: 'relative/dir', savedCodex: codexDir }), {
    ok: true,
    dir: codexDir
  })
  const fileAsSaved = join(harnessDir, 'a-file')
  writeFileSync(fileAsSaved, 'x')
  assert.deepEqual(resolveProjectDir({ named: null, savedHarness: fileAsSaved, savedCodex: codexDir }), {
    ok: true,
    dir: codexDir
  })

  const none = resolveProjectDir({ named: null })
  assert.equal(none.ok, false)
  assert.ok(none.ok === false && none.reason.includes('需要项目目录'))
  // 相对的点名路径也不算，退到已保存目录；不会用进程当前目录
  assert.deepEqual(resolveProjectDir({ named: 'relative/dir', savedCodex: codexDir }), { ok: true, dir: codexDir })
  assert.equal(resolveProjectDir({ named: 'relative/dir' }).ok, false)
})

test('2.1 workspace：没有就建，已有目录保留内容，且不留标记文件', () => {
  const project = tempProject()
  const first = ensureWorkspace(project)
  assert.equal(first.ok, true)
  assert.ok(first.ok && statSync(first.workspace).isDirectory())
  // 项目下只有 workspace 这一项：没有标记文件、没有别的东西
  assert.deepEqual(readdirSync(project), ['workspace'])

  const kept = join(project, 'workspace', 'draft.md')
  writeFileSync(kept, '已有内容')
  const second = ensureWorkspace(project)
  assert.deepEqual(second, { ok: true, workspace: join(project, 'workspace') })
  assert.equal(statSync(kept).size > 0, true)
  assert.deepEqual(readdirSync(project), ['workspace'])
})

test('2.1 workspace 本身是文件或建不出来：返回原因，不动磁盘上的其他东西', () => {
  const project = tempProject()
  const blocked = join(project, 'workspace')
  writeFileSync(blocked, '不是目录')
  const asFile = ensureWorkspace(project)
  assert.equal(asFile.ok, false)
  assert.ok(asFile.ok === false && asFile.reason.includes('不是目录'))

  // 项目目录没了：创建失败也要给出原因，而不是替用户把项目建出来
  const gone = join(project, 'gone-child')
  const missingProject = ensureWorkspace(gone)
  assert.equal(missingProject.ok, false)
  assert.ok(missingProject.ok === false && missingProject.reason.includes('创建'))
  assert.equal(statSync(gone, { throwIfNoEntry: false }), undefined)

  rmSync(project, { recursive: true, force: true })
})
