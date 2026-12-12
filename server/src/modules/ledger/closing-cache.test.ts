import test from 'node:test'
import assert from 'node:assert/strict'
import { ClosingService } from './closing.service'
import { DashboardService } from '../business/dashboard.service'

/**
 * 结账/反结账必须让看板缓存失效(红测先行)。
 *
 * 问题:close/unclose 只调用了 BalanceService.invalidate,
 * 但看板另有一层 30 秒内存缓存(DashboardService.cache)。
 * 结账会物化快照、反结账会清快照,数字随之变化 ——
 * 若看板缓存不失效,用户在结账后 30 秒内会看到**已过期的报表数字**。
 */

function makeEnv(opts: { closed?: boolean } = {}) {
  const invalidated: number[] = []
  const period = { id: 12, tenantId: 1, year: 2026, month: 12, status: 2, closedBy: null, closedAt: null }
  const prisma: any = {
    period: {
      // 每次返回副本,避免用例之间互相污染(close 会改 status)
      findFirst: async () => ({ ...period }),
      findUnique: async () => ({ ...period, _count: { vouchers: 0 } }),
      findUniqueOrThrow: async () => period,
      findMany: async () => [period],
      update: async ({ data }: any) => Object.assign(period, data),
    },
    tenant: { findUniqueOrThrow: async () => ({ id: 1, startYear: 2026, startMonth: 1 }) },
    voucher: { count: async () => 0 },
    $queryRawUnsafe: async () => [],
    $transaction: async (fn: any) => fn(prisma),
  }
  const balance: any = { computeBalances: async () => new Map(), invalidate: () => undefined }
  const store: any = { materialize: async () => 0, invalidateFrom: async () => 1 }
  const svc = new ClosingService(prisma as any, balance, {} as any, store)
  return { svc, invalidated }
}

test('结账后看板缓存必须失效(否则 30 秒内显示旧数字)', async () => {
  // 先往看板缓存里塞一条「未结账」时期的旧数据
  DashboardService.invalidate(1)
  const stubReports: any = {
    resolveSeq: async () => ({ seq: 2026 * 12 + 12, year: 2026, month: 12, periodId: 12 }),
    incomeSnapshot: async () => ({ revenue: 1, cost: 0, expenses: 0, netProfit: 1 }),
    buildReport: async () => ({ rows: [], balanceCheck: null }),
  }
  const stubPrisma: any = {
    voucher: { findFirst: async () => null, count: async () => 0 },
    period: { findMany: async () => [], findFirst: async () => null },
    arapBill: { findMany: async () => [] },
    expenseClaim: { count: async () => 0 },
    $queryRawUnsafe: async () => [],
  }
  const dash = new DashboardService(stubPrisma, { computeBalances: async () => new Map(), subjectsOf: async () => [] } as any, stubReports)
  const first: any = await dash.summaryCached(1)
  assert.equal(first._cached, false, '首次应真实计算')
  const second: any = await dash.summaryCached(1)
  assert.equal(second._cached, true, '30 秒内应命中缓存')

  // 现在结账,数字会变 —— 缓存必须失效
  const { svc } = makeEnv()
  ;(svc as any).checklist = async () => ({ items: [] })
  ;(svc as any).ensureNextPeriod = async () => ({ id: 13 })
  await svc.close(1, 1, 12)

  const afterClose: any = await dash.summaryCached(1)
  assert.equal(afterClose._cached, false, '结账后必须重新计算(缓存失效),否则展示的是过期数字')
})


test('反结账后看板缓存同样必须失效', async () => {
  DashboardService.invalidate(1)
  const stubReports: any = {
    resolveSeq: async () => ({ seq: 2026 * 12 + 12, year: 2026, month: 12, periodId: 12 }),
    incomeSnapshot: async () => ({ revenue: 1, cost: 0, expenses: 0, netProfit: 1 }),
    buildReport: async () => ({ rows: [], balanceCheck: null }),
  }
  const stubPrisma: any = {
    voucher: { findFirst: async () => null, count: async () => 0 },
    period: { findMany: async () => [], findFirst: async () => null },
    arapBill: { findMany: async () => [] },
    expenseClaim: { count: async () => 0 },
    $queryRawUnsafe: async () => [],
  }
  const dash = new DashboardService(stubPrisma, { computeBalances: async () => new Map(), subjectsOf: async () => [] } as any, stubReports)
  const first: any = await dash.summaryCached(1)
  assert.equal(first._cached, false)
  assert.equal(((await dash.summaryCached(1)) as any)._cached, true, '应命中缓存')

  // 反结账:期间必须处于已结账状态
  const { svc } = makeEnv()
  await svc.unclose(1, 12)

  const after: any = await dash.summaryCached(1)
  assert.equal(after._cached, false, '反结账后必须重新计算')
})