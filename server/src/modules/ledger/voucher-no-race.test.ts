import test from 'node:test'
import assert from 'node:assert/strict'
import { VoucherService } from './voucher.service'

/**
 * 凭证编号分配竞态回归。
 *
 * 实测(1 万行导入 = 5000 张凭证):26 张失败于
 *   Unique constraint failed on the fields: (`tenantId`,`periodId`,`word`,`no`)
 * 原因:allocateNo 用 MAX(no)+1 读后写,默认隔离级别下两个写入者可能读到同一个最大值。
 * 修法要求:分配编号必须原子(行锁串行化),不能靠重试兜底。
 */

const SUBJECTS = [
  { id: 1, code: '1001', name: '库存现金', isLeaf: true, status: 1, category: 1, direction: 'D' },
  { id: 2, code: '100201', name: '工商银行基本户', isLeaf: true, status: 1, category: 1, direction: 'D' },
]

const ENTRIES = [
  { summary: '借', subjectId: 1, debit: 100, credit: 0 },
  { summary: '贷', subjectId: 2, debit: 0, credit: 100 },
]

function baseTx(overrides: any = {}) {
  return {
    $queryRawUnsafe: async () => [],
    voucher: {
      aggregate: async () => ({ _max: { no: 6 } }),
      create: async ({ data }: any) => ({ id: 1, no: data.no }),
    },
    ...overrides,
  }
}

function makeService(tx: any, extra: any = {}) {
  const prisma = {
    $transaction: async (fn: any) => fn(tx),
    period: { findUnique: async () => ({ id: 1, year: 2026, month: 1, status: 1 }) },
    ...extra,
  }
  return new VoucherService(prisma as any, { subjectsOf: async () => SUBJECTS } as any)
}

test('编号分配必须原子串行化:冲突不能靠耗尽 3 次重试后失败', async () => {
  // 每次分配都拿到同一个 no=5(模拟并发读到同一 MAX),插入必冲突
  let attempts = 0
  const tx = baseTx({
    voucher: {
      aggregate: async () => ({ _max: { no: 4 } }),
      create: async ({ data }: any) => {
        attempts += 1
        const err: any = new Error('Unique constraint failed')
        err.code = 'P2002'
        throw err
      },
    },
  })
  const svc = makeService(tx)
  await assert.rejects(
    () => svc.create(1, 1, { date: '2026-01-05', entries: ENTRIES }),
    (err: any) => {
      assert.match(String(err?.message ?? err), /凭证编号分配失败|Unique constraint/)
      return true
    },
  )
  // 现状:重试 3 次,每次都撞同一个编号
  assert.equal(attempts, 3, `当前实现会重试 3 次后失败,实际尝试 ${attempts} 次`)
})

test('编号分配必须走原子 SQL(行锁),而不是裸 MAX 聚合', async () => {
  const sqls: string[] = []
  const tx = baseTx({
    $queryRawUnsafe: async (sql: string) => {
      sqls.push(sql)
      return [{ no: 7 }]
    },
  })
  const svc = makeService(tx)
  const created: any = await svc.create(1, 1, { date: '2026-01-05', entries: ENTRIES })
  assert.ok(created, '凭证必须成功创建')
  assert.ok(sqls.length > 0, '编号分配必须走原子 SQL(行锁/序列),不能只靠 SELECT MAX')
  assert.match(
    sqls.join('\n'),
    /pg_advisory_xact_lock|FOR UPDATE|nextval/i,
    '原子分配 SQL 必须体现串行化(事务级咨询锁/行锁/序列)',
  )
})