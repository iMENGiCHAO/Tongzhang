import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BalanceService, periodSeq } from '../ledger/balance.service'
import { ReportService } from './report.service'

test('12 月余额计算的年累计起点仍为同年 1 月', async () => {
  const calls: unknown[][] = []
  const prisma = {
    $queryRawUnsafe: async (...args: unknown[]) => { calls.push(args); return [] },
    initialBalance: { groupBy: async () => [] },
  }
  const service = new BalanceService(prisma as any)
  await service.computeBalances(1, periodSeq(2026, 12), periodSeq(2026, 12))
  assert.ok(
    calls.some((args) => args[2] === periodSeq(2026, 1)),
    '年累计查询应从 2026-01 开始'
  )
})

test('12 月利润表的年累计起点仍为同年 1 月', async () => {
  const calls: unknown[][] = []
  const prisma = {
    reportFormula: {
      findMany: async () => [{
        rowKey: 'revenue',
        rowName: '一、营业收入',
        indent: 0,
        bold: true,
        sort: 10,
        expr: { t: 'act', s: ['5001'], side: 'C' },
      }],
    },
    $queryRawUnsafe: async (...args: unknown[]) => { calls.push(args); return [] },
  }
  const balance = {
    subjectsOf: async () => [{
      id: 1, code: '5001', name: '主营业务收入', parentId: null, category: 5,
      direction: 'C', isLeaf: true, status: 1, assist: {},
    }],
    computeBalances: async () => new Map(),
  }
  const service = new ReportService(prisma as any, balance as any)
  await service.buildReport(1, 'IS', periodSeq(2026, 12), periodSeq(2026, 12))
  assert.ok(
    calls.some((args) => args[2] === periodSeq(2026, 1)),
    '利润表年累计查询应从 2026-01 开始'
  )
})
