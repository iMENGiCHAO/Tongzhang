import test from 'node:test'
import assert from 'node:assert/strict'
import { DashboardService } from './dashboard.service'

/**
 * A40:看板把全部应收/应付单据 findMany 进内存再逐笔过滤汇总 —— 单据量大时内存与延迟都不可控。
 * 修法:改由 SQL 侧聚合(余额 > 0.004 才计入,逾期按 dueDate 判定)。
 */

function makePrisma(aggRow: { ar: string; overdue: string; ap: string }) {
  const calls: { findMany: number; raw: string[] } = { findMany: 0, raw: [] }
  const prisma = {
    voucher: {
      findFirst: async () => null,
      count: async () => 0,
    },
    // 趋势查询改为 periodId 列表口径,需要 findMany
    period: { findFirst: async () => null, findMany: async () => [] },
    arapBill: {
      findMany: async () => {
        calls.findMany++
        return []
      },
    },
    expenseClaim: { count: async () => 0 },
    $queryRawUnsafe: async (sql: string, ..._p: unknown[]) => {
      calls.raw.push(sql)
      return [aggRow]
    },
  }
  return { prisma, calls }
}

const balanceStub = {
  computeBalances: async () => new Map(),
  subjectsOf: async () => [],
}

const reportsStub = {
  resolveSeq: async () => ({ seq: 2026 * 12 + 2, year: 2026, month: 2 }),
  buildReport: async () => ({ rows: [], balanceCheck: { balanced: true } }),
  // 看板改用最小利润路径(只算区间口径),不再是完整 buildReport
  incomeSnapshot: async () => ({ revenue: 0, cost: 0, expenses: 0, netProfit: 0 }),
}

test('A40:看板不再全量拉取应收应付单据(改 SQL 侧聚合)', async () => {
  const { prisma, calls } = makePrisma({ ar: '1000', overdue: '300', ap: '500' })
  const svc = new DashboardService(prisma as any, balanceStub as any, reportsStub as any)
  const out: any = await svc.summary(1)
  assert.equal(calls.findMany, 0, 'arapBill.findMany 不应再被调用')
  assert.ok(calls.raw.some((s) => s.includes('ArapBill')), '应走 SQL 聚合')
  assert.equal(out.receivable.outstanding, 1000)
  assert.equal(out.receivable.overdue, 300)
  assert.equal(out.payable.outstanding, 500)
})

test('A40:SQL 聚合按未核销余额大于 0.004 过滤,逾期按到期日判定', async () => {
  const { prisma, calls } = makePrisma({ ar: '0', overdue: '0', ap: '0' })
  const svc = new DashboardService(prisma as any, balanceStub as any, reportsStub as any)
  await svc.summary(1)
  const sql = calls.raw.find((s) => s.includes('ArapBill'))!
  assert.ok(sql.includes('writtenOff'), 'SQL 需按未核销余额计算')
  assert.ok(sql.includes('dueDate'), 'SQL 需按到期日判定逾期')
  assert.ok(/0\.004/.test(sql), 'SQL 需过滤已结清单据')
})
