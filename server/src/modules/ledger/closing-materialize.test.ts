import test from 'node:test'
import assert from 'node:assert/strict'
import { ClosingService } from './closing.service'

/**
 * 结账/反结账与期间余额快照的联动(红测先行)。
 *
 * 规则:
 *  - close() 必须在同一流程里物化「截至该期间的累计借贷」;
 *  - unclose() 必须让该期间及其后所有期间的快照失效;
 *  - 物化失败不能让「期间已置为已结账、快照却没写」的中间态留下。
 */

function makeEnv(opts: { aggs?: any[]; closed?: boolean; withFuturePeriods?: boolean } = {}) {
  const calls: { materialized: any[]; invalidated: any[] } = { materialized: [], invalidated: [] }
  const period = { id: 12, tenantId: 1, year: 2026, month: 12, status: opts.closed ? 2 : 1 }
  const allPeriods = opts.withFuturePeriods
    ? [period, { id: 13, tenantId: 1, year: 2027, month: 1, status: 1 }]
    : [period]
  const prisma: any = {
    period: {
      findFirst: async () => period,
      // unclose 会查下一期间是否已有凭证(_count.vouchers);这里无凭证
      findUnique: async () => ({ ...period, status: 2, _count: { vouchers: 0 } }),
      findUniqueOrThrow: async () => period,
      update: async ({ data }: any) => { period.status = data.status; return { ...period } },
      create: async () => period,
      findMany: async () => allPeriods,
    },
    tenant: { findUniqueOrThrow: async () => ({ id: 1, startYear: 2026, startMonth: 1 }) },
    voucher: { count: async () => 0, findMany: async () => [] },
    $queryRawUnsafe: async () => opts.aggs ?? [{ sid: 1, d: '100', c: '0' }],
    $transaction: async (fn: any) => fn(prisma),
  }
  const balance: any = {
    computeBalances: async () => new Map(),
    invalidate: () => undefined,
  }
  const store: any = {
    materialize: async (tenantId: number, periodId: number, aggs: any[]) => {
      calls.materialized.push({ tenantId, periodId, aggs })
      return aggs.length
    },
    invalidateFrom: async (tenantId: number, periodIds: number[]) => {
      calls.invalidated.push({ tenantId, periodIds })
      return periodIds.length
    },
  }
  const svc = new ClosingService(prisma as any, balance, {} as any, store)
  return { svc, calls }
}

test('结账必须物化截至该期间的累计余额', async () => {
  const { svc, calls } = makeEnv()
  // 跳过结账检查项,聚焦物化行为
  ;(svc as any).checklist = async () => ({ items: [] })
  ;(svc as any).ensureNextPeriod = async () => ({ id: 13 })
  await svc.close(1, 1, 12)
  assert.equal(calls.materialized.length, 1, '结账必须调用一次物化')
  assert.equal(calls.materialized[0].periodId, 12)
  assert.equal(calls.materialized[0].aggs.length, 1)
})

test('反结账必须让该期间及其后期间的快照失效', async () => {
  const { svc, calls } = makeEnv({ closed: true })
  await svc.unclose(1, 12)
  assert.equal(calls.invalidated.length, 1, '反结账必须调用失效')
  // 期间 12 是最后一个,失效集合应包含它自己
  assert.ok(calls.invalidated[0].periodIds.includes(12), '必须清掉该期间自身的快照')
})

test('反结账也要清掉其后期间(它们基于旧基数累加)', async () => {
  const { svc, calls } = makeEnv({ closed: true, withFuturePeriods: true })
  await svc.unclose(1, 12)
  assert.ok(
    calls.invalidated[0].periodIds.length >= 2,
    '期间 12 之后若还有期间,必须一并失效,实际 ' + JSON.stringify(calls.invalidated[0].periodIds),
  )
})