import test from 'node:test'
import assert from 'node:assert/strict'
import { BalanceService } from './balance.service'

/**
 * A40:balance.service 曾经每次实时聚合四遍(累计/本年/区间/期初前累计),无任何快照,
 * 同一份数据被反复扫库;报告与看板都会拖慢。
 * 修法:①期初前累计改由「累计 - 区间」推导,SQL 由 4 次降为 3 次;
 *      ②加 30 秒预聚合快照缓存,凭证变更后按租户失效。
 *
 * 容量加固(50 万凭证 / 100 万分录):3 次独立聚合仍是 3 遍全表扫描,实测合计 4.5 秒。
 * 进一步合并为「一次扫描 + FILTER 条件聚合」,三个口径在同一遍扫描里算出。
 * 下列断言随之改为:一次聚合、三个口径由同一行结果拆分。
 */

// 单次条件聚合返回的行形状
function aggRow(sid: number, cd: string, cc: string, yd: string, yc: string, rd: string, rc: string) {
  return { sid, cd, cc, yd, yc, rd, rc }
}

function makePrisma(agg: any[][]) {
  const sqls: string[] = []
  let i = 0
  const prisma = {
    $queryRawUnsafe: async (sql: string, ..._params: unknown[]) => {
      sqls.push(sql)
      return agg[i++] ?? []
    },
    initialBalance: { groupBy: async () => [] },
    subject: { findMany: async () => [] },
    // 期间列表:余额聚合改为按 periodId 列表过滤,需要该查询
    period: {
      findMany: async () => [
        { id: 1, year: 2026, month: 1 },
        { id: 2, year: 2026, month: 2 },
      ],
    },
  }
  return { prisma, sqls }
}

test('容量:余额聚合合并为一次扫描(不再重复扫全表)', async () => {
  BalanceService.clearSnapshots()
  const { prisma, sqls } = makePrisma([[aggRow(1, '100', '0', '60', '0', '40', '0')]])
  const svc = new BalanceService(prisma as any)
  await svc.computeBalances(1, 2026 * 12 + 2, 2026 * 12 + 2)
  assert.equal(sqls.length, 1, `期望 1 次聚合 SQL(单遍扫描),实际 ${sqls.length}`)
  assert.ok(/FILTER \(WHERE/.test(sqls[0]), '单次聚合必须用 FILTER 条件聚合拆出三个口径')
})

test('A40:期初余额 = 累计发生 - 区间发生(与原口径等价)', async () => {
  BalanceService.clearSnapshots()
  const { prisma } = makePrisma([[aggRow(1, '100', '0', '60', '0', '40', '0')]])
  const svc = new BalanceService(prisma as any)
  const m = await svc.computeBalances(1, 2026 * 12 + 2, 2026 * 12 + 2)
  const b = m.get(1)!
  assert.equal(b.openDebit, 60, '期初借 = 累计100 - 区间40')
  assert.equal(b.debit, 40)
  assert.equal(b.closeDebit, 100)
})

test('A40:相同参数在 TTL 内命中预聚合快照,不再查库', async () => {
  BalanceService.clearSnapshots()
  const { prisma, sqls } = makePrisma([[aggRow(1, '100', '0', '60', '0', '40', '0')]])
  const svc = new BalanceService(prisma as any)
  const seq = 2026 * 12 + 2
  await svc.computeBalances(1, seq, seq)
  const first = sqls.length
  await svc.computeBalances(1, seq, seq)
  assert.equal(sqls.length, first, '第二次应命中快照,SQL 次数不变')
})

test('A40:快照按租户与期间隔离,不串数据', async () => {
  BalanceService.clearSnapshots()
  const { prisma, sqls } = makePrisma([
    [aggRow(1, '100', '0', '60', '0', '40', '0')],
    [aggRow(1, '7', '0', '7', '0', '7', '0')],
  ])
  const svc = new BalanceService(prisma as any)
  const seq = 2026 * 12 + 2
  await svc.computeBalances(1, seq, seq)
  await svc.computeBalances(2, seq, seq)
  assert.equal(sqls.length, 2, '不同租户必须各自查库')
})

test('A40:invalidate 后快照失效,重新查库', async () => {
  BalanceService.clearSnapshots()
  const { prisma, sqls } = makePrisma([
    [aggRow(1, '100', '0', '60', '0', '40', '0')],
    [aggRow(1, '100', '0', '60', '0', '40', '0')],
  ])
  const svc = new BalanceService(prisma as any)
  const seq = 2026 * 12 + 2
  await svc.computeBalances(1, seq, seq)
  BalanceService.invalidate(1)
  await svc.computeBalances(1, seq, seq)
  assert.equal(sqls.length, 2, '失效后必须重新聚合')
})
test('仅累计模式必须拒绝 startSeq ≠ endSeq(防止 debit/credit 静默变 0)', async () => {
  BalanceService.clearSnapshots()
  const { prisma } = makePrisma([[aggRow(1, '100', '0', '60', '0', '40', '0')]])
  const svc = new BalanceService(prisma as any)
  await assert.rejects(
    () => svc.computeBalances(1, 2026 * 12 + 12, 2026 * 12 + 1, undefined, { cumulativeOnly: true }),
    /cumulativeOnly/,
    '区间起点不等于截止期间时不能走仅累计模式',
  )
})

test('仅累计模式的期末余额与完整模式一致', async () => {
  BalanceService.clearSnapshots()
  // 完整模式:累计 100/0,区间 40/0 → 期初 60,期末 100
  const full = makePrisma([[aggRow(1, '100', '0', '60', '0', '40', '0')]])
  const a = await new BalanceService(full.prisma as any).computeBalances(1, 2026 * 12 + 12)
  BalanceService.clearSnapshots()
  // 仅累计模式:累计 100/0,无区间 → 期末净额应同为 100
  const only = makePrisma([[aggRow(1, '100', '0', '0', '0', '0', '0')]])
  const b = await new BalanceService(only.prisma as any).computeBalances(1, 2026 * 12 + 12, undefined, undefined, {
    cumulativeOnly: true,
  })
  const fa = a.get(1)!
  const fb = b.get(1)!
  assert.equal(fa.closeDebit - fa.closeCredit, fb.closeDebit - fb.closeCredit, '期末净额必须一致')
})