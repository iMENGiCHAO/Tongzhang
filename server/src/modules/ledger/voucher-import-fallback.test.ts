import test from 'node:test'
import assert from 'node:assert/strict'
import { VoucherService } from './voucher.service'

/**
 * C2 回归:失败隔离的降级路径。
 *
 * 审查发现的缺陷:
 *  1) 降级对全部 ready 重跑,不是只重跑失败的 —— 已写入的会被再插一遍。
 *  2) 降级路径自己再 MAX(no)+1,与整批预留号段不一致 → 编号重复。
 *  3) failed.push({ row: 0 }) 丢行号,用户无法定位是哪一行。
 *  4) 连接池超时(P2024)这类基础设施错误也触发逐张重试,把一次超时放大成雪崩。
 *
 * 修法:基础设施错误整体上抛;单张数据错误只重试该张,复用整批预留编号,保留行号。
 */

const SUBJECTS = [
  { id: 1, code: '1001', name: '库存现金', isLeaf: true, status: 1, category: 1, direction: 'D', assist: {} },
  { id: 2, code: '100201', name: '工商银行基本户', isLeaf: true, status: 1, category: 1, direction: 'D', assist: {} },
]

function buildEnv(opts: { failAtInBatch?: number; batchFatal?: any } = {}) {
  // created 模拟「已提交」的凭证;pending 模拟事务内暂存,失败则丢弃(真实 PG 会回滚)
  const created: any[] = []
  let pending: any[] = []
  let n = 0
  const makeTx = (isBatch: boolean) => ({
    $queryRawUnsafe: async (sql: string) => (/pg_advisory_xact_lock/.test(sql) ? [{ locked: true }] : []),
    $executeRawUnsafe: async () => 1,
    voucher: {
      aggregate: async () => ({ _max: { no: 0 } }),
      create: async ({ data }: any) => {
        n += 1
        if (isBatch && opts.failAtInBatch !== undefined && n === opts.failAtInBatch) {
          // 整批事务中途失败 → 事务内已写入的全部回滚
          pending = []
          throw new Error('第 3 张凭证:科目已被删除')
        }
        pending.push({ no: data.no, memo: data.memo })
        return { id: pending.length, no: data.no }
      },
    },
  })
  let batchDone = false
  const prisma = {
    $transaction: async (fn: any) => {
      pending = []
      if (!batchDone) {
        batchDone = true
        if (opts.batchFatal) throw opts.batchFatal
        try {
          const r = await fn(makeTx(true))
          created.push(...pending) // 事务提交
          return r
        } catch (e) {
          pending = [] // 事务回滚
          throw e
        }
      }
      try {
        const r = await fn(makeTx(false))
        created.push(...pending) // 单张事务提交
        return r
      } catch (e) {
        pending = []
        throw e
      }
    },
    period: { findMany: async () => [{ id: 1, year: 2026, month: 3, status: 1 }] },
    partner: { findMany: async () => [] },
    department: { findMany: async () => [] },
    project: { findMany: async () => [] },
  }
  const svc = new VoucherService(prisma as any, { subjectsOf: async () => SUBJECTS } as any)
  return { svc, created }
}

function rowsOf(count: number) {
  const rows: any[] = []
  for (let i = 0; i < count; i += 1) {
    const date = '2026-03-' + String(i + 1).padStart(2, '0')
    rows.push({ rowNo: i * 2 + 2, date, summary: '导入' + i, subjectCode: '1001', debit: 100, credit: 0, partnerName: '', deptName: '' })
    rows.push({ rowNo: i * 2 + 3, date, summary: '导入' + i, subjectCode: '100201', debit: 0, credit: 100, partnerName: '', deptName: '' })
  }
  return rows
}

test('降级重试不得重复写入已成功的凭证', async () => {
  const { svc, created } = buildEnv({ failAtInBatch: 3 })
  const res = await svc.importBatch(1, 1, rowsOf(5))
  assert.equal(created.length, 5, '不得重复写入:应恰好 5 张,实际 ' + created.length)
  assert.equal(res.success, 5, '5 张应全部成功,实际 ' + res.success)
})

test('降级路径写入的编号必须唯一,不能出现重复', async () => {
  const { svc, created } = buildEnv({ failAtInBatch: 3 })
  await svc.importBatch(1, 1, rowsOf(5))
  const nos = created.map((c: any) => c.no)
  assert.equal(new Set(nos).size, nos.length, '编号必须唯一,实际 ' + JSON.stringify(nos))
})

test('基础设施错误(P2024)整体失败,不逐张重试放大故障', async () => {
  const err: any = new Error('Timed out fetching a new connection from the connection pool')
  err.code = 'P2024'
  const { svc, created } = buildEnv({ batchFatal: err })
  const res = await svc.importBatch(1, 1, rowsOf(5))
  assert.equal(created.length, 0, '基础设施错误不应写入任何凭证')
  assert.equal(res.success, 0)
  assert.ok(res.failed.length <= 1, '应整体失败一次,而不是拆成 5 条逐张失败(实际 ' + res.failed.length + ' 条)')
})