import assert from 'node:assert/strict'
import { test } from 'node:test'
import { looksLikeDelegate } from './intent'

test('只有明确执行且没有讨论约束时才算委派', () => {
  assert.equal(looksLikeDelegate('帮我做：把 README 改短'), true)
  assert.equal(looksLikeDelegate('先讨论，帮我做这个方案'), false)
  assert.equal(looksLikeDelegate('只读看一下目录'), false)
  assert.equal(looksLikeDelegate('今天记一下买牛奶'), false)
})
