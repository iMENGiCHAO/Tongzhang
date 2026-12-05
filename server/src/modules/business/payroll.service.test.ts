import test from 'node:test'
import assert from 'node:assert/strict'
import { PayrollService } from './payroll.service'

function serviceForSave() {
  const prisma = {
    payrollBatch: { findFirst: async () => ({ id: 5, status: 1 }) },
    employee: { findMany: async () => [{ id: 1 }, { id: 2 }] },
    payrollItem: { upsert: async () => { throw new Error('无效数据不应写入') } },
  }
  return new PayrollService(prisma as any, {} as any)
}

test('工资保存拒绝负代扣金额', async () => {
  await assert.rejects(
    serviceForSave().saveItems(1, 5, [{ employeeId: 1, gross: 5000, socialIns: -1 }]),
    /代扣金额不能为负/,
  )
})

test('工资保存拒绝 NaN 等非有限金额', async () => {
  await assert.rejects(
    serviceForSave().saveItems(1, 5, [{ employeeId: 1, gross: 5000, tax: Number.NaN }]),
    /有限数字/,
  )
})

test('工资保存拒绝同一员工重复行', async () => {
  await assert.rejects(
    serviceForSave().saveItems(1, 5, [
      { employeeId: 1, gross: 5000 },
      { employeeId: 1, gross: 6000 },
    ]),
    /重复/,
  )
})

test('工资计提日期使用自然月真实月末', async () => {
  let createdInput: any = null
  const prisma = {
    payrollBatch: {
      findFirst: async () => ({
        id: 5, tenantId: 1, year: 2026, month: 4, status: 1,
        items: [{ employeeId: 1, gross: 1000, socialIns: 0, tax: 0, otherDed: 0, net: 1000 }],
      }),
      update: async () => ({ id: 5, status: 2, items: [] }),
    },
    subject: { findFirst: async ({ where }: any) => ({ id: where.code === '560204' ? 10 : 20, isLeaf: true }) },
    employee: { findMany: async () => [{ id: 1, deptId: 2, name: '张三' }] },
    department: { findMany: async () => [{ id: 2, name: '财务部' }] },
    period: {
      findFirst: async ({ where }: any) => where.status === 1
        ? { id: 1, year: 2026, month: 4, status: 1 }
        : { id: 1, year: 2026, month: 4, status: 1 },
    },
  }
  const vouchers = {
    create: async (_tenantId: number, _userId: number, input: any) => {
      createdInput = input
      return { id: 99, no: 1 }
    },
  }
  await new PayrollService(prisma as any, vouchers as any).accrue(1, 5, 7)
  assert.equal(createdInput.date, '2026-04-30')
})
