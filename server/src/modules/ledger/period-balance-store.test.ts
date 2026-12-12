import test from 'node:test'
import assert from 'node:assert/strict'
import { PeriodBalanceStore } from './period-balance-store'

/**
 * 期间余额快照的写入/失效契约(红测先行)。
 *
 * 设计前提(已取证):已结账期间(status=2)的凭证不可变 ——
 *   create/update/approve 都被 assertPeriodOpen 拦截,
 *   cancelAudit 显式要求「已结账请先反结账」,
 *   remove 只允许删草稿(status=0)。
 * 因此「结账时把累计余额物化成快照」在语义上是安全的。
 *
 * 快照必须满足:
 *  1) 幂等:同一期间重复物化(结账→反结账→再结账)结果一致,不产生重复行;
 *  2) 反结账必须连带清掉该期间及之后所有期间的快照,
 *     否则后续期间会基于一个已被撤销的基数继续累加;
 *  3) 物化内容是「截至该期间的累计借贷」,按 subjectId 一行。
 */

function makeStore() {
  // 内存版模拟表:key = `${periodId}|${subjectId}`
  const rows = new Map<string, { periodId: number; subjectId: number; debit: number; credit: number }>()
  const prisma: any = {
    $transaction: async (fn: any) => fn(prisma),
    periodBalance: {
      deleteMany: async ({ where }: any) => {
        let n = 0
        for (const [k, v] of [...rows]) {
          const matchTenant = where.tenantId === undefined || true
          const inPeriods = where.periodId?.in ? where.periodId.in.includes(v.periodId) : where.periodId === v.periodId
          if (matchTenant && inPeriods) { rows.delete(k); n += 1 }
        }
        return { count: n }
      },
      createMany: async ({ data }: any) => {
        for (const d of data) rows.set(`${d.periodId}|${d.subjectId}`, { periodId: d.periodId, subjectId: d.subjectId, debit: Number(d.debit), credit: Number(d.credit) })
        return { count: data.length }
      },
      findFirst: async ({ where, orderBy }: any) => {
        const cands = [...rows.values()].filter((r) => where.periodId?.in?.includes(r.periodId))
        if (!cands.length) return null
        // 取期间最大的那条作为「最近快照」的存在性标志
        const maxPeriod = Math.max(...cands.map((c) => c.periodId))
        return { periodId: maxPeriod }
      },
      findMany: async ({ where }: any) => {
        return [...rows.values()].filter((r) => r.periodId === where.periodId)
      },
    },
  }
  return { store: new PeriodBalanceStore(prisma as any), rows }
}

const AGGS = [
  { sid: 1, d: '100', c: '0' },
  { sid: 2, d: '0', c: '100' },
]

test('结账物化:写入截至该期间的累计借贷,按 subjectId 一行', async () => {
  const { store, rows } = makeStore()
  await store.materialize(1, 12, AGGS)
  assert.equal(rows.size, 2, '应写入 2 个科目的快照')
  const row = [...rows.values()].find((r) => r.subjectId === 1)!
  assert.equal(row.debit, 100)
  assert.equal(row.periodId, 12)
})

test('重复物化必须幂等:不产生重复行,结果一致', async () => {
  const { store, rows } = makeStore()
  await store.materialize(1, 12, AGGS)
  await store.materialize(1, 12, AGGS)
  assert.equal(rows.size, 2, '同一期间重复物化不得产生 4 行')
})

test('反结账必须清掉该期间及之后的所有快照', async () => {
  const { store, rows } = makeStore()
  // 期间 10/11/12 都有快照
  await store.materialize(1, 10, AGGS)
  await store.materialize(1, 11, AGGS)
  await store.materialize(1, 12, AGGS)
  assert.equal(rows.size, 6)
  // 反结账期间 11 → 11 与 12 的基数都失效
  await store.invalidateFrom(1, [11, 12])
  assert.equal(rows.size, 2, '只应保留期间 10 的快照')
  assert.ok([...rows.values()].every((r) => r.periodId === 10))
})

test('查找最近快照:只能返回 <=endSeq 的期间', async () => {
  const { store } = makeStore()
  await store.materialize(1, 3, AGGS)
  await store.materialize(1, 7, AGGS)
  const hit = await store.latestAtOrBefore(1, [1, 2, 3, 4, 5, 6, 7, 8])
  assert.equal(hit, 7, '应返回不超过 8 的最近快照期间 7')
  const narrower = await store.latestAtOrBefore(1, [1, 2, 3])
  assert.equal(narrower, 3, '只允许 1-3 时应返回 3')
  const none = await store.latestAtOrBefore(1, [])
  assert.equal(none, null, '没有可用期间时应返回 null')
})