import test from 'node:test'
import assert from 'node:assert/strict'
import { buildLogWhere } from './oplog-filter'

/**
 * A1:操作日志必须按账套隔离。
 * 复审证据:OperationLog 表无 tenantId 字段,拦截器写入时不记录当前账套,
 * listLogs 的 where 无租户条件 —— 任一持 system:log 的租户管理员可查看其他账套的操作明细。
 */

const ACTOR = { uid: 7, tid: 2, username: 'cfo', realName: '陈主管', isSuper: false, perms: ['system:log'] }
const SUPER = { uid: 1, tid: 2, username: 'admin', realName: '管理员', isSuper: true, perms: ['system:log'] }

test('A1:普通用户查询日志强制带当前账套过滤', () => {
  const where: any = buildLogWhere({ page: 1, pageSize: 20 }, ACTOR as any)
  assert.equal(where.tenantId, 2, '必须按当前账套过滤')
})

test('A1:租户管理员不能通过传 tenantId 越权查看其它账套', () => {
  const where: any = buildLogWhere({ page: 1, pageSize: 20, tenantId: 9 } as any, ACTOR as any)
  assert.equal(where.tenantId, 2, '外部传入的 tenantId 必须被忽略')
})

test('A1:超管默认仍只看当前账套,显式 scope=all 才看全局', () => {
  const scoped: any = buildLogWhere({ page: 1, pageSize: 20 }, SUPER as any)
  assert.equal(scoped.tenantId, 2, '超管默认也按当前账套')
  const global: any = buildLogWhere({ page: 1, pageSize: 20, scope: 'all' } as any, SUPER as any)
  assert.equal(global.tenantId, undefined, '超管显式全局视图不过滤账套')
})

test('A1:非超管传 scope=all 无效,仍被收敛到本账套', () => {
  const where: any = buildLogWhere({ page: 1, pageSize: 20, scope: 'all' } as any, ACTOR as any)
  assert.equal(where.tenantId, 2)
})

test('A1:超管可显式指定 tenantId 查看指定账套', () => {
  const where: any = buildLogWhere({ page: 1, pageSize: 20, tenantId: 7 } as any, SUPER as any)
  assert.equal(where.tenantId, 7)
})

test('A1:原有筛选条件(用户名/关键字/时间)保持不变', () => {
  const where: any = buildLogWhere(
    { page: 1, pageSize: 20, username: 'cfo', keyword: '凭证', from: '2026-01-01', to: '2026-02-01' } as any,
    ACTOR as any,
  )
  assert.deepEqual(where.username, { contains: 'cfo' })
  assert.deepEqual(where.action, { contains: '凭证' })
  assert.ok(where.createdAt.gte instanceof Date && where.createdAt.lte instanceof Date)
  assert.equal(where.tenantId, 2)
})
