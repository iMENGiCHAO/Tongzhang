import test from 'node:test'
import assert from 'node:assert/strict'
import { periodKeyFor, previousPeriodKey, isBusinessDayOverdue } from './rule-periods'

test('自然月按 IANA 时区计算,2026-02 短月正确', () => {
  const d = new Date('2026-02-15T12:00:00.000Z')
  assert.equal(periodKeyFor(d, 'Asia/Shanghai', 'month'), '2026-02')
})

test('UTC 与上海日界:上海 3/1 00:30 对应 UTC 2/28', () => {
  const d = new Date('2026-02-28T16:30:00.000Z')
  assert.equal(periodKeyFor(d, 'Asia/Shanghai', 'day'), '2026-03-01')
  assert.equal(periodKeyFor(d, 'UTC', 'day'), '2026-02-28')
})

test('上一期间跨年正确', () => {
  assert.equal(previousPeriodKey('2026-01'), '2025-12')
  assert.equal(previousPeriodKey('2026-03-01'), '2026-02-28')
})

test('previousPeriodKey 必须校验月域,2026-13 不得变成 2026-12', () => {
  assert.throws(() => previousPeriodKey('2026-13'), /非法期间/)
  assert.throws(() => previousPeriodKey('2026-00'), /非法期间/)
})

test('非法时区立即抛错,不静默降级', () => {
  assert.throws(() => periodKeyFor(new Date(), 'Not/AZone', 'day'), /时区/)
})

test('审批超时按自然小时,不用工作日规则', () => {
  const now = new Date('2026-02-28T12:00:00.000Z')
  const due = new Date('2026-02-27T10:00:00.000Z')
  assert.equal(isBusinessDayOverdue(due, now, 24), true)
  assert.equal(isBusinessDayOverdue(due, now, 48), false)
})
