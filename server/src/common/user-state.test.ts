import test from 'node:test'
import assert from 'node:assert/strict'
import { UserStateCache } from './user-state'

function makePrisma(overrides: Partial<Record<string, any>> = {}) {
  let calls = 0
  const base = {
    user: {
      findUnique: async () => { calls += 1; return { status: 1, isSuper: false, userRoles: [{ role: { permissions: ['ledger:view'] } }] } },
    },
    calls: () => calls,
  }
  return Object.assign(base, overrides) as any
}

test('A8:禁用用户在缓存过期后明确返回禁用态', async () => {
  const p = makePrisma({ user: { findUnique: async () => ({ status: 0, isSuper: false, userRoles: [] }) } })
  UserStateCache.init(p)
  UserStateCache.invalidate(1)
  const st = await UserStateCache.get(1)
  assert.equal(st!.status, 0)
  assert.equal(await UserStateCache.isEnabled(1), false)
})

test('A8:启用用户返回启用态并携带最新权限', async () => {
  const p = makePrisma()
  UserStateCache.init(p)
  UserStateCache.invalidate(2)
  assert.equal(await UserStateCache.isEnabled(2), true)
  const st = await UserStateCache.get(2)
  assert.deepEqual(st!.perms, ['ledger:view'])
})

test('A8:TTL 内命中缓存不重复查库;invalidate 后强制刷新', async () => {
  const p = makePrisma()
  UserStateCache.init(p)
  UserStateCache.invalidate(3)
  await UserStateCache.get(3)
  await UserStateCache.get(3)
  assert.equal(p.calls(), 1, 'TTL 内应命中缓存')
  UserStateCache.invalidate(3)
  await UserStateCache.get(3)
  assert.equal(p.calls(), 2, 'invalidate 后应重新查库')
})

test('A8:查库异常返回 null(调用方降级处理),不抛错', async () => {
  const p = makePrisma({ user: { findUnique: async () => { throw new Error('db down') } } })
  UserStateCache.init(p)
  UserStateCache.invalidate(4)
  assert.equal(await UserStateCache.get(4), null)
  assert.equal(await UserStateCache.isEnabled(4), true, 'DB 故障降级放行,不阻断业务')
})
