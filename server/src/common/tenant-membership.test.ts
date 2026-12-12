import test from 'node:test'
import assert from 'node:assert/strict'
import { UnauthorizedException, ForbiddenException } from '@nestjs/common'
import { UserStateCache } from './user-state'
import { attachAuthGuardDeps, JwtAuthGuard } from './guards'
import { IS_PUBLIC_KEY, PERM_KEY, type SessionUser } from './decorators'
import { SystemService } from '../modules/system/system.service'

/**
 * 账套成员撤销回归:
 * 管理员把用户从某账套移除后,该用户已签发的 access token 仍带旧 tid,
 * 守卫只校验用户状态与权限,不校验账套归属 → 撤销不生效。
 */

const ACTOR: SessionUser = { uid: 1, tid: 1, username: 'admin', realName: '管理员', isSuper: false, perms: ['system:user'] }

function makeHttpContext(req: Record<string, any>) {
  return {
    getHandler: () => function handler() {},
    getClass: () => class Controller {},
    switchToHttp: () => ({ getRequest: () => req }),
  } as any
}

function installGuard(payload: Record<string, unknown>) {
  const reflector = {
    getAllAndOverride: (key: string) => {
      if (key === IS_PUBLIC_KEY) return false
      if (key === PERM_KEY) return ['ledger:view']
      return undefined
    },
  }
  const jwt = { verifyAsync: async () => ({ typ: 'access', ...payload }) }
  attachAuthGuardDeps(jwt as any, reflector as any)
}

/** 用户 20 当前只属于账套 2,令牌里仍写着账套 1 */
function makePrisma(tenantIds: number[]) {
  return {
    user: {
      findUnique: async () => ({
        status: 1,
        isSuper: false,
        userRoles: [{ role: { permissions: ['ledger:view'] } }],
        userTenants: tenantIds.map((tenantId) => ({ tenantId })),
      }),
    },
  } as any
}

test('账套成员被撤销后,旧 access token 不得再访问该账套', async () => {
  UserStateCache.init(makePrisma([2]))
  UserStateCache.invalidate(20)
  installGuard({ uid: 20, tid: 1, username: 'u20', realName: '用户20', isSuper: false, perms: [] })
  const req = { headers: { authorization: 'Bearer access-token' } }
  await assert.rejects(
    () => new JwtAuthGuard().canActivate(makeHttpContext(req)),
    (err: any) => err instanceof UnauthorizedException || err instanceof ForbiddenException,
    '已撤销账套的令牌必须被拒绝',
  )
})

test('仍在账套内的用户,access token 正常放行', async () => {
  UserStateCache.init(makePrisma([1, 2]))
  UserStateCache.invalidate(21)
  installGuard({ uid: 21, tid: 1, username: 'u21', realName: '用户21', isSuper: false, perms: [] })
  const req = { headers: { authorization: 'Bearer access-token' } }
  assert.equal(await new JwtAuthGuard().canActivate(makeHttpContext(req)), true)
})

test('超管不受账套成员限制', async () => {
  const prisma: any = {
    user: {
      findUnique: async () => ({
        status: 1,
        isSuper: true,
        userRoles: [{ role: { permissions: ['ledger:view'] } }],
        userTenants: [],
      }),
    },
  }
  UserStateCache.init(prisma)
  UserStateCache.invalidate(22)
  installGuard({ uid: 22, tid: 1, username: 'super', realName: '超管', isSuper: true, perms: [] })
  const req = { headers: { authorization: 'Bearer access-token' } }
  assert.equal(await new JwtAuthGuard().canActivate(makeHttpContext(req)), true)
})

test('管理员调整 tenantIds 后必须立即失效用户态缓存', async () => {
  let invalidated = 0
  const original = UserStateCache.invalidate
  ;(UserStateCache as any).invalidate = (id: number) => { invalidated += 1; original.call(UserStateCache, id) }
  try {
    const state = { status: 1, isSuper: false }
    const tx = {
      user: {
        update: async () => ({ id: 30, ...state }),
        findUnique: async () => ({ id: 30, username: 'u30', realName: '用户30', ...state }),
      },
      userRole: { deleteMany: async () => {}, createMany: async () => {} },
      userTenant: { deleteMany: async () => {}, createMany: async () => {} },
    }
    const prisma: any = {
      user: { findUnique: async () => ({ id: 30, ...state }) },
      $transaction: async (fn: any) => fn(tx),
    }
    const svc = new SystemService(prisma, {} as any)
    await svc.updateUser(30, { tenantIds: [2] }, ACTOR)
    assert.ok(invalidated >= 1, 'tenantIds 变化后必须失效缓存,否则旧令牌继续可用')
  } finally {
    ;(UserStateCache as any).invalidate = original
  }
})
