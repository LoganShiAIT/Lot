import assert from 'node:assert/strict'
import test from 'node:test'
import { baseRevisionAfterSave, SubmitDraft } from './submit-draft'

test('备忘记下：在途时拒绝第二次提交，成功只清掉没改过的正文和日期', () => {
  const draft = new SubmitDraft()
  const keys: string[] = []
  draft.setFields('买菜', '2026-11-08T10:00')
  draft.setMemoId('memo-1')
  const first = draft.begin(() => {
    const key = `key-${keys.length + 1}`
    keys.push(key)
    return key
  })
  assert.equal(first.text, '买菜')
  assert.equal(first.due, '2026-11-08T10:00')
  assert.equal(first.clientKey, 'key-1')
  assert.equal(first.memoId, 'memo-1')
  assert.throws(() => draft.begin(() => 'key-should-not-issue'), /pending/)
  assert.equal(keys.length, 1)
  assert.equal(draft.success(first.id), 'cleared')
  assert.equal(draft.getText(), '')
  assert.equal(draft.getDue(), '')
  assert.equal(draft.getMemoId(), null)
  assert.equal(draft.isPending(), false)
})

test('在途中改正文和到期时间后，旧成功留着新内容，下一把钥匙是新的', () => {
  const draft = new SubmitDraft()
  let n = 0
  const issue = (): string => `k${++n}`
  draft.setFields('买菜', '2026-11-08T10:00')
  const sent = draft.begin(issue)
  draft.setFields('买菜和水果', '2026-11-09T12:30')
  assert.equal(draft.success(sent.id), 'kept')
  assert.equal(draft.getText(), '买菜和水果')
  assert.equal(draft.getDue(), '2026-11-09T12:30')
  const next = draft.begin(issue)
  assert.equal(next.clientKey, 'k2')
  assert.notEqual(next.clientKey, sent.clientKey)
  draft.cancel(next.id)
})

test('只改到期时间也不会被旧成功擦掉', () => {
  const draft = new SubmitDraft()
  draft.setFields('买菜', '2026-11-08T10:00')
  const sent = draft.begin(() => 'due-key')
  draft.setFields('买菜', '2026-11-10T09:00')
  assert.equal(draft.success(sent.id), 'kept')
  assert.equal(draft.getText(), '买菜')
  assert.equal(draft.getDue(), '2026-11-10T09:00')
})

test('失败保留文字和同一把钥匙，并且不会自己再开始一次提交', () => {
  const draft = new SubmitDraft()
  let issued = 0
  draft.setFields('还在', '2026-11-08T10:00')
  draft.setMemoId('memo-9')
  const sent = draft.begin(() => {
    issued += 1
    return 'same-key'
  })
  assert.equal(draft.failure(sent.id), 'kept')
  assert.equal(draft.getText(), '还在')
  assert.equal(draft.getDue(), '2026-11-08T10:00')
  assert.equal(draft.getMemoId(), 'memo-9')
  assert.equal(draft.isPending(), false)
  assert.equal(issued, 1)
  const retry = draft.begin(() => {
    issued += 1
    return 'other-key'
  })
  assert.equal(retry.clientKey, 'same-key')
  assert.equal(issued, 1)
})

test('失败前已经改过的文字，下一把钥匙不再沿用', () => {
  const draft = new SubmitDraft()
  draft.setFields('原文', '')
  const sent = draft.begin(() => 'old')
  draft.setFields('改过', '')
  assert.equal(draft.failure(sent.id), 'kept')
  const next = draft.begin(() => 'new')
  assert.equal(next.text, '改过')
  assert.equal(next.clientKey, 'new')
})

test('取消后迟到的成功不清空，也不覆盖后一次请求', () => {
  const draft = new SubmitDraft()
  draft.setFields('第一句', '')
  draft.setMemoId('memo-a')
  const old = draft.begin(() => 'a')
  assert.equal(draft.cancel(old.id), 'kept')
  draft.setFields('第二句', '')
  draft.setMemoId('memo-b')
  const next = draft.begin(() => 'b')
  assert.equal(draft.success(old.id), 'ignored')
  assert.equal(draft.getText(), '第二句')
  assert.equal(draft.getMemoId(), 'memo-b')
  assert.equal(draft.isPending(), true)
  assert.equal(draft.success(next.id), 'cleared')
  assert.equal(draft.getText(), '')
})

test('在途时换了备忘关联，旧成功不会把新关联清掉', () => {
  const draft = new SubmitDraft()
  draft.setFields('带去对话', '')
  draft.setMemoId('memo-old')
  const sent = draft.begin(() => 'chat-key')
  draft.setFields('带去对话，再补一句', '')
  draft.setMemoId('memo-new')
  assert.equal(draft.success(sent.id), 'kept')
  assert.equal(draft.getText(), '带去对话，再补一句')
  assert.equal(draft.getMemoId(), 'memo-new')
  const next = draft.begin(() => 'chat-key-2')
  assert.equal(next.memoId, 'memo-new')
  assert.equal(next.clientKey, 'chat-key-2')
})

test('编辑保存成功后版本号只在草稿还留着时前进，旧回执不改它', () => {
  assert.equal(baseRevisionAfterSave('kept', 4, 5), 5)
  assert.equal(baseRevisionAfterSave('ignored', 4, 9), 4)
  assert.equal(baseRevisionAfterSave('cleared', 4, 5), 4)
  assert.equal(baseRevisionAfterSave('kept', 4, undefined), 4)
})
