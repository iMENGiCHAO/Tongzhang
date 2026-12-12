import test from 'node:test'
import assert from 'node:assert/strict'
import { compareReports } from './report-comparison'

const cur = (rows: [string, number][]) => ({
  rows: rows.map(([rowKey, periodValue]) => ({ rowKey, rowName: rowKey, indent: 0, bold: false, periodValue, ytdValue: periodValue })),
  balanceCheck: null,
})

test('按 rowKey 对齐计算差异额与差异率', () => {
  const out = compareReports(cur([['revenue', 1200], ['expense', 400]]), cur([['revenue', 1000], ['expense', 500]]))
  const revenue = out.rows.find((r) => r.rowKey === 'revenue')!
  const expense = out.rows.find((r) => r.rowKey === 'expense')!
  assert.equal(revenue.diff, 200)
  assert.equal(revenue.rate, 0.2)
  assert.equal(expense.diff, -100)
  assert.equal(expense.rate, -0.2)
})

test('对比期缺失行不伪造为0,差额率为null', () => {
  const out = compareReports(cur([['new_row', 800]]), cur([['old_row', 500]]))
  const added = out.rows.find((r) => r.rowKey === 'new_row')!
  const removed = out.rows.find((r) => r.rowKey === 'old_row')!
  assert.equal(added.previous, null)
  assert.equal(added.rate, null)
  assert.equal(removed.current, null)
  assert.equal(removed.diff, null)
})

test('对比期为0时差异率为null,不除零也不显示0%', () => {
  const out = compareReports(cur([['profit', 300]]), cur([['profit', 0]]))
  const profit = out.rows.find((r) => r.rowKey === 'profit')!
  assert.equal(profit.diff, 300)
  assert.equal(profit.rate, null)
  assert.equal(out.summary.zeroBase, 1)
})

test('负数对比期按绝对值计算差异率', () => {
  const out = compareReports(cur([['loss', -100]]), cur([['loss', -200]]))
  const loss = out.rows.find((r) => r.rowKey === 'loss')!
  assert.equal(loss.diff, 100)
  assert.equal(loss.rate, 0.5)
})

test('极端值与NaN/Infinity输入不产生Infinity%/NaN%差异率', () => {
  const out = compareReports(
    cur([['huge', 1e308], ['nan', Number.NaN], ['inf', Number.POSITIVE_INFINITY], ['tinyBase', 1]]),
    cur([['huge', -1e308], ['nan', 1], ['inf', 1], ['tinyBase', 1e-308]])
  )
  for (const row of out.rows) {
    assert.ok(row.rate === null || Number.isFinite(row.rate), `${row.rowKey} 的差异率必须有限或null:${row.rate}`)
    assert.ok(row.diff === null || Number.isFinite(row.diff), `${row.rowKey} 的差异额必须有限或null:${row.diff}`)
  }
})

test('原报表数据与平衡校验不被改写', () => {
  const current = cur([['revenue', 1200]])
  const check = { balanced: true, asset: 1200, liabilityEquity: 1200 }
  current.balanceCheck = check
  const out = compareReports(current, cur([['revenue', 1000]]))
  assert.equal(current.rows[0].periodValue, 1200)
  assert.equal(out.balanceCheck, check)
})
