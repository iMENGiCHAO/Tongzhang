import test from 'node:test'
import assert from 'node:assert/strict'
import { pruneRefreshSessions } from './refresh-session'

/**
 * A30 配套:RefreshSession 表会随每次刷新新增一行,若不清理将无限增长。
 * 清理规则:删除已过期(expAt < now)的会话;吊销时间早于过期时间的会话保留到自然过期即可。
 */

test('A30:过期会话被删除', async () => {
  const calls: any[] = []
  const prisma = {
    refreshSession: {
      deleteMany: async (args: any) => { calls.push(args); return { count: 3 } },
    },
  }
  const n = await pruneRefreshSessions(prisma as any, new Date('2026-12-06T00:00:00Z'))
  assert.equal(calls.length, 1)
  assert.ok(calls[0].where.expAt.lt instanceof Date)
  assert.equal(n, 3)
})

test('A30:数据库不可用时不影响主流程(返回 0)', async () => {
  const prisma = { refreshSession: { deleteMany: async () => { throw new Error('db down') } } }
  assert.equal(await pruneRefreshSessions(prisma as any), 0)
})
