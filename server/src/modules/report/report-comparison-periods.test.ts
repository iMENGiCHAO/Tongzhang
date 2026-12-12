import test from 'node:test'
import assert from 'node:assert/strict'
import { comparisonSeq } from './report-comparison-periods'

test('环比=上一自然月,跨年正确', () => {
  assert.equal(comparisonSeq(2026 * 12 + 1, 'mom'), 2025 * 12 + 12)
  assert.equal(comparisonSeq(2026 * 12 + 6, 'mom'), 2026 * 12 + 5)
})

test('同比=去年同月', () => {
  assert.equal(comparisonSeq(2026 * 12 + 6, 'yoy'), 2025 * 12 + 6)
})

test('无对比或不合法模式返回null,不猜测期间', () => {
  assert.equal(comparisonSeq(2026 * 12 + 6, undefined), null)
  assert.equal(comparisonSeq(2026 * 12 + 6, 'bad'), null)
})

test('最早期间无对比对象时返回null,由控制器返回空对比', () => {
  assert.equal(comparisonSeq(1, 'yoy'), null)
  assert.equal(comparisonSeq(1, 'mom'), null)
})
