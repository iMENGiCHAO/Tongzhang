import test from 'node:test'
import assert from 'node:assert/strict'
import { BalanceService } from './balance.service'

/**
 * 报表读取的快照基数路径(红测先行)。
 *
 * 规则:有快照时,只聚合「快照之后的期间」,再把快照里的累计借贷加回去;
 * 结果必须与「完全实时聚合」逐科目一致。
 * 没有可用快照时必须退回全量实时聚合,不能算错或报错。
 */

const PERIODS = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, year: 2026, month: i + 1 }))

function makeEnv(opts: { snapshotPeriodId?: number | null; snapshotRows?: any[]; windowRows?: any[] }) {
  const queried: { sql: string; params: any[] }[] = []
  const prisma: any = {
    period: { findMany: async () => PERIODS },
    initialBalance: { groupBy: async () => [] },
    subject: { findMany: async () => [] },
    $queryRawUnsafe: async (sql: string, ...params: any[]) => {
      queried.push({ sql, params })
      // 快照表的读取走 Prisma 模型;分录聚合走 raw SQL
      return opts.windowRows ?? []
    },
  }
  const store: any = {
    latestAtOrBefore: async () => opts.snapshotPeriodId ?? null,
    loadPeriod: async () => opts.snapshotRows ?? [],
  }
  return { svc: new BalanceService(prisma, store), queried }
}

test('有快照时:只聚合快照之后的期间,不碰快照覆盖的历史', async () => {
  BalanceService.clearSnapshots()
  // 期间 1-6 已物化(累计 借 600 / 贷 0);当前 endSeq=12,应只聚合期间 7-12
  const { svc, queried } = makeEnv({
    snapshotPeriodId: 6,
    snapshotRows: [{ subjectId: 1, debit: '600', credit: '0' }],
    windowRows: [{ sid: 1, cd: '600', cc: '0' }],
  })
  const bal = await svc.computeBalances(1, 2026 * 12 + 12)
  assert.equal(queried.length, 1, '有快照时应只有一次窗口聚合')
  const passedIds = queried[0].params[1] as number[]
  assert.ok(!passedIds.includes(1), '不能把快照已覆盖的期间 1 再聚合一遍')
  assert.ok(passedIds.includes(7) && passedIds.includes(12), '必须聚合快照之后的期间 7-12')
  const b = bal.get(1)!
  assert.equal(b.closeDebit - b.closeCredit, 1200, '期末 = 快照 600 + 窗口 600')
})

test('无快照时必须退回全量实时聚合,结果不受影响', async () => {
  BalanceService.clearSnapshots()
  const { svc, queried } = makeEnv({
    snapshotPeriodId: null,
    windowRows: [{ sid: 1, cd: '1200', cc: '0' }],
  })
  const bal = await svc.computeBalances(1, 2026 * 12 + 12)
  assert.equal(queried.length, 1)
  const passedIds = queried[0].params[1] as number[]
  assert.equal(passedIds.length, 12, '无快照时应聚合全部 12 个期间')
  const b = bal.get(1)!
  assert.equal(b.closeDebit - b.closeCredit, 1200)
})

test('快照恰好覆盖到 endSeq 时:无需任何窗口聚合', async () => {
  BalanceService.clearSnapshots()
  const { svc, queried } = makeEnv({
    snapshotPeriodId: 12,
    snapshotRows: [{ subjectId: 1, debit: '1200', credit: '0' }],
  })
  const bal = await svc.computeBalances(1, 2026 * 12 + 12)
  assert.equal(queried.length, 0, '快照已覆盖到 endSeq,不应再查分录表')
  const b = bal.get(1)!
  assert.equal(b.closeDebit - b.closeCredit, 1200)
})
test('跨年:快照在上一年时,窗口只含本年期间', async () => {
  BalanceService.clearSnapshots()
  // 期间表跨两年:id 1-12 = 2026,13-24 = 2027
  const crossPeriods = [
    ...Array.from({ length: 12 }, (_, i) => ({ id: i + 1, year: 2026, month: i + 1 })),
    ...Array.from({ length: 12 }, (_, i) => ({ id: i + 13, year: 2027, month: i + 1 })),
  ]
  const queried: { params: any[] }[] = []
  const prisma: any = {
    period: { findMany: async () => crossPeriods },
    initialBalance: { groupBy: async () => [] },
    subject: { findMany: async () => [] },
    $queryRawUnsafe: async (_sql: string, ...params: any[]) => {
      queried.push({ params })
      return []
    },
  }
  const store: any = {
    // 快照在 2026-12(id=12)
    latestAtOrBefore: async () => 12,
    loadPeriod: async () => [{ subjectId: 1, debit: '1200', credit: '0' }],
  }
  const svc = new BalanceService(prisma, store)
  // endSeq = 2027-03
  await svc.computeBalances(1, 2027 * 12 + 3)
  const windowIds = queried[0].params[1] as number[]
  assert.ok(!windowIds.includes(12), '快照期 2026-12 不应再被聚合')
  assert.ok(windowIds.includes(13) && windowIds.includes(15), '窗口应含 2027-01 到 2027-03')
  assert.equal(windowIds.length, 3, '窗口应恰好 3 个期间,实际 ' + JSON.stringify(windowIds))
})

test('快照在 endSeq 之后时不采用它(只认 <=endSeq)', async () => {
  BalanceService.clearSnapshots()
  const queried: { params: any[] }[] = []
  const prisma: any = {
    period: { findMany: async () => PERIODS },
    initialBalance: { groupBy: async () => [] },
    subject: { findMany: async () => [] },
    $queryRawUnsafe: async (_sql: string, ...params: any[]) => {
      queried.push({ params })
      return []
    },
  }
  // store 只在候选集合里找,候选是 <=endSeq;这里模拟它正确返回 null
  const store: any = {
    latestAtOrBefore: async (_t: number, ids: number[]) => (ids.includes(12) ? null : 6),
    loadPeriod: async () => [{ subjectId: 1, debit: '600', credit: '0' }],
  }
  const svc = new BalanceService(prisma, store)
  await svc.computeBalances(1, 2026 * 12 + 12)
  // endSeq=12 时候选含 12,store 返回 null → 应全量聚合 12 个期间
  assert.equal((queried[0].params[1] as number[]).length, 12, '应退回全量聚合')
})