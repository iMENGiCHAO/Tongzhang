import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BalanceService, periodSeq } from '../ledger/balance.service'
import { ReportService } from './report.service'

// 容量加固后:余额与发生额聚合都改为「一次扫描 + periodId 列表 + FILTER 条件聚合」。
// 年累计口径(从同年 1 月起算)仍是必须守住的业务规则,断言改为校验 SQL 参数:
//   $1 tenantId, $2 periodId 列表, $3 年累计起点 seq, $4 区间起点 seq。

const PERIODS = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, year: 2026, month: i + 1 }))

test('12 月余额计算的年累计起点仍为同年 1 月', async () => {
  const calls: unknown[][] = []
  const prisma = {
    $queryRawUnsafe: async (...args: unknown[]) => { calls.push(args); return [] },
    initialBalance: { groupBy: async () => [] },
    period: { findMany: async () => PERIODS },
  }
  const service = new BalanceService(prisma as any)
  await service.computeBalances(1, periodSeq(2026, 12), periodSeq(2026, 12))
  assert.equal(calls.length, 1, '余额聚合应为单次扫描')
  assert.equal(calls[0][3], periodSeq(2026, 1), '年累计查询应从 2026-01 开始')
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
    // activityBySubjectBoth 改为先取期间列表(periodId 列表口径),需要该查询
    period: { findMany: async () => PERIODS },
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
  assert.equal(calls.length, 1, '区间与年累计发生额应合并为单次扫描')
  // 改为 periodId 列表口径后:$2 = 年累计窗口期间, $3 = 区间期间
  const windowIds = calls[0][2] as number[]
  const rangeIds = calls[0][3] as number[]
  assert.equal(windowIds.length, 12, '年累计窗口应覆盖 2026-01 至 2026-12,实际 ' + JSON.stringify(windowIds))
  assert.ok(windowIds.includes(1), '年累计必须从 2026-01(期间 id 1)开始')
  assert.deepEqual(rangeIds, [12], '区间口径应只含 2026-12')
})