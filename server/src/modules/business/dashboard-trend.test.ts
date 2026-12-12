import test from 'node:test'
import assert from 'node:assert/strict'
import { fillTrendMonths } from './dashboard-trend'

/**
 * 趋势序列回归:SQL 只返回「有凭证的月份」,缺月不补零会让折线跳着连,
 * 标题写「近 12 个月」却只有 2 个点,读图会误判为暴涨。
 */

test('缺月必须补零,输出连续 12 个月', () => {
  const rows = [
    { month: '2026-01', revenue: 100, expense: 60, profit: 40 },
    { month: '2026-02', revenue: 150, expense: 10, profit: 140 },
  ]
  const out = fillTrendMonths(rows, 2025, 3, 12)
  assert.equal(out.length, 12, '必须输出 12 个点')
  assert.equal(out[0].month, '2025-03')
  assert.equal(out[11].month, '2026-02')
  assert.equal(out[0].revenue, 0, '无凭证月份收入应为 0')
  assert.equal(out[10].month, '2026-01')
  assert.equal(out[10].revenue, 100)
})

test('跨年边界不重复不丢失', () => {
  const out = fillTrendMonths([{ month: '2026-01', revenue: 5, expense: 1, profit: 4 }], 2025, 12, 3)
  assert.deepEqual(out.map((r) => r.month), ['2025-12', '2026-01', '2026-02'])
  assert.equal(out[1].revenue, 5)
  assert.equal(out[0].revenue, 0)
})
