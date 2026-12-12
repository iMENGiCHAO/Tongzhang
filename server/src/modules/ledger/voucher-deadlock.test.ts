import test from 'node:test'
import assert from 'node:assert/strict'
import { VoucherService } from './voucher.service'

/**
 * 批量导入的加锁顺序回归。
 *
 * 整批导入会对涉及的每个期间取 pg_advisory_xact_lock。
 * 若加锁顺序取决于文件行序(ready 数组顺序),那么两个并发导入
 * 若涉及相同期间集合但文件行序不同,就会以相反顺序加锁 → 经典死锁。
 * 必须按固定顺序(期间 id 升序)加锁。
 */

const SUBJECTS = [
  { id: 1, code: '1001', name: '库存现金', isLeaf: true, status: 1, category: 1, direction: 'D', assist: {} },
  { id: 2, code: '100201', name: '工商银行基本户', isLeaf: true, status: 1, category: 1, direction: 'D', assist: {} },
]

function makeEnv(periods: { id: number; year: number; month: number; status: number }[]) {
  const lockOrder: number[] = []
  const tx = {
    $queryRawUnsafe: async (sql: string, _key: string, _tid: number, pid: number) => {
      if (/pg_advisory_xact_lock/.test(sql)) lockOrder.push(pid)
      return [{ locked: true }]
    },
    voucher: {
      aggregate: async () => ({ _max: { no: 0 } }),
      create: async ({ data }: any) => ({ id: 1, no: data.no }),
    },
  }
  const prisma = {
    $transaction: async (fn: any) => fn(tx),
    period: { findMany: async () => periods },
    partner: { findMany: async () => [] },
    department: { findMany: async () => [] },
    project: { findMany: async () => [] },
  }
  const svc = new VoucherService(prisma as any, { subjectsOf: async () => SUBJECTS } as any)
  return { svc, lockOrder }
}

const PERIODS = [
  { id: 1, year: 2026, month: 1, status: 1 },
  { id: 2, year: 2026, month: 2, status: 1 },
  { id: 3, year: 2026, month: 3, status: 1 },
]

function rowsFor(dates: string[]) {
  const rows: any[] = []
  dates.forEach((date, i) => {
    rows.push({ rowNo: i * 2 + 2, date, summary: `导入${i}`, subjectCode: '1001', debit: 100, credit: 0, partnerName: '', deptName: '' })
    rows.push({ rowNo: i * 2 + 3, date, summary: `导入${i}`, subjectCode: '100201', debit: 0, credit: 100, partnerName: '', deptName: '' })
  })
  return rows
}

test('多个期间的加锁顺序必须固定(与文件行序无关),否则并发导入会死锁', async () => {
  // 文件 A:3 月 → 1 月 → 2 月(倒序行序)
  const a = makeEnv(PERIODS)
  await a.svc.importBatch(1, 1, rowsFor(['2026-03-05', '2026-01-05', '2026-02-05']))
  // 文件 B:1 月 → 2 月 → 3 月(正序行序)
  const b = makeEnv(PERIODS)
  await b.svc.importBatch(1, 1, rowsFor(['2026-01-05', '2026-02-05', '2026-03-05']))

  assert.deepEqual(
    a.lockOrder,
    b.lockOrder,
    `两个导入涉及相同期间集合,加锁顺序必须一致;实际 A=${JSON.stringify(a.lockOrder)} B=${JSON.stringify(b.lockOrder)}`,
  )
  assert.deepEqual(a.lockOrder, [1, 2, 3], '加锁顺序应为期间 id 升序')
})