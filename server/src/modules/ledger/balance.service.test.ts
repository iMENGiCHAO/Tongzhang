import test from 'node:test'
import assert from 'node:assert/strict'
import { BalanceService } from './balance.service'

/**
 * A40:balance.service 每次实时聚合四遍(累计/本年/区间/期初前累计),无任何快照,
 * 同一份数据被反复扫库;报告与看板都会拖慢。
 * 修法:①期初前累计改由「累计 - 区间」推导,SQL 由 4 次降为 3 次;
 *      ②加 30 秒预聚合快照缓存,凭证变更后按租户失效。
 */

function makePrisma(agg: { sid: number; d: string; c: string }[][]) {
  const sqls: string[] = []
  let i = 0
  const prisma = {
    $queryRawUnsafe: async (sql: string, ..._params: unknown[]) => {
      sqls.push(sql)
      return agg[i++] ?? []
    },
    initialBalance: { groupBy: async () => [] },
    subject: { findMany: async () => [] },
  }
  return { prisma, sqls }
}

test('A40:余额聚合 SQL 由 4 次降为 3 次(期初前累计由累计-区间推导)', async () => {
  BalanceService.clearSnapshots()
  const { prisma, sqls } = makePrisma([
    [{ sid: 1, d: '100', c: '0' }], // 累计
    [{ sid: 1, d: '60', c: '0' }],  // 本年
    [{ sid: 1, d: '40', c: '0' }],  // 区间
  ])
  const svc = new BalanceService(prisma as any)
  await svc.computeBalances(1, 2026 * 12 + 2, 2026 * 12 + 2)
  assert.equal(sqls.length, 3, `期望 3 次聚合 SQL,实际 ${sqls.length}`)
})

test('A40:期初余额 = 累计发生 - 区间发生(与原口径等价)', async () => {
  BalanceService.clearSnapshots()
  const { prisma } = makePrisma([
    [{ sid: 1, d: '100', c: '0' }], // 累计(截至 endSeq)
    [{ sid: 1, d: '60', c: '0' }],  // 本年
    [{ sid: 1, d: '40', c: '0' }],  // 区间 [sSeq, endSeq]
  ])
  const svc = new BalanceService(prisma as any)
  const m = await svc.computeBalances(1, 2026 * 12 + 2, 2026 * 12 + 2)
  const b = m.get(1)!
  assert.equal(b.openDebit, 60, '期初借 = 累计100 - 区间40')
  assert.equal(b.debit, 40)
  assert.equal(b.closeDebit, 100)
})

test('A40:相同参数在 TTL 内命中预聚合快照,不再查库', async () => {
  BalanceService.clearSnapshots()
  const { prisma, sqls } = makePrisma([
    [{ sid: 1, d: '100', c: '0' }],
    [{ sid: 1, d: '60', c: '0' }],
    [{ sid: 1, d: '40', c: '0' }],
  ])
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
    [{ sid: 1, d: '100', c: '0' }],
    [{ sid: 1, d: '60', c: '0' }],
    [{ sid: 1, d: '40', c: '0' }],
    [{ sid: 1, d: '7', c: '0' }],
    [{ sid: 1, d: '7', c: '0' }],
    [{ sid: 1, d: '7', c: '0' }],
  ])
  const svc = new BalanceService(prisma as any)
  const seq = 2026 * 12 + 2
  await svc.computeBalances(1, seq, seq)
  await svc.computeBalances(2, seq, seq)
  assert.equal(sqls.length, 6, '不同租户必须各自查库')
})

test('A40:invalidate 后快照失效,重新查库', async () => {
  BalanceService.clearSnapshots()
  const { prisma, sqls } = makePrisma([
    [{ sid: 1, d: '100', c: '0' }],
    [{ sid: 1, d: '60', c: '0' }],
    [{ sid: 1, d: '40', c: '0' }],
    [{ sid: 1, d: '100', c: '0' }],
    [{ sid: 1, d: '60', c: '0' }],
    [{ sid: 1, d: '40', c: '0' }],
  ])
  const svc = new BalanceService(prisma as any)
  const seq = 2026 * 12 + 2
  await svc.computeBalances(1, seq, seq)
  BalanceService.invalidate(1)
  await svc.computeBalances(1, seq, seq)
  assert.equal(sqls.length, 6, '失效后必须重新聚合')
})
