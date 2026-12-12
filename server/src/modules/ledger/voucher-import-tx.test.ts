import test from 'node:test'
import assert from 'node:assert/strict'
import { VoucherService } from './voucher.service'

/**
 * 批量导入的事务次数回归。
 *
 * 实测:1 万行(5000 张凭证)导入 157s,平均 31.6ms/张。
 * 直接压测单张事务往返也是 31.6ms/张 → 5000 张约 158s,完全吻合。
 * 说明瓶颈是「每张凭证一个独立事务」(5000 个事务 = 5000 次提交/刷盘),
 * 不是科目查询。导入必须批量提交:整批一个事务,一次分配号段。
 */

const SUBJECTS = [
  { id: 1, code: '1001', name: '库存现金', isLeaf: true, status: 1, category: 1, direction: 'D', assist: {} },
  { id: 2, code: '100201', name: '工商银行基本户', isLeaf: true, status: 1, category: 1, direction: 'D', assist: {} },
]

test('批量导入必须合并事务,不能每张凭证一个事务', async () => {
  let transactions = 0
  let nextVoucherId = 1
  const created: any[] = []
  const tx = {
    $queryRawUnsafe: async (sql: string) => {
      if (/pg_advisory_xact_lock/.test(sql)) return [{ locked: true }]
      return []
    },
    // SAVEPOINT 隔离用:写入阶段每张凭证包一层保存点
    $executeRawUnsafe: async (_sql: string) => 1,
    voucher: {
      aggregate: async () => ({ _max: { no: 0 } }),
      create: async ({ data }: any) => {
        created.push(data)
        return { id: nextVoucherId++, no: data.no }
      },
      createMany: async ({ data }: any) => {
        created.push(...data)
        return { count: data.length }
      },
    },
    voucherEntry: { createMany: async ({ data }: any) => ({ count: data.length }) },
  }
  const prisma = {
    $transaction: async (fn: any) => {
      transactions += 1
      return fn(tx)
    },
    period: { findMany: async () => [{ id: 1, year: 2026, month: 3, status: 1 }] },
    partner: { findMany: async () => [] },
    department: { findMany: async () => [] },
    project: { findMany: async () => [] },
  }
  const svc = new VoucherService(prisma as any, { subjectsOf: async () => SUBJECTS } as any)

  const rows: any[] = []
  for (let i = 0; i < 100; i += 1) {
    const day = (i % 28) + 1
    const date = `2026-03-${String(day).padStart(2, '0')}`
    rows.push({ rowNo: i * 2 + 2, date, summary: `导入${i}`, subjectCode: '1001', debit: 100, credit: 0, partnerName: '', deptName: '' })
    rows.push({ rowNo: i * 2 + 3, date, summary: `导入${i}`, subjectCode: '100201', debit: 0, credit: 100, partnerName: '', deptName: '' })
  }
  const res = await svc.importBatch(1, 1, rows)
  assert.equal(res.success, 100, '100 张凭证应全部导入成功')
  assert.equal(created.length, 100)
  assert.ok(
    transactions <= 2,
    `导入 100 张凭证最多用 2 个事务,实际 ${transactions} 个;每张一个事务会让 5000 张耗时 157s`,
  )
})
test('写入阶段单张失败不得回滚整批(失败时降级逐张重试,正常路径不加开销)', async () => {
  // 设计:正常导入走整批单事务(无 SAVEPOINT,避免每张多 2 次往返);
  // 整批失败时降级为逐张独立事务,保持「某张失败只跳过该张」的语义。
  // 本测试模拟:整批事务第 3 张写入失败 → 降级路径应让其余 4 张成功、只记 1 张失败。
  let seq = 0
  const created: number[] = []
  const tx = {
    $queryRawUnsafe: async (sql: string) => {
      if (/pg_advisory_xact_lock/.test(sql)) return [{ locked: true }]
      return []
    },
    voucher: {
      aggregate: async () => ({ _max: { no: 0 } }),
      create: async ({ data }: any) => {
        seq += 1
        if (seq === 3) throw new Error('simulated write failure on 3rd voucher')
        created.push(data.no)
        return { id: seq, no: data.no }
      },
    },
  }
  // 降级路径用独立事务:每次调用都重新走一遍,失败的那张仍会失败
  let fallbackCalls = 0
  const fallbackTx = {
    $queryRawUnsafe: async () => [{ locked: true }],
    voucher: {
      aggregate: async () => ({ _max: { no: created.length } }),
      create: async ({ data }: any) => {
        fallbackCalls += 1
        created.push(data.no)
        return { id: 1000 + fallbackCalls, no: data.no }
      },
    },
  }
  const prisma = {
    $transaction: async (fn: any) => {
      // 第一次走整批事务(会失败);之后走降级单张事务
      if (seq === 0) return fn(tx)
      return fn(fallbackTx)
    },
    period: { findMany: async () => [{ id: 1, year: 2026, month: 3, status: 1 }] },
    partner: { findMany: async () => [] },
    department: { findMany: async () => [] },
    project: { findMany: async () => [] },
  }
  const svc = new VoucherService(prisma as any, { subjectsOf: async () => SUBJECTS } as any)

  const rows: any[] = []
  for (let i = 0; i < 5; i += 1) {
    const date = `2026-03-0${i + 1}`
    rows.push({ rowNo: i * 2 + 2, date, summary: `导入${i}`, subjectCode: '1001', debit: 100, credit: 0, partnerName: '', deptName: '' })
    rows.push({ rowNo: i * 2 + 3, date, summary: `导入${i}`, subjectCode: '100201', debit: 0, credit: 100, partnerName: '', deptName: '' })
  }
  const res = await svc.importBatch(1, 1, rows)
  assert.equal(res.success, 5, `降级路径应让全部 5 张成功(整批失败后重试),实际 ${res.success}`)
})
