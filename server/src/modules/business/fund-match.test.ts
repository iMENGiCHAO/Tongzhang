import test from 'node:test'
import assert from 'node:assert/strict'
import { FundService } from './fund.service'

function harness(options: { direction?: 'debit' | 'credit'; occupied?: boolean } = {}) {
  const writes: string[] = []
  const line = { id: 1, tenantId: 1, accountId: 1, amount: 100, date: new Date('2026-02-10'), memo: '收款', matchedEntryId: null }
  const entry = {
    id: 11,
    debit: options.direction === 'credit' ? 0 : 100,
    credit: options.direction === 'credit' ? 100 : 0,
    subjectId: 5,
    voucher: { date: new Date('2026-02-11'), word: '记', no: 8, status: 2 },
  }
  const prisma: any = {
    bankAccount: { findFirst: async () => ({ id: 1, tenantId: 1, subjectId: 5 }) },
    statementLine: {
      findMany: async ({ where }: any) => {
        if (where.matchedEntryId === null) return [line]
        if (where.matchedEntryId?.not === null) return []
        return []
      },
      findFirst: async ({ where }: any) => {
        if (where.matchedEntryId && where.id?.not) return options.occupied ? { id: 2 } : null
        if (where.id === 1) return line
        return null
      },
      updateMany: async () => { writes.push('updateMany'); return { count: 1 } },
      update: async () => { writes.push('update'); return line },
      findUniqueOrThrow: async () => ({ ...line, matchedEntryId: 11 }),
    },
    voucherEntry: { findFirst: async () => entry },
  }
  prisma.$transaction = async (fn: any) => fn(prisma)
  const service = new FundService(prisma, {} as any)
  ;(service as any).journals = async () => ({ list: [{ id: 11, amount: 100, direction: '收', date: new Date('2026-02-11'), summary: '销售款', voucherWord: '记', voucherNo: 8 }] })
  return { service, writes }
}

test('匹配预览只返回建议且不写库', async () => {
  const { service, writes } = harness()
  const result = await service.matchPreview(1, 1)
  assert.equal(result.list[0].suggestedEntryId, 11)
  assert.equal(writes.length, 0)
})

test('人工确认拒绝同额反方向分录', async () => {
  const { service, writes } = harness({ direction: 'credit' })
  await assert.rejects(() => service.manualMatch(1, 1, 11), /方向/)
  assert.equal(writes.length, 0)
})

test('人工确认拒绝已被其他流水占用的分录', async () => {
  const { service, writes } = harness({ occupied: true })
  await assert.rejects(() => service.manualMatch(1, 1, 11), /占用/)
  assert.equal(writes.length, 0)
})

test('合法候选经复核后才允许确认', async () => {
  const { service, writes } = harness()
  const result = await service.manualMatch(1, 1, 11)
  assert.equal(result.matchedEntryId, 11)
  assert.deepEqual(writes, ['updateMany'])
})
