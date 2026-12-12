import test from 'node:test'
import assert from 'node:assert/strict'
import { buildComparisonReport, parseCompareMode } from './report-comparison-service'

test('对比模式解析:只接受 yoy/mom,非法值返回null', () => {
  assert.equal(parseCompareMode('yoy'), 'yoy')
  assert.equal(parseCompareMode('mom'), 'mom')
  assert.equal(parseCompareMode('drop'), null)
  assert.equal(parseCompareMode(undefined), null)
})

test('组装对比结果:期间序号与行对齐正确', async () => {
  const calls: any[] = []
  const reports: any = {
    buildReport: async (_tid: number, _code: string, seq: number) => {
      calls.push(seq)
      return { rows: [{ rowKey: 'revenue', rowName: '收入', indent: 0, bold: false, periodValue: seq === 2026 * 12 + 6 ? 1200 : 1000, ytdValue: 0 }], balanceCheck: null }
    },
  }
  const out = await buildComparisonReport(reports, 1, 'IS', 2026 * 12 + 6, 'yoy')
  assert.deepEqual(calls, [2026 * 12 + 6, 2025 * 12 + 6])
  assert.equal(out.comparison!.rows[0].diff, 200)
})

test('fromMonth 年累计与对比口径冲突时不返回对比', async () => {
  const reports: any = {
    buildReport: async () => ({ rows: [{ rowKey: 'x', rowName: 'x', indent: 0, bold: false, periodValue: 9, ytdValue: 0 }], balanceCheck: null }),
  }
  const out = await buildComparisonReport(reports, 1, 'IS', 202606, 'yoy', true)
  assert.equal(out.comparison, null)
})

test('对比期间无数据时返回空对比,不伪造', async () => {
  const reports: any = {
    buildReport: async (_tid: number, _code: string, seq: number) => ({ rows: seq === 100 ? [{ rowKey: 'x', rowName: 'x', indent: 0, bold: false, periodValue: 9, ytdValue: 0 }] : [], balanceCheck: null }),
  }
  const out = await buildComparisonReport(reports, 1, 'IS', 100, 'yoy')
  assert.equal(out.comparison, null)
})
