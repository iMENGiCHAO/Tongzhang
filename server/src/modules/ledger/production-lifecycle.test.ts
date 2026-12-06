import test from 'node:test'
import assert from 'node:assert/strict'
import { ClosingService } from './closing.service'
import { VoucherService } from './voucher.service'
import { ArapService } from '../business/arap.service'
import { FundService } from '../business/fund.service'
import { ExpenseService } from '../business/expense.service'
import { InvoiceService } from '../business/invoice.service'

test('损益结转检查包含结转凭证且未结转仍阻断', async () => {
  const sqls: string[] = []
  const prisma = {
    period: {
      findFirst: async () => ({ id: 1, year: 2026, month: 1, status: 1 }),
      findUnique: async () => ({ id: 0, year: 2025, month: 12, status: 2 }),
    },
    tenant: { findUniqueOrThrow: async () => ({ startYear: 2025, startMonth: 1 }) },
    voucher: { count: async () => 0 },
    // A6:结账清单新增折旧/工资检查,测试桩需覆盖对应查询
    depreciationRecord: { count: async () => 1, findMany: async () => [], groupBy: async () => [] },
    fixedAsset: { findMany: async () => [] },
    payrollBatch: { findUnique: async () => ({ status: 3 }) },
    employee: { count: async () => 0 },
    $queryRawUnsafe: async (sql: string) => { sqls.push(sql); return [] },
  }
  const balance = { subjectsOf: async () => [], computeBalances: async () => new Map() }
  const result = await new ClosingService(prisma as any, balance as any, {} as any).checklist(1, 1)
  assert.equal(result.items.find((item) => item.key === 'pl_carried')?.pass, true)
  assert.equal(sqls.some((sql) => sql.includes('sourceType') && sql.includes('!=')), false)
})

test('作废凭证不能通过更新复活', async () => {
  const prisma = { voucher: { findFirst: async () => ({ id: 3, status: 3, createdBy: 7 }) } }
  const service = new VoucherService(prisma as any, {} as any)
  await assert.rejects(service.update(1, 7, 3, { date: '2026-02-01', entries: [] }), /只能修改草稿/)
})

test('已红冲凭证不能反审核', async () => {
  const prisma = {
    voucher: {
      findFirst: async () => ({ id: 9, status: 2, periodId: 1 }),
      count: async ({ where }: any) => where.redForVoucherId === 9 ? 1 : 0,
    },
    period: { findUnique: async () => ({ id: 1, status: 1 }) },
    arapBill: { count: async () => 0 }, invoice: { count: async () => 0 },
    expenseClaim: { count: async () => 0 }, depreciationRecord: { count: async () => 0 },
    fixedAsset: { count: async () => 0 }, payrollBatch: { count: async () => 0 },
  }
  await assert.rejects(new VoucherService(prisma as any, {} as any).cancelAudit(1, 9), /红冲/)
})

test('核销必须属于同一往来单位', async () => {
  const prisma = {
    arapBill: {
      findFirst: async ({ where }: any) => where.id === 1
        ? { id: 1, type: 1, partnerId: 10, amount: 100, writtenOff: 0 }
        : { id: 2, type: 2, partnerId: 20, amount: 100, writtenOff: 0 },
    },
  }
  await assert.rejects(new ArapService(prisma as any, {} as any).writeoff(1, 7, { openBillId: 1, settleBillId: 2, amount: 50 }), /往来单位/)
})

test('收付款单保存结算方式票据号和资金科目', async () => {
  let created: any = null
  const prisma = {
    partner: { findFirst: async () => ({ id: 10, name: '客户A' }) },
    arapBill: {
      aggregate: async () => ({ _max: { billNo: null } }),
      create: async ({ data }: any) => { created = data; return data },
    },
    subject: { findMany: async () => [
      { id: 100, code: '100201' }, { id: 1122, code: '1122' }, { id: 2202, code: '2202' },
    ] },
  }
  const vouchers = { create: async () => ({ id: 55 }) }
  await new ArapService(prisma as any, vouchers as any).createBill(1, 7, {
    type: 2, partnerId: 10, date: '2026-02-01', amount: 100,
    settleType: '电汇', settleNo: 'TX-1', settleSubjectCode: '100201', generateVoucher: true,
  })
  assert.equal(created.settleType, '电汇')
  assert.equal(created.settleNo, 'TX-1')
  assert.equal(created.settleSubjectId, 100)
})

