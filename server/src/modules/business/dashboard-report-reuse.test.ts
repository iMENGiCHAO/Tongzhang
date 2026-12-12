import test from 'node:test'
import assert from 'node:assert/strict'
import { DashboardService } from './dashboard.service'

/**
 * 看板取利润数字的方式(红测先行)。
 *
 * 看板只需要「本期收入/成本/费用/净利」四个数字,却调用了完整 buildReport('IS'),
 * 后者会连带:跑年累计发生额聚合(区间完全包含于年累计)、算全部 13 行公式。
 * 实测 50 万凭证下看板 2.8 秒,其中大部分是这次多余的利润表构建。
 *
 * 规则:看板不得调用 buildReport;应复用区间发生额与公式求值的最小路径。
 */

function makeEnv() {
  let buildReportCalls = 0
  const prisma: any = {
    voucher: { findFirst: async () => null },
    period: { findFirst: async () => ({ id: 12, year: 2026, month: 12 }), findMany: async () => [{ id: 12, year: 2026, month: 12 }] },
    $queryRawUnsafe: async () => [],
  }
  const balance: any = {
    computeBalances: async () => new Map(),
    subjectsOf: async () => [],
    invalidate: () => undefined,
  }
  const reports: any = {
    resolveSeq: async () => ({ seq: 2026 * 12 + 12, year: 2026, month: 12, periodId: 12 }),
    buildReport: async () => {
      buildReportCalls += 1
      return { rows: [], balanceCheck: null }
    },
    // 新增的最小路径:只算区间发生额
    incomeSnapshot: async () => ({ revenue: 0, cost: 0, expenses: 0, netProfit: 0 }),
  }
  const svc = new DashboardService(prisma, balance, reports)
  return { svc, get buildReportCalls() { return buildReportCalls } }
}

test('看板不得调用完整 buildReport(避免多余的年累计聚合)', async () => {
  const env = makeEnv()
  try {
    await env.svc.summary(1)
  } catch {
    // summary 内部其它依赖可能缺失,只关心是否调用了 buildReport
  }
  assert.equal(env.buildReportCalls, 0, '看板不应调用完整报表构建,实际调用 ' + env.buildReportCalls + ' 次')
})