import test from 'node:test'
import assert from 'node:assert/strict'
import { FundService } from './fund.service'

function harness(existingOverride?: any[]) {
  const created: any[] = []
  const existing = existingOverride ?? [{ date: new Date('2026-02-01T00:00:00.000Z'), amount: 100, memo: '已有流水' }]
  let lastWhere: any = null
  const prisma = {
    bankAccount: { findFirst: async () => ({ id: 1, tenantId: 1 }) },
    statementLine: {
      findMany: async ({ where }: any) => { lastWhere = where; return existing },
      create: async ({ data }: any) => { created.push(data); return data },
      createMany: async ({ data }: any) => { created.push(...data); return { count: data.length } },
    },
    $transaction: async (fn: any) => fn(prisma),
  }
  return { service: new FundService(prisma as any, {} as any), created, getWhere: () => lastWhere }
}

test('去重查询必须覆盖该账户全部历史流水,不能只看本次日期范围', async () => {
  const { service, created, getWhere } = harness()
  const result = await service.importStatement(1, 7, {
    accountId: 1,
    csv: '日期,金额,摘要\n2026-02-01,100,已有流水',
  })
  assert.deepEqual(result, { imported: 0, duplicates: 1 })
  assert.equal(created.length, 0)
  const where = getWhere()
  assert.equal(where.date, undefined)
  assert.equal(where.tenantId, 1)
  assert.equal(where.accountId, 1)
})

test('重复导入按库内与文件内流水去重并返回计数', async () => {
  const { service, created } = harness()
  const result = await service.importStatement(1, 7, {
    accountId: 1,
    csv: '日期,金额,摘要\n2026-02-01,100,已有流水\n2026-02-02,200,"新增,含逗号"\n2026-02-02,200,"新增,含逗号"',
  })
  assert.deepEqual(result, { imported: 1, duplicates: 2 })
  assert.equal(created.length, 1)
  assert.equal(created[0].memo, '新增,含逗号')
})

test('任何非法行都不得造成半批写入', async () => {
  const { service, created } = harness()
  await assert.rejects(() => service.importStatement(1, 7, {
    accountId: 1,
    csv: '日期,金额,摘要\n2026-02-02,200,有效行\n2026-02-30,300,非法日期',
  }), /日期/)
  assert.equal(created.length, 0)
})
