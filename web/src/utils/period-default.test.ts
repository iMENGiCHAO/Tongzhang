import test from 'node:test'
import assert from 'node:assert/strict'
import { pickDefaultClosingPeriod } from './period-default'

// 期间状态:0 未开始 / 1 进行中 / 2 已结账

test('A14:上期已结账时默认选首个进行中期间(2026-01 已结 → 选 2026-02)', () => {
  const list = [
    { id: 1, year: 2026, month: 1, status: 2 },
    { id: 2, year: 2026, month: 2, status: 1 },
    { id: 3, year: 2026, month: 3, status: 1 },
    { id: 4, year: 2026, month: 12, status: 1 },
  ]
  const def = pickDefaultClosingPeriod(list)
  assert.ok(def, '应选中一个期间')
  assert.equal(def!.id, 2)
  assert.equal(def!.year, 2026)
  assert.equal(def!.month, 2)
})

test('A14:全部进行中时选首个期间', () => {
  const list = [
    { id: 1, year: 2026, month: 1, status: 1 },
    { id: 2, year: 2026, month: 2, status: 1 },
  ]
  assert.equal(pickDefaultClosingPeriod(list)!.id, 1)
})

test('A14:全部已结账时兜底选最后一个期间(便于回看)', () => {
  const list = [
    { id: 1, year: 2026, month: 1, status: 2 },
    { id: 2, year: 2026, month: 2, status: 2 },
  ]
  assert.equal(pickDefaultClosingPeriod(list)!.id, 2)
})

test('A14:跳过起始月之前未开始(status=0)的前导期间', () => {
  const list = [
    { id: 1, year: 2025, month: 12, status: 0 },
    { id: 2, year: 2026, month: 1, status: 1 },
    { id: 3, year: 2026, month: 2, status: 1 },
  ]
  assert.equal(pickDefaultClosingPeriod(list)!.id, 2)
})

test('A14:空列表返回 null', () => {
  assert.equal(pickDefaultClosingPeriod([]), null)
  assert.equal(pickDefaultClosingPeriod(null), null)
})