test('银行对账单导入拒绝其他账套账户', async () => {
  const prisma = {
    bankAccount: { findFirst: async () => null },
    statementLine: { create: async () => { throw new Error('不得写入') } },
  }
  const service = new FundService(prisma as any, {} as any)
  await assert.rejects(service.importStatement(1, 7, { accountId: 99, csv: 'date,amount,memo\n2026-02-01,100,x' }), /账户/)
})

test('无审批权限的用户只能查看本人报销单', async () => {
  const prisma = { expenseClaim: { findFirst: async () => ({ id: 4, applicantId: 1, currentNode: '流程已完结' }) } }
  const service = new ExpenseService(prisma as any, {} as any)
  await assert.rejects(service.detail(1, 4, { uid: 2, perms: ['expense:create'], isSuper: false } as any), /不存在/)
  const own = await service.detail(1, 4, { uid: 1, perms: ['expense:create'], isSuper: false } as any)
  assert.equal(own.id, 4)
})

test('红冲自动凭证回退源单并清理折旧记录', async () => {
  const deleted: any[] = []
  const assetUpdates: any[] = []
  const claimUpdates: any[] = []
  const prisma = {
    voucher: {
      findFirst: async ({ where }: any) => where.redForVoucherId ? null : ({
        id: 9, tenantId: 1, status: 2, sourceType: 6, sourceId: 2, word: '转', no: 1, memo: '处置资产', periodId: 1,
      }),
    },
    voucherEntry: { findMany: async () => [
      { lineNo: 1, summary: '资产原值', subjectId: 1601, debit: 0, credit: 1000 },
      { lineNo: 2, summary: '银行收款', subjectId: 100201, debit: 1000, credit: 0 },
    ] },
    fixedAsset: {
      findFirst: async () => null,
      update: async (args: any) => { assetUpdates.push(args); return {} },
      updateMany: async (args: any) => { assetUpdates.push(args); return {} },
    },
    expenseClaim: {
      findFirst: async () => null,
      update: async (args: any) => { claimUpdates.push(args); return {} },
    },
    depreciationRecord: {
      deleteMany: async (args: any) => { deleted.push(args); return {} },
      count: async () => 0,
    },
    payrollBatch: { findFirst: async () => null },
  }
  const service = new VoucherService(prisma as any, {} as any)
  ;(service as any).create = async () => ({ id: 99, no: 2 })
  await service.redFlush(1, 7, 9, '2026-02-28')
  assert.equal(assetUpdates.length, 1)
  assert.equal(assetUpdates[0].data.status, 1)
  assert.equal(assetUpdates[0].data.disposeVoucherId, null)
})

test('删除折旧凭证清理记录使期间可重新计提', async () => {
  const deleted: any[] = []
  const prisma = {
    voucher: {
      findFirst: async () => ({ id: 9, tenantId: 1, status: 0, sourceType: 3 }),
      delete: async () => ({}),
    },
    attachment: { deleteMany: async () => ({}) },
    depreciationRecord: { deleteMany: async (args: any) => { deleted.push(args); return {} } },
    $transaction: async (fn: (tx: any) => Promise<unknown>) => fn(prisma),
  }
  await new VoucherService(prisma as any, {} as any).remove(1, 9)
  assert.equal(deleted.length, 1)
  assert.equal(deleted[0].where.voucherId, 9)
})

for (const [quarter, expected] of [[2, '2026-06-30'], [3, '2026-09-30']] as const) {
  test(`增值税第 ${quarter} 季度截止日不超过真实月末`, async () => {
    const prisma = { invoice: { findMany: async () => [] } }
    const result = await new InvoiceService(prisma as any, {} as any).vatDeclaration(1, 2026, quarter)
    assert.equal(result.range.to, expected)
  })
}

test('作废收付款自动凭证解除单据关联', async () => {
  const updates: any[] = []
  const prisma = {
    voucher: {
      findFirst: async () => ({ id: 12, tenantId: 1, status: 1, sourceType: 2 }),
      update: async () => ({ id: 12, status: 3 }),
    },
    arapBill: { updateMany: async (args: any) => { updates.push(args); return {} } },
    $transaction: async (fn: (tx: any) => Promise<unknown>) => fn(prisma),
  }
  await new VoucherService(prisma as any, {} as any).voidVoucher(1, 12)
  assert.equal(updates.length, 1)
  assert.equal(updates[0].data.voucherId, null)
})
