import test from 'node:test'
import assert from 'node:assert/strict'
import { VoucherService } from './voucher.service'

/**
 * 容量回归:凭证列表的分录计数不能触发全表聚合。
 *
 * 实测(50 万凭证 / 100 万分录):
 *   Prisma `_count: { select: { entries: true } }` 生成
 *   LEFT JOIN (SELECT voucherId, COUNT(*) FROM VoucherEntry GROUP BY voucherId)
 *   → 每次列表请求都把 100 万行分录整体聚合一遍,单请求 2-3.5 秒。
 * 正确写法是按当前页行做标量子查询(仅扫 20 行索引),实测 72ms。
 *
 * 本测试在无数据库的情况下,直接检查发给 Prisma 的查询参数:
 * 列表 select 中不得出现 entries 的 _count 聚合。
 */

function captureListQuery() {
  const captured: any[] = []
  const prisma = {
    voucher: {
      count: async () => 500000,
      findMany: async (args: any) => {
        captured.push(args)
        return []
      },
    },
  }
  const svc = new VoucherService(prisma as any, {} as any)
  return { svc, captured }
}

test('凭证列表:不得使用 _count 全表聚合统计分录数', async () => {
  const { svc, captured } = captureListQuery()
  await svc.list(1, { page: 1, pageSize: 20 })
  assert.equal(captured.length, 1)
  const select = captured[0].select || {}
  const usesAggregateCount =
    select._count !== undefined ||
    Object.values(select).some((v: any) => v && typeof v === 'object' && v._count !== undefined)
  assert.equal(
    usesAggregateCount,
    false,
    '列表查询不能带 _count 聚合:它会生成对 VoucherEntry 全表的 GROUP BY 子查询,' +
      '在 100 万分录下把单请求拖到 2-3.5 秒',
  )
})

test('凭证列表:仍须返回每张凭证的分录条数(entryCount)', async () => {
  const captured: any[] = []
  const countQueries: any[] = []
  const prisma = {
    voucher: {
      count: async () => 1,
      findMany: async (args: any) => {
        captured.push(args)
        return [
          {
            id: 7,
            no: 7,
            word: '记',
            date: new Date('2026-01-07'),
            status: 2,
            totalDebit: 100,
            totalCredit: 100,
            attachmentCount: 0,
            memo: '测试',
            sourceType: 0,
            rejectReason: null,
            auditedAt: null,
            createdAt: new Date('2026-01-07'),
            creator: { realName: '张三' },
            auditor: null,
          },
        ]
      },
    },
    $queryRawUnsafe: async (sql: string, ids: number[]) => {
      countQueries.push({ sql, ids })
      return [{ vid: 7, cnt: 2n }]
    },
  }
  const svc = new VoucherService(prisma as any, {} as any)
  const res: any = await svc.list(1, { page: 1, pageSize: 20 })
  assert.equal(captured.length, 1)
  assert.equal(res.list[0].entryCount, 2, '列表项必须带 entryCount 供前端显示分录数')
  assert.equal(res.list[0]._entryCount, undefined, '内部计数载体不应泄漏到响应')
  // 计数查询必须限定在当前页的 id 集合上,不能扫全表
  assert.equal(countQueries.length, 1, '应只有一次批量计数查询')
  assert.deepEqual(countQueries[0].ids, [7], '计数查询只能针对当前页凭证 id')
  assert.ok(
    /ANY\(\$1::int\[\]\)/.test(countQueries[0].sql),
    '计数查询必须用当前页 id 数组作为条件(避免全表聚合)',
  )
})