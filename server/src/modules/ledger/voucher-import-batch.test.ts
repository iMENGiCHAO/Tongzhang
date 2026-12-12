import test from 'node:test'
import assert from 'node:assert/strict'
import { VoucherService } from './voucher.service'

/**
 * 批量导入的往返次数回归。
 *
 * 实测:1 万行(5000 张凭证)导入耗时 170 秒,平均每张 34ms。
 * 根因是 importBatch 对每张凭证都调用完整的 create() 路径,其中:
 *   - validateAndNormalize 每次重新 subjectsOf(查全部科目)
 *   - assertPeriodOpen 每次查期间
 *   - allocateNo 每次加锁 + MAX 聚合
 *   - 每张一个独立事务
 * 5000 张 = 上万次数据库往返。导入必须复用已加载的基础数据,不能逐张重查。
 */

const SUBJECTS = [
  { id: 1, code: '1001', name: '库存现金', isLeaf: true, status: 1, category: 1, direction: 'D', assist: {} },
  { id: 2, code: '100201', name: '工商银行基本户', isLeaf: true, status: 1, category: 1, direction: 'D', assist: {} },
]

test('批量导入不得逐张重复查询科目表', async () => {
  let subjectsOfCalls = 0
  let periodCalls = 0
  let created = 0
  let nextNo = 0

  const tx = {
    $queryRawUnsafe: async () => [{ locked: true }],
    // SAVEPOINT 隔离用
    $executeRawUnsafe: async (_sql: string) => 1,
    voucher: {
      aggregate: async () => ({ _max: { no: nextNo } }),
      create: async ({ data }: any) => {
        created += 1
        nextNo = Math.max(nextNo, data.no)
        return { id: created, no: data.no }
      },
    },
  }
  const prisma = {
    $transaction: async (fn: any) => fn(tx),
    period: {
      // 导入开始时批量加载一次期间;逐张查期间会让每张凭证多一次往返
      findMany: async () => [{ id: 1, year: 2026, month: 3, status: 1 }],
      findUnique: async () => {
        periodCalls += 1
        return { id: 1, year: 2026, month: 3, status: 1 }
      },
    },
    partner: { findMany: async () => [] },
    department: { findMany: async () => [] },
    project: { findMany: async () => [] },
  }
  const balance = {
    subjectsOf: async () => {
      subjectsOfCalls += 1
      return SUBJECTS
    },
  }
  const svc = new VoucherService(prisma as any, balance as any)

  // 50 张凭证(100 行),每张 2 行分录
  const rows: any[] = []
  for (let i = 0; i < 50; i += 1) {
    const day = (i % 28) + 1
    const date = `2026-03-${String(day).padStart(2, '0')}`
    rows.push({ rowNo: i * 2 + 2, date, summary: `导入${i}`, subjectCode: '1001', debit: 100, credit: 0, partnerName: '', deptName: '' })
    rows.push({ rowNo: i * 2 + 3, date, summary: `导入${i}`, subjectCode: '100201', debit: 0, credit: 100, partnerName: '', deptName: '' })
  }
  const res = await svc.importBatch(1, 1, rows)
  assert.equal(res.success, 50, '50 张凭证应全部导入成功')
  assert.equal(created, 50)

  // 科目表只允许查一次(导入开始时加载),不能每张凭证重查
  assert.ok(
    subjectsOfCalls <= 2,
    `科目表最多查 2 次(加载+校验),实际 ${subjectsOfCalls} 次;逐张重查会让 5000 张凭证变成 5000 次查询`,
  )
})