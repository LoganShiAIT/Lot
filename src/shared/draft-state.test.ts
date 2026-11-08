import assert from 'node:assert/strict'
import test from 'node:test'
import { DraftState } from './draft-state'

test('重复 begin 拒绝：pending 非空时 throw，不影响首个请求', () => {
  const d = new DraftState()
  d.setText('hello')
  const snap = d.begin()
  assert.throws(() => d.begin(), /pending/)
  assert.equal(d.success(snap.id), 'cleared')
  assert.equal(d.getText(), '')
})

test('成功路径：revision 未变时清空草稿', () => {
  const d = new DraftState()
  d.setText('hello')
  const snap = d.begin()
  assert.equal(snap.text, 'hello')
  assert.equal(d.success(snap.id), 'cleared')
  assert.equal(d.getText(), '')
  assert.ok(d.getRevision() > snap.revision)
  assert.equal(d.success(snap.id), 'ignored')
})

test('提交后继续编辑保留文字：revision 变化时 success 返回 kept', () => {
  const d = new DraftState()
  d.setText('hello')
  const snap = d.begin()
  d.setText('hello world')
  assert.equal(d.success(snap.id), 'kept')
  assert.equal(d.getText(), 'hello world')
})

test('过期执行忽略：旧 id 的回执返回 ignored', () => {
  const d = new DraftState()
  d.setText('a')
  const old = d.begin()
  d.failure(old.id)
  d.setText('b')
  const next = d.begin()
  assert.ok(next.id > old.id)
  assert.equal(d.success(old.id), 'ignored')
  assert.equal(d.getText(), 'b')
  assert.equal(d.success(next.id), 'cleared')
})

test('failure 保留文字', () => {
  const d = new DraftState()
  d.setText('keep me')
  const snap = d.begin()
  assert.equal(d.failure(snap.id), 'kept')
  assert.equal(d.getText(), 'keep me')
  assert.equal(d.getRevision(), snap.revision)
})

test('cancel 保留文字', () => {
  const d = new DraftState()
  d.setText('keep me')
  const snap = d.begin()
  assert.equal(d.cancel(snap.id), 'kept')
  assert.equal(d.getText(), 'keep me')
})

test('cancel 后迟到的 success 不清空草稿', () => {
  const d = new DraftState()
  d.setText('still here')
  const snap = d.begin()
  assert.equal(d.cancel(snap.id), 'kept')
  assert.equal(d.success(snap.id), 'ignored')
  assert.equal(d.getText(), 'still here')
  const snap2 = d.begin()
  assert.equal(snap2.id, snap.id + 1)
})

test('改走又改回同一段文字仍是新修订，旧成功不会清空', () => {
  const d = new DraftState()
  d.setText('hello')
  const snap = d.begin()
  d.setText('hello!')
  d.setText('hello')
  assert.equal(d.success(snap.id), 'kept')
  assert.equal(d.getText(), 'hello')
})
