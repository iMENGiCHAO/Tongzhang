import test from 'node:test'
import assert from 'node:assert/strict'
import { ClosingService } from './closing.service'

test('折旧按新增次月起提且处置当月照提', async () => {
  const assets = [
    { id: 1, acquiredDate: new Date('2026-02-05'), originalValue: 1000, salvageRate: 0, lifeMonths: 10, status: 1, depExpenseSubjectId: 33, useDeptId: null },
    { id: 2, acquiredDate: new Date('2026-01-15'), originalValue: 2000, salvageRate: 0, lifeMonths: 10, status: 3, disposeDate: new Date('2026-02-20'), depExpenseSubjectId: 33, useDeptId: null },
    { id: 3, acquiredDate: new Date('2025-01-15'), originalValue: 3000, salvageRate: 0, lifeMonths: 10, status: 3, disposeDate: new Date('2026-03-01'), depExpenseSubjectId: 33, useDeptId: null },
  ]
  let createdVoucher: any = null
  let createdRecords: any = null
  const prisma = {
    period: { findFirst: async () => ({ id: 2, year: 2026, month: 2, status: 1 }) },
    fixedAsset: { findMany: async () => assets },
    depreciationRecord: {
      findFirst: async () => null,
      aggregate: async () => ({ _sum: { depAmount: null } }),
      createMany: async (args: any) => { createdRecords = args; return {} },
    },
  }
  const balance = {
    subjectsOf: async () => [
      { id: 33, code: '560205', name: '折旧费' },
      { id: 1602, code: '1602', name: '累计折旧' },
    ],
  }
  const vouchers = {
    create: async (_tenantId: number, _userId: number, input: any) => {
      createdVoucher = input
      return { id: 99 }
    },
  }
  const result = await new ClosingService(prisma as any, balance as any, vouchers as any).depreciate(1, 7, 2)
  assert.equal(result.assetCount, 1)
  assert.equal(result.totalDepreciation, 200)
  assert.equal(createdRecords.data.length, 1)
  assert.equal(createdRecords.data[0].assetId, 2)
  assert.equal(createdVoucher.entries[0].debit, 200)
})

test('处置次月及以后不再计提折旧', async () => {
  const assets = [
    { id: 5, acquiredDate: new Date('2025-12-01'), originalValue: 1200, salvageRate: 0, lifeMonths: 12, status: 3, disposeDate: new Date('2026-01-20'), depExpenseSubjectId: 33, useDeptId: null },
    { id: 6, acquiredDate: new Date('2025-06-01'), originalValue: 600, salvageRate: 0, lifeMonths: 12, status: 1, depExpenseSubjectId: 33, useDeptId: null },
  ]
  let createdRecords: any = null
  const prisma = {
    period: { findFirst: async () => ({ id: 2, year: 2026, month: 2, status: 1 }) },
    fixedAsset: { findMany: async () => assets },
    depreciationRecord: {
      findFirst: async () => null,
      aggregate: async () => ({ _sum: { depAmount: null } }),
      createMany: async (args: any) => { createdRecords = args; return {} },
    },
  }
  const result = await new ClosingService(prisma as any, { subjectsOf: async () => [
    { id: 33, code: '560205', name: '折旧费' },
    { id: 1602, code: '1602', name: '累计折旧' },
  ] } as any, { create: async () => ({ id: 1 }) } as any).depreciate(1, 7, 2)
  assert.equal(result.assetCount, 1)
  assert.equal(createdRecords.data.length, 1)
  assert.equal(createdRecords.data[0].assetId, 6)
})
