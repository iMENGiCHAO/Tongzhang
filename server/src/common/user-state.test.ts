import test, { mock } from 'node:test'
import assert from 'node:assert/strict'
import {
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common'
import { UserStateCache } from './user-state'
import { attachAuthGuardDeps, JwtAuthGuard, PermsGuard } from './guards'
import { IS_PUBLIC_KEY, PERM_KEY, type SessionUser } from './decorators'
import { SystemService } from '../modules/system/system.service'

const ACTOR: SessionUser = {
  uid: 1,
  tid: 1,
  username: 'admin',
  realName: '管理员',
  isSuper: false,
  perms: ['system:user'],
}

const SUPER: SessionUser = { ...ACTOR, uid: 0, isSuper: true }

function makePrisma(overrides: Partial<Record<string, any>> = {}) {
  let calls = 0
  const base = {
    user: {
      findUnique: async () => { calls += 1; return { status: 1, isSuper: false, userRoles: [{ role: { permissions: ['ledger:view'] } }], userTenants: [{ tenantId: 1 }] } },
    },
    calls: () => calls,
  }
  return Object.assign(base, overrides) as any
}

function makeUserServiceHarness(id: number, initial: { status: number; isSuper: boolean }, permissions: string[] = []) {
  const state = { ...initial }
  const tx = {
    user: {
      update: async ({ data }: any) => {
        if (data.status !== undefined) state.status = data.status
        if (data.isSuper !== undefined) state.isSuper = data.isSuper
        return { id, ...state }
      },
      findUnique: async () => ({ id, ...state }),
    },
    userRole: { deleteMany: async () => {}, createMany: async () => {} },
    userTenant: { deleteMany: async () => {}, createMany: async () => {} },
  }
  const prisma = {
    user: {
      findUnique: async () => ({ id, ...state, userRoles: [{ role: { permissions } }], userTenants: [{ tenantId: 1 }] }),
    },
    userTenant: { findFirst: async () => ({ id: 1 }) },
    $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
  }
  return { svc: new SystemService(prisma as any, {} as any), prisma, state }
}

function makeHttpContext(req: Record<string, any>) {
  return {
    getHandler: () => function handler() {},
    getClass: () => class Controller {},
    switchToHttp: () => ({ getRequest: () => req }),
  } as any
}

function installGuardDeps(payload: Record<string, unknown>, requiredPerms: string[] = ['ledger:view']) {
  const reflector = {
    getAllAndOverride: (key: string) => {
      if (key === IS_PUBLIC_KEY) return false
      if (key === PERM_KEY) return requiredPerms
      return undefined
    },
  }
  const jwt = { verifyAsync: async () => ({ typ: 'access', ...payload }) }
  attachAuthGuardDeps(jwt as any, reflector as any)
}

test('A8:禁用用户在缓存过期后明确返回禁用态', async () => {
  const p = makePrisma({ user: { findUnique: async () => ({ status: 0, isSuper: false, userRoles: [], userTenants: [{ tenantId: 1 }] }) } })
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

test('A8/M7:查库异常必须 fail-closed,不得按启用用户放行', async () => {
  const p = makePrisma({ user: { findUnique: async () => { throw new Error('db down') } } })
  UserStateCache.init(p)
  UserStateCache.invalidate(4)
  await assert.rejects(UserStateCache.get(4), /db down/)
  await assert.rejects(UserStateCache.isEnabled(4), /db down/)
})

test('A8/M7:用户确实不存在与查库异常必须区分', async () => {
  const p = makePrisma({ user: { findUnique: async () => null } })
  UserStateCache.init(p)
  UserStateCache.invalidate(5)
  assert.equal(await UserStateCache.get(5), null, '用户不存在应返回明确的空状态')
  assert.equal(await UserStateCache.isEnabled(5), false, '用户不存在不得视为启用')
})

test('A8/M7:守卫遇到查库异常返回 503,不得沿用 JWT 放行', async () => {
  const p = makePrisma({ user: { findUnique: async () => { throw new Error('db down') } } })
  UserStateCache.init(p)
  UserStateCache.invalidate(6)
  installGuardDeps({ uid: 6, tid: 1, username: 'u6', realName: '用户6', isSuper: true, perms: [] })
  const req = { headers: { authorization: 'Bearer token' } }
  await assert.rejects(
    () => new JwtAuthGuard().canActivate(makeHttpContext(req)),
    ServiceUnavailableException,
  )
})

test('A8/M7:守卫遇到不存在的用户返回 401', async () => {
  const p = makePrisma({ user: { findUnique: async () => null } })
  UserStateCache.init(p)
  UserStateCache.invalidate(7)
  installGuardDeps({ uid: 7, tid: 1, username: 'u7', realName: '用户7', isSuper: true, perms: [] })
  const req = { headers: { authorization: 'Bearer token' } }
  await assert.rejects(
    () => new JwtAuthGuard().canActivate(makeHttpContext(req)),
    UnauthorizedException,
  )
})

test('令牌用途:refresh token 不能当作 access token 访问接口', async () => {
  const p = makePrisma()
  UserStateCache.init(p)
  UserStateCache.invalidate(20)
  installGuardDeps({ uid: 20, tid: 1, username: 'u20', realName: '用户20', isSuper: false, perms: [], typ: 'refresh' })
  const req = { headers: { authorization: 'Bearer refresh-token' } }
  await assert.rejects(
    () => new JwtAuthGuard().canActivate(makeHttpContext(req)),
    UnauthorizedException,
    '刷新令牌不得通过访问守卫',
  )
})

test('令牌用途:access token 仍可正常访问', async () => {
  const p = makePrisma()
  UserStateCache.init(p)
  UserStateCache.invalidate(21)
  installGuardDeps({ uid: 21, tid: 1, username: 'u21', realName: '用户21', isSuper: false, perms: [], typ: 'access' })
  const req = { headers: { authorization: 'Bearer access-token' } }
  assert.equal(await new JwtAuthGuard().canActivate(makeHttpContext(req)), true)
})

test('A8/M4:重新启用用户后立即恢复放行', async () => {
  const { svc, prisma, state } = makeUserServiceHarness(10, { status: 0, isSuper: false })
  UserStateCache.init(prisma)
  UserStateCache.invalidate(10)
  assert.equal(await UserStateCache.isEnabled(10), false)

  await svc.updateUser(10, { status: 1 }, ACTOR)

  assert.equal(await UserStateCache.isEnabled(10), true, '重新启用后必须立即失效旧缓存')
})

test('A8/M4:禁用再启用必须走完整访问路径并立即恢复放行', async () => {
  const { svc, prisma, state } = makeUserServiceHarness(11, { status: 1, isSuper: false })
  UserStateCache.init(prisma)
  UserStateCache.invalidate(11)
  installGuardDeps({ uid: 11, tid: 1, username: 'u11', realName: '用户11', isSuper: false, perms: [] })
  const req = { headers: { authorization: 'Bearer token' } }
  const ctx = makeHttpContext(req)

  assert.equal(await new JwtAuthGuard().canActivate(ctx), true)
  await svc.updateUser(11, { status: 0 }, ACTOR)
  await assert.rejects(() => new JwtAuthGuard().canActivate(ctx), UnauthorizedException)

  await svc.updateUser(11, { status: 1 }, ACTOR)
  assert.equal(await new JwtAuthGuard().canActivate(ctx), true, '重新启用后下一次请求必须立即放行')
})

test('A8/M6:取消超管后立即失去超管绕过权限', async () => {
  const { svc, prisma } = makeUserServiceHarness(12, { status: 1, isSuper: true })
  UserStateCache.init(prisma)
  UserStateCache.invalidate(12)
  installGuardDeps({ uid: 12, tid: 1, username: 'u12', realName: '用户12', isSuper: true, perms: [] }, ['ledger:view'])
  const req = { headers: { authorization: 'Bearer token' } }
  const ctx = makeHttpContext(req)

  assert.equal(await new JwtAuthGuard().canActivate(ctx), true)
  assert.equal(await new PermsGuard().canActivate(ctx), true, '超管原本应绕过权限检查')
  await svc.updateUser(12, { isSuper: false }, SUPER)

  assert.equal(await new JwtAuthGuard().canActivate(ctx), true)
  assert.equal(req.user.isSuper, false, 'JWT 中的超管快照必须被库中最新状态覆盖')
  assert.throws(() => new PermsGuard().canActivate(ctx), ForbiddenException)
})

test('A8/M5:invalidate 后的旧查询结果不得回填缓存', async () => {
  let resolveFirst!: (value: any) => void
  let calls = 0
  const firstResult = new Promise((resolve) => { resolveFirst = resolve })
  const p = makePrisma({
    user: {
      findUnique: async () => {
        calls += 1
        if (calls === 1) return firstResult
        return { status: 1, isSuper: false, userRoles: [], userTenants: [{ tenantId: 1 }] }
      },
    },
  })
  UserStateCache.init(p)
  UserStateCache.invalidate(13)

  const oldRead = UserStateCache.get(13)
  UserStateCache.invalidate(13)
  resolveFirst({ status: 0, isSuper: false, userRoles: [], userTenants: [{ tenantId: 1 }] })
  assert.equal((await oldRead)?.status, 0)

  const freshRead = await UserStateCache.get(13)
  assert.equal(calls, 2, '旧查询结束后必须重新查库,不能复用失效前结果')
  assert.equal(freshRead?.status, 1)
})

test('A8/M5:用户态失效必须发生在数据库事务提交之后', async () => {
  const events: string[] = []
  const originalInvalidate = UserStateCache.invalidate
  const invalidateSpy = mock.method(UserStateCache, 'invalidate', (userId: number) => {
    events.push('invalidate')
    originalInvalidate.call(UserStateCache, userId)
  })
  try {
    const state = { status: 1, isSuper: false }
    const tx = {
      user: {
        update: async ({ data }: any) => {
          if (data.status !== undefined) state.status = data.status
          return { id: 14, ...state }
        },
        findUnique: async () => ({ id: 14, ...state }),
      },
      userRole: { deleteMany: async () => {}, createMany: async () => {} },
      userTenant: { deleteMany: async () => {}, createMany: async () => {} },
    }
    const prisma = {
      user: { findUnique: async () => ({ id: 14, ...state }) },
      $transaction: async (fn: (t: typeof tx) => unknown) => {
        events.push('transaction:start')
        const result = await fn(tx)
        events.push('transaction:commit')
        return result
      },
    }
    const svc = new SystemService(prisma as any, {} as any)
    await svc.updateUser(14, { status: 0 }, ACTOR)
    assert.deepEqual(events, ['transaction:start', 'transaction:commit', 'invalidate'])
  } finally {
    invalidateSpy.mock.restore()
  }
})

test('A31:管理员重置密码必须拒绝弱口令并给出明确错误', async () => {
  let updates = 0
  const prisma = {
    user: {
      findUnique: async () => ({ id: 15, isSuper: false }),
      update: async () => { updates += 1 },
    },
    userTenant: { findFirst: async () => ({ id: 1 }) },
  }
  const svc = new SystemService(prisma as any, {} as any)
  await assert.rejects(
    () => svc.resetPassword(15, 'password123', ACTOR),
    (error: unknown) =>
      error instanceof BadRequestException && /密码不满足安全要求/.test(error.message),
  )
  assert.equal(updates, 0, '弱口令不得写入密码哈希')
})
